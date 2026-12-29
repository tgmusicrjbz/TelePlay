"""Optional searches off the playback path. No writes, no account switching."""
import asyncio
from subprocess import SubprocessError
from typing import Literal
from urllib.error import HTTPError

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import audio_identity
from ..auth import get_current_user
from ..config import get_settings
from ..database import get_db
from ..lyrics_discovery import discover, library_matches, variants
from ..media_metadata import MetadataReadError
from ..models import File, User
from ..track_identity import Track, clean, identify, track_title
from .streaming import _audio_metadata, release_read, storage_message

settings = get_settings()
router = APIRouter(prefix="/stream", tags=["Lyrics"])
limiter = Limiter(key_func=get_remote_address)
_slots = asyncio.Semaphore(3)


class LyricsQuery(BaseModel):
    mode: Literal["search", "recognize", "kashoob"] = "search"
    title: str = Field(default="", max_length=180)
    artist: str = Field(default="", max_length=180)
    user_key: SecretStr = Field(default=SecretStr(""), max_length=128)
    app_key: SecretStr = Field(default=SecretStr(""), max_length=128)


@router.post("/{file_id:int}/lyrics-search")
@limiter.limit("8/minute")
async def search(file_id: int, payload: LyricsQuery, request: Request, response: Response,
                 db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    response.headers["Cache-Control"] = "private, no-store"
    signed_in = getattr(request.state, "signed_in_user", current_user)
    if not signed_in or signed_in.id != current_user.id:
        raise HTTPException(403, "جست‌وجو فقط برای صاحب فایل فعال است.")
    kashoob = payload.mode == "kashoob"
    allowed = settings.can_attach_kashoob_lyrics(signed_in.telegram_id)
    if kashoob and not allowed:
        raise HTTPException(403, "دسترسی کاشوب برای این حساب فعال نیست.")
    # Use plain values beyond the session, including when a session expires ORM objects.
    file = (await db.execute(select(
        File.id, File.user_id, File.file_unique_id, File.storage_channel_id, File.channel_message_id,
        File.file_name, File.file_size, File.duration, File.artist, File.description, File.is_hidden,
    ).where(
        File.id == file_id, File.user_id == current_user.id, File.file_type == "audio",
        File.is_hidden.is_(False), File.pending_review.is_(False),
    ))).first()
    if not file:
        raise HTTPException(404, "فایل در دسترس نیست.")
    await release_read(db)
    if _slots.locked():
        raise HTTPException(429, "جست‌وجو مشغول است. کمی بعد تلاش کن.")
    async with _slots:
        try:
            return await _search(file, payload, kashoob, allow_kashoob=allowed)
        except BlockingIOError:
            raise HTTPException(429, "تشخیص صدا در حال استفاده است. کمی بعد تلاش کن.") from None
        except HTTPError as error:
            if error.code in (400, 401, 403):
                raise HTTPException(422, "کلیدهای AcoustID را بررسی کن.") from None
            raise HTTPException(503, "سرویس تشخیص صدا در دسترس نیست.") from None
        except (OSError, SubprocessError, MetadataReadError, ValueError):
            raise HTTPException(503, "بررسی آهنگ کامل نشد. کمی بعد دوباره تلاش کن.") from None


async def _search(file, payload, kashoob, *, allow_kashoob=False):
    manual = bool(payload.title.strip())
    recognizing = payload.mode == "recognize"
    duration = file.duration or 0
    audio = tags = None
    if recognizing:
        client = settings.acoustid_client_key.get_secret_value().strip() or payload.app_key.get_secret_value().strip()
        if not client or not payload.user_key.get_secret_value().strip():
            raise HTTPException(422, "برای تشخیص صدا کلیدهای AcoustID لازم است.")
    if recognizing or not manual:
        message = await asyncio.wait_for(storage_message(file), timeout=10)
        audio = getattr(message, "audio", None)
        duration = duration or getattr(audio, "duration", None) or 0
        if message and not recognizing:
            try:
                tags = await asyncio.wait_for(_audio_metadata(file, message), timeout=10)
            except (MetadataReadError, TimeoutError):
                pass  # The filename and Telegram fields are still useful for previews.
    if recognizing:
        if not message:
            raise HTTPException(404, "نسخهٔ اصلی پیدا نشد.")
        try:
            options = await audio_identity.recognize(file, message, duration, client,
                                                    payload.user_key.get_secret_value().strip())
        except RuntimeError:
            raise HTTPException(503, "ابزار تشخیص صدا روی سرور آماده نیست.") from None
    elif manual:
        options = [Track(clean(payload.artist), clean(payload.title))] if clean(payload.title) else []
    else:
        track = identify(file, audio, tags)
        if clean(payload.artist):
            artist = clean(payload.artist)
            title = getattr(tags, "title", None) or getattr(audio, "title", None) or file.file_name
            options = [Track(artist, track_title(title, artist), track.album)]
        else:
            options = variants(track, file, audio, tags)
    matches = [] if kashoob else await library_matches(file, options, duration)
    if not matches or matches[0]["score"] < 90:
        external, partial = await asyncio.to_thread(discover, options, duration, kashoob, allow_kashoob=allow_kashoob)
        for item in external:
            if all(item["lyrics"] != prior["lyrics"] for prior in matches):
                matches.append(item)
    else:
        partial = False
    return {"matches": sorted(matches, key=lambda item: -item["score"])[:3],
            "tracks": options[:3] if recognizing else options[:1], "partial": partial}
