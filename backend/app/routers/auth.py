"""
Authentication API endpoints.
"""
from datetime import datetime, timedelta
import asyncio
import uuid
import hashlib
import hmac
import json
import time
import re
import secrets
from urllib.parse import parse_qsl
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from passlib.context import CryptContext
from slowapi import Limiter
from slowapi.util import get_remote_address

from ..database import get_db
from ..models import AuthSession, Folder, TTSUsage, User, LoginCode
from ..audit import add_security_event
from ..schemas import (
    Token, 
    UserResponse, 
    LoginCodeResponse, 
    VerifyCodeRequest, 
    AuthResponse,
    PasswordRegistrationResponse,
    RefreshTokenRequest,
    BotInfoResponse, SessionResponse, TelegramWebAppRequest, TelegramTokenLoginRequest,
    PasswordLoginRequest, PasswordRegisterRequest, CredentialsUpdate, CredentialsStatus,
    TwoFactorSetupResponse, TwoFactorEnableRequest, TwoFactorDisableRequest,
)
from ..account_security import (
    decrypt_secret, encrypt_secret, new_totp_secret, provisioning_uri,
    secret_from_setup_token, setup_token, verify_totp,
)
from ..auth import (
    create_access_token,
    create_refresh_token,
    verify_token,
    verify_token_payload,
    get_current_user,
)
from .. import telegram
from ..config import get_settings

# Get limiter from main app
limiter = Limiter(key_func=get_remote_address)

router = APIRouter(prefix="/auth", tags=["Authentication"])
settings = get_settings()
password_context = CryptContext(schemes=["pbkdf2_sha256"], pbkdf2_sha256__default_rounds=600_000, deprecated="auto")
dummy_password_hash = password_context.hash("komod-dummy-password")


def _normalize_login_username(value: str) -> str:
    username = value.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9_.-]{3,31}", username):
        raise HTTPException(status_code=422, detail="نام کاربری باید ۴ تا ۳۲ نویسه و شامل حروف انگلیسی، عدد، نقطه، خط تیره یا زیرخط باشد.")
    return username


def _validate_password(password: str) -> None:
    valid = (
        len(password) >= 8
        and any(char.islower() for char in password)
        and any(char.isupper() for char in password)
        and any(char.isdigit() for char in password)
        and any(not char.isalnum() for char in password)
    )
    if not valid:
        raise HTTPException(status_code=422, detail="رمز باید دست‌کم ۸ نویسه و شامل حرف بزرگ، حرف کوچک، عدد و نماد باشد.")


def _require_telegram_two_factor(user: User, otp: str | None) -> None:
    """Apply account TOTP to every Telegram based sign-in path."""
    secret = decrypt_secret(user.totp_secret_encrypted)
    if user.totp_secret_encrypted and not secret:
        raise HTTPException(status_code=409, detail="تنظیمات تأیید دومرحله‌ای این حساب قابل خواندن نیست؛ از نشست فعال آن را بازنشانی کن یا با مدیر تماس بگیر.")
    if secret and not verify_totp(secret, otp or ""):
        raise HTTPException(status_code=401, detail="کد تأیید دومرحله‌ای تلگرام را وارد کن.", headers={"X-Komod-OTP-Required": "true"})


def _auth_response(user: User, session: AuthSession) -> AuthResponse:
    return AuthResponse(
        access_token=create_access_token(user.telegram_id, user.auth_version, session.id),
        refresh_token=create_refresh_token(user.telegram_id, user.auth_version, session.id),
        user=UserResponse(
            id=user.id, telegram_id=user.telegram_id, username=user.username,
            first_name=user.first_name, last_name=user.last_name,
            display_name=user.display_name, is_active=user.is_active,
            is_admin=user.telegram_id in settings.admin_users,
            can_use_monitors=user.telegram_id in settings.admin_users or user.can_use_monitors,
            can_create_rooms=user.telegram_id in settings.admin_users or user.can_create_rooms,
            login_username=user.login_username,
            has_profile_photo=user.has_profile_photo,
            profile_photo_updated_at=user.profile_photo_updated_at,
            created_at=user.created_at, last_active=user.last_active,
        ),
    )


