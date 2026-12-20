"""Approved Instagram DM bridge into Komod's existing link importer."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import re
import secrets
import weakref
from datetime import datetime, timedelta
from urllib.parse import urlencode, urlparse, urlunparse
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from sqlalchemy import select

from . import telegram
from .config import get_settings
from .database import async_session
from .downloader import ImportJob, link_importer
from .encrypted_data import decrypt_value, encrypt_value
from .models import AppSetting, InstagramInboxEvent, InstagramInboxSender, ProcessingJob, TelegramDestination, User


logger = logging.getLogger(__name__)
settings = get_settings()
PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
INSTAGRAM_URL_RE = re.compile(r"https?://(?:www\.)?instagram\.com/(?:p|reel|tv)/[^\s?#/]+", re.IGNORECASE)
INSTAGRAM_HEALTH_KEY = "instagram_connection_health"
INSTAGRAM_TOKEN_KEY = "instagram_access_token_state"
INSTAGRAM_TOKEN_ENCRYPTION_CONTEXT = "instagram-access-token:v1"
INSTAGRAM_TOKEN_REFRESH_THRESHOLD_DAYS = 15
INSTAGRAM_TOKEN_CHECK_INTERVAL_SECONDS = 24 * 60 * 60
_ACCESS_TOKEN_QUERY_RE = re.compile(r"(access_token=)[^&\s\"']+", re.IGNORECASE)
_META_TOKEN_RE = re.compile(r"\b(?:IGAA|IGA|EAA)[A-Za-z0-9_-]{12,}\b")
_token_refresh_locks: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = weakref.WeakKeyDictionary()


class _InstagramTokenRefreshError(RuntimeError):
    """Sanitized refresh error that never exposes token material."""


class _InstagramTokenNetworkError(_InstagramTokenRefreshError):
    """Transient network failure while contacting Meta."""


class _InstagramTokenExpiredError(_InstagramTokenRefreshError):
    """Meta rejected the token as expired or invalid."""


def _get_token_refresh_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _token_refresh_locks.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _token_refresh_locks[loop] = lock
    return lock


def _token_fingerprint(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _sanitize_token_error(message: str, *secrets_to_redact: str) -> str:
    cleaned = str(message or "").strip()
    for secret in secrets_to_redact:
        if secret:
            cleaned = cleaned.replace(secret, "[REDACTED]")
    cleaned = _ACCESS_TOKEN_QUERY_RE.sub(r"\1[REDACTED]", cleaned)
    cleaned = _META_TOKEN_RE.sub("[REDACTED]", cleaned)
    return cleaned[:500] or "خطای نامشخص هنگام تمدید توکن اینستاگرام."


def _parse_iso_datetime(value: object) -> datetime | None:
    if not value or not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


async def _load_token_record(db) -> dict | None:
    row = await db.get(AppSetting, INSTAGRAM_TOKEN_KEY)
    if row is None or not row.value:
        return None
    decrypted = decrypt_value(row.value, context=INSTAGRAM_TOKEN_ENCRYPTION_CONTEXT)
    if not decrypted:
        logger.warning("Stored Instagram access token state could not be decrypted; falling back to env token")
        return None
    try:
        data = json.loads(decrypted)
    except (ValueError, TypeError):
        logger.warning("Stored Instagram access token state is malformed; falling back to env token")
        return None
    if not isinstance(data, dict):
        return None
    env_token = settings.instagram_access_token.strip()
    bootstrap_hash = data.get("bootstrap_env_hash")
    if env_token and bootstrap_hash and _token_fingerprint(env_token) != bootstrap_hash:
        # Operator replaced INSTAGRAM_ACCESS_TOKEN with a fresh bootstrap token.
        return None
    return data


async def _save_token_record(db, record: dict) -> None:
    encrypted = encrypt_value(json.dumps(record, ensure_ascii=False), context=INSTAGRAM_TOKEN_ENCRYPTION_CONTEXT)
    row = await db.get(AppSetting, INSTAGRAM_TOKEN_KEY)
    if row is None:
        db.add(AppSetting(key=INSTAGRAM_TOKEN_KEY, value=encrypted))
    else:
        row.value = encrypted
        row.updated_at = datetime.utcnow()


def _public_token_status(record: dict | None, *, env_token: str, now: datetime | None = None) -> dict:
    current_now = now or datetime.utcnow()
    db_token = str((record or {}).get("access_token") or "").strip()
    source = "database" if db_token else "env" if env_token else "none"
    expires_at = _parse_iso_datetime((record or {}).get("expires_at"))
    days_remaining = None
    needs_refresh = False
    if source != "none":
        if expires_at is None:
            needs_refresh = True
        else:
            remaining = expires_at - current_now
            days_remaining = max(0, int(remaining.total_seconds() // 86400))
            needs_refresh = remaining < timedelta(days=INSTAGRAM_TOKEN_REFRESH_THRESHOLD_DAYS)
    return {
        "has_token": source != "none",
        "source": source,
        "expires_at": expires_at.isoformat() if expires_at is not None else None,
        "days_remaining": days_remaining,
        "last_refreshed_at": (record or {}).get("last_refreshed_at"),
        "last_error": (record or {}).get("last_error"),
        "last_error_at": (record or {}).get("last_error_at"),
        "needs_refresh": needs_refresh,
    }


async def get_active_instagram_access_token(db=None) -> str:
    """Read the active encrypted Instagram token from DB, falling back to env."""
    if db is not None:
        record = await _load_token_record(db)
    else:
        async with async_session() as session:
            record = await _load_token_record(session)
    db_token = str((record or {}).get("access_token") or "").strip()
    return db_token or settings.instagram_access_token.strip()


async def get_instagram_token_status(db=None) -> dict:
    """Return sanitized Instagram token status for admin UI without ever exposing the token."""
    if db is not None:
        record = await _load_token_record(db)
    else:
        async with async_session() as session:
            record = await _load_token_record(session)
    return _public_token_status(record, env_token=settings.instagram_access_token.strip())


def _refresh_instagram_token_sync(current_token: str) -> tuple[str, int]:
    query = urlencode({
        "grant_type": "ig_refresh_token",
        "access_token": current_token,
    })
    endpoint = f"https://graph.instagram.com/refresh_access_token?{query}"
    request = Request(endpoint, method="GET", headers={"Accept": "application/json"})
    try:
        with urlopen(request, timeout=20) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        code = None
        subcode = None
        detail_message = f"HTTP {error.code}"
        try:
            err_payload = json.loads(error.read().decode("utf-8"))
            err = err_payload.get("error") or {}
            code = err.get("code")
            subcode = err.get("error_subcode")
            detail_message = err.get("message") or detail_message
        except (ValueError, UnicodeDecodeError):
            pass
        safe_detail = _sanitize_token_error(detail_message, current_token)
        expired = code == 190 or subcode in {463, 467} or "expired" in safe_detail.lower() or "invalid oauth" in safe_detail.lower()
        if expired:
            raise _InstagramTokenExpiredError(
                f"توکن اینستاگرام منقضی یا نامعتبر شده است؛ لطفاً توکن تازه ثبت کن. (Meta {code or error.code}: {safe_detail})"
            ) from None
        raise _InstagramTokenRefreshError(
            f"تمدید توکن از سمت متا انجام نشد (Meta {code or error.code}: {safe_detail})"
        ) from None
    except (URLError, TimeoutError, OSError) as error:
        reason = getattr(error, "reason", error)
        safe_reason = _sanitize_token_error(str(reason), current_token)
        raise _InstagramTokenNetworkError(
            f"خطای شبکه در ارتباط با متا هنگام تمدید توکن ({safe_reason})"
        ) from None
    except (ValueError, UnicodeDecodeError) as error:
        raise _InstagramTokenRefreshError(
            f"پاسخ متا هنگام تمدید توکن معتبر نبود ({type(error).__name__})"
        ) from None

    new_token = str(payload.get("access_token") or "").strip()
    try:
        expires_in = int(payload.get("expires_in") or 0)
    except (TypeError, ValueError):
        expires_in = 0
    if not new_token or expires_in <= 0:
        raise _InstagramTokenRefreshError("پاسخ متا شامل توکن جدید یا مدت اعتبار معتبر نبود.")
    return new_token, expires_in


async def ensure_instagram_token_fresh(*, force: bool = False, now: datetime | None = None) -> dict:
    """Refresh the Instagram long-lived token atomically when due, under an async lock."""
    async with _get_token_refresh_lock():
        current_now = now or datetime.utcnow()
        env_token = settings.instagram_access_token.strip()
        async with async_session() as db:
            record = await _load_token_record(db)
            current_token = str((record or {}).get("access_token") or "").strip() or env_token
            if not current_token:
                return {
                    "refreshed": False,
                    "skipped": "not_configured",
                    "token_status": _public_token_status(record, env_token=env_token, now=current_now),
                }
            expires_at = _parse_iso_datetime((record or {}).get("expires_at"))
            due = force or expires_at is None or (expires_at - current_now) < timedelta(days=INSTAGRAM_TOKEN_REFRESH_THRESHOLD_DAYS)
            if not due:
                return {
                    "refreshed": False,
                    "skipped": "not_due",
                    "token_status": _public_token_status(record, env_token=env_token, now=current_now),
                }

            try:
                new_token, expires_in = await asyncio.to_thread(_refresh_instagram_token_sync, current_token)
            except Exception as error:
                safe_error = _sanitize_token_error(str(error), current_token, env_token)
                logger.warning("Instagram access token refresh failed: %s", safe_error)
                preserved = {
                    "access_token": current_token,
                    "expires_at": expires_at.isoformat() if expires_at is not None else None,
                    "last_refreshed_at": (record or {}).get("last_refreshed_at"),
                    "last_error": safe_error,
                    "last_error_at": current_now.isoformat(),
                    "bootstrap_env_hash": (record or {}).get("bootstrap_env_hash") or (_token_fingerprint(env_token) if env_token else None),
                }
                await _save_token_record(db, preserved)
                await db.commit()
                return {
                    "refreshed": False,
                    "error": safe_error,
                    "token_status": _public_token_status(preserved, env_token=env_token, now=current_now),
                }

            new_expires_at = current_now + timedelta(seconds=expires_in)
            updated = {
                "access_token": new_token,
                "expires_at": new_expires_at.isoformat(),
                "last_refreshed_at": current_now.isoformat(),
                "last_error": None,
                "last_error_at": None,
                "bootstrap_env_hash": (record or {}).get("bootstrap_env_hash") or (_token_fingerprint(env_token) if env_token else None),
            }
            await _save_token_record(db, updated)
            await db.commit()
            logger.info("Instagram access token refreshed successfully; expires_at=%s", updated["expires_at"])
            return {
                "refreshed": True,
                "token_status": _public_token_status(updated, env_token=env_token, now=current_now),
            }


async def run_instagram_token_refresh_scheduler() -> None:
    """Daily background loop to keep the Instagram token refreshed before expiry."""
    while True:
        await asyncio.sleep(INSTAGRAM_TOKEN_CHECK_INTERVAL_SECONDS)
        try:
            result = await ensure_instagram_token_fresh()
            if result.get("refreshed") or result.get("error"):
                await refresh_instagram_connection_health()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("Scheduled Instagram token refresh cycle failed", exc_info=True)


def normalize_instagram_post_url(value: object) -> str | None:
    """Accept only canonical Instagram post/reel URLs."""
    raw = str(value or "").strip()
    match = INSTAGRAM_URL_RE.search(raw)
    if not match:
        return None
    parsed = urlparse(match.group(0))
    host = (parsed.hostname or "").lower()
    if host != "instagram.com" and not host.endswith(".instagram.com"):
        return None
    path = parsed.path.rstrip("/") + "/"
    return urlunparse(("https", "www.instagram.com", path, "", "", ""))


def _message_candidates(value: object):
    """Yield scalar values from Meta's occasionally nested attachment payloads."""
    if isinstance(value, dict):
        for child in value.values():
            yield from _message_candidates(child)
    elif isinstance(value, (list, tuple)):
        for child in value:
            yield from _message_candidates(child)
    elif isinstance(value, (str, int)):
        yield value


