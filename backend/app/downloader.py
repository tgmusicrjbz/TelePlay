"""FIFO background importer for supported public media links."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import json
import logging
import mimetypes
from pathlib import Path
import re
import shutil
import tempfile
import time
import uuid
from datetime import datetime, timedelta
from html.parser import HTMLParser
from urllib.parse import quote, urlencode, urlparse
from urllib.request import Request, urlopen

from pyrogram import Client
from pyrogram.errors import Timeout
from pyrogram.types import InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo
from sqlalchemy import select

from .auth import create_telegram_login_token
from .config import get_settings
from .database import async_session
from .models import AppSetting, File, FileActivity, Folder, TelegramDestination, User
from .link_captions import render_link_caption
from .processing_jobs import create_job, delete_job, load_jobs, update_job
from .services import sanitize_filename, select_best_thumbnail
from . import telegram
from .bot_messages import bot_message

logger = logging.getLogger(__name__)
settings = get_settings()

PINTEREST_MAX_BYTES = 200 * 1024 * 1024
PINTEREST_PAGE_MAX_BYTES = 2 * 1024 * 1024


def classify_import_url(url: str) -> str | None:
    """Return the supported platform for an absolute public URL."""
    try:
        parsed = urlparse(url.strip())
        host = (parsed.hostname or "").lower().rstrip(".")
        if parsed.scheme not in {"http", "https"}:
            return None
        if host == "youtu.be" or host == "youtube.com" or host.endswith(".youtube.com"):
            return "youtube"
        if host == "instagram.com" or host.endswith(".instagram.com"):
            return "instagram"
        if host == "pin.it" or host == "pinterest.com" or host.endswith(".pinterest.com"):
            return "pinterest"
        if host in {"castbox.fm", "www.castbox.fm", "d.castbox.fm"}:
            return "castbox"
    except ValueError:
        pass
    return None


def _validate_pinterest_pin_url(url: str) -> str:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower().rstrip(".")
    if not (host == "pinterest.com" or host.endswith(".pinterest.com")):
        raise ValueError("لینک کوتاه پینترست به یک صفحه معتبر پینترست نرسید.")
    if not re.search(r"/pin/[^/?#]+", parsed.path, re.IGNORECASE):
        raise ValueError("فعلاً فقط لینک یک پین پشتیبانی می‌شود؛ لینک برد یا مجموعه قابل دریافت نیست.")
    return url


class _PinterestMetaParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.values: dict[str, str] = {}
        self._json_ld_chunks: list[str] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        normalized_tag = tag.casefold()
        attributes = {str(key).casefold(): str(value or "") for key, value in attrs}
        if normalized_tag == "script" and attributes.get("type", "").casefold() == "application/ld+json":
            self._json_ld_chunks = []
            return
        if normalized_tag != "meta":
            return
        key = (attributes.get("property") or attributes.get("name") or "").casefold()
        content = attributes.get("content", "").strip()
        if key and content and key not in self.values:
            self.values[key] = content

    def handle_data(self, data: str) -> None:
        if self._json_ld_chunks is not None:
            self._json_ld_chunks.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag.casefold() != "script" or self._json_ld_chunks is None:
            return
        raw = "".join(self._json_ld_chunks).strip()
        self._json_ld_chunks = None
        if not raw:
            return
        try:
            payload = json.loads(raw)
        except (TypeError, ValueError):
            return
        entries = payload if isinstance(payload, list) else [payload]
        for entry in entries:
            if not isinstance(entry, dict) or str(entry.get("@type") or "").casefold() != "videoobject":
                continue
            content_url = str(entry.get("contentUrl") or "").strip()
            host = (urlparse(content_url).hostname or "").lower().rstrip(".")
            if content_url and (host == "pinimg.com" or host.endswith(".pinimg.com")):
                self.values.setdefault("pinterest:video", content_url)
            title = str(entry.get("name") or "").strip()
            if title:
                self.values.setdefault("pinterest:title", title)
            creator = entry.get("creator") or {}
            if isinstance(creator, dict) and str(creator.get("name") or "").strip():
                self.values.setdefault("pinterest:author", str(creator["name"]).strip())


class _QuietYTDLPLogger:
    """Keep expected image-Pin extraction misses out of production stderr."""
    def debug(self, message: str) -> None:
        logger.debug("yt-dlp: %s", message)

    info = debug
    warning = debug
    error = debug


def _read_pinterest_page(url: str) -> tuple[str, dict[str, str]]:
    request = Request(url, headers={
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml",
    })
    with urlopen(request, timeout=25) as response:
        final_url = _validate_pinterest_pin_url(response.geturl())
        body = response.read(PINTEREST_PAGE_MAX_BYTES)
    parser = _PinterestMetaParser()
    parser.feed(body.decode("utf-8", errors="ignore"))
    return final_url, parser.values


def _pinterest_pin_data(url: str) -> dict:
    """Read the public Pin resource used by Pinterest's own web client."""
    match = re.search(r"/pin/(?:[\w-]+--)?(?P<id>\d+)", urlparse(url).path, re.IGNORECASE)
    if not match:
        raise ValueError("شناسه این پین پیدا نشد.")
    options = json.dumps({"options": {"field_set_key": "unauth_react_main_pin", "id": match.group("id")}})
    endpoint = "https://www.pinterest.com/resource/PinResource/get/?" + urlencode({"data": options})
    request = Request(endpoint, headers={
        "User-Agent": "Mozilla/5.0 Komod/1.0",
        "Accept": "application/json",
        "X-Pinterest-PWS-Handler": "www/[username].js",
    })
    with urlopen(request, timeout=25) as response:
        payload = json.loads(response.read().decode("utf-8"))
    data = ((payload.get("resource_response") or {}).get("data") or {})
    if not isinstance(data, dict) or not data:
        raise RuntimeError("پاسخ پینترست اطلاعات این پین را نداشت.")
    return data


def _pinterest_video_url(data: dict) -> str | None:
    video_lists: list[dict] = []
    regular = ((data.get("videos") or {}).get("video_list") or {})
    if isinstance(regular, dict):
        video_lists.append(regular)
    for page in ((data.get("story_pin_data") or {}).get("pages") or []):
        for block in (page.get("blocks") or []) if isinstance(page, dict) else []:
            video_list = (((block.get("video") or {}).get("video_list")) if isinstance(block, dict) else None) or {}
            if isinstance(video_list, dict):
                video_lists.append(video_list)
    # Pinterest has changed the nesting of Idea Pin blocks several times.
    # Walk the public resource as well so a valid MP4 is not missed merely
    # because it moved below a newer block/container key.
    pending: list[object] = [data]
    visited: set[int] = set()
    while pending:
        current = pending.pop()
        if isinstance(current, dict):
            identity = id(current)
            if identity in visited:
                continue
            visited.add(identity)
            nested_list = current.get("video_list")
            if isinstance(nested_list, dict):
                video_lists.append(nested_list)
            pending.extend(current.values())
        elif isinstance(current, list):
            pending.extend(current)
    candidates: list[tuple[int, str]] = []
    for video_list in video_lists:
        for format_data in video_list.values():
            if not isinstance(format_data, dict):
                continue
            candidate = str(format_data.get("url") or "").strip()
            if not candidate or ".m3u8" in candidate.lower():
                continue
            parsed = urlparse(candidate)
            if not (parsed.hostname or "").lower().endswith(".pinimg.com"):
                continue
            score = int(format_data.get("width") or 0) * int(format_data.get("height") or 0)
            candidates.append((score, candidate))
    return max(candidates, default=(0, None), key=lambda item: item[0])[1]


def _pinterest_image_url(data: dict) -> str | None:
    candidates: list[tuple[int, str]] = []
    for image_data in (data.get("images") or {}).values():
        if not isinstance(image_data, dict):
            continue
        candidate = str(image_data.get("url") or "").strip()
        if not candidate or not (urlparse(candidate).hostname or "").lower().endswith(".pinimg.com"):
            continue
        score = int(image_data.get("width") or 0) * int(image_data.get("height") or 0)
        candidates.append((score, candidate))
    return max(candidates, default=(0, None), key=lambda item: item[0])[1]


def _pinterest_title_and_author(data: dict, fallback: str) -> tuple[str, str | None]:
    title = sanitize_filename(str(data.get("title") or data.get("grid_title") or data.get("seo_description") or fallback).splitlines()[0])[:220]
    attribution = data.get("closeup_attribution") or {}
    author = _clean_source_author(attribution.get("full_name") if isinstance(attribution, dict) else None)
    return title or fallback, author


