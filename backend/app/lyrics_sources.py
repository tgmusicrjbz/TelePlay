"""Read text from a Kashoob track page or match a track against LRCLIB."""
from dataclasses import dataclass
from html.parser import HTMLParser
import json
from pathlib import PurePath
import re
import unicodedata
from urllib.parse import quote, urlencode, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


USER_AGENT = "TelePlay/1.0 (https://github.com/tgmusicrjbz/TelePlay)"
MAX_LYRICS = 50_000


@dataclass(frozen=True)
class SourceLyrics:
    text: str | None
    url: str


def kashoob_url(raw_url: str) -> str:
    parts = urlsplit(raw_url.strip())
    if parts.scheme != "https" or parts.netloc.lower() not in {"kashoob.com", "www.kashoob.com"}:
        raise ValueError("لینک باید از سایت کاشوب باشد.")
    if not re.fullmatch(r"/audio/[A-Za-z0-9]{1,32}(?:/[^/]+)?/?", parts.path):
        raise ValueError("لینک صفحهٔ یک مداحی را وارد کن.")
    return "https://kashoob.com" + quote(parts.path, safe="/%")


class SourceRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, new_url):
        if urlsplit(request.full_url).hostname == "kashoob.com":
            new_url = kashoob_url(new_url)
        elif urlsplit(new_url).netloc != "lrclib.net" or urlsplit(new_url).scheme != "https":
            raise ValueError("Unexpected lyrics provider redirect")
        return super().redirect_request(request, fp, code, msg, headers, new_url)


def read_source(url: str, content_type: str, limit: int) -> tuple[bytes, str]:
    request = Request(url, headers={"Accept": content_type, "User-Agent": USER_AGENT})
    with build_opener(SourceRedirect()).open(request, timeout=6) as response:
        if response.headers.get_content_type() != content_type:
            raise ValueError("Unexpected lyrics provider content type")
        content = response.read(limit + 1)
        if len(content) > limit:
            raise ValueError("Lyrics provider response is too large")
        return content, response.url


class KashoobText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.depth = 0
        self.found = False
        self.parts: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "div":
            if self.depth:
                self.depth += 1
            elif not self.found and "body-content" in (dict(attrs).get("class") or "").split():
                self.found = True
                self.depth = 1
        if self.depth and tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if self.depth and tag in {"div", "p"}:
            self.parts.append("\n\n")
        if self.depth and tag == "div":
            self.depth -= 1

    def handle_data(self, data):
        if self.depth:
            self.parts.append(data)

    def lyrics(self) -> str | None:
        paragraphs = []
        for block in re.split(r"\n[ \t\r]*\n", "".join(self.parts)):
            paragraph = "\n".join(line.strip() for line in block.splitlines() if line.strip())
            if paragraph and not paragraph.startswith(("دانلود", "کپی و استفاده از متن")):
                paragraphs.append(paragraph)
        return "\n\n".join(paragraphs)[:MAX_LYRICS] or None


def fetch_kashoob_lyrics(url: str) -> SourceLyrics:
    url = kashoob_url(url)
    page, final_url = read_source(url, "text/html", 1_000_000)
    final_url = kashoob_url(final_url)
    if urlsplit(final_url).path.split("/")[2] != urlsplit(url).path.split("/")[2]:
        raise ValueError("Kashoob returned a different track")
    parser = KashoobText()
    parser.feed(page.decode("utf-8", errors="replace"))
    parser.close()
    return SourceLyrics(parser.lyrics(), final_url)


def normalized(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).casefold().translate(str.maketrans("كيى", "کیی"))
    return " ".join("".join(c if c.isalnum() else " " for c in value if not unicodedata.combining(c)).split())


def filename_artist(file_name: str) -> str | None:
    """Prefer explicit pairs. For bitrate slugs try a two-part performer.
    The provider must independently confirm artist, title and duration.
    """
    stem = PurePath(file_name).stem.replace("_", " ").strip()
    stem = re.sub(r"^\d{1,3}[. -]+", "", stem)
    slug = re.fullmatch(r"([^\W\d_]+)-([^\W\d_]+)-.+-(?:128|192|256|320)(?:kbps)?", stem, re.I)
    if slug:
        return " ".join(slug.groups())
    parts = re.split(r"\s+[-–—]\s+", stem)
    if len(parts) == 2 and all(normalized(part) for part in parts) and not parts[0].isdigit():
        return parts[0].strip()
    return None


def track_title(file_name: str, artist: str) -> str:
    path = PurePath(file_name)
    title = (path.stem if path.suffix.lower() in {
        ".mp3", ".flac", ".m4a", ".aac", ".wav", ".ogg", ".opus", ".wma", ".aiff", ".m4b",
    } else path.name).strip()
    title = title.replace("_", " ")
    title = re.sub(r"\s*[-(\[]?\s*(?:128|192|256|320)\s*kbps[)\]]?\s*$", "", title, flags=re.I)
    title = re.sub(r"^\d{1,3}[. -]+(?=.+\s+[-–—]\s+|.+-(?:128|192|256|320)$)", "", title)
    title = re.sub(r"-(?:128|192|256|320)$", "", title)
    parts = re.split(r"\s+[-–—]\s+", title, maxsplit=1)
    if len(parts) == 2 and normalized(parts[1]) == normalized(artist):
        return parts[0].strip()
    if len(parts) == 2 and normalized(parts[0]) == normalized(artist):
        return parts[1].strip()
    if "-" in title:
        words = normalized(title).split()
        prefix = normalized(artist).split()
        if prefix and words[:len(prefix)] == prefix and len(words) > len(prefix):
            return " ".join(words[len(prefix):])
        return title.replace("-", " ").strip()
    return title


