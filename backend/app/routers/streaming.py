"""
Streaming API endpoints for media playback.
"""
import re
import asyncio
import logging
import mimetypes
import shutil
import tempfile
from weakref import WeakValueDictionary
from collections import OrderedDict
from hashlib import sha256
from time import monotonic
from datetime import datetime, timedelta
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException, Request, Response, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import and_, select
from sqlalchemy.orm import defer, undefer
from passlib.context import CryptContext
from slowapi import Limiter
from slowapi.util import get_remote_address

from ..database import async_session, get_db
from ..models import File, FileActivity, GroupCabinet, GroupCabinetItem, GroupCabinetMember, Playlist, PlaylistItem, SecurityEvent, User
from ..auth import create_public_share_token, get_current_user, require_vault_access, verify_public_share_token
from ..schemas import PublicShareUnlock
from ..audit import add_security_event, request_ip
from .. import telegram
from ..telegram import get_message_from_channel
from ..streaming import playable_message_media, stream_file as stream_file_generator
from ..services import select_best_thumbnail, telegram_text_with_links
from ..storage_sync import purge_deleted_storage_messages
from ..media_metadata import AudioMetadata, MetadataReadError, read_stream_metadata
from ..config import get_settings

# Logger for internal debugging (not exposed to users)
logger = logging.getLogger(__name__)

# Rate limiter for public endpoints
limiter = Limiter(key_func=get_remote_address)

router = APIRouter(prefix="/stream", tags=["Streaming"])
settings = get_settings()
_audio_variant_locks = WeakValueDictionary()
_conversion_slots = asyncio.Semaphore(2)
_lookup_locks = WeakValueDictionary()
_message_cache = OrderedDict()


async def storage_message(file):
    # Only used after per-request authorization of an immutable media record.
    key = (id(telegram.tg_client), file.storage_channel_id, file.channel_message_id, file.file_unique_id)
    lock = _lookup_locks.setdefault(key, asyncio.Lock())
    async with lock:
        cached = _message_cache.get(key)
        if cached and cached[0] > monotonic():
            return cached[1]
        message = await get_message_from_channel(file.channel_message_id, file.storage_channel_id)
        if message:
            _message_cache[key] = (monotonic() + 15, message)
            _message_cache.move_to_end(key)
            while len(_message_cache) > 256:
                _message_cache.popitem(last=False)
        return message


async def release_read(db):
    # Request sessions use expire_on_commit=False. End read-only transactions
    # before waiting for Telegram or streaming to a slow receiver.
    if db is not None and db.in_transaction():
        await db.commit()



_compatible_video_tasks: dict[int, asyncio.Task] = {}
_compatible_video_status: dict[int, dict] = {}
share_password_context = CryptContext(schemes=["pbkdf2_sha256"], pbkdf2_sha256__default_rounds=310_000, deprecated="auto")


async def accessible_media_file(db: AsyncSession, file_id: int, user: User, *, with_lyrics: bool = False) -> File | None:
    """Resolve owned media or media shared through an enabled group cabinet."""
    query = select(File).where(File.id == file_id).options(defer(File.search_text))
    if with_lyrics:
        query = query.options(undefer(File.custom_lyrics), undefer(File.lyrics_source_url))
    file = (await db.execute(query)).scalar_one_or_none()
    if file is None:
        return None
    if file.user_id == user.id:
        return file
    if file.is_hidden:
        return None
    cabinet_access = (await db.execute(
        select(GroupCabinetMember.id)
        .join(GroupCabinet, GroupCabinet.id == GroupCabinetMember.cabinet_id)
        .join(GroupCabinetItem, GroupCabinetItem.cabinet_id == GroupCabinet.id)
        .where(
            GroupCabinetMember.user_id == user.id,
            GroupCabinet.enabled.is_(True),
            GroupCabinetItem.file_id == file_id,
        ).limit(1)
    )).scalar_one_or_none()
    if cabinet_access is not None:
        return file
    playlist_access = (await db.execute(
        select(GroupCabinetMember.id)
        .join(GroupCabinet, GroupCabinet.id == GroupCabinetMember.cabinet_id)
        .join(Playlist, Playlist.group_chat_id == GroupCabinet.chat_id)
        .join(PlaylistItem, PlaylistItem.playlist_id == Playlist.id)
        .where(
            GroupCabinetMember.user_id == user.id,
            GroupCabinet.enabled.is_(True),
            PlaylistItem.file_id == file_id,
        ).limit(1)
    )).scalar_one_or_none()
    return file if playlist_access is not None else None


def media_type_for(file: File) -> str:
    """Return a browser-friendly media type for legacy rows with generic MIME data."""
    stored = (file.mime_type or "").strip().lower()
    if stored and stored not in {"application/octet-stream", "binary/octet-stream"}:
        return stored
    guessed, _ = mimetypes.guess_type(file.file_name)
    if guessed:
        return guessed
    if file.file_type == "audio":
        return "audio/mpeg"
    if file.file_type == "video":
        return "video/mp4"
    return "application/octet-stream"