def _download_public_media(url: str, directory: Path, stem: str, max_bytes: int = PINTEREST_MAX_BYTES) -> Path:
    media_host = (urlparse(url).hostname or "").lower().rstrip(".")
    if not (media_host == "pinimg.com" or media_host.endswith(".pinimg.com") or media_host == "pinterest.com" or media_host.endswith(".pinterest.com")):
        raise RuntimeError("نشانی رسانه این پین معتبر نیست.")
    request = Request(url, headers={"User-Agent": "Mozilla/5.0 Komod/1.0", "Referer": "https://www.pinterest.com/"})
    with urlopen(request, timeout=45) as response:
        final_host = (urlparse(response.geturl()).hostname or "").lower().rstrip(".")
        if not (final_host == "pinimg.com" or final_host.endswith(".pinimg.com") or final_host == "pinterest.com" or final_host.endswith(".pinterest.com")):
            raise RuntimeError("تغییر مسیر رسانه پین معتبر نبود.")
        size = int(response.headers.get("Content-Length") or 0)
        if size and size > max_bytes:
            raise RuntimeError("حجم این پین از سقف ۲۰۰ مگابایت بیشتر است.")
        content_type = (response.headers.get_content_type() or "application/octet-stream").lower()
        source_extension = Path(urlparse(response.geturl()).path).suffix.casefold()
        media_extensions = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".mp4", ".webm", ".mov", ".m4v"}
        # Pinterest's CDN intermittently labels the same immutable MP4 as an
        # octet stream. The host has already been allow-listed above, so its
        # media extension is a safe and more stable fallback than rejecting it.
        if not (content_type.startswith("image/") or content_type.startswith("video/") or source_extension in media_extensions):
            raise RuntimeError("پاسخ پینترست فایل تصویری یا ویدیویی نبود.")
        extension = source_extension if source_extension in media_extensions else mimetypes.guess_extension(content_type) or ".bin"
        if extension == ".jpe":
            extension = ".jpg"
        target = directory / f"{stem}{extension[:8]}"
        total = 0
        with target.open("wb") as output:
            while chunk := response.read(1024 * 1024):
                total += len(chunk)
                if total > max_bytes:
                    raise RuntimeError("حجم این پین از سقف ۲۰۰ مگابایت بیشتر است.")
                output.write(chunk)
    return target


def _download_pinterest(url: str) -> list[dict]:
    """Download one public Pinterest Pin without cookies or account access."""
    temp_dir = Path(tempfile.mkdtemp(prefix="komod-pinterest-"))
    try:
        source_host = (urlparse(url).hostname or "").lower().rstrip(".")
        page_meta: dict[str, str] = {}
        if source_host == "pin.it":
            canonical_url, page_meta = _read_pinterest_page(url)
        else:
            canonical_url = _validate_pinterest_pin_url(url)
        title = sanitize_filename(page_meta.get("pinterest:title") or page_meta.get("og:title") or "پین پینترست")[:220]
        author: str | None = _clean_source_author(page_meta.get("pinterest:author"))
        local_path: Path | None = None
        media_type = "video"
        pin_data: dict | None = None
        # Short share pages can contain the actual VideoObject while the old
        # unauthenticated PinResource endpoint reports the same Idea Pin as a
        # static cover. Prefer the page's explicit MP4 in that case.
        page_video = page_meta.get("pinterest:video")
        if page_video:
            try:
                local_path = _download_public_media(page_video, temp_dir, "pinterest")
            except Exception:
                logger.debug("Pinterest page MP4 was temporarily unavailable; trying extractors", exc_info=True)
        try:
            pin_data = _pinterest_pin_data(canonical_url)
            resource_title, resource_author = _pinterest_title_and_author(pin_data, title)
            title = title if page_meta.get("pinterest:title") else resource_title
            author = author or resource_author
            if local_path is None:
                video_url = _pinterest_video_url(pin_data)
                if video_url:
                    local_path = _download_public_media(video_url, temp_dir, "pinterest")
                    media_type = "video"
                elif not pin_data.get("is_video") and not page_video:
                    image_url = _pinterest_image_url(pin_data)
                    if image_url:
                        local_path = _download_public_media(image_url, temp_dir, "pinterest")
                        media_type = "image"
        except Exception:
            logger.debug("Pinterest public resource was unavailable; trying yt-dlp", exc_info=True)

        if local_path is None:
            try:
                from yt_dlp import YoutubeDL
                options = {
                    "quiet": True, "no_warnings": True, "noplaylist": True,
                    "noprogress": True, "logger": _QuietYTDLPLogger(),
                    "format": "best[filesize<200M]/best",
                    "outtmpl": str(temp_dir / "%(id)s.%(ext)s"),
                    "max_filesize": PINTEREST_MAX_BYTES,
                    "socket_timeout": 30, "retries": 2,
                }
                with YoutubeDL(options) as downloader:
                    info = downloader.extract_info(canonical_url, download=True) or {}
                    candidate = Path(downloader.prepare_filename(info))
                    local_path = candidate if candidate.exists() else next((path for path in temp_dir.iterdir() if path.is_file()), None)
                    title = sanitize_filename(str(info.get("title") or info.get("description") or title).splitlines()[0])[:220]
                    author = _clean_source_author(info.get("uploader") or info.get("creator") or info.get("uploader_id"))
            except Exception:
                logger.debug("Pinterest yt-dlp extraction was unavailable", exc_info=True)

        if local_path is None:
            # A Pinterest page's OpenGraph media is usually a cover image even
            # for a video Pin. Ask the Pin resource itself before choosing a
            # fallback, otherwise a temporary yt-dlp error silently saves the
            # wrong media type.
            pin_data = pin_data or _pinterest_pin_data(canonical_url)
            title, api_author = _pinterest_title_and_author(pin_data, title)
            author = author or api_author
            video_url = _pinterest_video_url(pin_data)
            if video_url:
                media_type = "video"
                local_path = _download_public_media(video_url, temp_dir, "pinterest")
            elif pin_data.get("is_video") or page_video:
                raise RuntimeError("ویدیوی این پین در دسترس نیست؛ کمی بعد دوباره امتحان کن.")
            else:
                image_url = _pinterest_image_url(pin_data)
                if not image_url:
                    raise RuntimeError("رسانه قابل دریافت در این پین پیدا نشد؛ ممکن است خصوصی یا محدود شده باشد.")
                media_type = "image"
                local_path = _download_public_media(image_url, temp_dir, "pinterest")
        elif local_path.suffix.casefold() in {".jpg", ".jpeg", ".png", ".webp", ".gif"}:
            # A video Pin must never degrade to its OpenGraph cover. If the
            # public resource identified it as video, surface a retryable error
            # instead of silently saving the wrong file.
            if page_video or (pin_data and pin_data.get("is_video")):
                local_path.unlink(missing_ok=True)
                raise RuntimeError("فایل ویدیویی این پین آماده نشد؛ کاور عکس ذخیره نشد. کمی بعد دوباره امتحان کن.")
            media_type = "image"

        return [{
            "message": None, "local_path": str(local_path), "temp_dir": str(temp_dir),
            "title": title or "پین پینترست", "type": media_type, "author": author,
            "source_url": canonical_url,
        }]
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise


def _download_instagram_direct(url: str, quality: str = "auto") -> list[dict]:
    """Download public Instagram media directly when the helper bot fails.

    This deliberately runs only as the final retry.  It keeps the normal bot
    path fast while giving Reels and public video posts an independent route.
    """
    temp_dir = Path(tempfile.mkdtemp(prefix="komod-instagram-"))
    try:
        from yt_dlp import YoutubeDL

        audio_mode = str(quality).casefold() == "audio"
        height = int(quality) if str(quality).isdigit() else None
        if audio_mode:
            format_selector = "bestaudio/best"
        elif height:
            format_selector = f"bestvideo[height<={height}]+bestaudio/best[height<={height}]/best"
        else:
            format_selector = "bestvideo+bestaudio/best"
        options = {
            "quiet": True,
            "no_warnings": True,
            "noprogress": True,
            "logger": _QuietYTDLPLogger(),
            "format": format_selector,
            "outtmpl": str(temp_dir / "%(autonumber)03d-%(id)s.%(ext)s"),
            "merge_output_format": "mp4",
            "socket_timeout": 30,
            "retries": 3,
            "fragment_retries": 3,
            "extractor_retries": 3,
        }
        with YoutubeDL(options) as downloader:
            info = downloader.extract_info(url, download=True) or {}

        ignored_suffixes = {".part", ".ytdl", ".json", ".description", ".vtt", ".srt"}
        paths = sorted(
            path for path in temp_dir.iterdir()
            if path.is_file() and path.suffix.casefold() not in ignored_suffixes
        )
        if not paths:
            raise RuntimeError("روش مستقیم هم فایل قابل دریافت پیدا نکرد.")

        entries = [entry for entry in (info.get("entries") or []) if isinstance(entry, dict)]
        root_title = str(info.get("title") or info.get("description") or "پست اینستاگرام").splitlines()[0]
        root_author = _clean_source_author(info.get("uploader") or info.get("channel") or info.get("uploader_id"))
        results: list[dict] = []
        for index, path in enumerate(paths):
            entry = entries[index] if index < len(entries) else info
            mime = (mimetypes.guess_type(path.name)[0] or "").casefold()
            if audio_mode or mime.startswith("audio/"):
                media_type = "audio"
            elif mime.startswith("image/"):
                media_type = "image"
            else:
                media_type = "video"
            entry_title = str(entry.get("title") or entry.get("description") or root_title).splitlines()[0]
            results.append({
                "message": None,
                "local_path": str(path),
                "temp_dir": str(temp_dir),
                "title": sanitize_filename(entry_title or "پست اینستاگرام")[:220],
                "type": media_type,
                "author": _clean_source_author(entry.get("uploader") or entry.get("channel") or entry.get("uploader_id")) or root_author,
                "source_url": url,
            })
        return results
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise


def _download_youtube_direct(url: str, quality: str = "480") -> list[dict]:
    """Download one public YouTube item on this server without a helper bot."""
    temp_dir = Path(tempfile.mkdtemp(prefix="komod-youtube-"))
    try:
        from yt_dlp import YoutubeDL
        audio_mode = str(quality).casefold() == "audio"
        height = int(quality) if str(quality).isdigit() else None
        selector = "bestaudio/best" if audio_mode else (f"bestvideo[height<={height}]+bestaudio/best[height<={height}]/best" if height else "bestvideo+bestaudio/best")
        options = {
            "quiet": True, "no_warnings": True, "noprogress": True,
            "logger": _QuietYTDLPLogger(), "format": selector,
            "outtmpl": str(temp_dir / "%(id)s.%(ext)s"),
            "merge_output_format": "mp4", "socket_timeout": 30,
            "retries": 3, "fragment_retries": 3, "extractor_retries": 3,
            "noplaylist": True,
        }
        with YoutubeDL(options) as downloader:
            info = downloader.extract_info(url, download=True) or {}
        ignored = {".part", ".ytdl", ".json", ".description", ".vtt", ".srt"}
        path = next((p for p in temp_dir.iterdir() if p.is_file() and p.suffix.casefold() not in ignored), None)
        if path is None:
            raise RuntimeError("یوتیوب فایل قابل دریافت برنگرداند.")
        return [{
            "message": None, "local_path": str(path), "temp_dir": str(temp_dir),
            "title": sanitize_filename(str(info.get("title") or "ویدیوی یوتیوب"))[:220],
            "type": "audio" if audio_mode else "video",
            "author": _clean_source_author(info.get("uploader") or info.get("channel")),
            "source_url": url,
        }]
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise


class ImportCancelled(Exception):
    """Raised internally when a queued or active import is cancelled."""


@dataclass
class ImportJob:
    url: str
    user_id: int
    telegram_id: int
    folder_id: int | None = None
    quality: str = "480"
    notify: bool = True
    notification_chat_id: int | None = None
    request_message_id: int | None = None
    requester_telegram_id: int | None = None
    visible_to_user: bool = True
    default_folder: bool = False
    save_to_library: bool = True
    send_to_telegram: bool = False
    destination_ids: list[int] = field(default_factory=list)
    retry_count: int = 0
    instagram_sender_id: int | None = None
    instagram_event_id: int | None = None
    title: str | None = None
    author: str | None = None
    batch_id: str | None = None
    id: str = ""


def _clean_source_author(value: object) -> str | None:
    author = re.sub(r"\s+", " ", str(value or "")).strip(" -–—|\n\r\t")
    lowered = author.casefold().lstrip("@")
    if not author or any(marker in lowered for marker in ("allsaver", "all saver", "download bot")):
        return None
    return author[:180]


def _oembed_metadata(url: str) -> tuple[str, str | None]:
    is_youtube = "youtu" in url.lower()
    endpoints = ["https://noembed.com/embed?" + urlencode({"url": url})]
    if is_youtube:
        endpoints.insert(0, "https://www.youtube.com/oembed?" + urlencode({"url": url, "format": "json"}))
    for endpoint in endpoints:
        try:
            request = Request(endpoint, headers={"User-Agent": "Mozilla/5.0 Komod/1.0", "Accept": "application/json"})
            with urlopen(request, timeout=10) as response:
                payload = json.loads(response.read().decode("utf-8"))
                title = str(payload.get("title") or "").strip()
                author = _clean_source_author(payload.get("author_name"))
                if title:
                    return title, author
        except Exception:
            logger.debug("Could not resolve link metadata from %s", endpoint, exc_info=True)
    # yt-dlp exposes the real uploader/channel for both YouTube and many
    # Instagram URLs. It is deliberately metadata-only and downloads no file.
    try:
        from yt_dlp import YoutubeDL
        with YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True, "extract_flat": True}) as downloader:
            info = downloader.extract_info(url, download=False) or {}
        title = str(info.get("title") or info.get("description") or "").strip().splitlines()[0][:300]
        author = _clean_source_author(
            info.get("uploader") or info.get("channel") or info.get("creator") or info.get("uploader_id")
        )
        if title:
            return title, author
    except Exception:
        logger.debug("Could not resolve metadata with yt-dlp for %s", url, exc_info=True)
    return ("youtube" if is_youtube else "instagram"), None


def resolve_link_metadata(url: str) -> tuple[str, str | None]:
    """Resolve public display metadata without downloading the media."""
    if classify_import_url(url) == "castbox":
        from .castbox import metadata
        return metadata(url)
    return _oembed_metadata(url)


def _youtube_playlist_entries(url: str) -> tuple[str | None, list[dict[str, str]]]:
    """Resolve a YouTube playlist without downloading its media."""
    if "youtu" not in url.lower() or "list=" not in url.lower():
        return None, []
    try:
        from yt_dlp import YoutubeDL
        with YoutubeDL({"quiet": True, "no_warnings": True, "extract_flat": "in_playlist", "playlistend": 250}) as downloader:
            info = downloader.extract_info(url, download=False)
        entries = []
        for item in (info or {}).get("entries") or []:
            video_id = str(item.get("id") or "").strip()
            item_url = str(item.get("webpage_url") or item.get("url") or "").strip()
            if not item_url and video_id:
                item_url = f"https://www.youtube.com/watch?v={video_id}"
            if item_url and not item_url.startswith("http") and video_id:
                item_url = f"https://www.youtube.com/watch?v={video_id}"
            if item_url:
                entries.append({"url": item_url, "title": str(item.get("title") or "ویدیو").strip()})
        return str((info or {}).get("title") or "پلی‌لیست یوتیوب").strip(), entries
    except Exception:
        logger.warning("Could not expand YouTube playlist", exc_info=True)
        return None, []


def _friendly_import_error(error: Exception) -> str:
    raw_message = str(error).strip()
    message = raw_message.lower()
    if any(marker in raw_message for marker in ("لینک برد یا مجموعه", "سقف ۲۰۰ مگابایت", "رسانه قابل دریافت", "نشانی رسانه", "صفحه معتبر پینترست", "لینک قسمت یا کانال Castbox شناخته نشد")):
        return raw_message[:240]
    if "pinterest" in message and ("403" in message or "forbidden" in message):
        return "پینترست فعلاً دسترسی به این پین را محدود کرده است؛ کمی بعد دوباره امتحان کن."
    if isinstance(error, TimeoutError) or "timeout" in message or "زمان" in message:
        return "سرویس دانلود در زمان مقرر فایل اصلی را آماده نکرد. کمی بعد دوباره امتحان کن."
    if "private" in message or "خصوص" in message:
        return "این محتوا خصوصی است و سرویس دانلود به آن دسترسی ندارد."
    if "not found" in message or "deleted" in message or "حذف" in message:
        return "این محتوا پیدا نشد؛ ممکن است حذف شده باشد یا لینک آن تغییر کرده باشد."
    if "copyright" in message or "restricted" in message:
        return "دسترسی به این محتوا محدود شده و امکان دریافتش وجود ندارد."
    return "فایل اصلی آماده نشد. لینک را بررسی کن و کمی بعد دوباره امتحان کن."


