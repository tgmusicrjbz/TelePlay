"""Public Castbox episode and channel extraction for link imports."""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import ipaddress
import json
from pathlib import Path
import re
import shutil
import socket
import tempfile
from urllib.parse import parse_qs, unquote, urlencode, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

_PERMUTATION = (24, 13, 4, 19, 6, 0, 8, 21, 25, 7, 28, 1, 15, 31, 10, 9, 17, 18, 22, 11, 27, 23, 2, 26, 12, 5, 29, 14, 20, 30, 16, 3)
_HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Accept": "application/json",
    "Referer": "https://castbox.fm/",
}
_MAX_EPISODES = 250
_MAX_BYTES = 200 * 1024 * 1024


def normalize_url(url: str) -> str:
    """Remove chat/Markdown wrappers without losing parentheses in episode slugs."""
    value = str(url).strip().split("](", 1)[0]
    value = value.replace(r"\(", "(").replace(r"\)", ")")
    value = value.rstrip(".,;!?]}>\"'")
    while value.endswith(")") and value.count(")") > value.count("("):
        value = value[:-1]
    return value


def _public_media_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("نشانی فایل این قسمت Castbox معتبر نیست.")
    hostname = parsed.hostname.lower()
    if hostname == "localhost" or hostname.endswith((".localhost", ".local")):
        raise ValueError("نشانی فایل Castbox باید عمومی باشد.")
    try:
        literal = ipaddress.ip_address(hostname)
    except ValueError:
        literal = None
    if literal is not None and not literal.is_global:
        raise ValueError("نشانی فایل Castbox باید عمومی باشد.")
    proxy_range = ipaddress.ip_network("198.18.0.0/15")
    for address in socket.getaddrinfo(parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM):
        resolved = ipaddress.ip_address(address[4][0])
        if not resolved.is_global and not (literal is None and resolved in proxy_range):
            raise ValueError("نشانی فایل Castbox باید عمومی باشد.")


class _PublicMediaRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        _public_media_url(new_url)
        return super().redirect_request(request, response, code, message, headers, new_url)


def _api(path: str, **params: object) -> dict:
    values = {**params, "r": 1, "raw": 1, "web": 1}
    query = urlencode(sorted(values.items()))
    day = datetime.now(timezone.utc).strftime("%Y%m%d")
    digest = hashlib.md5(f"{query}evst{day}".encode()).hexdigest()
    nonce = "".join(digest[index] for index in _PERMUTATION)
    request = Request(f"https://everest.castbox.fm/data/{path}?{query}&m={day}&n={nonce}", headers=_HEADERS)
    with urlopen(request, timeout=20) as response:
        payload = json.load(response)
    data = payload.get("data") if isinstance(payload, dict) else None
    if payload.get("code") != 0 or not isinstance(data, dict):
        raise ValueError("اطلاعات عمومی Castbox دریافت نشد.")
    return data


def _ids(url: str) -> tuple[str | None, str | None]:
    url = normalize_url(url)
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or (parsed.hostname or "").lower() not in {"castbox.fm", "www.castbox.fm", "d.castbox.fm"}:
        raise ValueError("لینک Castbox معتبر نیست.")
    if parsed.hostname == "d.castbox.fm":
        target = parse_qs(parsed.query).get("link", [""])[0]
        return _ids(target)
    path = parsed.path
    episode = re.search(r"-id(?P<cid>\d+)-id(?P<eid>\d+)(?:/|$)", path)
    if episode:
        return episode.group("cid"), episode.group("eid")
    player = re.search(r"/app/castbox/player/id(?P<cid>\d+)(?:/id(?P<eid>\d+))?", path)
    if player:
        return player.group("cid"), player.group("eid")
    channel = re.search(r"/channel/[^/?#]*-id(?P<cid>\d+)(?:/|$)", path)
    if channel:
        return channel.group("cid"), None
    channel_id = re.fullmatch(r"/(?:channel/id|channel/|ch/|va/|vh/)(\d+)/?", path)
    if channel_id:
        return channel_id.group(1), None
    simple = re.fullmatch(r"/(?:ep|vi)/(?P<eid>\d+)/?", path)
    if simple:
        return None, simple.group("eid")
    if re.fullmatch(r"/x/[A-Za-z0-9]+/?", path):
        with urlopen(Request(url, headers={"User-Agent": _HEADERS["User-Agent"]}), timeout=15) as response:
            target = response.url
        if target != url:
            return _ids(target)
    raise ValueError("لینک قسمت یا کانال Castbox شناخته نشد.")