def _telegram_webapp_user(init_data: str) -> dict:
    pairs = dict(parse_qsl(init_data, keep_blank_values=True))
    received_hash = pairs.pop("hash", None)
    if not received_hash:
        raise HTTPException(status_code=401, detail="Telegram session is missing")
    check_string = "\n".join(f"{key}={pairs[key]}" for key in sorted(pairs))
    secret = hmac.new(b"WebAppData", settings.telegram_bot_token.encode(), hashlib.sha256).digest()
    expected_hash = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected_hash, received_hash):
        raise HTTPException(status_code=401, detail="Invalid Telegram session")
    try:
        auth_date = int(pairs.get("auth_date", "0"))
        user = json.loads(pairs["user"])
    except (ValueError, KeyError, json.JSONDecodeError):
        raise HTTPException(status_code=401, detail="Invalid Telegram session data")
    if auth_date <= 0 or time.time() - auth_date > 86400:
        raise HTTPException(status_code=401, detail="Telegram session has expired")
    if not isinstance(user, dict) or not user.get("id"):
        raise HTTPException(status_code=401, detail="Telegram user is missing")
    return user


def _device_model(user_agent: str, stored_name: str = "") -> str | None:
    if " · " in stored_name:
        return stored_name.rsplit(" · ", 1)[-1]
    if "android" not in user_agent.lower():
        return None
    match = re.search(r"Android\s*[\d.]*\s*;\s*([^;)]+)", user_agent, re.IGNORECASE)
    if not match:
        return None
    model = re.split(r"\s+Build/", match.group(1), maxsplit=1, flags=re.IGNORECASE)[0].strip()
    if model.lower() in {"k", "wv", "mobile", "android", "linux"} or not re.search(r"[\w\d]", model):
        return None
    return model[:80]


def _device_name(user_agent: str, model_hint: str = "") -> str:
    value = (user_agent or "").lower()
    platform = "آیفون/آیپد" if "iphone" in value or "ipad" in value else "اندروید" if "android" in value else "ویندوز" if "windows" in value else "مک" if "macintosh" in value else "دستگاه"
    browser = "تلگرام" if "telegram" in value else "کروم" if "chrome" in value else "سافاری" if "safari" in value else "مرورگر"
    name = f"{browser} روی {platform}"
    hint = model_hint.strip()[:80]
    if platform == "اندروید" and re.fullmatch(r"[\w\s.()\-/+]{2,80}", hint) and hint.lower() not in {"android", "mobile", "unknown"}:
        return f"{name} · {hint}"
    return name


def _new_session(request: Request, user: User) -> AuthSession:
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return AuthSession(
        id=uuid.uuid4().hex,
        user_id=user.id,
        device_name=_device_name(request.headers.get("user-agent", ""), request.headers.get("x-komod-device-model", "")),
        user_agent=request.headers.get("user-agent"),
        ip_address=forwarded or (request.client.host if request.client else None),
    )


def _stable_device_session_id(request: Request, user: User) -> str | None:
    device_id = request.headers.get("x-komod-device-id", "").strip()[:128]
    if not device_id:
        return None
    return f"device-{hashlib.sha256(f'komod:{user.id}:{device_id}'.encode()).hexdigest()[:57]}"


async def _is_new_device(db: AsyncSession, request: Request, user: User) -> bool:
    session_id = _stable_device_session_id(request, user)
    if session_id is None:
        return True
    session = await db.get(AuthSession, session_id)
    return session is None or session.revoked_at is not None


async def _notify_new_device(user: User, request: Request) -> None:
    """Best-effort Telegram warning; authentication never depends on delivery."""
    if user.telegram_id < 0:
        return
    if not any(getattr(client, "is_connected", False) for client in telegram.clients):
        return
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    ip_address = forwarded or (request.client.host if request.client else "نامشخص")
    message = (
        "🔐 ورود تازه به کمد\n\n"
        f"دستگاه: {_device_name(request.headers.get('user-agent', ''), request.headers.get('x-komod-device-model', '') or _device_model(request.headers.get('user-agent', '')) or '')}\n"
        f"آی‌پی: {ip_address}\n"
        "اگر خودت نبودی، از تنظیمات ← مدیریت نشست‌ها، دسترسی آن دستگاه را قطع کن."
    )
    try:
        await asyncio.wait_for(telegram.tg_client.send_message(user.telegram_id, message), timeout=5)
    except Exception:
        # Telegram can be temporarily unreachable or the user may not have opened the bot.
        pass


async def _session_for_device(db: AsyncSession, request: Request, user: User) -> AuthSession:
    """Reuse one revocable session per browser installation instead of per reconnect."""
    session_id = _stable_device_session_id(request, user)
    if session_id is None:
        return _new_session(request, user)
    session = await db.get(AuthSession, session_id)
    now = datetime.utcnow()
    user_agent = request.headers.get("user-agent")
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    ip_address = forwarded or (request.client.host if request.client else None)
    if session is None:
        # Clean up legacy duplicate sessions created by repeated Mini App logins
        # before stable device IDs were introduced.
        duplicates = (await db.execute(select(AuthSession).where(
            AuthSession.user_id == user.id,
            AuthSession.user_agent == user_agent,
            AuthSession.revoked_at.is_(None),
        ))).scalars().all()
        for duplicate in duplicates:
            duplicate.revoked_at = now
        session = AuthSession(
            id=session_id,
            user_id=user.id,
            device_name=_device_name(user_agent or "", request.headers.get("x-komod-device-model", "")),
            user_agent=user_agent,
            ip_address=ip_address,
            created_at=now,
            last_seen_at=now,
        )
    else:
        model_hint = request.headers.get("x-komod-device-model", "") or _device_model(user_agent or "", session.device_name) or ""
        session.device_name = _device_name(user_agent or "", model_hint)
        session.user_agent = user_agent
        session.ip_address = ip_address
        session.last_seen_at = now
        session.revoked_at = None
    active_sessions = (await db.execute(select(AuthSession).where(
        AuthSession.user_id == user.id,
        AuthSession.revoked_at.is_(None),
        AuthSession.id != session_id,
    ).order_by(AuthSession.last_seen_at.desc()))).scalars().all()
    for stale in active_sessions[9:]:
        stale.revoked_at = now
    return session