def extract_shared_posts(payload: dict) -> list[dict[str, str]]:
    """Extract sender, message id and post URL from Meta messaging webhooks."""
    found: list[dict[str, str]] = []
    for entry in payload.get("entry") or []:
        for item in entry.get("messaging") or []:
            sender_id = str((item.get("sender") or {}).get("id") or "").strip()
            message = item.get("message") or {}
            if not sender_id or message.get("is_echo"):
                continue
            # Meta has used both flat payload.url and nested share/reel payloads.
            # Walking the message keeps the receiver compatible with both while
            # normalize_instagram_post_url still limits accepted values to posts.
            candidates = list(_message_candidates(message))
            urls = list(dict.fromkeys(filter(None, (normalize_instagram_post_url(value) for value in candidates))))
            for index, url in enumerate(urls):
                message_id = str(message.get("mid") or "").strip()
                if not message_id:
                    fingerprint = json.dumps(item, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
                    message_id = hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()
                found.append({
                    "sender_id": sender_id,
                    "event_id": f"{message_id}:{index}",
                    "message_id": message_id,
                    "url": url,
                })
    return found


def extract_text_messages(payload: dict) -> list[dict[str, str]]:
    """Extract ordinary DM text so senders can manage their delivery destination."""
    found: list[dict[str, str]] = []
    for entry in payload.get("entry") or []:
        for item in entry.get("messaging") or []:
            sender_id = str((item.get("sender") or {}).get("id") or "").strip()
            message = item.get("message") or {}
            text = str(message.get("text") or "").strip()
            if not sender_id or not text or message.get("is_echo") or normalize_instagram_post_url(text):
                continue
            message_id = str(message.get("mid") or "").strip()
            if not message_id:
                fingerprint = json.dumps(item, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
                message_id = hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()
            found.append({"sender_id": sender_id, "event_id": message_id, "text": text})
    return found


async def instagram_destination_reply(db, sender: InstagramInboxSender, text: str) -> str | None:
    """Handle the small, safe destination menu exposed inside Instagram DM."""
    normalized = text.strip().translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹", "0123456789"))
    if not (normalized == "مقصد" or normalized.startswith("مقصد ")):
        return None
    if sender.telegram_user_id is None:
        return "اول حسابت رو به تلگرام وصل کن؛ بعد می‌تونی مقصد ارسال رو همین‌جا انتخاب کنی 🌱"
    destinations = (await db.execute(
        select(TelegramDestination).where(
            TelegramDestination.user_id == sender.telegram_user_id,
            TelegramDestination.enabled.is_(True),
        ).order_by(TelegramDestination.is_default.desc(), TelegramDestination.created_at)
    )).scalars().all()
    if normalized == "مقصد":
        selected = sender.selected_destination_id
        rows = ["مقصد ارسال رو انتخاب کن 👇", "0️⃣ گفت‌وگوی خصوصی تلگرام"]
        rows.extend(f"{index}️⃣ {item.name}" for index, item in enumerate(destinations, start=1))
        rows.append("\nمثلاً بنویس «مقصد 2». برای ارسال به خودت بنویس «مقصد 0»." )
        if selected:
            current = next((item.name for item in destinations if item.id == selected), "گفت‌وگوی خصوصی تلگرام")
            rows.append(f"\nمقصد فعلی: {current} ✅")
        return "\n".join(rows)
    choice = normalized.removeprefix("مقصد").strip()
    if not choice.isdigit():
        return "شماره مقصد رو مثل «مقصد 1» بفرست. برای دیدن فهرست فقط بنویس «مقصد»."
    position = int(choice)
    if position == 0:
        sender.selected_destination_id = None
        await db.commit()
        return "از این به بعد پست‌ها به گفت‌وگوی خصوصی تلگرامت فرستاده می‌شن ✅"
    if position < 1 or position > len(destinations):
        return "این شماره توی فهرست مقصدها نیست. دوباره فقط بنویس «مقصد» تا فهرست تازه رو ببینی."
    selected = destinations[position - 1]
    sender.selected_destination_id = selected.id
    await db.commit()
    return f"انجام شد ✅ از این به بعد پست‌ها به «{selected.name}» فرستاده می‌شن."


def new_pairing_code() -> str:
    return "".join(secrets.choice(PAIRING_ALPHABET) for _ in range(8))


def verify_meta_signature(raw_body: bytes, supplied_signature: str, app_secret: str) -> bool:
    if not raw_body or not app_secret or not supplied_signature.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(app_secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(supplied_signature, expected)


def _instagram_graph_health_sync(access_token: str | None = None) -> dict:
    checked_at = datetime.utcnow().isoformat()
    token = settings.instagram_access_token.strip() if access_token is None else access_token.strip()
    result = {
        "checked_at": checked_at,
        "token_ok": False,
        "account_matches": False,
        "messages_subscribed": False,
        "username": None,
        "error": None,
    }
    if not token or not settings.instagram_account_id:
        result["error"] = "توکن یا شناسه حساب اینستاگرام تنظیم نشده است."
        return result
    base = f"https://graph.instagram.com/{settings.instagram_graph_version.strip('/')}"

    def graph_get(path: str) -> dict:
        request = Request(f"{base}/{path}", headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
        })
        try:
            with urlopen(request, timeout=20) as response:
                return json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            try:
                payload = json.loads(error.read().decode("utf-8"))
                detail = payload.get("error") or {}
                code = detail.get("code")
                message = detail.get("message") or f"HTTP {error.code}"
                raise RuntimeError(f"Meta {code}: {message}") from error
            except (ValueError, UnicodeDecodeError):
                raise RuntimeError(f"Meta HTTP {error.code}") from error

    try:
        profile = graph_get("me?fields=id,username")
        result["token_ok"] = bool(profile.get("id"))
        result["account_matches"] = str(profile.get("id")) == str(settings.instagram_account_id)
        result["username"] = profile.get("username")
        subscriptions = graph_get(f"{settings.instagram_account_id}/subscribed_apps")
        fields = {
            str(field)
            for item in subscriptions.get("data") or []
            for field in item.get("subscribed_fields") or []
        }
        result["messages_subscribed"] = "messages" in fields
        if not result["account_matches"]:
            result["error"] = "شناسه حساب با حساب متعلق به توکن یکسان نیست."
        elif not result["messages_subscribed"]:
            result["error"] = "فیلد messages برای این حساب Subscribe نشده است."
    except Exception as error:
        result["error"] = _sanitize_token_error(str(error), token)
    return result


async def refresh_instagram_connection_health() -> dict:
    """Check Meta from the deployed host and persist only sanitized diagnostics."""
    token = await get_active_instagram_access_token()
    health = await asyncio.to_thread(_instagram_graph_health_sync, token)
    async with async_session() as db:
        row = await db.get(AppSetting, INSTAGRAM_HEALTH_KEY)
        value = json.dumps(health, ensure_ascii=False)
        if row is None:
            db.add(AppSetting(key=INSTAGRAM_HEALTH_KEY, value=value))
        else:
            row.value = value
        await db.commit()
    return health


async def dispatch_pending_events(sender_id: int) -> int:
    """Queue pending shares once both the Telegram link and admin approval exist."""
    queued = 0
    async with async_session() as db:
        sender = await db.get(InstagramInboxSender, sender_id)
        if sender is None or sender.blocked or not sender.approved or sender.telegram_user_id is None:
            return 0
        user = await db.get(User, sender.telegram_user_id)
        if user is None or not user.is_active or user.telegram_id <= 0 or not link_importer.available:
            return 0
        events = (await db.execute(
            select(InstagramInboxEvent)
            .where(InstagramInboxEvent.sender_id == sender.id, InstagramInboxEvent.status == "pending")
            .order_by(InstagramInboxEvent.received_at)
        )).scalars().all()
        destination = None
        if sender.selected_destination_id is not None:
            destination = (await db.execute(select(TelegramDestination).where(
                TelegramDestination.id == sender.selected_destination_id,
                TelegramDestination.user_id == user.id,
                TelegramDestination.enabled.is_(True),
            ))).scalar_one_or_none()
            if destination is None:
                sender.selected_destination_id = None
                await db.commit()
        for event in events:
            try:
                cached = json.loads(event.cached_files_json or "[]")
                if cached:
                    for item in cached:
                        await telegram.copy_message_balanced(
                            chat_id=destination.chat_id if destination is not None else user.telegram_id,
                            from_chat_id=int(item["storage_channel_id"]),
                            message_id=int(item["channel_message_id"]),
                            caption=str(item.get("description") or ""),
                        )
                    event.status = "reused"
                    event.queued_at = datetime.utcnow()
                    event.error = None
                    sender.forwarded_count += 1
                    queued += 1
                    await db.commit()
                    continue
                job = ImportJob(
                    url=event.shared_url,
                    user_id=user.id,
                    telegram_id=user.telegram_id,
                    folder_id=None,
                    quality="auto",
                    notify=False,
                    visible_to_user=True,
                    default_folder=sender.save_to_library,
                    save_to_library=sender.save_to_library,
                    send_to_telegram=True,
                    destination_ids=[destination.id] if destination is not None else [],
                    instagram_sender_id=sender.id,
                    instagram_event_id=event.id,
                )
                await link_importer.enqueue(job)
                event.status = "queued"
                event.import_job_id = job.id
                event.queued_at = datetime.utcnow()
                event.error = None
                sender.forwarded_count += 1
                queued += 1
                await db.commit()
            except Exception as error:
                event.status = "failed"
                event.error = str(error)[:1000]
                await db.commit()
                logger.exception("Could not queue Instagram inbox event %s", event.id)
    return queued


async def recover_stale_instagram_events() -> int:
    """Requeue Instagram events whose in-memory worker disappeared on a deploy."""
    now = datetime.utcnow()
    cutoff = now - timedelta(minutes=5)
    recovery_window = now - timedelta(hours=12)
    async with async_session() as db:
        stale = (await db.execute(
            select(InstagramInboxEvent).where(
                InstagramInboxEvent.status == "queued",
                InstagramInboxEvent.queued_at.is_not(None),
                InstagramInboxEvent.queued_at < cutoff,
            )
        )).scalars().all()
        active_job_ids = set()
        job_ids = [event.import_job_id for event in stale if event.import_job_id]
        if job_ids:
            active_job_ids = set((await db.execute(
                select(ProcessingJob.id).where(
                    ProcessingJob.id.in_(job_ids),
                    ProcessingJob.state.not_in(("done", "error", "cancelled")),
                )
            )).scalars())
        orphaned = [event for event in stale if event.import_job_id not in active_job_ids]
        recoverable = [event for event in orphaned if event.received_at >= recovery_window]
        expired = [event for event in orphaned if event.received_at < recovery_window]
        sender_ids = {event.sender_id for event in recoverable}
        for event in recoverable:
            event.status = "pending"
            event.import_job_id = None
            event.error = None
        for event in expired:
            event.status = "failed"
            event.error = "پردازش این درخواست با راه‌اندازی دوباره سرویس ناتمام ماند؛ از بخش مدیریت دوباره تلاش کن."
        if orphaned:
            await db.commit()
    recovered = 0
    for sender_id in sender_ids:
        recovered += await dispatch_pending_events(sender_id)
    if recovered:
        logger.info("Recovered %s stale Instagram inbox event(s)", recovered)
    return recovered


async def record_instagram_delivery(event_id: int, files: list) -> None:
    """Keep Telegram storage references so repeated shares need no download."""
    async with async_session() as db:
        event = await db.get(InstagramInboxEvent, event_id)
        if event is None:
            return
        event.cached_files_json = json.dumps([{
            "storage_channel_id": int(file.storage_channel_id),
            "channel_message_id": int(file.channel_message_id),
            "description": file.description or "",
        } for file in files], ensure_ascii=False)
        event.status = "delivered"
        event.error = None
        await db.commit()


async def mark_instagram_delivery_failed(event_id: int, error: str) -> None:
    """Persist the final importer failure after all automatic retries are exhausted."""
    async with async_session() as db:
        event = await db.get(InstagramInboxEvent, event_id)
        if event is None:
            return
        event.status = "failed"
        event.error = str(error)[:1000]
        await db.commit()


async def pair_sender_with_telegram(pairing_code: str, telegram_id: int) -> tuple[str, InstagramInboxSender | None]:
    """Claim a pairing code without bypassing the separate admin approval."""
    code = re.sub(r"[^A-Z0-9]", "", pairing_code.upper())
    async with async_session() as db:
        sender = (await db.execute(select(InstagramInboxSender).where(
            InstagramInboxSender.pairing_code == code
        ))).scalar_one_or_none()
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        if sender is None:
            return "invalid", None
        if sender.blocked:
            return "blocked", sender
        if user is None or not user.is_active:
            return "user_unavailable", sender
        if sender.telegram_user_id is not None and sender.telegram_user_id != user.id:
            return "already_linked", sender
        sender.telegram_user_id = user.id
        await db.commit()
        sender_id = sender.id
        approved = sender.approved
    if approved:
        await dispatch_pending_events(sender_id)
        return "active", sender
    return "pending_approval", sender


def _send_instagram_text_sync(instagram_user_id: str, text: str, access_token: str | None = None) -> bool:
    token = settings.instagram_access_token.strip() if access_token is None else access_token.strip()
    if not token or not settings.instagram_account_id:
        return False
    endpoint = (
        f"https://graph.instagram.com/{settings.instagram_graph_version.strip('/')}/"
        f"{settings.instagram_account_id}/messages"
    )
    body = json.dumps({
        "recipient": {"id": instagram_user_id},
        "message": {"text": text},
    }).encode("utf-8")
    request = Request(endpoint, data=body, method="POST", headers={
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    })
    with urlopen(request, timeout=15) as response:
        response.read()
    return True


def _send_instagram_reaction_sync(instagram_user_id: str, message_id: str, access_token: str | None = None) -> bool:
    token = settings.instagram_access_token.strip() if access_token is None else access_token.strip()
    if not token or not settings.instagram_account_id or not message_id:
        return False
    endpoint = (
        f"https://graph.instagram.com/{settings.instagram_graph_version.strip('/')}/"
        f"{settings.instagram_account_id}/messages"
    )
    body = json.dumps({
        "recipient": {"id": instagram_user_id},
        "sender_action": "react",
        "payload": {"message_id": message_id, "reaction": "love"},
    }).encode("utf-8")
    request = Request(endpoint, data=body, method="POST", headers={
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    })
    with urlopen(request, timeout=15) as response:
        response.read()
    return True


def _send_pairing_message_sync(instagram_user_id: str, pairing_code: str, access_token: str | None = None) -> bool:
    return _send_instagram_text_sync(instagram_user_id, (
        "سلام 👋 پستت رسید!\n\n"
        "برای اینکه ویدیوها مستقیم توی تلگرامت بیان، ربات کمد رو باز کن و این پیام آماده رو براش بفرست:\n\n"
        f"/instagram {pairing_code}\n\n"
        "بعد از تأیید مدیر، همین پست و پست‌های بعدی برات فرستاده می‌شن ✨\n\n"
        "بعداً هم با نوشتن «مقصد» همین‌جا می‌تونی محل ارسال در تلگرام رو عوض کنی."
    ), access_token=access_token)


async def send_instagram_notice(instagram_user_id: str, text: str) -> bool:
    token = await get_active_instagram_access_token()
    try:
        return await asyncio.to_thread(_send_instagram_text_sync, instagram_user_id, text, token)
    except Exception as error:
        logger.warning("Could not send Instagram notice to %s: %s", instagram_user_id, _sanitize_token_error(str(error), token))
        return False


async def send_instagram_reaction(instagram_user_id: str, message_id: str) -> bool:
    """Acknowledge a shared reel without adding another message to the chat."""
    token = await get_active_instagram_access_token()
    try:
        return await asyncio.to_thread(_send_instagram_reaction_sync, instagram_user_id, message_id, token)
    except Exception as error:
        logger.warning("Could not react to Instagram message %s: %s", message_id, _sanitize_token_error(str(error), token))
        return False


async def send_instagram_sender_notice(sender_id: int, text: str) -> bool:
    async with async_session() as db:
        sender = await db.get(InstagramInboxSender, sender_id)
        instagram_user_id = sender.instagram_user_id if sender else ""
    return await send_instagram_notice(instagram_user_id, text) if instagram_user_id else False


async def send_pairing_message(sender_id: int) -> bool:
    """Send pairing instructions once; failure remains retryable from admin UI."""
    async with async_session() as db:
        sender = await db.get(InstagramInboxSender, sender_id)
        if sender is None or sender.pairing_message_sent:
            return False
        token = await get_active_instagram_access_token(db)
        try:
            sent = await asyncio.to_thread(_send_pairing_message_sync, sender.instagram_user_id, sender.pairing_code, token)
        except Exception as error:
            logger.warning("Could not send Instagram pairing message to %s: %s", sender.instagram_user_id, _sanitize_token_error(str(error), token))
            return False
        if not sent:
            return False
        sender.pairing_message_sent = True
        await db.commit()
        return True