def title_from_url(url: str) -> str | None:
    """Use the human-readable slug while Castbox's metadata API is unavailable."""
    parsed = urlparse(normalize_url(url))
    if (parsed.hostname or "").lower() not in {"castbox.fm", "www.castbox.fm"}:
        return None
    match = re.match(r"/(?:episode|channel)/(.+?)(?:-id\d+(?:-id\d+)?)?/?$", parsed.path)
    if not match:
        return None
    slug = unquote(match.group(1)).replace("-", " ")
    title = " ".join(slug.split()).strip()
    return title[:300] or None


def episode(url: str) -> dict:
    _, eid = _ids(url)
    if not eid:
        raise ValueError("برای دانلود تکی، لینک یک قسمت Castbox را بفرست.")
    data = _api("episode/v4", eid=eid)
    if not data.get("url") or data.get("private"):
        raise ValueError("این قسمت Castbox فایل عمومی قابل دریافت ندارد.")
    return data


def collection(url: str) -> tuple[str | None, list[dict]]:
    cid, eid = _ids(url)
    if eid or not cid:
        return None, []
    channel = _api("channel/v3", cid=cid)
    listing = _api("episode_list/v2", cid=cid, limit=_MAX_EPISODES)
    entries = []
    for item in listing.get("episode_list") or []:
        episode_id = item.get("eid")
        if not episode_id or not item.get("url") or item.get("private"):
            continue
        entries.append({"url": f"https://castbox.fm/ep/{episode_id}", "title": str(item.get("title") or "قسمت Castbox"), "author": str(item.get("author") or channel.get("author") or ""), "media_url": str(item["url"]), "video": bool(item.get("video"))})
    if not entries:
        raise ValueError("قسمت عمومی قابل دریافت در این کانال Castbox پیدا نشد.")
    return str(channel.get("title") or "کانال Castbox"), entries


def metadata(url: str) -> tuple[str, str | None]:
    cid, eid = _ids(url)
    try:
        data = _api("episode/v4", eid=eid) if eid else _api("channel/v3", cid=cid)
    except (OSError, TimeoutError, ValueError):
        fallback = title_from_url(url)
        if not fallback:
            raise
        return fallback, None
    return str(data.get("title") or "Castbox"), str(data.get("author") or "").strip() or None


def download(url: str, source: dict | None = None) -> list[dict]:
    data = source if source and source.get("media_url") else episode(url)
    media_url = str(data.get("media_url") or data.get("url") or "")
    parsed = urlparse(media_url)
    _public_media_url(media_url)
    temp_dir = Path(tempfile.mkdtemp(prefix="komod-castbox-"))
    try:
        suffix = Path(parsed.path).suffix.lower()
        if suffix not in {".mp3", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".mp4"}:
            suffix = ".mp4" if data.get("video") else ".mp3"
        path = temp_dir / f"episode{suffix}"
        request = Request(media_url, headers={"User-Agent": _HEADERS["User-Agent"]})
        with build_opener(_PublicMediaRedirects()).open(request, timeout=45) as response, path.open("wb") as output:
            size = 0
            while chunk := response.read(1024 * 1024):
                size += len(chunk)
                if size > _MAX_BYTES:
                    raise ValueError("فایل Castbox از سقف ۲۰۰ مگابایت بزرگ‌تر است.")
                output.write(chunk)
        if not size:
            raise ValueError("فایل Castbox خالی بود.")
        return [{"message": None, "local_path": str(path), "temp_dir": str(temp_dir), "title": str(data.get("title") or "قسمت Castbox")[:220], "author": str(data.get("author") or "").strip() or None, "type": "video" if data.get("video") else "audio", "source_url": url}]
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise
