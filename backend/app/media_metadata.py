"""Read artwork and text tags in one bounded pass over the audio file."""
import asyncio
from base64 import b64decode
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from io import BytesIO, RawIOBase
from pathlib import Path

from PIL import Image
from .track_identity import usable_lyrics

try:
    from mutagen import File as MutagenFile
    from mutagen.flac import FLAC, Picture
    from mutagen.id3 import ID3
    from mutagen.mp4 import MP4, MP4Tags
except ImportError:  # pragma: no cover - dependency is installed in deployment
    MutagenFile = None


class _ArtworkStream(RawIOBase):
    """Seek over audio payloads while limiting Telegram reads to 12 chunks."""

    chunk_size = 1024 * 1024
    max_chunks = 12

    def __init__(self, size: int, fetch: Callable[[int, int], bytes]):
        self.size = size
        self.fetch = fetch
        self.offset = 0
        self.chunks = {}

    def tell(self):
        return self.offset

    def seek(self, offset, whence=0):
        position = (0, self.offset, self.size)[whence] + offset
        if position < 0:
            raise OSError("Invalid metadata offset")
        self.offset = position
        return position

    def read(self, size=-1):
        end = self.size if size < 0 else min(self.size, self.offset + size)
        if end - self.offset > self.max_chunks * self.chunk_size:
            raise OSError("Metadata exceeds artwork budget")
        parts = []
        while self.offset < end:
            start = self.offset - self.offset % self.chunk_size
            if start not in self.chunks:
                if len(self.chunks) >= self.max_chunks:
                    raise OSError("Too many metadata ranges")
                self.chunks[start] = self.fetch(start, min(start + self.chunk_size, self.size) - 1)
            part = self.chunks[start][self.offset - start:end - start]
            if not part:
                break
            self.offset += len(part)
            parts.append(part)
        return b"".join(parts)


@dataclass(frozen=True)
class AudioMetadata:
    cover: bytes | None = None
    artist: str | None = None
    lyrics: str | None = None
    title: str | None = None
    album: str | None = None


class MetadataReadError(Exception):
    """The media source was unavailable, so absence of tags is unknown."""


async def read_stream_metadata(size: int, read_range: Callable[[int, int], Awaitable[bytes]]) -> AudioMetadata:
    # Mutagen seeks synchronously. Keep parsing off the event loop and let the
    # Telegram client handle each cache miss on its own loop.
    loop = asyncio.get_running_loop()

    def fetch(start, end):
        pending = asyncio.run_coroutine_threadsafe(read_range(start, end), loop)
        try:
            chunk = pending.result(timeout=15)
        except Exception as exc:
            raise MetadataReadError("Failed to fetch audio metadata") from exc
        finally:
            pending.cancel()
        if not chunk:
            raise MetadataReadError("Empty audio range")
        return chunk

    return await asyncio.to_thread(extract_audio_metadata, _ArtworkStream(size, fetch))


def _track_tags(tags) -> tuple[str | None, str | None]:
    if not tags:
        return None, None
    if isinstance(tags, ID3):
        keys = ("TIT2", "TALB")
    elif isinstance(tags, MP4Tags):
        keys = ("©nam", "©alb")
    else:
        keys = ("title", "album")

    def first(key):
        raw = tags.get(key)
        value = getattr(raw, "text", raw)
        if isinstance(value, (list, tuple)):
            value = value[0] if value else None
        return (value.strip()[:256] or None) if isinstance(value, str) else None

    return first(keys[0]), first(keys[1])


def _synced_text(frame) -> str:
    # SYLT may use MPEG frames instead of milliseconds. Keep the text but
    # never invent a time base. Group syllables into their original lines.
    if frame.format != 2:
        return "".join(word for word, _ in frame.text)
    lines = []
    pending = []
    start = None
    for word, millis in frame.text:
        parts = word.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        for i, part in enumerate(parts):
            if i and start is not None:
                lines.append((start, "".join(pending).strip()))
                pending, start = [], None
            if part.strip() and start is None:
                start = millis
            pending.append(part)
    if start is not None:
        lines.append((start, "".join(pending).strip()))
    return "\n".join(f"[{ms//60000:02d}:{ms//1000%60:02d}.{ms%1000:03d}]{line}"
                     for ms, line in lines if line)


