"""Backfill audio lyrics without adding provider calls to playback requests."""
import asyncio
from datetime import datetime, timedelta
import logging

from sqlalchemy import and_, or_, select, update

from . import telegram
from .database import async_session
from .lyrics_sources import filename_artist, lookup_lyrics, normalized, track_title
from .models import File
from .routers.streaming import _audio_metadata, storage_message


logger = logging.getLogger(__name__)
eligible = (
    File.file_type == "audio",
    File.is_hidden.is_(False),
    File.custom_lyrics.is_(None),
)


async def backfill_one(target: File | None = None, *, performer: str | None = None, title: str | None = None,
                       message_duration: int | None = None) -> bool:
    now = datetime.utcnow()
    lease = now + timedelta(minutes=5 if target is not None else 360)
    due = or_(File.lyrics_lookup_after.is_(None), File.lyrics_lookup_after <= now)
    if target is not None:
        # Old misses were deferred for 30 days. Respect active leases and explicit opt-outs.
        due = or_(due, and_(File.lyrics_lookup_after > now + timedelta(hours=6),
                            File.lyrics_lookup_after <= now + timedelta(days=30)))
        # Keep a foreground lookup tied to the exact record authorized by the caller.
        due = due & (File.id == target.id) & (File.user_id == target.user_id) & (
            File.file_unique_id == target.file_unique_id
        ) & (File.file_name == target.file_name) & (File.artist == target.artist)
    if target is None or not message_duration or message_duration <= 0:
        due = due & (File.duration > 0)
    async with async_session() as db:
        file = await db.scalar(
            select(File).where(*eligible, due)
            .order_by(File.lyrics_lookup_after.desc().nulls_first(), File.id.desc()).limit(1)
        )
        if file is None:
            return False
        same_track = (
            File.id == file.id,
            File.file_name == file.file_name,
            File.artist == file.artist,
            File.duration == file.duration,
            File.file_unique_id == file.file_unique_id,
        )
        claimed = await db.execute(
            update(File).where(*same_track, *eligible, due)
            .values(lyrics_lookup_after=lease, updated_at=File.updated_at)
        )
        await db.commit()
        if not claimed.rowcount:
            return True

    retry_after = timedelta(minutes=10) if target is not None else timedelta(days=30)
    values = {"lyrics_lookup_after": now + retry_after, "updated_at": File.updated_at}
    message = None
    artist = file.artist or performer
    name = title or file.file_name
    if not artist:
        message = await asyncio.wait_for(storage_message(file), timeout=10)
        if not message:
            return True
        audio = getattr(message, "audio", None)
        artist = (getattr(audio, "performer", None) or "").strip()
        if not artist:
            embedded = await asyncio.wait_for(_audio_metadata(file, message), timeout=15)
            artist = embedded.artist or filename_artist(file.file_name)
        name = getattr(audio, "title", None) or name
    match = None
    if artist:
        options = {}
        if name != file.file_name and normalized(filename_artist(file.file_name) or "") == normalized(artist):
            options["alternate_title"] = track_title(file.file_name, artist)
        duration = file.duration if (file.duration or 0) > 0 else message_duration
        match = await asyncio.wait_for(
            asyncio.to_thread(lookup_lyrics, name, artist, duration, **options), timeout=14
        )
    if match and match.text:
        # A foreground lookup already read the tags for this exact track.
        if target is None:
            async with asyncio.timeout(15):
                message = message or await storage_message(file)
                if not message:
                    return True
                embedded = await _audio_metadata(file, message)
        if target is None and embedded.lyrics:
            values["lyrics_lookup_after"] = datetime.max
        else:
            values.update(custom_lyrics=match.text, lyrics_source_url=match.url, updated_at=datetime.utcnow())
            if not file.artist:
                values["artist"] = artist[:512]

    async with async_session() as db:
        await db.execute(
            update(File).where(*same_track, *eligible, File.lyrics_lookup_after == lease).values(**values)
        )
        await db.commit()
    return True


async def run_lyrics_backfill():
    await asyncio.sleep(30)
    while True:
        delay = 120
        if getattr(telegram.tg_client, "is_connected", False):
            try:
                delay = 20 if await backfill_one() else 120
            except Exception:
                logger.debug("Automatic lyrics lookup deferred", exc_info=True)
                delay = 300
        await asyncio.sleep(delay)
