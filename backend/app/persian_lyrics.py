"""Persian text suggestions. Never follow media links or save unverified versions."""
from html.parser import HTMLParser
import re
from urllib.parse import quote_plus

from .finglish import persian_names, roman_word, words
from .lyrics_sources import MAX_LYRICS, SourceLyrics, read_source
from .track_identity import normalized, useful, version

_TAG = "https://musictag.ir"
_DETAIL = re.compile(r"https://musictag\.ir/details/([0-9]{1,10})/")


def _page(url, parser):
    data, final = read_source(url, "text/html", 256_000)
    if final != url:
        raise ValueError("Unexpected provider URL")
    parser.feed(data.decode("utf-8"))
    parser.close()
    return parser


def _key(text):
    return normalized(text.replace("‌", ""))


class TagSearch(HTMLParser):
    def __init__(self, names):
        super().__init__()
        self.names = names
        self.ids = set()
        self.target = None
        self.label = []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.target = _DETAIL.fullmatch(dict(attrs).get("href") or "")
            self.label = []

    def handle_data(self, data):
        if self.target:
            self.label.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self.target:
            if _key("".join(self.label)) in self.names:
                self.ids.add(self.target[1])
            self.target = None


class TrackPage(HTMLParser):
    """Read only the dedicated lyrics box or the post between cover and credits."""
    def __init__(self, songday=False):
        super().__init__()
        self.songday = songday
        self.heading = []
        self.parts = []
        self.article = self.in_heading = self.active = self.done = False
        self.depth = 0
        self.ignored = None

    def handle_starttag(self, tag, attrs):
        if self.done or self.ignored:
            return
        attrs = dict(attrs)
        if tag in {"script", "style", "noscript", "audio", "video", "iframe", "aside"}:
            self.ignored = tag
        elif tag == ("title" if self.songday else "h1"):
            self.in_heading = True
        elif self.songday:
            if tag == "div" and (self.active or "lyrics-box" in (attrs.get("class") or "").split()):
                self.active = True
                self.depth += 1
        elif tag == "article":
            self.article = True
        elif self.article:
            if tag == "img" and self.heading:
                self.active = True
            if tag in {"h2", "footer"} or "boxdownload" in (attrs.get("class") or "").split():
                self.done = True
        if self.active and tag in {"p", "br"}:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if self.ignored:
            if tag == self.ignored:
                self.ignored = None
            return
        if tag in {"title", "h1"}:
            self.in_heading = False
        if self.songday and self.active and tag == "div":
            self.depth -= 1
            if not self.depth:
                self.done = True
        if not self.songday and self.article and tag == "article":
            self.done = True

    def handle_data(self, data):
        if self.ignored or self.done:
            return
        if self.in_heading:
            self.heading.append(data)
        elif self.active:
            self.parts.append(data)

    def lyrics(self, expected):
        heading = _key("".join(self.heading).split("|")[0])
        if not self.done or heading not in expected:
            return None
        lines = []
        for raw in "".join(self.parts).splitlines():
            line = " ".join(raw.split())
            if not re.search("[آ-ی]", line) or re.search(r"https?://|www\.|@\w", line):
                continue
            if line.startswith(("دانلود ", "متن آهنگ", "متن ترانه", "موزیک تگ", "ترانه روز")):
                continue
            lines.append(line)
        text = "\n".join(lines)
        if len(lines) >= 4 and 60 <= len(text) <= MAX_LYRICS:
            return text


def music_tag(track):
    artists, title = persian_names(track)
    if not all(map(useful, [*artists, title])) or len(artists) > 3 or version(track.title):
        return None
    names = {_key("دانلود آهنگ " + " و ".join(group) + " " + title)
             for group in (artists, artists[::-1])}
    url = _TAG + "/search/" + quote_plus(artists[0] + " " + title)
    hits = _page(url, TagSearch(names)).ids
    if len(hits) != 1:
        return None
    url = f"{_TAG}/details/{hits.pop()}/"
    text = _page(url, TrackPage()).lyrics(names)
    return SourceLyrics(text, url) if text else None


def songday(track):
    artists, title = persian_names(track)
    if not all(map(useful, [*artists, title])) or len(artists) != 1 or version(track.title):
        return None
    slug = "-".join(roman_word(w) for w in words(track.artist + " " + track.title))
    if not re.fullmatch(r"[a-z0-9-]{3,160}", slug):
        return None
    url = f"https://songday.ir/fa/song/{slug}/"
    names = {_key(f"دانلود آهنگ {artists[0]} {title}")}
    text = _page(url, TrackPage(songday=True)).lyrics(names)
    return SourceLyrics(text, url) if text else None