async def download_playable_media(message, target: Path):
    """Download all Telegram video shapes, including document and video-note rows.

    Pyrogram occasionally refuses a Message wrapper even though one of its
    media fields is valid. Passing that media's file_id avoids the wrapper
    ambiguity and also covers older rows imported as generic documents.
    """
    media = playable_message_media(message)
    if media is None:
        raise RuntimeError("این پیام در فضای ذخیره‌سازی رسانه قابل دریافت ندارد.")
    reference = getattr(media, "file_id", None) or message
    try:
        downloaded = await telegram.tg_client.download_media(reference, file_name=str(target))
    except Exception as error:
        message_text = str(error).casefold()
        if "does not contain any downloadable media" in message_text:
            raise RuntimeError("تلگرام رسانه این فایل را برنگرداند؛ فایل اصلی را دوباره ذخیره کن یا کمی بعد دوباره تلاش کن.") from error
        raise RuntimeError("دریافت فایل اصلی از فضای ذخیره‌سازی انجام نشد.") from error
    if not downloaded:
        raise RuntimeError("دریافت فایل اصلی کامل نشد.")
    return downloaded


def parse_range_header(range_header: str, file_size: int) -> tuple[int, int]:
    """Parse HTTP Range header for video seeking support."""
    if not range_header:
        return 0, file_size - 1
    
    match = re.fullmatch(r'bytes=(\d*)-(\d*)', range_header.strip())
    if not match:
        return 0, file_size - 1
    start_raw, end_raw = match.groups()
    if not start_raw:
        suffix_length = int(end_raw or 0)
        if suffix_length <= 0:
            return 0, file_size - 1
        return max(0, file_size - suffix_length), file_size - 1
    start = int(start_raw)
    end = int(end_raw) if end_raw else file_size - 1
    
    return start, min(end, file_size - 1)


async def stored_message_response(file: File, message, range_header: str | None, download: int):
    """Serve text messages and Telegram photos, which have no document stream."""
    if file.file_type == "text" and message.document is None:
        content = telegram_text_with_links(message.text).encode("utf-8")
    else:
        media = await telegram.tg_client.download_media(message, in_memory=True)
        if media is None:
            raise HTTPException(status_code=502, detail="Could not load photo")
        content = media.getvalue()
    size = len(content)
    if size == 0:
        return Response(content=b"", media_type=file.mime_type or "application/octet-stream")
    start, end = parse_range_header(range_header, size)
    if start >= size or end < start:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
    from urllib.parse import quote
    disposition = "attachment" if download else "inline"
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(end - start + 1),
        "Content-Disposition": f"{disposition}; filename*=utf-8''{quote(file.file_name)}",
        "Cache-Control": "private, no-store, no-transform",
    }
    if range_header:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    return Response(
        content=content[start:end + 1],
        media_type=media_type_for(file),
        status_code=206 if range_header else 200,
        headers=headers,
    )


