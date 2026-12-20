"""Narrow HTTP automation for importing YouTube and Instagram links."""
from datetime import datetime, timedelta
import hashlib
import re
import secrets

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import get_current_user
from ..config import get_settings
from ..database import get_db
from ..downloader import classify_import_url
from ..instagram_inbox import (
    dispatch_pending_events,
    instagram_destination_reply,
    new_pairing_code,
    normalize_instagram_post_url,
)
from ..models import InstagramInboxEvent, InstagramInboxSender, LinkAutomationKey, User
from .files import LinkImportRequest, import_link
from .instagram import daily_usage_start, instagram_default_limits, quota_limit_reason

router = APIRouter(prefix="/automation/links", tags=["Link automation"])
limiter = Limiter(key_func=get_remote_address)
TOKEN_PREFIX = "komod_link_"
settings = get_settings()


class AutomationLinkRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    folder_id: int | None = None
    quality: str | None = Field(default=None, pattern="^(auto|audio|480|720|1080)$")
    save_to_library: bool = True
    send_to_telegram: bool = False
    destination_ids: list[int] = Field(default_factory=list, max_length=20)


class AutomationInstagramInboxRequest(BaseModel):
    sender_id: str | None = Field(default=None, max_length=128)
    sender_username: str | None = Field(default=None, max_length=255)
    sender_name: str | None = Field(default=None, max_length=120)
    url: str | None = Field(default=None, max_length=2048)
    text: str | None = Field(default=None, max_length=2048)
    message_id: str | None = Field(default=None, max_length=180)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _require_admin(user: User) -> None:
    if user.telegram_id not in settings.admin_users:
        raise HTTPException(403, "ارسال لینک با API فقط برای مدیر فعال است.")


async def _authenticate_automation_key(authorization: str | None, db: AsyncSession) -> tuple[LinkAutomationKey, User]:
    token = authorization.removeprefix("Bearer ").strip() if authorization and authorization.startswith("Bearer ") else ""
    if not token.startswith(TOKEN_PREFIX) or len(token) > 160:
        raise HTTPException(401, "کلید ارسال لینک معتبر نیست.")
    row = (await db.execute(select(LinkAutomationKey).where(LinkAutomationKey.token_hash == _token_hash(token)))).scalar_one_or_none()
    if row is None:
        raise HTTPException(401, "کلید ارسال لینک معتبر نیست.")
    user = await db.get(User, row.user_id)
    if user is None or not user.is_active:
        raise HTTPException(403, "حساب مقصد غیرفعال است.")
    _require_admin(user)
    return row, user


def _pairing_reply_text(pairing_code: str) -> str:
    return (
        "سلام 👋 پستت رسید!\n\n"
        "برای اینکه ویدیوها مستقیم توی تلگرامت بیان، ربات کمد رو باز کن و این پیام رو براش بفرست:\n\n"
        f"/instagram {pairing_code}\n\n"
        "بعد از تأیید مدیر، همین پست و پست‌های بعدی برات فرستاده می‌شن ✨"
    )


URL_TOKEN_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)


def _extract_bridge_url(raw_url: str | None, raw_text: str | None) -> str | None:
    for candidate in (raw_url, raw_text):
        normalized_ig = normalize_instagram_post_url(candidate)
        if normalized_ig:
            return normalized_ig
        for match in URL_TOKEN_RE.findall(str(candidate or "")):
            cleaned = match.rstrip(".,!?)]}>،؛")
            if classify_import_url(cleaned) == "youtube":
                return cleaned
    return None


@router.get("/key")
async def key_status(request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)):
    # Key management must always refer to the account that signed in, even if a
    # client accidentally carries a shared-workspace header.
    user = request.state.signed_in_user
    _require_admin(user)
    row = await db.get(LinkAutomationKey, user.id)
    return {"enabled": row is not None, "telegram_id": user.telegram_id,
            "created_at": row.created_at if row else None, "last_used_at": row.last_used_at if row else None}


@router.put("/key")
async def rotate_key(request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)):
    user = request.state.signed_in_user
    _require_admin(user)
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    row = await db.get(LinkAutomationKey, user.id)
    if row is None:
        row = LinkAutomationKey(user_id=user.id, token_hash=_token_hash(token))
        db.add(row)
    else:
        row.token_hash = _token_hash(token)
        row.created_at = datetime.utcnow()
        row.last_used_at = None
    await db.commit()
    return {"token": token, "telegram_id": user.telegram_id,
            "message": "کلید فقط همین یک‌بار نمایش داده می‌شود. کلید قبلی از اعتبار افتاد."}


@router.delete("/key")
async def revoke_key(request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)):
    user = request.state.signed_in_user
    _require_admin(user)
    row = await db.get(LinkAutomationKey, user.id)
    if row:
        await db.delete(row)
        await db.commit()
    return {"revoked": row is not None}


@router.post("", status_code=202)
@limiter.limit("10/minute")
async def submit_link(
    request: Request,
    payload: AutomationLinkRequest,
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    row, user = await _authenticate_automation_key(authorization, db)
    if classify_import_url(payload.url.strip()) not in {"youtube", "instagram"}:
        raise HTTPException(400, "فقط لینک یوتیوب و اینستاگرام پذیرفته می‌شود.")
    send_to_telegram = payload.send_to_telegram or bool(payload.destination_ids)
    if not payload.save_to_library and not send_to_telegram:
        raise HTTPException(400, "دست‌کم یکی از گزینه‌های ذخیره در کمد یا ارسال به تلگرام باید فعال باشد.")
    result = await import_link(
        LinkImportRequest(
            url=payload.url,
            folder_id=payload.folder_id,
            quality=payload.quality or "480",
            save_to_library=payload.save_to_library,
            send_to_telegram=send_to_telegram,
            destination_ids=payload.destination_ids,
        ),
        request,
        db,
        user,
    )
    row.last_used_at = datetime.utcnow()
    await db.commit()
    return {
        **result,
        "telegram_id": user.telegram_id,
        "save_to_library": payload.save_to_library,
        "send_to_telegram": send_to_telegram,
    }


@router.post("/instagram-inbox", status_code=202)
@limiter.limit("20/minute")
async def submit_instagram_inbox_message(
    request: Request,
    payload: AutomationInstagramInboxRequest,
    background_tasks: BackgroundTasks,
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Bridge external Instagram DM agents (e.g. Muse) into Komod's InstagramInbox."""
    key_row, _ = await _authenticate_automation_key(authorization, db)

    clean_username = (payload.sender_username or "").strip().lstrip("@").lower() or None
    clean_sender_id = (payload.sender_id or "").strip() or None
    clean_name = (payload.sender_name or "").strip()[:120] or None
    if not clean_sender_id and not clean_username:
        raise HTTPException(400, "شناسه یا نام کاربری فرستنده اینستاگرام الزامی است.")

    sender = None
    if clean_sender_id:
        sender = (await db.execute(select(InstagramInboxSender).where(
            InstagramInboxSender.instagram_user_id == clean_sender_id
        ))).scalar_one_or_none()
    if sender is None and clean_username:
        sender = (await db.execute(select(InstagramInboxSender).where(
            func.lower(InstagramInboxSender.username) == clean_username
        ))).scalar_one_or_none()

    canonical_sender_id = clean_sender_id or f"username:{clean_username}"
    is_new_sender = sender is None
    if sender is None:
        default_hourly, default_daily, default_monthly = await instagram_default_limits(db)
        code = new_pairing_code()
        for _ in range(8):
            code = new_pairing_code()
            if not (await db.execute(select(InstagramInboxSender.id).where(
                InstagramInboxSender.pairing_code == code
            ))).scalar_one_or_none():
                break
        sender = InstagramInboxSender(
            instagram_user_id=canonical_sender_id,
            username=clean_username,
            display_name=clean_name,
            hourly_limit=default_hourly,
            daily_limit=default_daily,
            monthly_limit=default_monthly,
            pairing_code=code,
        )
        db.add(sender)
        await db.flush()
    else:
        if clean_username and sender.username != clean_username:
            sender.username = clean_username
        if clean_name and not sender.display_name:
            sender.display_name = clean_name

    now = datetime.utcnow()
    key_row.last_used_at = now

    if sender.blocked:
        await db.commit()
        return {
            "status": "blocked",
            "sender_id": sender.id,
            "approved": False,
            "reply_text": None,
        }

    shared_url = _extract_bridge_url(payload.url, payload.text)
    if shared_url is None:
        command_text = (payload.text or "").strip()
        if command_text:
            reply = await instagram_destination_reply(db, sender, command_text)
            if reply:
                await db.commit()
                return {
                    "status": "command_handled",
                    "sender_id": sender.id,
                    "approved": bool(sender.approved),
                    "reply_text": reply,
                }
        raise HTTPException(400, "لینک معتبر اینستاگرام یا یوتیوب پیدا نشد.")

    clean_message_id = (payload.message_id or "").strip()
    event_id = f"bridge:{clean_message_id}" if clean_message_id else f"bridge:{secrets.token_hex(12)}"
    if clean_message_id:
        existing_event = (await db.execute(select(InstagramInboxEvent.id).where(
            InstagramInboxEvent.event_id == event_id
        ))).scalar_one_or_none()
        if existing_event is not None:
            await db.commit()
            return {
                "status": "duplicate",
                "sender_id": sender.id,
                "approved": bool(sender.approved),
                "reply_text": None,
            }

    too_fast = bool(sender.last_message_at and (now - sender.last_message_at).total_seconds() < 3)
    calendar_day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    day_start = daily_usage_start(sender, now)
    month_start = calendar_day_start.replace(day=1)
    hourly_used = int((await db.execute(select(func.count()).select_from(InstagramInboxEvent).where(
        InstagramInboxEvent.sender_id == sender.id,
        InstagramInboxEvent.received_at >= now - timedelta(hours=1),
        InstagramInboxEvent.status != "limited",
    ))).scalar() or 0)
    daily_used = int((await db.execute(select(func.count()).select_from(InstagramInboxEvent).where(
        InstagramInboxEvent.sender_id == sender.id,
        InstagramInboxEvent.received_at >= day_start,
        InstagramInboxEvent.status != "limited",
    ))).scalar() or 0)
    monthly_used = int((await db.execute(select(func.count()).select_from(InstagramInboxEvent).where(
        InstagramInboxEvent.sender_id == sender.id,
        InstagramInboxEvent.received_at >= month_start,
        InstagramInboxEvent.status != "limited",
    ))).scalar() or 0)
    limit_reason = quota_limit_reason(sender, hourly_used, daily_used, monthly_used)

    previous = (await db.execute(select(InstagramInboxEvent).where(
        InstagramInboxEvent.sender_id == sender.id,
        InstagramInboxEvent.shared_url == shared_url,
        InstagramInboxEvent.cached_files_json != "[]",
    ).order_by(InstagramInboxEvent.received_at.desc()).limit(1))).scalar_one_or_none()
    already_processing = None if previous is not None else (await db.execute(select(InstagramInboxEvent.id).where(
        InstagramInboxEvent.sender_id == sender.id,
        InstagramInboxEvent.shared_url == shared_url,
        InstagramInboxEvent.status.in_(("pending", "queued")),
    ).limit(1))).scalar_one_or_none()

    duplicate_in_progress = already_processing is not None
    limited = too_fast or limit_reason is not None or duplicate_in_progress
    sender.received_count += 1
    sender.last_message_at = now
    event = InstagramInboxEvent(
        sender_id=sender.id,
        event_id=event_id,
        shared_url=shared_url,
        status="limited" if limited else "pending",
        cached_files_json=previous.cached_files_json if previous is not None else "[]",
    )
    db.add(event)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        return {
            "status": "duplicate",
            "sender_id": sender.id,
            "approved": bool(sender.approved),
            "reply_text": None,
        }

    if limited:
        if duplicate_in_progress:
            reply_text = "این پست همین الان در حال آماده‌شدنه؛ لازم نیست دوباره بفرستیش. به‌محض آماده‌شدن توی تلگرام میاد ✨"
        elif too_fast:
            reply_text = "چند لینک خیلی سریع پشت‌سرهم فرستادی؛ کمی صبر کن و دوباره بفرست 🙏"
        elif limit_reason == "hourly":
            reply_text = "سهمیه یک ساعت اخیرت پر شده. کمی بعد دوباره می‌تونی پست بفرستی ⏳"
        elif limit_reason == "daily":
            reply_text = "سهمیه امروزت پر شده. از شروع روز بعد دوباره می‌تونی پست بفرستی 🌱"
        else:
            reply_text = "سهمیه این ماهت پر شده. از شروع ماه بعد دوباره می‌تونی پست بفرستی 🌱"
        return {
            "status": "limited",
            "reason": "duplicate_in_progress" if duplicate_in_progress else "too_fast" if too_fast else limit_reason,
            "sender_id": sender.id,
            "approved": bool(sender.approved),
            "reply_text": reply_text,
        }

    if sender.telegram_user_id is None:
        return {
            "status": "pairing_required",
            "sender_id": sender.id,
            "approved": False,
            "pairing_code": sender.pairing_code,
            "pairing_command": f"/instagram {sender.pairing_code}",
            "reply_text": _pairing_reply_text(sender.pairing_code) if is_new_sender else (
                f"برای اتصال حسابت به تلگرام، دستور زیر را در ربات کمد بفرست:\n/instagram {sender.pairing_code}"
            ),
        }

    if not sender.approved:
        return {
            "status": "pending_approval",
            "sender_id": sender.id,
            "approved": False,
            "reply_text": "پستت ثبت شد؛ حساب تو هنوز منتظر تأیید مدیر است. پس از تأیید خودکار به تلگرام ارسال می‌شود ⏳",
        }

    background_tasks.add_task(dispatch_pending_events, sender.id)
    return {
        "status": "queued",
        "sender_id": sender.id,
        "approved": True,
        "cached": previous is not None,
        "reply_text": "پستت رسید و الان داره توی تلگرام برات فرستاده می‌شه ✨",
    }