class LinkImportService:
    def __init__(self) -> None:
        self.clients: list[Client] = []
        self.queue: asyncio.Queue[ImportJob] = asyncio.Queue()
        self.tasks: list[asyncio.Task] = []
        self.statuses: dict[str, dict] = {}
        self.controls: dict[str, dict[str, bool]] = {}
        self.active_job_ids: set[str] = set()
        self.durable_job_ids: set[str] = set()
        self._recovered = False

    @property
    def available(self) -> bool:
        return bool(settings.telegram_worker_sessions)

    async def start(self) -> None:
        if not self.available:
            return
        if not self._recovered:
            await self._recover()
            self._recovered = True
        if not self.clients:
            try:
                for index, session in enumerate(settings.telegram_worker_sessions, 1):
                    client = Client(
                        f"komod-worker-{index}",
                        api_id=settings.telegram_api_id,
                        api_hash=settings.telegram_api_hash,
                        session_string=session,
                        in_memory=True,
                        no_updates=True,
                    )
                    await client.start()
                    self.clients.append(client)
            except Exception:
                await asyncio.gather(*(client.stop() for client in self.clients), return_exceptions=True)
                self.clients.clear()
                raise
        if not self.tasks or any(task.done() for task in self.tasks):
            for task in self.tasks:
                task.cancel()
            await asyncio.gather(*self.tasks, return_exceptions=True)
            self.tasks = [
                asyncio.create_task(self._run(client, index), name=f"link-import-worker-{index}")
                for index, client in enumerate(self.clients, 1)
            ]
            logger.info("Background link importer started with %s Telegram account(s)", len(self.clients))

    async def _recover(self) -> None:
        for payload, status in await load_jobs("link", history_limit=500):
            if not payload or not status:
                continue
            job_id = str(status.get("id") or payload.get("id") or "")
            if not job_id or job_id in self.statuses:
                continue
            if status.get("state") in {"done", "error", "cancelled"}:
                self.statuses[job_id] = status
                self.durable_job_ids.add(job_id)
                continue
            job = ImportJob(
                url=str(payload.get("url") or ""), user_id=int(payload["user_id"]),
                telegram_id=int(payload["telegram_id"]), folder_id=payload.get("folder_id"),
                quality=str(payload.get("quality") or "480"), notify=bool(payload.get("notify", True)),
                notification_chat_id=payload.get("notification_chat_id"),
                request_message_id=payload.get("request_message_id"),
                requester_telegram_id=payload.get("requester_telegram_id"),
                visible_to_user=bool(payload.get("visible_to_user", True)),
                default_folder=bool(payload.get("default_folder", False)),
                save_to_library=bool(payload.get("save_to_library", True)),
                send_to_telegram=bool(payload.get("send_to_telegram", False)),
                destination_ids=[int(value) for value in payload.get("destination_ids", []) if str(value).isdigit()],
                retry_count=int(status.get("retry_count") or 0), id=job_id,
                instagram_sender_id=payload.get("instagram_sender_id"),
                instagram_event_id=payload.get("instagram_event_id"),
                title=str(payload.get("title") or status.get("title") or "").strip() or None,
                author=str(payload.get("author") or status.get("author") or "").strip() or None,
                batch_id=payload.get("batch_id"),
            )
            status["visible_to_user"] = job.visible_to_user
            status.update(state="queued", message="ادامه پس از راه‌اندازی دوباره", progress=0)
            self.statuses[job_id] = status
            self.controls[job_id] = {"paused": False, "cancelled": False}
            self.durable_job_ids.add(job_id)
            await self._persist_status(job_id)
            await self.queue.put(job)

    async def stop(self) -> None:
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        self.tasks.clear()
        await asyncio.gather(*(client.stop() for client in self.clients), return_exceptions=True)
        self.clients.clear()

    async def enqueue(self, job: ImportJob) -> int:
        if not self.available:
            raise RuntimeError("TELEGRAM_WORKER_SESSION یا TELEGRAM_WORKER_SESSIONS تنظیم نشده است")
        if classify_import_url(job.url) == "castbox" and not (job.title or "").strip():
            from .castbox import title_from_url
            job.title = title_from_url(job.url)
        if not self.clients or not self.tasks or any(task.done() for task in self.tasks):
            await self.start()
        position = 1 + sum(1 for status in self.statuses.values() if status.get("state") not in {"done", "error", "cancelled"})
        job.id = job.id or uuid.uuid4().hex
        self.statuses[job.id] = {"id": job.id, "user_id": job.user_id, "url": job.url, "title": (job.title or "")[:300], "author": (job.author or "")[:180], "batch_id": job.batch_id, "quality": job.quality, "folder_id": job.folder_id, "request_message_id": job.request_message_id, "state": "queued", "message": "در صف", "saved": 0, "progress": 0, "retry_count": job.retry_count, "visible_to_user": job.visible_to_user, "created_at": datetime.utcnow().isoformat()}
        self.controls[job.id] = {"paused": False, "cancelled": False}
        await create_job(
            job_id=job.id, user_id=job.user_id, kind="link", title=(job.title or job.url)[:300],
            payload={"id": job.id, "url": job.url, "user_id": job.user_id,
                     "telegram_id": job.telegram_id, "folder_id": job.folder_id,
                     "quality": job.quality, "notify": job.notify, "default_folder": job.default_folder,
                     "notification_chat_id": job.notification_chat_id,
                     "request_message_id": job.request_message_id,
                     "requester_telegram_id": job.requester_telegram_id,
                     "visible_to_user": job.visible_to_user,
                     "save_to_library": job.save_to_library, "send_to_telegram": job.send_to_telegram,
                     "destination_ids": job.destination_ids,
                     "instagram_sender_id": job.instagram_sender_id,
                     "instagram_event_id": job.instagram_event_id,
                     "title": job.title, "author": job.author, "batch_id": job.batch_id},
            status=self.statuses[job.id],
        )
        self.durable_job_ids.add(job.id)
        await self.queue.put(job)
        return position

    async def _persist_status(self, job_id: str) -> None:
        if job_id in self.durable_job_ids and job_id in self.statuses:
            await update_job(job_id, self.statuses[job_id])

    def _persist_soon(self, job_id: str) -> None:
        try:
            if job_id in self.durable_job_ids:
                asyncio.get_running_loop().create_task(update_job(job_id, dict(self.statuses[job_id])))
        except (RuntimeError, KeyError):
            pass

    def status(self, job_id: str, user_id: int) -> dict | None:
        status = self.statuses.get(job_id)
        return status if status and status["user_id"] == user_id else None

    def list_statuses(self, user_id: int) -> list[dict]:
        # Terminal jobs are useful briefly, but keeping them forever made old
        # completed imports reappear whenever the user logged in again.
        cutoff = datetime.utcnow() - timedelta(seconds=45)
        expired = []
        for job_id, item in self.statuses.items():
            if item.get("state") not in {"done", "error", "cancelled"}:
                continue
            finished_at = item.get("finished_at")
            if not finished_at:
                expired.append(job_id)
                continue
            try:
                if datetime.fromisoformat(finished_at) < cutoff:
                    expired.append(job_id)
            except (TypeError, ValueError):
                expired.append(job_id)
        for job_id in expired:
            item = self.statuses[job_id]
            batch_id = item.get("batch_id")
            retry_from_bot = item.get("state") == "error" and item.get("request_message_id") and classify_import_url(str(item.get("url") or "")) in {"youtube", "instagram"}
            self.statuses.pop(job_id, None)
            self.controls.pop(job_id, None)
            self.durable_job_ids.discard(job_id)
            if not batch_id and not retry_from_bot:
                try:
                    asyncio.get_running_loop().create_task(delete_job(job_id, user_id))
                except RuntimeError:
                    pass
        jobs = [dict(item) for item in self.statuses.values() if item["user_id"] == user_id and item.get("visible_to_user", True)]
        return sorted(jobs, key=lambda item: item.get("created_at", ""), reverse=True)[:100]

    def toggle_pause(self, job_id: str, user_id: int) -> dict | None:
        status = self.status(job_id, user_id)
        control = self.controls.get(job_id)
        if status is None or control is None or status["state"] in {"done", "error", "cancelled"}:
            return status
        control["paused"] = not control["paused"]
        if control["paused"]:
            status.update(state="paused", message="متوقف شد")
        else:
            state = "downloading" if job_id in self.active_job_ids else "queued"
            status.update(state=state, message="ادامه یافت")
        self._persist_soon(job_id)
        return status

    def cancel(self, job_id: str, user_id: int) -> dict | None:
        status = self.status(job_id, user_id)
        control = self.controls.get(job_id)
        if status is None or control is None or status["state"] in {"done", "error", "cancelled"}:
            return status
        control["cancelled"] = True
        control["paused"] = False
        status.update(state="cancelled", message="لغو شد", finished_at=datetime.utcnow().isoformat())
        self._persist_soon(job_id)
        return status

    def cancel_all(self, user_id: int) -> int:
        cancellable = [
            job_id for job_id, status in self.statuses.items()
            if status.get("user_id") == user_id
            and status.get("visible_to_user", True)
            and status.get("state") not in {"done", "error", "cancelled"}
        ]
        for job_id in cancellable:
            self.cancel(job_id, user_id)
        return len(cancellable)

    def clear_finished(self, user_id: int) -> int:
        removable = [
            job_id for job_id, status in self.statuses.items()
            if status.get("user_id") == user_id and status.get("visible_to_user", True) and status.get("state") in {"done", "error", "cancelled"}
        ]
        for job_id in removable:
            item = self.statuses[job_id]
            batch_id = item.get("batch_id")
            retry_from_bot = item.get("state") == "error" and item.get("request_message_id") and classify_import_url(str(item.get("url") or "")) in {"youtube", "instagram"}
            self.statuses.pop(job_id, None)
            self.controls.pop(job_id, None)
            self.durable_job_ids.discard(job_id)
            if not batch_id and not retry_from_bot:
                try:
                    asyncio.get_running_loop().create_task(delete_job(job_id, user_id))
                except RuntimeError:
                    pass
        return len(removable)

    async def _checkpoint(self, job: ImportJob) -> bool:
        control = self.controls.get(job.id, {})
        while control.get("paused") and not control.get("cancelled"):
            await asyncio.sleep(.35)
        return not control.get("cancelled")

    async def _run(self, client: Client, worker_index: int) -> None:
        while True:
            job = await self.queue.get()
            temporary_directories: set[str] = set()
            stage = "دریافت اطلاعات لینک"
            try:
                self.active_job_ids.add(job.id)
                if not await self._checkpoint(job):
                    continue
                self.statuses[job.id].update(
                    state="downloading", message="در حال دریافت فایل اصلی", progress=10,
                    worker=worker_index,
                )
                await self._persist_status(job.id)
                if classify_import_url(job.url) == "castbox":
                    from .castbox import collection
                    playlist_title, playlist_entries = await asyncio.wait_for(asyncio.to_thread(collection, job.url), timeout=60)
                else:
                    playlist_title, playlist_entries = await asyncio.wait_for(
                        asyncio.to_thread(_youtube_playlist_entries, job.url), timeout=60,
                    )
                if playlist_title:
                    self.statuses[job.id].update(title=playlist_title[:300])
                    await self._persist_status(job.id)
                sources = playlist_entries or [{"url": job.url, "title": ""}]
                items: list[dict] = []
                for source_index, source in enumerate(sources, 1):
                    stage = "دریافت فایل صوتی"
                    if not await self._checkpoint(job):
                        break
                    if len(sources) > 1:
                        progress = 10 + round((source_index - 1) / len(sources) * 65)
                        self.statuses[job.id].update(message=f"مورد {source_index} از {len(sources)}", progress=progress)
                        await self._persist_status(job.id)
                    if classify_import_url(source["url"]) == "pinterest":
                        downloaded = await asyncio.wait_for(
                            asyncio.to_thread(_download_pinterest, source["url"]), timeout=240,
                        )
                    elif classify_import_url(source["url"]) == "castbox":
                        from .castbox import download
                        downloaded = await asyncio.wait_for(asyncio.to_thread(download, source["url"], source), timeout=900)
                    else:
                        download_timeout = max(180, int(settings.youtube_helper_timeout_seconds) + 90)
                        downloaded = await asyncio.wait_for(
                            self._download(client, job, source["url"], job.quality), timeout=download_timeout,
                        )
                    for item_index, item in enumerate(downloaded, 1):
                        if item.get("temp_dir"):
                            temporary_directories.add(item["temp_dir"])
                        item["source_url"] = item.get("source_url") or source["url"]
                        item["collection_title"] = playlist_title
                        item["sequence"] = source_index if playlist_entries else item_index
                        if source.get("title") and item.get("title") in {"youtube", "instagram", "castbox", ""}:
                            item["title"] = source["title"]
                    items.extend(downloaded)
                    if classify_import_url(job.url) == "castbox" and len(sources) == 1 and downloaded:
                        resolved_title = str(downloaded[0].get("title") or "").strip()
                        if resolved_title:
                            self.statuses[job.id].update(title=resolved_title[:300], author=str(downloaded[0].get("author") or "")[:180])
                            await self._persist_status(job.id)
                if not await self._checkpoint(job):
                    continue
                stage = "ذخیره در تلگرام"
                self.statuses[job.id].update(state="saving", message="در حال ذخیره در کمد", progress=80)
                await self._persist_status(job.id)
                saved = await asyncio.wait_for(
                    self._store(client, job, items),
                    timeout=max(600 if classify_import_url(job.url) == "castbox" else 180, len(items) * 120),
                )
                if not saved:
                    raise RuntimeError("هیچ فایل قابل ذخیره‌ای در پاسخ پیدا نشد")
                if job.send_to_telegram:
                    stage = "ارسال نتیجه به تلگرام"
                    await asyncio.wait_for(self._send_to_user(job, saved), timeout=max(120, len(saved) * 90))
                if job.instagram_event_id:
                    from .instagram_inbox import record_instagram_delivery
                    await record_instagram_delivery(job.instagram_event_id, saved)
                if not job.save_to_library:
                    await self._discard_library_copies(saved, keep_storage=bool(job.instagram_event_id))
                if job.notify:
                    count = str(len(saved)).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))
                    destination = "در تلگرام فرستاده و در کمد ذخیره شد" if job.send_to_telegram and job.save_to_library else "در تلگرام فرستاده شد" if job.send_to_telegram else "به کمد اضافه شد"
                    context = "group" if (job.notification_chat_id or 0) < 0 else "private"
                    try:
                        await self._notify(job, await bot_message(f"link_finished_{context}", count=count, destination=destination))
                    except Exception:
                        logger.warning("Could not send link completion notice for %s", job.id, exc_info=True)
                self.statuses[job.id].update(
                    state="done", message="آماده شد", saved=len(saved), progress=100,
                    saved_items=[{"title": file.file_name, "url": getattr(file, "_import_source_url", job.url),
                                  "file_id": file.id if job.save_to_library else None} for file in saved],
                    finished_at=datetime.utcnow().isoformat(),
                )
                await self._persist_status(job.id)
                if job.batch_id:
                    from .link_batch_reports import finish_batch_if_ready
                    await finish_batch_if_ready(job.batch_id)
            except asyncio.CancelledError:
                raise
            except ImportCancelled:
                self.statuses[job.id].update(state="cancelled", message="لغو شد", finished_at=datetime.utcnow().isoformat())
                await self._persist_status(job.id)
                if job.batch_id:
                    from .link_batch_reports import finish_batch_if_ready
                    await finish_batch_if_ready(job.batch_id)
            except Exception as error:
                friendly_error = _friendly_import_error(error)
                if classify_import_url(job.url) == "castbox":
                    status_code = getattr(error, "code", None)
                    if isinstance(status_code, int) and 400 <= status_code <= 599:
                        friendly_error = f"کست‌باکس: {stage} با خطای HTTP {status_code} روبه‌رو شد. کمی بعد دوباره تلاش کن."
                    elif friendly_error == "فایل اصلی آماده نشد. لینک را بررسی کن و کمی بعد دوباره امتحان کن.":
                        friendly_error = f"کست‌باکس: {stage} انجام نشد. کمی بعد دوباره تلاش کن."
                retryable = (
                    isinstance(error, TimeoutError)
                    or classify_import_url(job.url) == "instagram"
                    or classify_import_url(job.url) == "castbox"
                    or bool(job.instagram_event_id)
                )
                if retryable and job.retry_count < 2 and not self.controls.get(job.id, {}).get("cancelled"):
                    job.retry_count += 1
                    logger.warning("Link import failed; retrying %s (%s/2): %s", job.url, job.retry_count, error)
                    self.statuses[job.id].update(
                        state="queued", message=f"تلاش دوباره ({job.retry_count + 1} از 3)",
                        progress=0, retry_count=job.retry_count,
                    )
                    await self._persist_status(job.id)
                    await asyncio.sleep(2)
                    if await self._checkpoint(job):
                        await self.queue.put(job)
                    continue
                logger.exception("Link import failed for %s", job.url)
                if job.notify or (job.request_message_id and classify_import_url(job.url) in {"youtube", "instagram", "castbox"}):
                    context = "group" if (job.notification_chat_id or 0) < 0 else "private"
                    try:
                        await self._notify(job, await bot_message(f"link_failed_{context}", error=friendly_error), retry_job_id=job.id if job.request_message_id and classify_import_url(job.url) in {"youtube", "instagram"} else None)
                    except Exception:
                        logger.warning("Could not send link failure notice for %s", job.id, exc_info=True)
                if job.instagram_event_id:
                    from .instagram_inbox import mark_instagram_delivery_failed
                    await mark_instagram_delivery_failed(job.instagram_event_id, friendly_error)
                if job.instagram_sender_id:
                    from .instagram_inbox import send_instagram_sender_notice
                    await send_instagram_sender_notice(job.instagram_sender_id, "این بار دریافت پست به مشکل خورد. چند بار دوباره امتحان کردم، ولی آماده نشد؛ لطفاً کمی بعد دوباره همون لینک رو بفرست 🙏")
                self.statuses[job.id].update(state="error", message=friendly_error, finished_at=datetime.utcnow().isoformat())
                await self._persist_status(job.id)
                if job.batch_id:
                    from .link_batch_reports import finish_batch_if_ready
                    await finish_batch_if_ready(job.batch_id)
            finally:
                if job.batch_id and self.statuses.get(job.id, {}).get("state") in {"done", "error", "cancelled"}:
                    try:
                        await self._persist_status(job.id)
                        from .link_batch_reports import finish_batch_if_ready
                        await finish_batch_if_ready(job.batch_id)
                    except Exception:
                        logger.warning("Could not finalize link report %s", job.batch_id, exc_info=True)
                for directory in temporary_directories:
                    shutil.rmtree(directory, ignore_errors=True)
                self.active_job_ids.discard(job.id)
                self.queue.task_done()

    async def _download(self, client: Client, job: ImportJob, url: str, quality: str) -> list[dict]:
        is_instagram = classify_import_url(url) == "instagram"
        is_youtube = classify_import_url(url) == "youtube"
        if is_youtube:
            self.statuses[job.id].update(message="ارسال لینک یوتیوب به ربات کمکی", progress=12)
            await self._persist_status(job.id)
        # Prefer AllSaver for YouTube so Railway does not carry the normal
        # download traffic. A bounded retry window switches to the independent
        # direct extractor when the helper is unavailable or stalls.
        if is_instagram and job.retry_count >= 2:
            logger.warning(
                "AllSaver failed twice for Instagram import %s; using direct extractor",
                url,
            )
            self.statuses[job.id].update(
                message="دریافت مستقیم از اینستاگرام با روش جایگزین",
                progress=18,
            )
            await self._persist_status(job.id)
            return await asyncio.to_thread(_download_instagram_direct, url, quality)
        raw_title, source_author = await asyncio.to_thread(_oembed_metadata, url)
        title = sanitize_filename(raw_title)
        if title and title not in {"youtube", "instagram"}:
            self.statuses[job.id].update(title=title[:300], author=(source_author or "")[:180])
            await self._persist_status(job.id)
        try:
            sent = await client.send_message("allsaverbot", url)
        except Exception:
            if not is_youtube:
                raise
            logger.warning("YouTube helper bot could not accept the link; using direct fallback", exc_info=True)
            self.statuses[job.id].update(message="ربات کمکی در دسترس نبود؛ دریافت با روش جایگزین", progress=28)
            await self._persist_status(job.id)
            return await asyncio.to_thread(_download_youtube_direct, url, quality)
        clicked: set[str] = set()
        found: list[dict] = []
        seen: set[int] = set()
        audio_mode = quality.lower() == "audio"

        async def click_button(message, button) -> bool:
            try:
                if getattr(button, "callback_data", None):
                    await client.request_callback_answer(
                        chat_id="allsaverbot",
                        message_id=message.id,
                        callback_data=button.callback_data,
                    )
                else:
                    await message.click(button.text)
                return True
            except (Timeout, TimeoutError):
                return False
            except Exception:
                logger.debug("Downloader button click failed", exc_info=True)
                return False

        def button_key(message, button) -> str:
            callback = getattr(button, "callback_data", None)
            if isinstance(callback, bytes):
                callback = callback.hex()
            return f"{message.id}:{callback or button.text}"

        def button_ready(button) -> bool:
            text = (getattr(button, "text", "") or "").strip()
            return bool(text) and not any(marker in text for marker in ("⏳", "⌛", "…"))

        def media_kind(message) -> str | None:
            mime = (getattr(message.document, "mime_type", "") or "").lower() if message.document else ""
            if audio_mode:
                return "audio" if message.audio or message.voice or mime.startswith("audio/") else None
            if message.video or mime.startswith("video/"):
                return "video"
            # A video request may receive a preview/audio choice before the
            # requested resolution. Accepting it here made 480p imports save
            # the audio by mistake.
            if message.audio or message.voice or mime.startswith("audio/"):
                return None
            # YouTube download bots commonly send the thumbnail first. It must
            # never be mistaken for the requested video. Instagram photos are
            # real carousel items and should be preserved.
            if message.photo and is_instagram:
                return "image"
            return None

        started_at = time.monotonic()
        last_media_at: float | None = None
        language_wait_started: float | None = None
        language_retries = 0
        helper_resends = 0
        helper_attempts = max(1, settings.youtube_helper_attempts) if is_youtube else 1
        helper_timeout = max(20, settings.youtube_helper_timeout_seconds) if is_youtube else 180
        resend_interval = max(12, helper_timeout / helper_attempts)
        last_helper_progress = started_at
        while time.monotonic() - started_at < helper_timeout:
            await asyncio.sleep(2)
            if not await self._checkpoint(job):
                raise ImportCancelled()
            received_now = 0
            async for message in client.get_chat_history("allsaverbot", limit=60):
                if message.id <= sent.id or message.id in seen or message.reply_markup:
                    continue
                kind = media_kind(message)
                if kind:
                    seen.add(message.id)
                    caption = str(getattr(message, "caption", "") or getattr(message, "text", "") or "").strip()
                    inferred_author = source_author
                    if not inferred_author and caption:
                        first_line = caption.splitlines()[0].strip()
                        candidate = _clean_source_author(first_line)
                        if candidate and len(candidate) <= 120 and not candidate.startswith("http"):
                            inferred_author = candidate
                    found.append({"message": message, "title": title, "type": kind, "author": inferred_author})
                    received_now += 1
            if received_now:
                last_media_at = time.monotonic()
                last_helper_progress = last_media_at
            # Albums may arrive one item at a time. Wait for a quiet window
            # after the latest item instead of stopping after the first result.
            if found and last_media_at is not None and time.monotonic() - last_media_at >= (10 if is_instagram else 6):
                break
            if found:
                continue
            async for raw in client.get_chat_history("allsaverbot", limit=4):
                if raw.id <= sent.id or not raw.reply_markup:
                    continue
                message = await client.get_messages("allsaverbot", raw.id)
                if not message.reply_markup:
                    continue
                buttons = [button for row in message.reply_markup.inline_keyboard for button in row if not getattr(button, "url", None)]
                ready_buttons = [button for button in buttons if button_ready(button)]
                # AllSaver sometimes first asks for a language and may only
                # expose an English/UK option. A button containing an hourglass
                # is still being prepared. Never click or mark that callback as
                # consumed: AllSaver often keeps the same callback_data after
                # editing the label, so doing so would permanently skip the
                # ready button on later polls.
                language_buttons = [button for button in buttons if (
                    any(flag in button.text for flag in ("🇬🇧", "🇺🇸", "🌐", "🌏"))
                    or re.search(r"\b(english|en)\b", button.text, re.IGNORECASE)
                )]
                if language_buttons and not any(button_ready(button) for button in language_buttons):
                    language_wait_started = language_wait_started or time.monotonic()
                    waited = int(time.monotonic() - language_wait_started)
                    self.statuses[job.id].update(message=f"آماده‌سازی زبان ویدیو · {waited} ثانیه", progress=min(34, 8 + waited // 2))
                    await self._persist_status(job.id)
                    # AllSaver occasionally leaves both language callbacks on
                    # an hourglass forever. Re-sending creates a fresh job
                    # instead of blocking Komod's entire FIFO queue.
                    if not is_youtube and waited >= 32 and language_retries < 2:
                        sent = await client.send_message("allsaverbot", url)
                        clicked.clear()
                        language_retries += 1
                        language_wait_started = time.monotonic()
                        self.statuses[job.id].update(message="درخواست تازه برای دریافت ویدیو فرستاده شد")
                        await self._persist_status(job.id)
                    continue
                if language_buttons:
                    language_wait_started = None
                language_button = next((button for button in language_buttons if button_key(message, button) not in clicked and button_ready(button)), None)
                if language_button and not re.search(r"\b(360|480|720|1080)p?\b", language_button.text, re.IGNORECASE):
                    if await click_button(message, language_button):
                        clicked.add(button_key(message, language_button))
                        last_helper_progress = time.monotonic()
                        break
                if audio_mode:
                    audio_button = next((button for button in ready_buttons if any(word in button.text.lower() for word in ("audio", "صوت", "صدا", "mp3")) and button_key(message, button) not in clicked), None)
                    if audio_button and await click_button(message, audio_button):
                        clicked.add(button_key(message, audio_button))
                        last_helper_progress = time.monotonic()
                        break
                quality_buttons = [button for button in ready_buttons if re.search(r"\b(360|480|720|1080)p?\b", button.text, re.IGNORECASE)] if not audio_mode else []
                candidates = quality_buttons or [button for button in ready_buttons if not any(word in button.text.lower() for word in ("back", "بازگشت", "назад"))]
                target = next((button for button in candidates if quality != "auto" and quality in button.text and button_key(message, button) not in clicked), None) if quality_buttons else None
                if target is None and quality_buttons:
                    # If the requested resolution is unavailable, choose the
                    # best ready option instead of leaving the job stuck.
                    target = max(
                        (button for button in quality_buttons if button_key(message, button) not in clicked),
                        key=lambda button: int(re.search(r"(360|480|720|1080)", button.text).group(1)),
                        default=None,
                    )
                target = target or next((button for button in candidates if button_key(message, button) not in clicked), None)
                if target:
                    if await click_button(message, target):
                        clicked.add(button_key(message, target))
                        last_helper_progress = time.monotonic()
                        break
            async for message in client.get_chat_history("allsaverbot", limit=3):
                if message.id > sent.id and message.text and not message.reply_markup and any(word in message.text.lower() for word in ("error", "ошибка", "не удалось")):
                    if not is_youtube:
                        raise RuntimeError(message.text[:180])
                    logger.info("YouTube helper bot returned an error; switching to direct fallback: %s", message.text[:180])
                    self.statuses[job.id].update(message="ربات کمکی پاسخ مناسبی نداد؛ دریافت با روش جایگزین", progress=28)
                    await self._persist_status(job.id)
                    return await asyncio.to_thread(_download_youtube_direct, url, quality)
            now = time.monotonic()
            if (
                is_youtube
                and helper_resends < helper_attempts - 1
                and now - last_helper_progress >= resend_interval
            ):
                try:
                    sent = await client.send_message("allsaverbot", url)
                except Exception:
                    logger.warning("YouTube helper retry could not be sent; using direct fallback", exc_info=True)
                    self.statuses[job.id].update(message="ارتباط با ربات کمکی قطع شد؛ دریافت با روش جایگزین", progress=28)
                    await self._persist_status(job.id)
                    return await asyncio.to_thread(_download_youtube_direct, url, quality)
                clicked.clear()
                helper_resends += 1
                language_wait_started = None
                last_helper_progress = now
                self.statuses[job.id].update(
                    message=f"تلاش دوباره با ربات کمکی ({helper_resends + 1} از {helper_attempts})",
                    progress=min(26, 14 + helper_resends * 5),
                )
                await self._persist_status(job.id)
        if not found:
            if is_youtube:
                logger.warning(
                    "YouTube helper bot timed out after %ss and %s attempt(s); using direct fallback",
                    helper_timeout,
                    helper_resends + 1,
                )
                self.statuses[job.id].update(message="مهلت ربات کمکی تمام شد؛ دریافت با روش جایگزین", progress=28)
                await self._persist_status(job.id)
                return await asyncio.to_thread(_download_youtube_direct, url, quality)
            raise TimeoutError("زمان دریافت فایل از سرویس دانلود تمام شد")
        return sorted(found, key=lambda item: item["message"].id)

    async def _copy_to_storage(self, client: Client, message, item_type: str, filename: str, channel_id: int, local_path: str | None = None):
        """Copy server-side when possible; fall back to bot re-upload.

        The Telegram account behind TELEGRAM_WORKER_SESSION does not need to be
        a member of the storage channel when the fallback is used.
        """
        if message is not None:
            try:
                copied = await message.copy(channel_id)
                telegram.mark_managed_storage_message(channel_id, copied.id)
                return copied
            except Exception:
                logger.warning("Worker could not copy media to storage; using bot upload fallback", exc_info=True)
        if telegram.tg_client is None:
            raise RuntimeError("ربات ذخیره‌سازی در دسترس نیست")
        if local_path:
            if item_type == "video":
                copied = await telegram.tg_client.send_video(channel_id, local_path, supports_streaming=True)
                telegram.mark_managed_storage_message(channel_id, copied.id)
                return copied
            if item_type == "audio":
                try:
                    copied = await telegram.tg_client.send_audio(channel_id, local_path)
                except Exception:
                    logger.warning("Audio upload failed; preserving original file as a document", exc_info=True)
                    copied = await telegram.tg_client.send_document(channel_id, local_path)
                telegram.mark_managed_storage_message(channel_id, copied.id)
                return copied
            if item_type == "image":
                try:
                    copied = await telegram.tg_client.send_photo(channel_id, local_path)
                    telegram.mark_managed_storage_message(channel_id, copied.id)
                    return copied
                except Exception:
                    logger.info("Pinterest image could not be sent as a photo; preserving it as a document", exc_info=True)
                    copied = await telegram.tg_client.send_document(channel_id, local_path)
                    telegram.mark_managed_storage_message(channel_id, copied.id)
                    return copied
            copied = await telegram.tg_client.send_document(channel_id, local_path)
            telegram.mark_managed_storage_message(channel_id, copied.id)
            return copied
        with tempfile.TemporaryDirectory(prefix="komod-link-") as temp_dir:
            target = str(Path(temp_dir) / filename)
            downloaded = await client.download_media(message, file_name=target)
            if not downloaded:
                raise RuntimeError("دریافت فایل اصلی کامل نشد")
            if item_type == "video":
                copied = await telegram.tg_client.send_video(channel_id, downloaded, supports_streaming=True)
            elif item_type == "audio":
                copied = await telegram.tg_client.send_audio(channel_id, downloaded)
            elif item_type == "image":
                copied = await telegram.tg_client.send_photo(channel_id, downloaded)
            else:
                copied = await telegram.tg_client.send_document(channel_id, downloaded)
            telegram.mark_managed_storage_message(channel_id, copied.id)
            return copied

    async def _store(self, client: Client, job: ImportJob, items: list[dict]) -> list[File]:
        saved: list[File] = []
        async with async_session() as db:
            user = await db.get(User, job.user_id)
            if user is None:
                raise RuntimeError("کاربر پیدا نشد")
            target_channel_id = user.storage_channel_id or settings.telegram_storage_channel_id
            actor_id = job.user_id
            if job.requester_telegram_id and job.requester_telegram_id != user.telegram_id:
                requester = await db.scalar(select(User.id).where(User.telegram_id == job.requester_telegram_id))
                if requester is not None:
                    actor_id = requester
            folder_id = job.folder_id if job.save_to_library else None
            if job.save_to_library and folder_id is None and job.default_folder:
                platform = classify_import_url(job.url)
                default_name = {"youtube": "Youtube", "instagram": "Instagram", "pinterest": "Pinterest", "castbox": "Castbox"}.get(platform, "Links")
                folder = (await db.execute(select(Folder).where(Folder.user_id == user.id, Folder.parent_id.is_(None), Folder.name == default_name))).scalar_one_or_none()
                if folder is None:
                    folder = Folder(user_id=user.id, name=default_name, parent_id=None)
                    db.add(folder)
                    await db.flush()
                folder_id = folder.id
            if job.save_to_library and len(items) > 1:
                collection_name = sanitize_filename(
                    items[0].get("collection_title")
                    or (f"پست اینستاگرام {datetime.now().strftime('%Y-%m-%d %H-%M')}" if "instagram" in job.url.lower() else "مجموعه دانلودشده")
                )[:255]
                collection = Folder(user_id=user.id, name=collection_name, parent_id=folder_id)
                db.add(collection)
                await db.flush()
                folder_id = collection.id
            for index, item in enumerate(items, 1):
                source_suffix = Path(str(item.get("local_path") or "")).suffix
                suffix = source_suffix if source_suffix else ".mp4" if item["type"] == "video" else ".mp3" if item["type"] == "audio" else ".jpg"
                sequence = int(item.get("sequence") or index)
                indexed = f" - {sequence:02d}" if len(items) > 1 else ""
                filename = sanitize_filename(f"{item['title']}{indexed}{suffix}")
                copied = await self._copy_to_storage(client, item.get("message"), item["type"], filename, target_channel_id, item.get("local_path"))
                media = copied.video or copied.audio or copied.voice or copied.document or (select_best_thumbnail(copied.photo.sizes) if copied.photo else None)
                if media is None:
                    continue
                source_platform = classify_import_url(item.get("source_url") or job.url) or "generic"
                global_key = f"caption_template_{source_platform}"
                global_template = await db.get(AppSetting, global_key)
                if global_template and global_template.value.strip():
                    caption_template = global_template.value
                elif source_platform == "youtube":
                    caption_template = user.youtube_caption_template
                elif source_platform == "instagram":
                    caption_template = user.instagram_caption_template
                else:
                    caption_template = "📝 [عنوان]\n📌 [پلتفرم]\n🔗 [لینک]"
                description = render_link_caption(
                    caption_template,
                    title=item.get("title"), author=item.get("author"),
                    url=item.get("source_url") or job.url,
                    platform={"youtube": "یوتیوب", "instagram": "اینستاگرام", "pinterest": "پینترست", "castbox": "کست‌باکس"}.get(source_platform, "وب"),
                    media_type={"video": "ویدیو", "audio": "صدا", "image": "عکس"}.get(item["type"], "فایل"),
                    quality="صدا" if job.quality == "audio" else f"{job.quality}p" if str(job.quality).isdigit() else job.quality,
                )
                stored = File(
                    activity_actor_id=actor_id,
                    activity_kind="import" if job.save_to_library else "delivery",
                    activity_source=source_platform,
                    user_id=user.id,
                    folder_id=folder_id,
                    channel_message_id=copied.id,
                    storage_channel_id=target_channel_id,
                    file_id=media.file_id,
                    file_unique_id=media.file_unique_id,
                    file_name=filename,
                    description=description,
                    file_size=getattr(media, "file_size", None) or 0,
                    mime_type=(getattr(media, "mime_type", None) or ("video/mp4" if item["type"] == "video" else "audio/mpeg" if item["type"] == "audio" else "image/jpeg")),
                    file_type=item["type"],
                    duration=getattr(media, "duration", None),
                    width=getattr(media, "width", None),
                    height=getattr(media, "height", None),
                    thumbnail_file_id=(select_best_thumbnail(getattr(media, "thumbs", None)).file_id if select_best_thumbnail(getattr(media, "thumbs", None)) else media.file_id if item["type"] == "image" else None),
                )
                stored._import_source_url = item.get("source_url") or job.url
                # Group deliveries are temporary transport objects. Persisting
                # them even briefly made another member's links appear in the
                # connected owner's library until cleanup finished (or forever
                # when cleanup failed). Instagram keeps a record for its cache;
                # ordinary Telegram-only group delivery does not.
                if job.save_to_library or job.instagram_event_id:
                    db.add(stored)
                else:
                    db.add(FileActivity.for_file(stored, actor_id, "delivery", source_platform))
                saved.append(stored)
            await db.commit()
        return saved

    async def _send_to_user(self, job: ImportJob, files: list[File]) -> None:
        if telegram.tg_client is None:
            raise RuntimeError("ربات برای ارسال فایل در دسترس نیست")
        chat_ids: list[int] = []
        if job.destination_ids:
            async with async_session() as db:
                destinations = (await db.execute(select(TelegramDestination).where(
                    TelegramDestination.id.in_(job.destination_ids),
                    TelegramDestination.user_id == job.user_id,
                    TelegramDestination.enabled.is_(True),
                ))).scalars().all()
                chat_ids = [destination.chat_id for destination in destinations]
                if len(chat_ids) != len(set(job.destination_ids)):
                    raise RuntimeError("یکی از مقصدهای انتخابی دیگر در دسترس نیست.")
        elif job.send_to_telegram:
            async with async_session() as db:
                destination = (await db.execute(select(TelegramDestination).where(
                    TelegramDestination.user_id == job.user_id,
                    TelegramDestination.enabled.is_(True),
                    TelegramDestination.is_default.is_(True),
                ))).scalars().first()
                if destination is not None:
                    chat_ids = [destination.chat_id]
        if not chat_ids:
            chat_ids = [job.telegram_id]
        request_chat_id = job.notification_chat_id or job.telegram_id
        for file in files:
            for chat_id in dict.fromkeys(chat_ids):
                await telegram.copy_message_balanced(
                    chat_id=chat_id,
                    from_chat_id=file.storage_channel_id,
                    message_id=file.channel_message_id,
                    caption=file.description or "",
                    reply_to_message_id=job.request_message_id if chat_id == request_chat_id else None,
                )

    async def _discard_library_copies(self, files: list[File], *, keep_storage: bool = False) -> None:
        """Remove temporary storage records after Telegram-only delivery."""
        async with async_session() as db:
            for file in files:
                stored = await db.get(File, file.id) if file.id is not None else None
                if stored is not None:
                    await db.delete(stored)
            await db.commit()
        if keep_storage or telegram.tg_client is None:
            return
        for file in files:
            try:
                await telegram.tg_client.delete_messages(file.storage_channel_id, file.channel_message_id)
            except Exception:
                logger.warning("Could not remove temporary link import message %s", file.channel_message_id, exc_info=True)

    async def _notify(self, job: ImportJob, text: str, retry_job_id: str | None = None) -> None:
        if telegram.tg_client is None:
            return
        target_chat_id = job.notification_chat_id or job.telegram_id
        keyboard = None
        if target_chat_id == job.telegram_id:
            token = quote(create_telegram_login_token(job.telegram_id), safe="")
            url = f"{settings.web_base_url.rstrip('/')}/auth?token={token}"
            if url.startswith("https://"):
                keyboard = InlineKeyboardMarkup([[InlineKeyboardButton("🗄️ باز کردن کمد", web_app=WebAppInfo(url=url))]])
        if retry_job_id:
            keyboard = InlineKeyboardMarkup([[InlineKeyboardButton("🔄 تلاش مجدد", callback_data=f"link_retry:{retry_job_id}")]])
        try:
            message = await telegram.tg_client.send_message(
                target_chat_id,
                text,
                reply_markup=keyboard,
                reply_to_message_id=job.request_message_id,
            )
        except Exception:
            if not job.request_message_id:
                raise
            message = await telegram.tg_client.send_message(target_chat_id, text, reply_markup=keyboard)
        async def remove_later() -> None:
            await asyncio.sleep(45)
            try:
                await telegram.tg_client.delete_messages(target_chat_id, message.id)
            except Exception:
                pass
        if not retry_job_id:
            asyncio.create_task(remove_later())


link_importer = LinkImportService()
