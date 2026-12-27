"""Helpers for extracting embedded artwork before Telegram thumbnail fallback."""
from io import BytesIO
from pathlib import Path

try:
    from mutagen import File as MutagenFile
    from mutagen.id3 import ID3
except ImportError:  # pragma: no cover - dependency is installed in deployment
    MutagenFile = None


def extract_embedded_cover(source: str | Path | BytesIO) -> bytes | None:
    if MutagenFile is None:
        return None
    try:
        # A prefix may have a complete ID3 tag but no MPEG frames.
        if isinstance(source, BytesIO) and source.getvalue().startswith(b"ID3"):
            pictures = ID3(source).getall("APIC")
        else:
            audio = MutagenFile(source, easy=False)
            pictures = list(getattr(audio, "pictures", []))
            tags = getattr(audio, "tags", None)
            if tags:
                pictures.extend(value for value in tags.values() if hasattr(value, "data"))
                pictures.extend(tags.get("covr", []))
        candidates = []
        for picture in pictures:
            data = bytes(getattr(picture, "data", picture))
            if data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")):
                candidates.append((getattr(picture, "type", None) == 3, len(data), data))
        if candidates:
            return max(candidates)[2]
    except Exception:
        return None
    return None