def _text_tags(tags) -> tuple[str | None, str | None]:
    if not tags:
        return None, None
    if isinstance(tags, ID3):
        artists = getattr(tags.get("TPE1") or tags.get("TPE2"), "text", [])
        synced = [frame for frame in tags.getall("SYLT") if frame.type == 1]
        lyrics = [_synced_text(frame) for frame in synced if frame.format == 2]
        lyrics.extend(frame.text for frame in tags.getall("USLT"))
        lyrics.extend(_synced_text(frame) for frame in synced if frame.format != 2)
    elif isinstance(tags, MP4Tags):
        artists = tags.get("©ART") or tags.get("aART")
        lyrics = tags.get("©lyr")
    else:
        # Vorbis comments (FLAC, Opus and Ogg) reject non-ASCII keys,
        # including MP4's artist and lyrics atom names.
        artists = tags.get("artist") or tags.get("albumartist")
        lyrics = tags.get("lyrics") or tags.get("unsyncedlyrics")

    def clean(values):
        for value in values if isinstance(values, (list, tuple)) else [values]:
            if isinstance(value, str) and (text := value.replace("\x00", "").strip()):
                yield text

    artist = "، ".join(dict.fromkeys(clean(artists)))[:512]
    text = next((s for s in clean(lyrics) if usable_lyrics(s)), "")
    text = text.replace("\r\n", "\n").replace("\r", "\n")[:50000]
    return artist or None, text or None


def extract_embedded_cover(source: str | Path | BytesIO) -> bytes | None:
    return extract_audio_metadata(source).cover


def extract_audio_metadata(source: str | Path | BytesIO | _ArtworkStream) -> AudioMetadata:
    if MutagenFile is None:
        return AudioMetadata()
    try:
        # Avoid format probes and ID3v1 lookups at EOF for common formats.
        header = b""
        if isinstance(source, (BytesIO, _ArtworkStream)):
            header = source.read(12)
            source.seek(0)
        if header.startswith(b"ID3"):
            tags = ID3(source, load_v1=False)
            pictures = tags.getall("APIC")
        else:
            if header.startswith(b"fLaC"):
                audio = FLAC(source)
            elif header[4:8] == b"ftyp":
                audio = MP4(source)
            else:
                audio = MutagenFile(source, easy=False)
            pictures = list(getattr(audio, "pictures", []))
            tags = getattr(audio, "tags", None)
            if tags:
                pictures.extend(value for value in tags.values() if hasattr(value, "data"))
                pictures.extend(tags.get("covr", []))
                for encoded in tags.get("metadata_block_picture", []):
                    try:
                        pictures.append(Picture(b64decode(encoded)))
                    except Exception:
                        continue
        try:
            artist, lyrics = _text_tags(tags)
        except (TypeError, ValueError, AttributeError):
            # Malformed text must not prevent displaying a valid cover.
            artist, lyrics = None, None
        candidates = []
        for picture in pictures:
            data = bytes(getattr(picture, "data", picture))
            # A heavily compressed large cover can be smaller than a tiny PNG.
            # Read only image headers and return the original encoded bytes.
            try:
                with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as image:
                    resolution = min(image.size)
            except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
                continue
            candidates.append((getattr(picture, "type", None) == 3, resolution, len(data), data))
        try:
            title, album = _track_tags(tags)
        except (TypeError, ValueError, AttributeError):
            title = album = None
        return AudioMetadata(max(candidates)[-1] if candidates else None, artist, lyrics, title, album)
    except MetadataReadError:
        raise
    except Exception:
        return AudioMetadata()
