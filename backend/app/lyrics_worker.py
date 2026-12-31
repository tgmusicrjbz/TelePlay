"""Backfill audio lyrics without adding provider calls to playback requests."""
import asyncio
from datetime import datetime, timedelta
import logging
import re

from sqlalchemy import and_, or_, select, update

from . import telegram
from .database import async_session
from .lyrics_sources import SourceLyrics, lookup_lyrics, find_kashoob_lyrics
from .track_identity import clean, filename_artist, identify, normalized, track_title, useful, version
from .models import File
from .routers.streaming import _audio_metadata, storage_message


logger = logging.getLogger(__name__)
eligible = (
    File.file_type == "audio",
    File.is_hidden.is_(False),
    File.custom_lyrics.is_(None),
    File.pending_review.is_(False),
)


async def backfill_one(target: File | None = None, *, performer: str | None = None, title: str | None = None,
                       message_duration: int | None = None, inferred: bool = False, allow_kashoob: bool = False) -> bool:
    now = datetime.utcnow()
    # Bound the in-flight claim to the lookup timeouts. A failed worker must
    # not suppress a user's retry for hours.
    lease = now + timedelta(minutes=2)
    due = or_(File.lyrics_lookup_after.is_(None), File.lyrics_lookup_after <= now)
    if target is not None:
        # Bypass old six-hour failure leases and 30-day misses, but preserve
        # active requests, recent misses and explicit opt-outs.
        due = or_(due, and_(File.lyrics_lookup_after > now + timedelta(minutes=10),
                            File.lyrics_lookup_after <= now + timedelta(days=30)))
        # Keep a foreground lookup tied to the exact record authorized by the caller.
        due = due & (File.id == target.id) & (File.user_id == target.user_id) & (
            File.file_unique_id == target.file_unique_id
        ) & (File.file_name == target.file_name) & (File.artist == target.artist)
    if target is None or not message_duration or message_duration <= 0:
        due = due & (File.duration > 0)
    async with async_session() as db:
        # Only keep immutable column values across the claim transaction.
        # ORM attributes can expire when a bulk update commits. The Telegram
        # metadata read runs after the connection has been returned to the pool.
        file = (await db.execute(
            select(File.id, File.user_id, File.file_name, File.artist, File.duration, File.description,
                   File.file_unique_id, File.file_size, File.is_hidden,
                   File.storage_channel_id, File.channel_message_id)
            .where(*eligible, due)
            .order_by(File.lyrics_lookup_after.asc().nulls_first(), File.id.desc()).limit(1)
        )).first()
        if file is None:
            return False
        same_track = (
            File.id == file.id,
            File.user_id == file.user_id,
            File.file_name == file.file_name,
            File.artist == file.artist,
            File.duration == file.duration,
            File.file_unique_id == file.file_unique_id,
        )
        # File identity is indexed. Never share manual edits between users or
        # different cuts of a song. Distinct encodings need review in the picker.
        duplicate = None
        if file.file_unique_id:
            duplicate = (await db.execute(
                select(File.custom_lyrics, File.lyrics_source_url, File.artist)
                .where(File.user_id == file.user_id, File.file_unique_id == file.file_unique_id,
                       File.id != file.id, File.is_hidden.is_(False), File.pending_review.is_(False),
                       File.file_type == "audio", File.custom_lyrics.is_not(None), File.file_size == file.file_size,
                       File.duration == file.duration)
                .order_by(File.updated_at.desc()).limit(2)
            )).all()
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
    artist = clean(file.artist or performer)
    name = title or file.file_name
    match = None
    if duplicate and len({d.custom_lyrics for d in duplicate}) == 1:
        other = duplicate[0]
        match = SourceLyrics(other.custom_lyrics, other.lyrics_source_url)
        artist = artist or other.artist
    if not match and target is None and not artist:
        message = await asyncio.wait_for(storage_message(file), timeout=10)
        if not message:
            return True
        audio = getattr(message, "audio", None)
        track = identify(file, audio)
        if not track.artist or not track.title:
            tags = await asyncio.wait_for(_audio_metadata(file, message), timeout=15)
            track = identify(file, audio, tags)
        artist, name = track.artist, track.title
        inferred = not useful(clean(getattr(audio, "performer", None))) and normalized(artist) == normalized(filename_artist(file.file_name) or "")
    if not match and target is not None and allow_kashoob:
        links = re.findall(r"https://(?:www\.)?kashoob\.com/audio/[a-zA-Z0-9]{1,32}\b", file.description or "")
        context = normalized(" ".join([name or "", file.file_name or "", (file.description or "")[:512]]))
        devotional = re.search(r"\b(?:مداحی|نوحه|نماهنگ|سرود|روضه|مناجات|کاشوب)\b", context)
        if len(set(links)) == 1 or (devotional and artist):
            try:
                match = await asyncio.wait_for(asyncio.to_thread(
                    find_kashoob_lyrics, links, track_title(name, artist or ""), artist or ""
                ), timeout=7)
            except (TimeoutError, OSError, ValueError):
                logger.debug("Kashoob lookup unavailable")
    if not (match and match.text) and useful(artist or "") and useful(name):
        options = {"inferred": True} if inferred and not file.artist else {}
        file_title = track_title(file.file_name, artist)
        if version(file_title) - version(name):
            # A generic ID3 title must not turn a live cut into a studio track.
            name = file_title
        if (name != file.file_name and normalized(filename_artist(file.file_name) or "") == normalized(artist)
                and version(name) == version(file_title)):
            options["alternate_title"] = file_title
        duration = file.duration if (file.duration or 0) > 0 else message_duration
        match = await asyncio.wait_for(
            asyncio.to_thread(lookup_lyrics, name, artist, duration, **options), timeout=14
        )
    if match and match.text:
        artist = match.artist or artist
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
            if not file.artist and artist:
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
            except Exception as exc:
                # Provider exceptions can contain a private search URL. Only log
                # the error class, nested cause and HTTP status.
                cause = getattr(exc, "reason", None) or exc.__cause__
                logger.warning("Automatic lyrics lookup deferred: %s cause=%s http=%s",
                               type(exc).__name__, type(cause).__name__, getattr(exc, "status", None))
                delay = 60
        await asyncio.sleep(delay)