class KashoobSearch(HTMLParser):
    def __init__(self):
        super().__init__()
        self.depth = 0
        self.meta_depth = 0
        self.url = ""
        self.title = ""
        self.meta: list[str] = []
        self.results: list[tuple[str, str, str]] = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = (attrs.get("class") or "").split()
        if tag == "div":
            if not self.depth and "content-item" in classes:
                self.depth = 1
                self.url = self.title = ""
                self.meta = []
            elif self.depth:
                self.depth += 1
                if "meta" in classes:
                    self.meta_depth = self.depth
        if self.depth and tag == "a" and not self.url and attrs.get("title") and attrs.get("href"):
            try:
                self.url = kashoob_url(urljoin("https://kashoob.com", attrs["href"]))
            except ValueError:
                return
            self.title = attrs["title"]

    def handle_data(self, data):
        if self.meta_depth:
            self.meta.append(data)

    def handle_endtag(self, tag):
        if tag != "div" or not self.depth:
            return
        if self.depth == self.meta_depth:
            self.meta_depth = 0
        self.depth -= 1
        if not self.depth and self.url:
            performer = "".join(self.meta).strip().split(" . ", 1)[0]
            self.results.append((self.url, self.title, performer))


def find_kashoob_lyrics(links: list[str], title: str, performer: str) -> SourceLyrics | None:
    candidates = {}
    for link in links:
        try:
            url = kashoob_url(link)
        except ValueError:
            continue
        candidates[urlsplit(url).path.split("/")[2]] = url
    if len(candidates) == 1:
        return fetch_kashoob_lyrics(next(iter(candidates.values())))
    if not normalized(title) or not normalized(performer):
        return None

    query = urlencode({"q": title[:200]})
    page, _ = read_source(f"https://kashoob.com/search?{query}", "text/html", 1_000_000)
    search = KashoobSearch()
    search.feed(page.decode("utf-8", errors="replace"))
    search.close()
    matches = {
        urlsplit(url).path.split("/")[2]: url
        for url, name, artist in search.results
        if normalized(name) == normalized(title) and normalized(artist) == normalized(performer)
    }
    if candidates:
        matches = {key: url for key, url in matches.items() if key in candidates}
    return fetch_kashoob_lyrics(next(iter(matches.values()))) if len(matches) == 1 else None


def match_lrclib(rows: list, title: str, artist: str, duration: int) -> SourceLyrics | None:
    matches: dict[str, SourceLyrics] = {}
    for row in rows:
        if not isinstance(row, dict) or row.get("instrumental") is not False:
            continue
        name, performer, seconds = (row.get(key) for key in ("trackName", "artistName", "duration"))
        if not isinstance(name, str) or not isinstance(performer, str) or type(seconds) not in {int, float}:
            continue
        if normalized(name) != normalized(title) or normalized(performer) != normalized(artist):
            continue
        if not abs(seconds - duration) <= 2:
            continue
        lyrics = row.get("plainLyrics")
        if not isinstance(lyrics, str) or not lyrics.strip():
            synced = row.get("syncedLyrics")
            lyrics = re.sub(r"(?m)^(?:\[\d+:\d+(?:[.:]\d+)?\])+", "", synced) if isinstance(synced, str) else ""
        lyrics = lyrics.replace("\r\n", "\n").strip()
        source_id = row.get("id")
        if 0 < len(lyrics) <= MAX_LYRICS and type(source_id) is int and source_id > 0:
            matches.setdefault(lyrics, SourceLyrics(lyrics, f"https://lrclib.net/api/get/{source_id}"))
    return next(iter(matches.values())) if len(matches) == 1 else None


def lookup_lyrics(file_name: str, artist: str, duration: int, *, alternate_title: str | None = None) -> SourceLyrics | None:
    title = track_title(file_name, artist)
    if not normalized(title) or not normalized(artist):
        return None
    query = urlencode({"track_name": title, "artist_name": artist})
    raw, _ = read_source(f"https://lrclib.net/api/search?{query}", "application/json", 2_000_000)
    rows = json.loads(raw)
    if not isinstance(rows, list):
        raise ValueError("Unexpected LRCLIB response")
    match = match_lrclib(rows, title, artist, duration)
    if match:
        return match
    # Keep a two-request budget. Only try a filename that agrees with the
    # performer. Keep the same strict version checks on both result sets.
    if alternate_title and normalized(alternate_title) != normalized(title):
        title = alternate_title
        query = urlencode({"track_name": title, "artist_name": artist})
    elif rows:
        return None
    else:
        query = urlencode({"q": normalized(artist + " " + title)})
    raw, _ = read_source(f"https://lrclib.net/api/search?{query}", "application/json", 2_000_000)
    candidates = json.loads(raw)
    return match_lrclib(candidates, title, artist, duration) if isinstance(candidates, list) else None