@router.get("/bot/info", response_model=BotInfoResponse)
async def get_bot_info_endpoint():
    """Get bot username and name for the login screen."""
    if settings.local_dev_mode:
        return BotInfoResponse(
            username="komod_local",
            name="کمد محلی",
            server_version="local",
        )
    try:
        me = await telegram.tg_client.get_me()
        return BotInfoResponse(
            username=me.username,
            name=f"{me.first_name} {me.last_name or ''}".strip(),
            server_version="1.0.0"
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/password/login", response_model=AuthResponse)
@limiter.limit("5/minute")
async def password_login(
    request: Request,
    payload: PasswordLoginRequest,
    db: AsyncSession = Depends(get_db),
):
    """Sign in without Telegram after credentials have been configured."""
    username = _normalize_login_username(payload.username)
    user = (await db.execute(select(User).where(User.login_username == username))).scalar_one_or_none()
    stored_hash = user.password_hash if user and user.password_hash else dummy_password_hash
    try:
        valid = password_context.verify(payload.password, stored_hash)
    except Exception:
        valid = False
    now = datetime.utcnow()
    if user and user.login_locked_until and user.login_locked_until > now:
        raise HTTPException(status_code=429, detail="ورود این حساب موقتاً قفل شده؛ ۱۵ دقیقه بعد دوباره تلاش کن.")
    if not user or not user.password_hash or not valid:
        if user:
            user.failed_login_attempts = int(user.failed_login_attempts or 0) + 1
            add_security_event(
                db, "login_failed", user_id=user.id, request=request,
                success=False, suspicious=user.failed_login_attempts >= 3,
            )
            if user.failed_login_attempts >= 5:
                user.login_locked_until = now + timedelta(minutes=15)
                user.failed_login_attempts = 0
            await db.commit()
        raise HTTPException(status_code=401, detail="نام کاربری یا رمز عبور درست نیست.")
    totp_secret = decrypt_secret(user.totp_secret_encrypted)
    if user.totp_secret_encrypted and not totp_secret:
        raise HTTPException(status_code=409, detail="تنظیمات تأیید دومرحله‌ای این حساب قابل خواندن نیست؛ از نشست فعال آن را بازنشانی کن یا با مدیر تماس بگیر.")
    if totp_secret and not verify_totp(totp_secret, payload.otp or ""):
        raise HTTPException(status_code=401, detail="کد تأیید دومرحله‌ای را وارد کن.", headers={"X-Komod-OTP-Required": "true"})
    if not user.is_active:
        detail = (
            "درخواست ساخت این حساب هنوز منتظر تأیید مدیر است. بعد از تأیید دوباره وارد شو."
            if user.telegram_id < 0 else "این حساب غیرفعال است."
        )
        raise HTTPException(status_code=403, detail=detail)
    user.failed_login_attempts = 0
    user.login_locked_until = None
    user.last_active = now
    new_device = await _is_new_device(db, request, user)
    session = await _session_for_device(db, request, user)
    db.add(session)
    add_security_event(db, "login_success", user_id=user.id, request=request, suspicious=new_device, target_type="session", target_id=session.id, details={"new_device": new_device})
    await db.commit()
    if new_device:
        await _notify_new_device(user, request)
    return _auth_response(user, session)


@router.post("/password/register", response_model=PasswordRegistrationResponse, status_code=202)
@limiter.limit("3/hour")
async def password_register(
    request: Request,
    payload: PasswordRegisterRequest,
    db: AsyncSession = Depends(get_db),
):
    """Create a standalone Komod account that does not require Telegram."""
    if not settings.public_registration_enabled:
        raise HTTPException(status_code=403, detail="ساخت حساب تازه فعلاً غیرفعال است.")
    username = _normalize_login_username(payload.username)
    _validate_password(payload.password)
    display_name = " ".join(payload.display_name.strip().split())
    if len(display_name) < 2:
        raise HTTPException(status_code=422, detail="نام نمایشی باید دست‌کم دو نویسه باشد.")
    if (await db.execute(select(User.id).where(User.login_username == username))).scalar_one_or_none() is not None:
        raise HTTPException(status_code=409, detail="این نام کاربری قبلاً انتخاب شده است.")

    # Telegram IDs are positive. A negative internal identity preserves the
    # existing token/storage contracts while clearly identifying local-only
    # accounts and avoiding fake Telegram deliveries.
    telegram_id = -secrets.randbelow(9_000_000_000_000_000 - 1) - 1
    while (await db.execute(select(User.id).where(User.telegram_id == telegram_id))).scalar_one_or_none() is not None:
        telegram_id = -secrets.randbelow(9_000_000_000_000_000 - 1) - 1
    user = User(
        telegram_id=telegram_id,
        login_username=username,
        password_hash=password_context.hash(payload.password),
        display_name=display_name,
        is_active=False,
    )
    db.add(user)
    await db.flush()
    db.add(Folder(user_id=user.id, name="فایل‌های من", parent_id=None, is_default=True))
    db.add(TTSUsage(
        user_id=user.id,
        daily_limit=max(0, settings.public_user_tts_daily_limit),
        max_chars=max(100, settings.public_user_tts_max_chars),
        stt_daily_limit=max(0, settings.public_user_stt_daily_limit),
        stt_max_seconds=max(0, settings.public_user_stt_max_seconds),
    ))
    add_security_event(
        db, "account_registered", user_id=user.id, request=request,
        target_type="account", target_id=user.id,
        details={"source": "password", "approval": "pending"},
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="این نام کاربری قبلاً انتخاب شده است.")
    return PasswordRegistrationResponse(
        message="درخواست ساخت حساب ثبت شد. پس از تأیید مدیر می‌توانی با همین نام کاربری وارد شوی.",
        username=username,
    )


def _session_from_request(request: Request, db: AsyncSession):
    token = request.headers.get("authorization", "").removeprefix("Bearer ")
    payload = verify_token_payload(token) if token else None
    session_id = payload.get("sid") if payload else None
    return session_id


def _recent_telegram_verification(session: AuthSession | None) -> bool:
    return bool(session and session.telegram_verified_at and session.telegram_verified_at >= datetime.utcnow() - timedelta(minutes=10))


@router.get("/credentials", response_model=CredentialsStatus)
async def credentials_status(request: Request, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    session_id = _session_from_request(request, db)
    session = await db.get(AuthSession, session_id) if session_id else None
    return CredentialsStatus(
        enabled=bool(current_user.password_hash and current_user.login_username),
        username=current_user.login_username,
        two_factor_enabled=bool(current_user.totp_secret_encrypted),
        recovery_available=_recent_telegram_verification(session),
    )


@router.put("/credentials", response_model=AuthResponse)
async def update_credentials(
    request: Request,
    payload: CredentialsUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    username = _normalize_login_username(payload.username)
    owner = (await db.execute(select(User).where(User.login_username == username, User.id != current_user.id))).scalar_one_or_none()
    if owner:
        raise HTTPException(status_code=409, detail="این نام کاربری قبلاً انتخاب شده است.")
    current_session_id = _session_from_request(request, db)
    session = await db.get(AuthSession, current_session_id) if current_session_id else None
    recovery_available = _recent_telegram_verification(session)
    if current_user.password_hash and not recovery_available:
        try:
            current_valid = bool(payload.current_password) and password_context.verify(payload.current_password, current_user.password_hash)
        except Exception:
            current_valid = False
        if not current_valid:
            raise HTTPException(status_code=400, detail="رمز فعلی درست نیست.")
    elif not payload.new_password:
        raise HTTPException(status_code=422, detail="برای فعال‌کردن ورود مستقل، یک رمز تعیین کن.")

    current_user.login_username = username
    password_changed = bool(payload.new_password)
    if payload.new_password:
        _validate_password(payload.new_password)
        current_user.password_hash = password_context.hash(payload.new_password)
        current_user.failed_login_attempts = 0
        current_user.login_locked_until = None
        current_user.auth_version += 1

    if session is None or session.user_id != current_user.id:
        session = await _session_for_device(db, request, current_user)
        db.add(session)
    if password_changed:
        sessions = (await db.execute(select(AuthSession).where(AuthSession.user_id == current_user.id, AuthSession.revoked_at.is_(None)))).scalars().all()
        for item in sessions:
            if item.id != session.id:
                item.revoked_at = datetime.utcnow()
    add_security_event(
        db, "credentials_updated", user_id=current_user.id, request=request,
        target_type="account", target_id=current_user.id,
        details={"password_changed": password_changed, "username_changed": True},
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="این نام کاربری قبلاً انتخاب شده است.")
    return _auth_response(current_user, session)


@router.post("/2fa/setup", response_model=TwoFactorSetupResponse)
async def setup_two_factor(current_user: User = Depends(get_current_user)):
    secret = new_totp_secret()
    account = current_user.login_username or str(current_user.telegram_id)
    return TwoFactorSetupResponse(
        secret=secret,
        provisioning_uri=provisioning_uri(secret, account),
        setup_token=setup_token(secret),
    )


@router.post("/2fa/enable")
async def enable_two_factor(
    request: Request,
    payload: TwoFactorEnableRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    session_id = _session_from_request(request, db)
    session = await db.get(AuthSession, session_id) if session_id else None
    password_ok = False
    if current_user.password_hash and payload.current_password:
        try: password_ok = password_context.verify(payload.current_password, current_user.password_hash)
        except Exception: password_ok = False
    if current_user.password_hash and not password_ok and not _recent_telegram_verification(session):
        raise HTTPException(status_code=400, detail="برای فعال‌سازی، رمز فعلی را وارد کن یا دوباره با تلگرام وارد شو.")
    secret = secret_from_setup_token(payload.setup_token)
    if not secret or not verify_totp(secret, payload.code):
        raise HTTPException(status_code=400, detail="کد برنامهٔ تأیید درست نیست یا زمان راه‌اندازی تمام شده است.")
    current_user.totp_secret_encrypted = encrypt_secret(secret)
    add_security_event(db, "two_factor_enabled", user_id=current_user.id, request=request, target_type="account", target_id=current_user.id)
    await db.commit()
    return {"enabled": True}


@router.post("/2fa/disable")
async def disable_two_factor(
    request: Request,
    payload: TwoFactorDisableRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    secret = decrypt_secret(current_user.totp_secret_encrypted)
    if not secret:
        return {"enabled": False}
    password_ok = False
    if current_user.password_hash and payload.current_password:
        try: password_ok = password_context.verify(payload.current_password, current_user.password_hash)
        except Exception: password_ok = False
    session_id = _session_from_request(request, db)
    session = await db.get(AuthSession, session_id) if session_id else None
    recently_verified = _recent_telegram_verification(session)
    if not password_ok and not recently_verified:
        raise HTTPException(status_code=400, detail="رمز فعلی درست نیست.")
    if not recently_verified and not verify_totp(secret, payload.code or ""):
        raise HTTPException(status_code=400, detail="کد تأیید دومرحله‌ای درست نیست.")
    current_user.totp_secret_encrypted = None
    add_security_event(db, "two_factor_disabled", user_id=current_user.id, request=request, target_type="account", target_id=current_user.id)
    await db.commit()
    return {"enabled": False}


@router.post("/refresh", response_model=Token)
async def refresh_token(
    request: RefreshTokenRequest,
    db: AsyncSession = Depends(get_db),
):
    """Refresh access token using refresh token."""
    payload = verify_token_payload(request.refresh_token, token_type="refresh")
    telegram_id = int(payload.get("sub")) if payload and payload.get("sub") else None
    token_version = payload.get("ver") if payload else None
    session_id = payload.get("sid") if payload else None
    
    if not telegram_id:
        raise HTTPException(status_code=401, detail="Invalid refresh token")
    
    # Verify user exists
    result = await db.execute(
        select(User).where(User.telegram_id == telegram_id)
    )
    user = result.scalar_one_or_none()
    
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="User account is inactive")
    
    if token_version is not None and token_version < user.auth_version:
        raise HTTPException(status_code=401, detail="Refresh token has been invalidated")
    if session_id:
        session = await db.get(AuthSession, session_id)
        if session is None or session.user_id != user.id or session.revoked_at is not None:
            raise HTTPException(status_code=401, detail="Session has been revoked")
        session.last_seen_at = datetime.utcnow()
        await db.commit()
    
    # Generate new tokens
    new_access_token = create_access_token(telegram_id, version=user.auth_version, session_id=session_id)
    new_refresh_token = create_refresh_token(telegram_id, version=user.auth_version, session_id=session_id)
    
    return Token(
        access_token=new_access_token,
        refresh_token=new_refresh_token,
    )


@router.post("/logout-all")
async def logout_all(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Invalidate all active sessions for the current user."""
    current_user.auth_version += 1
    sessions = (await db.execute(select(AuthSession).where(AuthSession.user_id == current_user.id, AuthSession.revoked_at.is_(None)))).scalars().all()
    for session in sessions:
        session.revoked_at = datetime.utcnow()
    db.add(current_user)
    add_security_event(db, "sessions_revoked_all", user_id=current_user.id, request=request, target_type="session", details={"count": len(sessions)})
    await db.commit()
    return {"message": "All sessions have been invalidated"}


@router.post("/logout-others")
async def logout_other_sessions(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Revoke every active login except the bearer token's current session."""
    credentials = request.headers.get("authorization", "").removeprefix("Bearer ")
    payload = verify_token_payload(credentials) if credentials else None
    current_id = payload.get("sid") if payload else None
    if not current_id:
        raise HTTPException(status_code=400, detail="نشست فعلی قابل تشخیص نیست.")
    sessions = (await db.execute(select(AuthSession).where(
        AuthSession.user_id == current_user.id,
        AuthSession.revoked_at.is_(None),
        AuthSession.id != current_id,
    ))).scalars().all()
    now = datetime.utcnow()
    for session in sessions:
        session.revoked_at = now
    add_security_event(db, "sessions_revoked_others", user_id=current_user.id, request=request, target_type="session", details={"count": len(sessions)})
    await db.commit()
    return {"revoked": len(sessions)}


@router.get("/sessions", response_model=list[SessionResponse])
async def list_sessions(request: Request, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    credentials = request.headers.get("authorization", "").removeprefix("Bearer ")
    payload = verify_token_payload(credentials) if credentials else None
    current_id = payload.get("sid") if payload else None
    sessions = (await db.execute(select(AuthSession).where(
        AuthSession.user_id == current_user.id, AuthSession.revoked_at.is_(None)
    ).order_by(AuthSession.last_seen_at.desc()))).scalars().all()
    model_hint = request.headers.get("x-komod-device-model", "")
    if model_hint:
        for item in sessions:
            if item.id == current_id:
                updated_name = _device_name(item.user_agent or "", model_hint)
                if updated_name != item.device_name:
                    item.device_name = updated_name
                    await db.commit()
                break
    return [SessionResponse(id=item.id, device_name=item.device_name.split(" · ", 1)[0], device_model=_device_model(item.user_agent or "", item.device_name), user_agent=item.user_agent, ip_address=item.ip_address, created_at=item.created_at, last_seen_at=item.last_seen_at, current=item.id == current_id) for item in sessions]


@router.delete("/sessions/{session_id}", status_code=204)
async def revoke_session(session_id: str, request: Request, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    session = (await db.execute(select(AuthSession).where(AuthSession.id == session_id, AuthSession.user_id == current_user.id))).scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found")
    session.revoked_at = datetime.utcnow()
    add_security_event(db, "session_revoked", user_id=current_user.id, request=request, target_type="session", target_id=session.id)
    await db.commit()
    return None


@router.get("/me", response_model=UserResponse)
async def get_current_user_info(
    current_user: User = Depends(get_current_user),
):
    """Get current authenticated user information."""
    return UserResponse(
        id=current_user.id,
        telegram_id=current_user.telegram_id,
        username=current_user.username,
        first_name=current_user.first_name,
        last_name=current_user.last_name,
        created_at=current_user.created_at,
        last_active=current_user.last_active,
        display_name=current_user.display_name,
        is_active=current_user.is_active,
        is_admin=current_user.telegram_id in settings.admin_users,
        can_attach_kashoob=settings.can_attach_kashoob_lyrics(current_user.telegram_id),
        can_use_monitors=current_user.telegram_id in settings.admin_users or current_user.can_use_monitors,
        can_create_rooms=current_user.telegram_id in settings.admin_users or current_user.can_create_rooms,
        storage_channel_configured=current_user.storage_channel_id is not None,
        login_username=current_user.login_username,
        has_profile_photo=current_user.has_profile_photo,
        profile_photo_updated_at=current_user.profile_photo_updated_at,
    )


@router.post("/session", response_model=AuthResponse)
@limiter.limit("20/minute")
async def register_current_session(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Turn a Telegram Mini App access link into a revocable device session."""
    session = await _session_for_device(db, request, current_user)
    db.add(session)
    await db.commit()
    return AuthResponse(
        access_token=create_access_token(current_user.telegram_id, current_user.auth_version, session.id),
        refresh_token=create_refresh_token(current_user.telegram_id, current_user.auth_version, session.id),
        user=UserResponse(
            id=current_user.id, telegram_id=current_user.telegram_id, username=current_user.username,
            first_name=current_user.first_name, last_name=current_user.last_name,
            display_name=current_user.display_name, is_active=current_user.is_active,
            is_admin=current_user.telegram_id in settings.admin_users,
            can_use_monitors=current_user.telegram_id in settings.admin_users or current_user.can_use_monitors,
            can_create_rooms=current_user.telegram_id in settings.admin_users or current_user.can_create_rooms,
            has_profile_photo=current_user.has_profile_photo,
            profile_photo_updated_at=current_user.profile_photo_updated_at,
            created_at=current_user.created_at, last_active=current_user.last_active,
        ),
    )


@router.post("/telegram-webapp", response_model=AuthResponse)
@limiter.limit("20/minute")
async def login_from_telegram_webapp(
    request: Request,
    payload: TelegramWebAppRequest,
    db: AsyncSession = Depends(get_db),
):
    """Authenticate the Telegram account that opened the persistent Mini App button."""
    tg_user = _telegram_webapp_user(payload.init_data)
    telegram_id = int(tg_user["id"])
    user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
    if settings.restrict_users and telegram_id not in settings.bootstrap_users and (user is None or not user.is_active):
        raise HTTPException(status_code=403, detail="This Telegram account is not authorized")
    if user is None:
        user = User(
            telegram_id=telegram_id,
            username=tg_user.get("username"),
            first_name=tg_user.get("first_name"),
            last_name=tg_user.get("last_name"),
        )
        db.add(user)
        await db.flush()
    else:
        user.username = tg_user.get("username")
        user.first_name = tg_user.get("first_name")
        user.last_name = tg_user.get("last_name")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="User account is inactive")
    _require_telegram_two_factor(user, payload.otp)
    new_device = await _is_new_device(db, request, user)
    session = await _session_for_device(db, request, user)
    session.telegram_verified_at = datetime.utcnow()
    db.add(session)
    add_security_event(db, "login_success", user_id=user.id, request=request, suspicious=new_device, target_type="session", target_id=session.id, details={"source":"telegram_webapp","new_device":new_device})
    await db.commit()
    if new_device:
        await _notify_new_device(user, request)
    return AuthResponse(
        access_token=create_access_token(user.telegram_id, user.auth_version, session.id),
        refresh_token=create_refresh_token(user.telegram_id, user.auth_version, session.id),
        user=UserResponse(
            id=user.id, telegram_id=user.telegram_id, username=user.username,
            first_name=user.first_name, last_name=user.last_name,
            display_name=user.display_name, is_active=user.is_active,
            is_admin=user.telegram_id in settings.admin_users,
            can_use_monitors=user.telegram_id in settings.admin_users or user.can_use_monitors,
            can_create_rooms=user.telegram_id in settings.admin_users or user.can_create_rooms,
            has_profile_photo=user.has_profile_photo,
            profile_photo_updated_at=user.profile_photo_updated_at,
            created_at=user.created_at, last_active=user.last_active,
        ),
    )


@router.post("/telegram-token", response_model=AuthResponse)
@limiter.limit("10/minute")
async def login_from_telegram_token(
    request: Request,
    payload: TelegramTokenLoginRequest,
    db: AsyncSession = Depends(get_db),
):
    """Exchange a short-lived Telegram link proof after optional account TOTP."""
    token_payload = verify_token_payload(payload.token, "telegram-login")
    if not token_payload:
        raise HTTPException(status_code=401, detail="پیوند ورود تلگرام معتبر نیست یا منقضی شده است.")
    telegram_id = int(token_payload["sub"])
    user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
    if user is None or not user.is_active:
        raise HTTPException(status_code=403, detail="این حساب فعال نیست.")
    _require_telegram_two_factor(user, payload.otp)
    new_device = await _is_new_device(db, request, user)
    session = await _session_for_device(db, request, user)
    session.telegram_verified_at = datetime.utcnow()
    db.add(session)
    add_security_event(db, "login_success", user_id=user.id, request=request, suspicious=new_device, target_type="session", target_id=session.id, details={"source":"telegram_link","new_device":new_device})
    await db.commit()
    if new_device:
        await _notify_new_device(user, request)
    return _auth_response(user, session)


@router.post("/generate-code", response_model=LoginCodeResponse)
@limiter.limit("10/minute")
async def generate_login_code(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """
    Generate a new login code for TV/Device authentication.
    The code is displayed to the user and entered in the Telegram bot.
    """
    # Generate unique 6-digit code
    import secrets
    import string
    
    alphabet = string.ascii_uppercase + string.digits
    code = ''.join(secrets.choice(alphabet) for _ in range(6))
    
    # Use real duration arithmetic. ``datetime.replace`` could retain the old
    # hour near an hour boundary and immediately expire otherwise valid codes.
    expires_at = datetime.utcnow() + timedelta(minutes=5)
        
    login_code = LoginCode(
        code=code,
        telegram_id=None, # Initially null, set by bot
        expires_at=expires_at
    )
    db.add(login_code)
    await db.commit()
    await db.refresh(login_code)
    
    return LoginCodeResponse(
        code=code,
        expires_at=expires_at
    )


@router.post("/verify-code", response_model=AuthResponse)
@limiter.limit("40/minute")  # Allow TV polling while limiting brute force attempts
async def verify_login_code(
    request: Request,  # Required for rate limiter
    code_request: VerifyCodeRequest,
    db: AsyncSession = Depends(get_db),
):
    """
    Check if the login code has been claimed by a user via Telegram bot.
    If claimed, returns access tokens and user info.
    """
    # Find code (case-insensitive)
    result = await db.execute(
        select(LoginCode).where(LoginCode.code == code_request.code.upper())
    )
    login_code = result.scalar_one_or_none()
    
    if not login_code:
        raise HTTPException(status_code=400, detail="کد ورود معتبر نیست.")
        
    if login_code.expires_at < datetime.utcnow():
        await db.delete(login_code)
        await db.commit()
        raise HTTPException(status_code=400, detail="اعتبار کد ورود تمام شده است.")
    
    # Check if user has claimed it (telegram_id is set)
    if not login_code.telegram_id:
        raise HTTPException(status_code=400, detail="ورود هنوز در تلگرام تأیید نشده است.")
        
    # Get user
    result = await db.execute(
        select(User).where(User.telegram_id == login_code.telegram_id)
    )
    user = result.scalar_one_or_none()
    
    if not user:
        # Should not happen if bot flow is correct
        raise HTTPException(status_code=404, detail="حساب تلگرام پیدا نشد.")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="این حساب هنوز توسط مدیر تأیید نشده یا غیرفعال است.")
    _require_telegram_two_factor(user, code_request.otp)
        
    # Generate tokens
    session = await _session_for_device(db, request, user)
    session.telegram_verified_at = datetime.utcnow()
    db.add(session)
    await db.flush()
    access_token = create_access_token(user.telegram_id, version=user.auth_version, session_id=session.id)
    refresh_token = create_refresh_token(user.telegram_id, version=user.auth_version, session_id=session.id)
    
    # Delete code after successful login
    await db.delete(login_code)
    await db.commit()
    
    return AuthResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        user=UserResponse.model_validate(user, from_attributes=True)
    )


# Keep this for backward compatibility or direct code login if needed, 
# but verify-code is the main one for TV flow now.
@router.post("/code", response_model=AuthResponse)
async def login_with_code(
    request: Request,
    code_request: VerifyCodeRequest,
    db: AsyncSession = Depends(get_db),
):
   """Legacy endpoint - use verify-code instead."""
   # Same logic as verify-code but returns only Token
   # ... (reusing logic or redirecting)
   return await verify_login_code(
       request,
       code_request,
       db
   )
