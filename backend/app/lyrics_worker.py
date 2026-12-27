"""Backfill audio lyrics without adding provider calls to playback requests."""
import asyncio
from datetime import datetime, timedelta
import logging

from sqlalchemy import or_, select, update

from . import telegram
from .database import async_session
from .lyrics_sources import lookup_lyrics
from .models import File
from .routers.streaming import _audio_metadata, storage_message


logger = logging.getLogger(__name__)
eligible = (
    File.file_type == "audio",
    File.is_hidden.is_(False),
    File.custom_lyrics.is_(None),
    File.duration > 0,
)


async def backfill_one() -> bool:
    now = datetime.utcnow()
    lease = now + timedelta(hours=6)
    due = or_(File.lyrics_lookup_after.is_(None), File.lyrics_lookup_after <= now)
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

    values = {"lyrics_lookup_after": now + timedelta(days=30), "updated_at": File.updated_at}
    message = None
    artist = file.artist
    name = file.file_name
    if not artist:
        message = await asyncio.wait_for(storage_message(file), timeout=10)
        if not message:
            return True
        audio = getattr(message, "audio", None)
        artist = (getattr(audio, "performer", None) or "").strip()
        name = getattr(audio, "title", None) or name
    match = None
    if artist:
        match = await asyncio.wait_for(
            asyncio.to_thread(lookup_lyrics, name, artist, file.duration), timeout=12
        )
    if match and match.text:
        async with asyncio.timeout(15):
            message = message or await storage_message(file)
            if not message:
                return True
            embedded = await _audio_metadata(file, message)
        if embedded.lyrics:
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
