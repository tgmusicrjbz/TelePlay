"""Helpers for extracting embedded artwork before Telegram thumbnail fallback."""
import asyncio
from base64 import b64decode
from collections.abc import Awaitable, Callable
from io import BytesIO, RawIOBase
from pathlib import Path

from PIL import Image

try:
    from mutagen import File as MutagenFile
    from mutagen.flac import FLAC, Picture
    from mutagen.id3 import ID3
    from mutagen.mp4 import MP4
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


async def read_stream_cover(size: int, read_range: Callable[[int, int], Awaitable[bytes]]) -> bytes | None:
    # Mutagen seeks synchronously. Keep parsing off the event loop and let the
    # Telegram client handle each cache miss on its own loop.
    loop = asyncio.get_running_loop()

    def fetch(start, end):
        pending = asyncio.run_coroutine_threadsafe(read_range(start, end), loop)
        try:
            return pending.result(timeout=15)
        finally:
            pending.cancel()

    return await asyncio.to_thread(extract_embedded_cover, _ArtworkStream(size, fetch))


def extract_embedded_cover(source: str | Path | BytesIO | _ArtworkStream) -> bytes | None:
    if MutagenFile is None:
        return None
    try:
        # Avoid format probes and ID3v1 lookups at EOF for common formats.
        header = b""
        if isinstance(source, (BytesIO, _ArtworkStream)):
            header = source.read(12)
            source.seek(0)
        if header.startswith(b"ID3"):
            pictures = ID3(source, load_v1=False).getall("APIC")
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
        candidates = []
        for picture in pictures:
            data = bytes(getattr(picture, "data", picture))
            # A heavily compressed large cover can be smaller than a tiny PNG.
            # Read only image headers and return the original encoded bytes.
            try:
                with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as image:
                    resolution = min(image.size)
            except (OSError, ValueError, Image.DecompressionBombError):
                continue
            candidates.append((getattr(picture, "type", None) == 3, resolution, len(data), data))
        if candidates:
            return max(candidates)[-1]
    except Exception:
        return None
    return None