@router.post("/{file_id:int}/audio-variant")
async def prepare_audio_variant(
    file_id: int, request: Request, db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Create a low-bandwidth AAC copy on explicit user request."""
    file = (await db.execute(select(File).where(
        File.id == file_id, File.user_id == current_user.id,
    ))).scalar_one_or_none()
    if file is None or file.file_type not in {"video", "audio"}:
        raise HTTPException(status_code=404, detail="Media not found")
    if file.is_hidden:
        require_vault_access(request, current_user)
    if file.audio_variant_message_id:
        return {"stream_url": f"/api/stream/{file.id}/audio", "size": file.audio_variant_size, "cached": True}
    if not shutil.which("ffmpeg"):
        raise HTTPException(status_code=503, detail="نسخه کم‌حجم صدا روی این سرور فعال نیست.")
    lock = _audio_variant_locks.setdefault(file_id, asyncio.Lock())
    await release_read(db)
    async with lock, _conversion_slots:
        await db.refresh(file)
        await release_read(db)
        if file.audio_variant_message_id:
            return {"stream_url": f"/api/stream/{file.id}/audio", "size": file.audio_variant_size, "cached": True}
        message = await get_message_from_channel(file.channel_message_id, file.storage_channel_id)
        if message is None:
            raise HTTPException(status_code=404, detail="فایل در فضای ذخیره‌سازی پیدا نشد.")
        with tempfile.TemporaryDirectory(prefix="komod-audio-") as temporary:
            source = Path(temporary) / "source"
            output = Path(temporary) / "audio.m4a"
            downloaded = await telegram.tg_client.download_media(message, file_name=str(source))
            if not downloaded:
                raise HTTPException(status_code=502, detail="دریافت فایل برای ساخت نسخه صوتی انجام نشد.")
            process = await asyncio.create_subprocess_exec(
                "ffmpeg", "-y", "-loglevel", "error", "-i", str(downloaded),
                "-vn", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", str(output),
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
            )
            try:
                _, stderr = await asyncio.wait_for(process.communicate(), timeout=900)
            except asyncio.TimeoutError:
                process.kill(); await process.communicate()
                raise HTTPException(status_code=504, detail="ساخت نسخه صوتی بیش از حد طول کشید.")
            if process.returncode or not output.exists():
                logger.error("Audio variant ffmpeg failed: %s", stderr.decode("utf-8", "ignore")[-1000:])
                raise HTTPException(status_code=502, detail="ساخت نسخه کم‌حجم صدا انجام نشد.")
            target = file.storage_channel_id or current_user.storage_channel_id
            sent = await telegram.tg_client.send_audio(
                chat_id=target or settings.telegram_storage_channel_id,
                audio=str(output), title=f"صدای {Path(file.file_name).stem}"[:64],
            )
            media = sent.audio or sent.document
            if media is None:
                raise HTTPException(status_code=502, detail="ذخیره نسخه صوتی انجام نشد.")
            file.audio_variant_file_id = media.file_id
            file.audio_variant_unique_id = media.file_unique_id
            file.audio_variant_message_id = sent.id
            file.audio_variant_storage_channel_id = target or settings.telegram_storage_channel_id
            file.audio_variant_size = media.file_size or output.stat().st_size
            await db.commit()
        return {"stream_url": f"/api/stream/{file.id}/audio", "size": file.audio_variant_size, "cached": False}


@router.get("/{file_id:int}/audio")
async def stream_audio_variant(
    file_id: int, request: Request, db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    file = (await db.execute(select(File).where(
        File.id == file_id, File.user_id == current_user.id,
    ))).scalar_one_or_none()
    if file is None or not file.audio_variant_message_id or not file.audio_variant_size:
        raise HTTPException(status_code=404, detail="نسخه صوتی هنوز آماده نشده است.")
    if file.is_hidden:
        require_vault_access(request, current_user)
    await release_read(db)
    message = await get_message_from_channel(file.audio_variant_message_id, file.audio_variant_storage_channel_id)
    if message is None:
        raise HTTPException(status_code=404, detail="نسخه صوتی پیدا نشد.")
    start, end = parse_range_header(request.headers.get("range"), file.audio_variant_size)
    if start >= file.audio_variant_size or end < start:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{file.audio_variant_size}"})
    async def audio_streamer():
        async for chunk in stream_file_generator(telegram.tg_client, message, start, end):
            yield chunk
    headers = {
        "Accept-Ranges": "bytes", "Content-Length": str(end - start + 1),
        "Cache-Control": "private, max-age=86400", "Content-Type": "audio/mp4",
    }
    if request.headers.get("range"):
        headers["Content-Range"] = f"bytes {start}-{end}/{file.audio_variant_size}"
    return StreamingResponse(audio_streamer(), status_code=206 if request.headers.get("range") else 200, media_type="audio/mp4", headers=headers)


async def _build_compatible_video(file_id: int, user_id: int) -> None:
    """Build an H.264/AAC copy without holding an HTTP request open."""
    status = _compatible_video_status.setdefault(file_id, {})
    try:
        status.update(state="downloading", progress=10, message="در حال دریافت فایل اصلی")
        async with _conversion_slots, async_session() as db:
            file = await db.get(File, file_id)
            user = await db.get(User, user_id)
            if file is None or user is None or file.user_id != user.id or file.file_type != "video":
                raise RuntimeError("فایل ویدیو پیدا نشد.")
            if file.compatible_video_message_id:
                status.update(state="done", progress=100, message="نسخه سازگار آماده است", stream_url=f"/api/stream/{file.id}/compatible")
                return
            await release_read(db)
            message = await get_message_from_channel(file.channel_message_id, file.storage_channel_id)
            if message is None:
                raise RuntimeError("فایل در فضای ذخیره‌سازی پیدا نشد.")
            with tempfile.TemporaryDirectory(prefix="komod-compatible-video-") as temporary:
                source = Path(temporary) / "source"
                output = Path(temporary) / "compatible.mp4"
                downloaded = await download_playable_media(message, source)
                status.update(state="converting", progress=40, message="در حال سازگارکردن ویدیو")
                process = await asyncio.create_subprocess_exec(
                    "ffmpeg", "-y", "-loglevel", "error", "-i", str(downloaded),
                    "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(output),
                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
                )
                try:
                    _, stderr = await asyncio.wait_for(process.communicate(), timeout=3600)
                except asyncio.TimeoutError:
                    process.kill(); await process.communicate()
                    raise RuntimeError("آماده‌سازی ویدیو بیش از حد طول کشید.")
                if process.returncode or not output.exists() or not output.stat().st_size:
                    logger.error("Compatible video ffmpeg failed: %s", stderr.decode("utf-8", "ignore")[-1200:])
                    raise RuntimeError("ساخت نسخه سازگار ویدیو انجام نشد.")
                status.update(state="uploading", progress=85, message="در حال ذخیره نسخه سازگار")
                target = file.storage_channel_id or user.storage_channel_id or settings.telegram_storage_channel_id
                sent = await telegram.tg_client.send_video(
                    chat_id=target, video=str(output), supports_streaming=True,
                )
                media = sent.video or sent.document
                if media is None:
                    raise RuntimeError("ذخیره نسخه سازگار انجام نشد.")
                file.compatible_video_file_id = media.file_id
                file.compatible_video_unique_id = media.file_unique_id
                file.compatible_video_message_id = sent.id
                file.compatible_video_storage_channel_id = target
                file.compatible_video_size = media.file_size or output.stat().st_size
                await db.commit()
                status.update(state="done", progress=100, message="نسخه سازگار آماده شد", stream_url=f"/api/stream/{file.id}/compatible")
    except Exception as error:
        logger.exception("Compatible video build failed for file %s", file_id)
        detail = str(error).strip()
        if not detail or any(token in detail.casefold() for token in ("traceback", "downloadable media", "messageempty")):
            detail = "آماده‌سازی نسخه سازگار انجام نشد؛ دوباره تلاش کن."
        status.update(state="error", progress=0, message=detail)
    finally:
        _compatible_video_tasks.pop(file_id, None)
        for old_id in list(_compatible_video_status):
            if len(_compatible_video_status) <= 256:
                break
            if old_id not in _compatible_video_tasks:
                _compatible_video_status.pop(old_id, None)


@router.post("/{file_id:int}/compatible-video", status_code=202)
async def prepare_compatible_video(
    file_id: int, request: Request, db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    file = (await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if file is None or file.file_type != "video":
        raise HTTPException(status_code=404, detail="فایل ویدیو پیدا نشد.")
    if file.is_hidden:
        require_vault_access(request, current_user)
    if file.compatible_video_message_id:
        return {"state":"done", "progress":100, "message":"نسخه سازگار آماده است", "stream_url":f"/api/stream/{file.id}/compatible"}
    if not shutil.which("ffmpeg"):
        raise HTTPException(status_code=503, detail="ساخت نسخه سازگار روی این سرور فعال نیست.")
    task = _compatible_video_tasks.get(file_id)
    if task is None or task.done():
        _compatible_video_status[file_id] = {"state":"queued", "progress":2, "message":"در صف آماده‌سازی"}
        _compatible_video_tasks[file_id] = asyncio.create_task(_build_compatible_video(file_id, current_user.id))
    return _compatible_video_status[file_id]


@router.get("/{file_id:int}/compatible-video/status")
async def compatible_video_status(
    file_id: int, request: Request, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user),
):
    file = (await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if file is None or file.file_type != "video":
        raise HTTPException(status_code=404, detail="فایل ویدیو پیدا نشد.")
    if file.is_hidden:
        require_vault_access(request, current_user)
    if file.compatible_video_message_id:
        return {"state":"done", "progress":100, "message":"نسخه سازگار آماده است", "stream_url":f"/api/stream/{file.id}/compatible"}
    return _compatible_video_status.get(file_id, {"state":"idle", "progress":0, "message":"آماده‌سازی شروع نشده است"})


@router.get("/{file_id:int}/compatible")
async def stream_compatible_video(
    file_id: int, request: Request, db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    file = (await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if file is None or not file.compatible_video_message_id or not file.compatible_video_size:
        raise HTTPException(status_code=404, detail="نسخه سازگار هنوز آماده نشده است.")
    if file.is_hidden:
        require_vault_access(request, current_user)
    await release_read(db)
    message = await get_message_from_channel(file.compatible_video_message_id, file.compatible_video_storage_channel_id)
    if message is None:
        raise HTTPException(status_code=404, detail="نسخه سازگار پیدا نشد.")
    start, end = parse_range_header(request.headers.get("range"), file.compatible_video_size)
    if start >= file.compatible_video_size or end < start:
        return Response(status_code=416, headers={"Content-Range":f"bytes */{file.compatible_video_size}"})
    async def video_streamer():
        async for chunk in stream_file_generator(telegram.tg_client, message, start, end):
            yield chunk
    headers = {"Accept-Ranges":"bytes", "Content-Length":str(end-start+1), "Cache-Control":"private, max-age=86400"}
    if request.headers.get("range"):
        headers["Content-Range"] = f"bytes {start}-{end}/{file.compatible_video_size}"
    return StreamingResponse(video_streamer(), status_code=206 if request.headers.get("range") else 200, media_type="video/mp4", headers=headers)


async def record_download(activity: FileActivity):
    # Recording must not break an otherwise successful file response.
    try:
        async with async_session() as session:
            session.add(activity)
            await session.commit()
    except Exception:
        logger.exception("Could not record completed download")


@router.get("/{file_id:int}")
async def stream_file(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    download: int = Query(0, description="Set to 1 to force download"),
    inline: int = Query(0, description="Set to 1 to request an inline browser response"),
):
    """Stream file from Telegram with range request support for seeking."""
    # Get file from database
    file = await accessible_media_file(db, file_id, current_user)
    
    if not file:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد.")
    if request.query_params.get("inbox") == "1":
        actor = getattr(request.state, "signed_in_user", current_user)
        mime = media_type_for(file)
        if not (file.is_hidden and file.pending_review and file.user_id == current_user.id == actor.id
                and not download and (mime.startswith(("image/", "audio/", "video/"))
                                      or mime.split(";")[0] == "text/plain")
                and not mime.startswith("image/svg")):
            raise HTTPException(status_code=404, detail="پیش‌نمایش در دسترس نیست.")
    elif file.is_hidden:
        require_vault_access(request, current_user)
    
    await release_read(db)
    message = (await storage_message(file) if file.file_type in {"audio", "video"}
               else await get_message_from_channel(file.channel_message_id, file.storage_channel_id))
    if not message:
        channel_id = file.storage_channel_id or settings.telegram_storage_channel_id
        removed = await purge_deleted_storage_messages(
            db,
            channel_id,
            [file.channel_message_id],
            include_unassigned=file.storage_channel_id is None,
        )
        logger.info("Purged stale cabinet records %s for missing Telegram message %s/%s", removed, channel_id, file.channel_message_id)
        raise HTTPException(status_code=410, detail="این فایل از کانال ذخیره‌سازی حذف شده و از کمد نیز پاک شد.")
    offline = request.query_params.get("offline") == "1"
    transfer = offline or download == 1
    actor = getattr(request.state, "signed_in_user", current_user)
    activity = FileActivity.for_file(file, actor.id, "download", "offline" if offline else "device") if transfer else None
    if file.file_type == "text" or message.photo:
        response = await stored_message_response(file, message, request.headers.get("range"), download)
        if activity and response.status_code in (200, 206):
            content_range = response.headers.get("content-range")
            size = int(content_range.split("/")[-1]) if content_range else len(response.body)
            if size and parse_range_header(request.headers.get("range"), size)[1] == size - 1:
                activity.file_size = size
                await record_download(activity)
        return response

    media = playable_message_media(message)
    if media is None:
        raise HTTPException(status_code=422, detail="این پیام فایل قابل پخشی ندارد.")
    file_size = getattr(media, "file_size", None) or file.file_size
    range_header = request.headers.get("range")
    from_bytes, until_bytes = parse_range_header(range_header, file_size)
    if range_header and not download and file.file_type in {"audio", "video"} and re.fullmatch(r"bytes=\d+-", range_header.strip()):
        # Return a bounded 206 response for open-ended browser requests. The
        # browser asks for the next range as needed, while playback starts with
        # a few chunks instead of scheduling the entire file before first byte.
        chunks = 1 if request.query_params.get("economy") == "1" else 4
        until_bytes = min(until_bytes, from_bytes + chunks * 1024 * 1024 - 1)
    if from_bytes >= file_size or from_bytes < 0 or until_bytes < from_bytes:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{file_size}"})
    req_length = until_bytes - from_bytes + 1
    if not any(getattr(client, "is_connected", False) for client in telegram.clients):
        raise HTTPException(status_code=503, detail="فضای ذخیره‌سازی تلگرام موقتاً در دسترس نیست.")
    
    async def file_streamer():
        """Count only the completed final piece of an explicit download."""
        sent = 0
        options = {}
        if media_id and not file.is_hidden and file.file_type in {"audio", "video"}:
            options["cache_key"] = (file.user_id, file.id, media_id, file_size)
        async for chunk in stream_file_generator(
            telegram.tg_client,
            message,
            from_bytes,
            until_bytes,
            **options,
        ):
            sent += len(chunk)
            yield chunk
        if activity and until_bytes == file_size - 1 and sent == req_length:
            activity.file_size = file_size
            await record_download(activity)

    # Determine content disposition
    mime_type = media_type_for(file)
    disposition = "attachment" if download else ("inline" if inline or mime_type.startswith(("video/", "audio/", "image/", "text/", "application/pdf")) else "attachment")
    
    from urllib.parse import quote
    encoded_filename = quote(file.file_name)
    
    headers = {
        "Content-Type": mime_type,
        "Content-Length": str(req_length),
        "Content-Disposition": f"{disposition}; filename*=utf-8''{encoded_filename}",
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-transform",
    }
    # Only an actual Telegram media identity can validate a resumed download.
    media_id = getattr(media, "file_unique_id", None)
    if media_id:
        identity = f"{file.user_id}:{media_id}:{file_size}".encode()
        headers["ETag"] = f'"{sha256(identity).hexdigest()}"'
    if range_header:
        headers["Content-Range"] = f"bytes {from_bytes}-{until_bytes}/{file_size}"
    
    return StreamingResponse(
        file_streamer(),
        status_code=206 if range_header else 200,
        media_type=mime_type,
        headers=headers
    )


# Cache bytes only after the request has passed the normal media authorization checks.
_PLAYLIST_COVER_TTL = 24 * 60 * 60
_PLAYLIST_COVER_MAX_ENTRIES = 128
_PLAYLIST_COVER_MAX_BYTES = 256 * 1024
_artwork_slots = asyncio.Semaphore(2)
_playlist_cover_cache: OrderedDict[tuple, tuple[float, bytes, str, str]] = OrderedDict()
_audio_metadata_cache: OrderedDict[tuple, tuple[float, AudioMetadata]] = OrderedDict()


async def _audio_metadata(file, message) -> AudioMetadata:
    """Share a tag read between the player image and the details request."""
    key = (file.id, file.storage_channel_id, file.channel_message_id, file.file_unique_id)
    lock = _lookup_locks.setdefault(("audio-info", *key), asyncio.Lock())
    async with lock:
        if not file.is_hidden and (cached := _audio_metadata_cache.get(key)):
            if cached[0] > monotonic():
                _audio_metadata_cache.move_to_end(key)
                return cached[1]
            del _audio_metadata_cache[key]

        async def read_range(start, end):
            return b"".join([chunk async for chunk in stream_file_generator(
                telegram.tg_client, message, start, end
            )])

        size = file.file_size or getattr(playable_message_media(message), "file_size", 0)
        if not size:
            return AudioMetadata()
        async with _artwork_slots:
            result = await read_stream_metadata(size, read_range)
        if not file.is_hidden and (result.cover or result.artist or result.lyrics):
            _audio_metadata_cache[key] = (monotonic() + 300, result)
            while (len(_audio_metadata_cache) > 64 or
                   sum(len(item.cover or b"") for _, item in _audio_metadata_cache.values()) > 24 * 1024 * 1024):
                _audio_metadata_cache.popitem(last=False)
        return result


@router.get("/{file_id:int}/audio-info")
async def get_audio_info(
    file_id: int, request: Request, response: Response,
    db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user),
    lookup: bool = False,
):
    file = await accessible_media_file(db, file_id, current_user, with_lyrics=True)
    if not file or file.file_type != "audio":
        raise HTTPException(status_code=404, detail="Audio not found")
    if file.is_hidden:
        require_vault_access(request, current_user)
    lyrics = getattr(file, "custom_lyrics", None)
    artist = getattr(file, "artist", None)
    source_url = getattr(file, "lyrics_source_url", None)
    extras = {"custom": True} if lyrics else {}
    signed_in = getattr(request.state, "signed_in_user", current_user)
    if signed_in and settings.can_attach_kashoob_lyrics(signed_in.telegram_id):
        extras["can_attach_kashoob"] = True
    if lookup and not file.is_hidden and getattr(settings, "acoustid_client_key", None):
        extras["acoustid_configured"] = True
    if lyrics and source_url:
        extras["source_url"] = source_url
    response.headers["Cache-Control"] = "private, no-store"
    await release_read(db)
    if lyrics and artist:
        return {"artist": artist, "lyrics": lyrics, **extras}
    try:
        message = await storage_message(file)
        if not message:
            raise HTTPException(status_code=404, detail="Message not found")
        metadata = await _audio_metadata(file, message)
    except (MetadataReadError, HTTPException) as exc:
        if lyrics:
            return {"artist": artist, "lyrics": lyrics, **extras}
        if isinstance(exc, HTTPException):
            raise
        raise HTTPException(status_code=503, detail="Audio metadata temporarily unavailable") from exc
    audio = getattr(message, "audio", None)
    performer = getattr(audio, "performer", None)
    artist = artist or metadata.artist or (performer or "").strip() or None
    lyrics = lyrics or metadata.lyrics
    message_duration = getattr(audio, "duration", None)
    if (lookup and not lyrics and not file.is_hidden and file.user_id == current_user.id == signed_in.id
            and ((file.duration or 0) > 0 or (message_duration or 0) > 0)):
        from ..track_identity import identify, clean, useful
        track = identify(file, audio, metadata)
        lookup_artist = track.artist or None
        from ..lyrics_worker import backfill_one
        try:
            options = {"message_duration": message_duration} if (file.duration or 0) <= 0 else {}
            if extras.get("can_attach_kashoob"):
                options["allow_kashoob"] = True
            if lookup_artist and not useful(clean(artist)):
                options["inferred"] = True
            await backfill_one(file, performer=lookup_artist, title=track.title or None, **options)
        except Exception as exc:
            logger.debug("Foreground lyrics lookup deferred", exc_info=True)
            raise HTTPException(status_code=503, detail="Lyrics lookup temporarily unavailable") from exc
        # An edit or a background worker may have won the claim while metadata loaded.
        row = (await db.execute(select(File.custom_lyrics, File.lyrics_source_url, File.artist).where(
            File.id == file.id, File.user_id == current_user.id, File.is_hidden.is_(False),
            File.file_unique_id == file.file_unique_id,
        ))).first()
        if row and row.custom_lyrics:
            lyrics = row.custom_lyrics
            extras["custom"] = True
            artist = getattr(row, "artist", None) or lookup_artist
            if row.lyrics_source_url:
                extras["source_url"] = row.lyrics_source_url
    return {"artist": artist, "lyrics": lyrics, **extras}


_preview_slots = asyncio.Semaphore(2)


def _preview_image(data: bytes, mime: str, size: int) -> tuple[bytes, str]:
    """Best effort only. Never enlarge small thumbnails or decode huge images."""
    from io import BytesIO
    from PIL import Image, ImageOps

    try:
        with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as source:
            if source.width * source.height > 16_000_000 or getattr(source, "is_animated", False):
                return data, mime
            if max(source.size) <= size and len(data) < 24 * 1024:
                return data, mime
            source.thumbnail((size, size), Image.Resampling.LANCZOS)
            image = ImageOps.exif_transpose(source)
            output = BytesIO()
            image.save(output, "WEBP", quality=80, method=2)
            if output.tell() < len(data):
                return output.getvalue(), "image/webp"
    except (OSError, ValueError, SyntaxError, KeyError, Image.DecompressionBombError):
        pass
    return data, mime


def _thumbnail_for_size(sizes, size):
    if size:
        def edge(item):
            return max(getattr(item, "width", 0) or 0, getattr(item, "height", 0) or 0)
        candidate = min((item for item in sizes or [] if edge(item) >= size), key=edge, default=None)
        if candidate:
            return candidate
    return select_best_thumbnail(sizes)


@router.get("/{file_id:int}/thumbnail")
async def get_thumbnail(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get a file thumbnail, with a bounded cache for playlist covers."""
    # Get file from database
    file = await accessible_media_file(db, file_id, current_user)
    
    artwork = bool(file and request.query_params.get("artwork") == "1" and file.file_type == "audio")
    inbox = request.query_params.get("inbox") == "1"
    preview = request.query_params.get("preview")
    size = int(preview) if not (inbox or artwork) and preview in {"128", "256", "480"} else 0
    if not file or not (file.thumbnail_file_id or artwork or inbox or (size and file.file_type == "image")):
        raise HTTPException(status_code=404, detail="Thumbnail not found")
    if inbox:
        actor = getattr(request.state, "signed_in_user", current_user)
        if not (file.is_hidden and file.pending_review and file.user_id == current_user.id == actor.id
                and file.file_type in {"audio", "video", "image"} and not media_type_for(file).startswith("image/svg")):
            raise HTTPException(status_code=404, detail="Thumbnail not found")
    elif file.is_hidden:
        require_vault_access(request, current_user)

    await release_read(db)
    playlist_cover = request.query_params.get("playlist_cover") == "1" and not file.is_hidden
    cache_key = (file.id, file.storage_channel_id, file.channel_message_id, file.file_unique_id, file.thumbnail_file_id, artwork, size)

    def cover_response(content: bytes, etag: str, media_type: str) -> Response:
        headers = {
            "Cache-Control": "private, no-cache",
            "ETag": etag,
            "Vary": "Authorization, X-Workspace-User, X-Komod-Vault-Token",
        }
        validators = request.headers.get("if-none-match", "")
        if any(value.strip().removeprefix("W/") in (etag, "*") for value in validators.split(",")):
            return Response(status_code=304, headers=headers)
        return Response(content=content, media_type=media_type, headers=headers)

    def respond(content, etag, media_type):
        if not playlist_cover:
            return Response(content=content, media_type=media_type, headers={
                "Cache-Control": "private, max-age=604800, stale-while-revalidate=2592000",
            })
        return cover_response(content, etag, media_type)

    async def thumbnail_response(content: bytes, media_type: str = "image/jpeg", *, embedded=False) -> Response:
        # A temporary Telegram read failure must not pin a thumbnail as full
        # artwork in either the server cache or the client's HTTP cache.
        if size and 2048 < len(content) <= 5 * 1024 * 1024:
            async with _preview_slots:
                content, media_type = await asyncio.to_thread(_preview_image, content, media_type, size)
        if inbox or file.is_hidden or (artwork and not embedded):
            return Response(content=content, media_type=media_type, headers={"Cache-Control": "private, no-store"})
        etag = f'"{sha256(content).hexdigest()}"'
        if not file.is_hidden and content and len(content) <= _PLAYLIST_COVER_MAX_BYTES:
            _playlist_cover_cache[cache_key] = (monotonic() + _PLAYLIST_COVER_TTL, content, etag, media_type)
            _playlist_cover_cache.move_to_end(cache_key)
            if len(_playlist_cover_cache) > _PLAYLIST_COVER_MAX_ENTRIES:
                _playlist_cover_cache.popitem(last=False)
        return respond(content, etag, media_type)

    lock = _lookup_locks.setdefault(("thumbnail", *cache_key), asyncio.Lock())
    async with lock:
        if not file.is_hidden and (cached := _playlist_cover_cache.get(cache_key)):
            expires, content, etag, media_type = cached
            if expires > monotonic():
                _playlist_cover_cache.move_to_end(cache_key)
                return respond(content, etag, media_type)
            del _playlist_cover_cache[cache_key]

        try:
            # Get the message and download thumbnail
            message = await storage_message(file)
            if not message:
                raise HTTPException(status_code=404, detail="Message not found")

            # Extract thumbnail object
            thumbnail = None
            if artwork or (message.audio and not getattr(message.audio, "thumbs", None)):
                try:
                    cover = (await _audio_metadata(file, message)).cover
                    if cover:
                        mime = "image/png" if cover.startswith(b"\x89PNG") else (
                            "image/webp" if cover.startswith(b"RIFF") else "image/jpeg"
                        )
                        return await thumbnail_response(cover, mime, embedded=True)
                except Exception:
                    logger.debug("Could not read embedded cover for %s", file.id, exc_info=True)
            if message.video and message.video.thumbs:
                thumbnail = _thumbnail_for_size(message.video.thumbs, size)
            elif getattr(message, "video_note", None) and message.video_note.thumbs:
                thumbnail = _thumbnail_for_size(message.video_note.thumbs, size)
            elif message.document and message.document.thumbs:
                thumbnail = _thumbnail_for_size(message.document.thumbs, size)
            elif message.audio and message.audio.thumbs:
                thumbnail = _thumbnail_for_size(message.audio.thumbs, size)
            elif message.photo:
                sizes = message.photo.sizes
                if inbox:
                    # A small tile only needs the first usable Telegram rendition.
                    candidates = [size for size in sizes if (getattr(size, "width", 0) or 0) >= 128]
                    thumbnail = min(candidates, key=lambda size: size.width, default=None)
                thumbnail = thumbnail or _thumbnail_for_size(sizes, size)

            if not thumbnail:
                # Try using the file_id directly if stored (fallback)
                fallback = file.thumbnail_file_id
                if not fallback and size and file.file_type == "image" and 0 < file.file_size <= 5 * 1024 * 1024:
                    if media_type_for(file) in {"image/jpeg", "image/png", "image/webp"}:
                        fallback = file.file_id
                if fallback:
                    try:
                        thumb_bytes = await telegram.tg_client.download_media(fallback, in_memory=True)
                        content_type = (
                            media_type_for(file)
                            if file.file_type == "image" and fallback == file.file_id
                            else "image/jpeg"
                        )
                        return await thumbnail_response(thumb_bytes.getvalue(), content_type)
                    except Exception:
                        pass
                raise HTTPException(status_code=404, detail="Thumbnail not found in message")

            # Download thumbnail to memory
            thumb_bytes = await telegram.tg_client.download_media(thumbnail.file_id, in_memory=True)

            return await thumbnail_response(thumb_bytes.getvalue())
        except HTTPException:
            raise
        except Exception as e:
            # Log error internally, don't expose details to users
            logger.error(f"Thumbnail error for file {file_id}: {e}")
            raise HTTPException(status_code=500, detail="Failed to get thumbnail")


async def _active_public_file(public_hash: str, db: AsyncSession) -> File:
    file = (await db.execute(select(File).where(File.public_hash == public_hash))).scalar_one_or_none()
    if not file:
        raise HTTPException(status_code=404, detail="این پیوند وجود ندارد یا لغو شده است.")
    if file.public_expires_at and file.public_expires_at <= datetime.utcnow():
        raise HTTPException(status_code=410, detail="زمان این پیوند به پایان رسیده است.")
    return file


@router.get("/s/{public_hash}/info")
@limiter.limit("60/minute")
async def public_share_info(public_hash: str, request: Request, db: AsyncSession = Depends(get_db)):
    file = await _active_public_file(public_hash, db)
    return {
        "file_name": file.file_name, "file_type": file.file_type, "file_size": file.file_size,
        "mime_type": media_type_for(file), "password_required": bool(file.public_password_hash),
        "allow_download": file.public_allow_download, "expires_at": file.public_expires_at,
        "view_limit": file.public_view_limit,
        "views_remaining": max(0, file.public_view_limit - file.public_view_count) if file.public_view_limit else None,
    }


@router.post("/s/{public_hash}/unlock")
@limiter.limit("10/minute")
async def unlock_public_share(public_hash: str, payload: PublicShareUnlock, request: Request, db: AsyncSession = Depends(get_db)):
    file = await _active_public_file(public_hash, db)
    if not file.public_password_hash:
        return {"access_token": create_public_share_token(public_hash)}
    try:
        valid = share_password_context.verify(payload.password, file.public_password_hash)
    except Exception:
        valid = False
    add_security_event(db, "public_link_unlocked" if valid else "public_link_password_failed", user_id=file.user_id, request=request, success=valid, suspicious=not valid, target_type="file", target_id=file.id)
    await db.commit()
    if not valid:
        raise HTTPException(status_code=401, detail="رمز پیوند درست نیست.")
    return {"access_token": create_public_share_token(public_hash)}


async def _register_public_view(file: File, request: Request, db: AsyncSession, download: bool) -> None:
    ip = request_ip(request)
    user_agent = request.headers.get("user-agent")
    recent = (await db.execute(select(SecurityEvent.id).where(
        SecurityEvent.event_type == "public_view",
        SecurityEvent.target_type == "file",
        SecurityEvent.target_id == str(file.id),
        SecurityEvent.ip_address == ip,
        SecurityEvent.user_agent == user_agent,
        SecurityEvent.created_at >= datetime.utcnow() - timedelta(hours=12),
    ).limit(1))).scalar_one_or_none()
    if recent is None:
        if file.public_view_limit and file.public_view_count >= file.public_view_limit:
            raise HTTPException(status_code=429, detail="سقف مشاهده این پیوند پر شده است.")
        file.public_view_count = int(file.public_view_count or 0) + 1
        add_security_event(db, "public_view", user_id=file.user_id, request=request, target_type="file", target_id=file.id, details={"download": download})
        await db.commit()


@router.get("/s/{public_hash}")
@limiter.limit("60/minute")  # Rate limit public streaming to prevent abuse
async def stream_public_file(
    public_hash: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
    download: int = Query(0, description="Set to 1 to force download"),
    inline: int = Query(0, description="Set to 1 to request an inline browser response"),
    access_token: str | None = Query(default=None),
):
    """Stream file via public link (no auth required)."""
    # Get file by hash
    file = await _active_public_file(public_hash, db)
    if file.public_password_hash and not verify_public_share_token(access_token, public_hash):
        raise HTTPException(status_code=401, detail="این پیوند با رمز محافظت شده است.")
    if download and not file.public_allow_download:
        raise HTTPException(status_code=403, detail="دانلود برای این پیوند غیرفعال است.")
    await _register_public_view(file, request, db, bool(download))
    await release_read(db)
        
    file_size = file.file_size
    
    # Parse range header
    range_header = request.headers.get("range")
    from_bytes, until_bytes = parse_range_header(range_header, file_size)
    
    # Validate range
    if (until_bytes > file_size) or (from_bytes < 0) or (until_bytes < from_bytes):
        return Response(
            status_code=416,
            content="416: Range not satisfiable",
            headers={"Content-Range": f"bytes */{file_size}"},
        )
    
    req_length = until_bytes - from_bytes + 1
    
    # Get message from channel
    message = await get_message_from_channel(file.channel_message_id, file.storage_channel_id)
    if not message:
        raise HTTPException(status_code=404, detail="Message not found in channel")
    if file.file_type == "text" or message.photo:
        return await stored_message_response(file, message, range_header, download)
    
    async def file_streamer():
        """Generator that streams file chunks from Telegram MTProto."""
        async for chunk in stream_file_generator(
            telegram.tg_client,
            message,
            from_bytes,
            until_bytes
        ):
            yield chunk
    
    # Determine content disposition
    mime_type = media_type_for(file)
    disposition = "attachment" if download else ("inline" if inline or mime_type.startswith(("video/", "audio/", "image/", "text/", "application/pdf")) else "attachment")
    
    from urllib.parse import quote
    encoded_filename = quote(file.file_name)
    
    headers = {
        "Content-Type": mime_type,
        "Content-Length": str(req_length),
        "Content-Disposition": f"{disposition}; filename*=utf-8''{encoded_filename}",
        "Accept-Ranges": "bytes",
        # Public links are revocable and may have a password or view limit.
        # Caching the body allowed an already opened URL to keep working after
        # its owner revoked it.
        "Cache-Control": "private, no-store, no-transform",
    }
    if range_header:
        headers["Content-Range"] = f"bytes {from_bytes}-{until_bytes}/{file_size}"
    
    return StreamingResponse(
        file_streamer(),
        status_code=206 if range_header else 200,
        media_type=mime_type,
        headers=headers
    )
