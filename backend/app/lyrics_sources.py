"""Bounded text-only provider requests and strict track matching."""
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from collections import OrderedDict
from threading import Lock
from time import monotonic
from html.parser import HTMLParser
import json
import re
from urllib.parse import quote, urlencode, urljoin, urlsplit
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .track_identity import clean, filename_artist, normalized, track_title, usable_lyrics, useful

USER_AGENT = "TelePlay/1.0 (https://github.com/tgmusicrjbz/TelePlay)"
MAX_LYRICS = 50_000


@dataclass(frozen=True)
class SourceLyrics:
    text: str | None
    url: str | None
    artist: str | None = None


def kashoob_url(raw_url: str) -> str:
    parts = urlsplit(raw_url.strip())
    if parts.scheme != "https" or parts.netloc.lower() not in {"kashoob.com", "www.kashoob.com"}:
        raise ValueError("لینک باید از سایت کاشوب باشد.")
    if not re.fullmatch(r"/audio/[A-Za-z0-9]{1,32}(?:/[^/]+)?/?", parts.path):
        raise ValueError("لینک صفحهٔ یک مداحی را وارد کن.")
    return "https://kashoob.com" + quote(parts.path, safe="/%")


@dataclass
class SearchBudget:
    deadline: float
    remaining: int = 4

    def take(self):
        timeout = self.deadline - monotonic()
        if self.remaining <= 0 or timeout < .25:
            raise TimeoutError("Lyrics search budget exhausted")
        self.remaining -= 1
        return min(5, timeout)


_budget = ContextVar("lyrics_budget", default=None)


@contextmanager
def search_budget():
    budget = SearchBudget(monotonic() + 12)
    token = _budget.set(budget)
    try:
        yield budget
    finally:
        _budget.reset(token)


class SourceRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, new_url):
        if urlsplit(request.full_url).hostname == "kashoob.com":
            new_url = kashoob_url(new_url)
        elif (urlsplit(request.full_url).hostname != "lrclib.net" or
              urlsplit(new_url).netloc != "lrclib.net" or urlsplit(new_url).scheme != "https"):
            raise ValueError("Unexpected lyrics provider redirect")
        if budget := _budget.get():
            budget.take()
        return super().redirect_request(request, fp, code, msg, headers, new_url)


# Cache only public search responses, never user-entered lyrics or audio.
# The byte cap bounds memory even when upstream returns long timed texts.
_search_cache = OrderedDict()
_cache_lock = Lock()


def _remember(url, content):
    with _cache_lock:
        _search_cache[url] = (monotonic() + 600, content)
        while len(_search_cache) > 128 or sum(len(v[1]) for v in _search_cache.values()) > 4_000_000:
            _search_cache.popitem(last=False)


def read_source(url: str, content_type: str, limit: int) -> tuple[bytes, str]:
    budget = _budget.get()
    public_html = budget and content_type == "text/html" and url.startswith((
        "https://musictag.ir/", "https://songday.ir/fa/song/", "https://kashoob.com/",
    ))
    cacheable = public_html or url.startswith("https://lrclib.net/api/search?")
    if cacheable:
        with _cache_lock:
            hit = _search_cache.get(url)
            if hit and hit[0] > monotonic() and len(hit[1]) <= limit:
                _search_cache.move_to_end(url)
                return hit[1], url
    request = Request(url, headers={"Accept": content_type, "User-Agent": USER_AGENT})
    try:
        response_context = build_opener(SourceRedirect()).open(request, timeout=budget.take() if budget else 6)
    except HTTPError as exc:
        if not public_html or exc.code != 404:
            raise
        exc.close()
        _remember(url, b"")
        return b"", url
    with response_context as response:
        if response.headers.get_content_type() != content_type:
            raise ValueError("Unexpected lyrics provider content type")
        content = response.read(limit + 1)
        if len(content) > limit:
            raise ValueError("Lyrics provider response is too large")
        if cacheable and 0 < len(content) <= 256_000 and (
            (public_html and response.url == url and b"</html" in content.lower())
            or (not public_html and isinstance(json.loads(content), list))
        ):
            _remember(url, content)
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


def provider_text(row: dict) -> str | None:
    for key in ("syncedLyrics", "plainLyrics"):
        value = row.get(key)
        if not isinstance(value, str) or len(value) > MAX_LYRICS:
            continue
        value = value.replace("\r\n", "\n").strip()
        if key == "syncedLyrics" and not re.search(r"(?m)^\[\d+:[0-5]\d(?:\.\d+)?\].*\w", value):
            continue
        if value and usable_lyrics(value):
            return value
    return None


def plain_key(value: str) -> str:
    return " ".join(re.sub(r"(?m)^(?:\[\d+:\d+(?:[.:]\d+)?\])+", "", value).split())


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
        lyrics = provider_text(row)
        source_id = row.get("id")
        if lyrics and type(source_id) is int and source_id > 0:
            key = plain_key(lyrics)
            if key and (key not in matches or lyrics.startswith("[")):
                matches[key] = SourceLyrics(lyrics, f"https://lrclib.net/api/get/{source_id}")
    return next(iter(matches.values())) if len(matches) == 1 else None


def search_rows(**params) -> list:
    raw, _ = read_source("https://lrclib.net/api/search?" + urlencode(params), "application/json", 2_000_000)
    rows = json.loads(raw)
    if not isinstance(rows, list):
        raise ValueError("Unexpected LRCLIB response")
    return rows[:30]


def match_full_name(rows, title: str, artist: str, duration: int) -> SourceLyrics | None:
    """Recover reversed or misplaced separators only for an inferred artist."""
    expected = normalized(artist + " " + title)
    identities = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        performer, name = row.get("artistName"), row.get("trackName")
        if not isinstance(performer, str) or not isinstance(name, str) or not useful(performer) or not useful(name):
            continue
        if expected not in (normalized(performer + " " + name), normalized(name + " " + performer)):
            continue
        item = match_lrclib([row], name, performer, duration)
        if item:
            identities[(normalized(performer), normalized(name), plain_key(item.text))] = SourceLyrics(
                item.text, item.url, performer)
    return next(iter(identities.values())) if len(identities) == 1 else None


def lookup_lyrics(file_name: str, artist: str, duration: int, *, alternate_title: str | None = None,
                  inferred: bool = False) -> SourceLyrics | None:
    artist = clean(artist)
    title = track_title(file_name, artist)
    if not normalized(title) or not useful(artist):
        return None
    rows = search_rows(track_name=title, artist_name=artist)
    match = match_lrclib(rows, title, artist, duration)
    if match:
        return match
    # Keep a two-request budget. Only try a filename that agrees with the
    # performer. Keep the same strict version checks on both result sets.
    if alternate_title and normalized(alternate_title) != normalized(title):
        title = alternate_title
        candidates = search_rows(track_name=title, artist_name=artist)
    elif rows:
        return match_full_name(rows, title, artist, duration) if inferred else None
    else:
        candidates = search_rows(q=normalized(artist + " " + title))
    if inferred:
        return match_full_name(candidates, title, artist, duration)
    return match_lrclib(candidates, title, artist, duration)
