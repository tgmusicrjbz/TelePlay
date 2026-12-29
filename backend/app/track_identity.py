"""Small, deterministic helpers shared by the scheduled and interactive lookups."""
from dataclasses import dataclass
import re
import unicodedata

_CHARS = str.maketrans("كيىۀأإٱ۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "کییهااا01234567890123456789")
_SUFFIX = re.compile(r"\.(mp3|flac|m4a|m4b|aac|wav|ogg|opus|wma|aiff|oga|mp4)$", re.I)
_PROMO = re.compile(
    r"https?://\S+|(?:www\.)?[\w.]+\.(?:ir|com|net|org|info|co|me|music|xyz|io|media)\b(?:/\S*)?"
    r"|@[\w.]+|(?:موزیک\s*دل|رز\s*موزیک|موزیکفا|musicdel|rozmusic|musico)\s*$", re.I)
_QUALITY = re.compile(r"(?:^|[\s\-~(\[|])(?:64|96|128|160|192|224|256|320)\s*(?:kb(?:ps|/s)?|k)?\s*[\]) ]*$", re.I)
_PAIR = re.compile(r"\s+[-–—|~]\s+|[–—|]")
_GENERIC = re.compile(r"(?:track|audio|unknown(?: artist)?|untitled|recording|voice|file|meta|telegram|song|ناشناس)?[\d ]*", re.I)
_VERSION = re.compile(r"\b(?:remix|mix|live|demo|acoustic|cover|instrumental|karaoke|slowed|sped up|edit|radio edit|ai|ریمیکس|رمیکس|اجرای زنده|زنده|کاور|بی کلام|دمو|هوش مصنوعی)\b")


def normalized(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).casefold().translate(_CHARS)
    return " ".join("".join(c if c.isalnum() else " " for c in value
                            if c != "ـ" and not unicodedata.combining(c)).split())


def clean(value: str | None, *, filename: bool = False) -> str:
    value = (value or "")[:512].translate(_CHARS).strip()
    if filename:
        value = _SUFFIX.sub("", value)
        value = re.sub(r"^\d{1,3}(?:[.)]\s*|\s+-\s+|[-_](?=\D))", "", value)
    value = _PROMO.sub("", value).replace("_", " ")
    value = re.sub(r"[\[(]\s*[\])]", " ", value).strip(" -~|@.")
    if filename:
        value = _QUALITY.sub("", value).strip(" -~|@.")
        value = _PROMO.sub("", value).strip(" -~|@.")
    return " ".join(value.split())[:180]


def useful(value: str) -> bool:
    key = normalized(value)
    return bool(key) and not _GENERIC.fullmatch(key)


def usable_lyrics(value: str | None) -> str | None:
    if not value:
        return None
    # Do not discard short genuine lyrics. Filter only advertising-only tags.
    if len(value) < 512 and _PROMO.search(value):
        rest = re.sub(r"download|music|telegram|join|channel|www|دانلود|آهنگ|جدید|کانال|موسیقی|موزیک|از|تلگرام", "", _PROMO.sub("", value), flags=re.I)
        if not normalized(rest):
            return None
    return value


def version(value: str) -> set[str]:
    return set(_VERSION.findall(normalized(value)))


def filename_artist(file_name: str) -> str | None:
    stem = clean(file_name, filename=True)
    parts = _PAIR.split(stem)
    if len(parts) == 2 and all(map(useful, parts)):
        return parts[0].strip()
    # These are hypotheses only. Auto-save still requires an exact independent match.
    words = normalized(stem).split()
    if len(words) >= 3 and ("-" in stem or "_" in file_name or all(w.isalpha() for w in words)):
        if all(word.isalpha() for word in words[:2]):
            parts = stem.replace("-", " ").split()
            if len(parts) >= 3:
                return " ".join(parts[:2])
    return None


def track_title(file_name: str, artist: str) -> str:
    title = clean(file_name, filename=True)
    parts = _PAIR.split(title, maxsplit=1)
    if len(parts) == 2:
        for i in (0, 1):
            if normalized(parts[i]) == normalized(artist):
                return parts[1-i].strip()
    words, prefix = normalized(title).split(), normalized(artist).split()
    if prefix and len(words) > len(prefix):
        if words[:len(prefix)] == prefix:
            return " ".join(words[len(prefix):])
        if words[-len(prefix):] == prefix:
            return " ".join(words[:-len(prefix)])
    return " ".join(title.replace("-", " ").split())


def caption_pair(caption: str | None) -> tuple[str, str]:
    # Only accept an explicitly labelled pair. Never send prose to a search service.
    fields = {}
    for line in (caption or "")[:600].splitlines()[:8]:
        tag = re.fullmatch(r"\s*(?:[🎵🎤🎧🎶]\s*)?(artist|singer|خواننده|مداح|title|track|song|آهنگ|نام آهنگ|عنوان)\s*[:：]\s*(.{1,90})", line, re.I)
        if tag:
            key = "artist" if tag[1].lower() in ("artist", "singer", "خواننده", "مداح") else "title"
            fields[key] = clean(tag[2])
    return fields.get("artist", ""), fields.get("title", "")


@dataclass(frozen=True)
class Track:
    artist: str
    title: str
    album: str = ""


def identify(file, audio=None, tags=None) -> Track:
    caption_artist, caption_title = caption_pair(getattr(file, "description", None))
    sources = [getattr(file, "file_name", ""), getattr(audio, "file_name", "") or ""]
    names = [file.artist, getattr(tags, "artist", None), getattr(audio, "performer", None),
             caption_artist, *(filename_artist(source) for source in sources)]
    artist = next((clean(n) for n in names if useful(clean(n))), "")
    titles = [getattr(tags, "title", None), getattr(audio, "title", None), caption_title, *sources]
    title = next((t for item in titles if item and useful(t := track_title(item, artist))
                  and normalized(t) != normalized(artist)), "")
    return Track(artist, title, clean(getattr(tags, "album", None)))
