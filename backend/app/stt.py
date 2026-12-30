"""Background speech-to-text jobs for Telegram and the library."""
from __future__ import annotations

import asyncio
import httpx
import base64
import hashlib
from dataclasses import dataclass
from datetime import datetime, timedelta
import json
import logging
import mimetypes
import os
from pathlib import Path
from typing import Awaitable, Callable
import re
import shutil
import subprocess
import tempfile
import time
import uuid
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

from sqlalchemy import select

from . import telegram
from .config import get_settings
from .database import async_session
from . import speech_review
from .models import File, Folder, TTSUsage, User
from .gemini_catalog import is_transcriber
from .gemini_keys import decrypt_user_keys
from .processing_jobs import create_job, load_jobs, update_job
from .services import sanitize_filename
from .transcribe_worker import (
    BACKGROUND_DURATION_SECONDS,
    BACKGROUND_FILE_BYTES,
    MAX_FILE_BYTES,
    supports_background_jobs,
    transcribe_background,
    transcribe_file,
)
from .tts import GeminiRequestError

logger = logging.getLogger(__name__)
settings = get_settings()
TERMINAL_STATES = {"done", "error", "cancelled"}
STT_SEGMENT_SECONDS = 2 * 60
STT_SEGMENT_THRESHOLD_SECONDS = 2 * 60
WORKER_SEGMENT_SECONDS = 90
WORKER_SEGMENT_PARALLELISM = 3

TIMESTAMP_REQUEST_MARKERS = ("timestamp", "time stamp", "timecode", "تایم‌استمپ", "تایم استمپ", "زمان‌بندی", "کد زمانی")
TIMESTAMP_PREFIX = re.compile(
    r"^\s*(?:\[|\()?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?(?:\s*(?:-->|-|–|تا)\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)?(?:\]|\))?\s*[:：-]?\s*"
)


def prompt_requests_timestamps(prompt: str) -> bool:
    normalized = prompt.casefold()
    return any(marker in normalized for marker in TIMESTAMP_REQUEST_MARKERS)


def normalize_transcript(markdown: str, *, keep_timestamps: bool = False) -> str:
    """Remove unsolicited timecodes and reflow hard-wrapped prose into paragraphs."""
    lines: list[str] = []
    for raw in markdown.replace("\r\n", "\n").split("\n"):
        line = raw.strip()
        if not keep_timestamps:
            line = TIMESTAMP_PREFIX.sub("", line).strip()
        lines.append(line)

    blocks: list[str] = []
    prose: list[str] = []

    def flush_prose() -> None:
        if not prose:
            return
        joined = " ".join(prose).strip()
        sentences = re.split(r"(?<=[.!?؟])\s+", joined)
        current: list[str] = []
        current_length = 0
        for sentence in sentences:
            if current and (len(current) >= 4 or current_length + len(sentence) > 520):
                blocks.append(" ".join(current))
                current, current_length = [], 0
            if sentence:
                current.append(sentence)
                current_length += len(sentence) + 1
        if current:
            blocks.append(" ".join(current))
        prose.clear()

    for line in lines:
        if keep_timestamps and TIMESTAMP_PREFIX.match(line):
            flush_prose()
            blocks.append(line)
            continue
        if not line:
            flush_prose()
            continue
        if re.match(r"^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|\|)", line):
            flush_prose()
            blocks.append(line)
        else:
            prose.append(line)
    flush_prose()
    return "\n\n".join(block for block in blocks if block).strip()


def format_segment_time(seconds: int) -> str:
    hours, remainder = divmod(max(0, int(seconds)), 3600)
    minutes, secs = divmod(remainder, 60)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}"


def probe_media_duration(path: Path) -> int:
    if not shutil.which("ffprobe"):
        return 0
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
            check=True, capture_output=True, text=True, timeout=30,
        )
        return max(0, int(float(result.stdout.strip() or 0)))
    except (OSError, ValueError, subprocess.SubprocessError):
        return 0


def enhance_singing(path: Path, destination: Path) -> bool:
    """Lightweight center-channel emphasis. Never alter the stored original."""
    if not shutil.which("ffmpeg"):
        return False
    try:
        subprocess.run([
            "ffmpeg", "-nostdin", "-y", "-v", "error", "-threads", "1", "-filter_threads", "1",
            "-protocol_whitelist", "file", "-i", str(path), "-vn", "-t", "481",
            "-af", "aformat=channel_layouts=stereo,dialoguenhance,pan=mono|c0=FC,highpass=f=90,lowpass=f=7500",
            "-ar", "16000", "-b:a", "64k", str(destination),
        ], timeout=35, check=True, capture_output=True)
        return destination.stat().st_size > 1024
    except (OSError, subprocess.SubprocessError):
        return False


def split_long_media(path: Path, directory: Path, duration: int, segment_seconds: int = STT_SEGMENT_SECONDS, force: bool = False) -> list[Path]:
    """Convert long media to small speech chunks so no model output is cut off."""
    if (not force and duration < STT_SEGMENT_THRESHOLD_SECONDS) or not shutil.which("ffmpeg"):
        return []
    directory.mkdir(parents=True, exist_ok=True)
    pattern = directory / "speech-%03d.mp3"
    command = [
        "ffmpeg", "-y", "-loglevel", "error", "-i", str(path), "-vn",
        "-ac", "1", "-ar", "16000", "-b:a", "48k",
        "-f", "segment", "-segment_time", str(segment_seconds),
        "-reset_timestamps", "1", str(pattern),
    ]
    subprocess.run(command, check=True, capture_output=True)
    return sorted(directory.glob("speech-*.mp3"))


def split_worker_media(path: Path, directory: Path) -> list[Path]:
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error", "-i", str(path), "-vn",
            "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "24k",
            "-f", "segment", "-segment_time", str(WORKER_SEGMENT_SECONDS),
            "-reset_timestamps", "1", str(directory / "worker-%06d.ogg"),
        ],
        check=True, capture_output=True,
    )
    parts = sorted(directory.glob("worker-*.ogg"))
    if not parts:
        raise RuntimeError("فایل صوتی برای رونویسی آماده نشد.")
    return parts


async def transcribe_worker_segments(
    parts: list[Path], api_key: str, job_id: str, *,
    started_count: int, cancelled: Callable[[], bool],
    on_batch: Callable[[int, int], Awaitable[None]],
) -> str:
    texts = []
    total = len(parts)
    for start in range(0, total, WORKER_SEGMENT_PARALLELISM):
        if cancelled():
            return ""
        end = min(start + WORKER_SEGMENT_PARALLELISM, total)
        await on_batch(start, end)
        results = await asyncio.gather(*(
            transcribe_background(
                parts[index], "audio/ogg", api_key,
                uuid.uuid5(uuid.UUID(job_id), f"opus-90s:{index}").hex,
                resume=index < started_count, cancelled=cancelled,
            )
            for index in range(start, end)
        ), return_exceptions=True)
        for result in results:
            if isinstance(result, BaseException):
                raise result
            texts.append(result)
    return "\n\n".join(texts)


def extract_interaction_text(payload: dict) -> str:
    """Read text from current and compatible Interactions API response shapes."""
    for key in ("output_text", "outputText"):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    interaction = payload.get("interaction")
    if isinstance(interaction, dict):
        direct = extract_interaction_text(interaction)
        if direct:
            return direct

    texts: list[str] = []

    def walk(value, inside_output: bool = False) -> None:
        if isinstance(value, dict):
            kind = str(value.get("type") or "").lower()
            output_scope = inside_output or kind in {"model_output", "output", "text"}
            text = value.get("text")
            if output_scope and isinstance(text, str) and text.strip():
                texts.append(text.strip())
            for key, child in value.items():
                walk(child, output_scope or key.lower() in {"output", "outputs", "steps", "response"})
        elif isinstance(value, list):
            for child in value:
                walk(child, inside_output)

    walk(payload)
    # Repeated phrases may be genuine speech; do not deduplicate model output.
    return "\n".join(texts).strip()


class IncompleteTranscriptError(RuntimeError):
    """The provider explicitly reported that its answer was incomplete."""


def extract_candidate_text(payload: dict) -> str:
    """Reject visibly truncated Gemini output instead of saving a partial transcript."""
    candidates = payload.get("candidates") or []
    candidate = candidates[0] if candidates else {}
    finish_reason = str(candidate.get("finishReason") or candidate.get("finish_reason") or "").upper()
    if finish_reason and finish_reason != "STOP":
        raise IncompleteTranscriptError(f"پاسخ رونویسی Gemini کامل نشد ({finish_reason}) و ممکن است ناقص باشد.")
    parts = candidate.get("content", {}).get("parts", [])
    text = "\n".join(str(part.get("text", "")) for part in parts if part.get("text")).strip()
    if not text:
        raise RuntimeError("Gemini متن معتبری از فایل برنگرداند.")
    return text


async def consume_stt_quota(db, user_id: int, duration: int, cost: int = 1) -> TTSUsage:
    """Validate and account for an accepted transcription request."""
    today = datetime.utcnow().date()
    usage = await db.get(TTSUsage, user_id)
    if usage is None:
        usage = TTSUsage(user_id=user_id, usage_date=today)
        db.add(usage)
        await db.flush()
    if usage.usage_date != today:
        usage.usage_date = today
        usage.used_today = 0
        usage.stt_used_today = 0
    if usage.stt_max_seconds and duration > usage.stt_max_seconds:
        raise ValueError("مدت فایل از سقف مجاز تبدیل صوت به متن بیشتر است.")
    cost = max(1, min(100, int(cost)))
    if usage.stt_daily_limit and usage.stt_used_today + cost > usage.stt_daily_limit:
        raise ValueError("سهمیه روزانه استخراج متن برای این حساب تمام شده است.")
    usage.stt_used_today += cost
    usage.stt_total_jobs += 1
    usage.stt_total_seconds += max(0, duration)
    await db.commit()
    return usage


class GeminiSTTProvider:
    def __init__(self, api_keys: list[str], stt_model: str | None = None, text_model: str | None = None, stt_mode: str = "verbatim") -> None:
        self.api_keys = api_keys
        self.stt_model = stt_model or settings.gemini_stt_model
        self.text_model = text_model or "gemini-3.8-flash"
        self.stt_mode = stt_mode if stt_mode in {"verbatim", "smart"} else "verbatim"
        self.cursor = 0
        self.cooldowns: dict[str, datetime] = {}
        self._key_lock = asyncio.Lock()

    def _ordered_keys(self) -> list[str]:
        if not self.api_keys:
            return []
        now = datetime.utcnow()
        ordered = self.api_keys[self.cursor:] + self.api_keys[:self.cursor]
        ready = [key for key in ordered if self.cooldowns.get(key, datetime.min) <= now]
        return ready or ordered

    async def transcribe(self, path: Path, mime_type: str, prompt: str, on_fallback: Callable[[str], Awaitable[None]] | None = None) -> str:
        last_error: Exception | None = None
        async def report(message: str) -> None:
            if on_fallback:
                await on_fallback(message)
        async with self._key_lock:
            ordered_keys = self._ordered_keys()
            if ordered_keys:
                self.cursor = (self.api_keys.index(ordered_keys[0]) + 1) % len(self.api_keys)
        for key in ordered_keys:
            try:
                result = await asyncio.to_thread(self._request, key, path, mime_type, prompt)
                return result
            except IncompleteTranscriptError as error:
                # A different model may finish the same short audio when the
                # selected model refuses or truncates its answer. If it also
                # fails, the queue will split this part into smaller chunks.
                fallback_model = "gemini-2.5-flash" if self.stt_model != "gemini-2.5-flash" else "gemini-3.8-flash"
                await report(f"پاسخ مدل کامل نبود؛ تلاش با مدل جایگزین {fallback_model}")
                try:
                    return await asyncio.to_thread(self._request, key, path, mime_type, prompt, fallback_model)
                except (IncompleteTranscriptError, GeminiRequestError, TimeoutError, URLError):
                    raise error
            except GeminiRequestError as error:
                last_error = error
                if error.status in {400, 404, 500, 502, 503, 504}:
                    fallback_models = ["gemini-2.5-flash-lite", "gemini-3.8-flash"] if "lite" in self.stt_model else ["gemini-2.5-flash", "gemini-3.8-flash"]
                    for fallback_model in fallback_models:
                        if fallback_model == self.stt_model:
                            continue
                        await report(f"مدل انتخابی پاسخ نداد؛ تلاش با مدل جایگزین {fallback_model}")
                        try:
                            result = await asyncio.to_thread(self._request, key, path, mime_type, prompt, fallback_model)
                            return result
                        except GeminiRequestError as fallback_error:
                            last_error = fallback_error
                            error = fallback_error
                        except IncompleteTranscriptError as fallback_error:
                            last_error = fallback_error
                            continue
                        except (RuntimeError, TimeoutError, URLError) as fallback_error:
                            last_error = fallback_error
                            continue
                if isinstance(last_error, IncompleteTranscriptError):
                    raise last_error
                if error.status == 400:
                    raise RuntimeError(f"فایل صوتی یا تنظیمات پذیرفته نشد: {error.user_detail()}") from error
                if error.status in {429, 500, 502, 503, 504}:
                    self.cooldowns[key] = datetime.utcnow() + timedelta(seconds=60 if error.status == 429 else 15)
                    await report("سرویس یا سهمیهٔ این اتصال پاسخ نداد؛ تلاش با کلید بعدی")
                    continue
                if error.status in {401, 403}:
                    self.cooldowns[key] = datetime.utcnow() + timedelta(minutes=10)
                    await report("کلید فعلی پذیرفته نشد؛ تلاش با کلید بعدی")
                    continue
                raise
            except RuntimeError as error:
                last_error = error
                for fallback_model in ("gemini-2.5-flash", "gemini-3.8-flash"):
                    if fallback_model == self.stt_model:
                        continue
                    await report(f"پردازش با مدل انتخابی انجام نشد؛ تلاش با مدل جایگزین {fallback_model}")
                    try:
                        return await asyncio.to_thread(self._request, key, path, mime_type, prompt, fallback_model)
                    except (GeminiRequestError, RuntimeError, TimeoutError, URLError) as fallback_error:
                        last_error = fallback_error
                await report("مدل‌های جایگزین هم پاسخ ندادند؛ بررسی کلید بعدی")
            except (TimeoutError, URLError) as error:
                last_error = error
                self.cooldowns[key] = datetime.utcnow() + timedelta(seconds=15)
                await report("اتصال به مدل قطع شد؛ تلاش با اتصال بعدی")
        if isinstance(last_error, IncompleteTranscriptError):
            raise last_error
        if isinstance(last_error, GeminiRequestError):
            if last_error.status == 429:
                detail = "سهمیه یا محدودیت درخواست همه کلیدهای Gemini پر شده است. کمی بعد دوباره تلاش کن."
            elif last_error.status in {401, 403}:
                detail = "کلیدهای Gemini رد شدند؛ دسترسی API، محدودیت کلید و فعال‌بودن صورت‌حساب را بررسی کن."
            elif last_error.status in {500, 502, 503, 504}:
                detail = "سرویس Gemini موقتاً در دسترس نیست. کمی بعد دوباره تلاش کن."
            else:
                detail = last_error.user_detail()
            raise RuntimeError(f"تبدیل صدا با {self.stt_model} انجام نشد: {detail}") from last_error
        if isinstance(last_error, (TimeoutError, URLError)):
            raise RuntimeError("سرور کمد نتوانست به Gemini متصل شود؛ اتصال خروجی سرور را بررسی کن.") from last_error
        if isinstance(last_error, RuntimeError):
            raise last_error
        raise RuntimeError("Gemini متن معتبری از فایل برنگرداند.") from last_error

    async def refine_text(self, content: str, instruction: str) -> str:
        """Apply one user-directed edit to a transcription and return Markdown only."""
        last_error: Exception | None = None
        async with self._key_lock:
            ordered_keys = self._ordered_keys()
            if ordered_keys:
                self.cursor = (self.api_keys.index(ordered_keys[0]) + 1) % len(self.api_keys)
        for key in ordered_keys:
            try:
                result = await asyncio.to_thread(self._text_request, key, content, instruction)
                self.cursor = (self.api_keys.index(key) + 1) % len(self.api_keys)
                return result
            except GeminiRequestError as error:
                last_error = error
                if error.status == 400:
                    raise RuntimeError(f"دستور یا متن توسط Gemini پذیرفته نشد: {error.user_detail()}") from error
                if error.status in {429, 500, 502, 503, 504}:
                    self.cooldowns[key] = datetime.utcnow() + timedelta(seconds=60 if error.status == 429 else 15)
                    continue
                if error.status in {401, 403}:
                    self.cooldowns[key] = datetime.utcnow() + timedelta(minutes=10)
                    continue
                raise
            except (TimeoutError, URLError) as error:
                last_error = error
                self.cooldowns[key] = datetime.utcnow() + timedelta(seconds=15)
        if isinstance(last_error, GeminiRequestError):
            if last_error.status == 429:
                detail = "سهمیه همه کلیدهای Gemini پر شده است. کمی بعد دوباره تلاش کن."
            elif last_error.status in {401, 403}:
                detail = "کلیدهای Gemini معتبر نیستند یا اجازه استفاده از مدل را ندارند."
            elif last_error.status in {500, 502, 503, 504}:
                detail = "سرویس Gemini موقتاً در دسترس نیست."
            else:
                detail = last_error.user_detail()
            raise RuntimeError(f"ویرایش متن انجام نشد: {detail}") from last_error
        if isinstance(last_error, (TimeoutError, URLError)):
            raise RuntimeError("سرور کمد نتوانست برای ویرایش متن به Gemini متصل شود.") from last_error
        raise RuntimeError("هیچ کلید Gemini فعالی برای ویرایش متن وجود ندارد.")

    @staticmethod
    def _json_request(request: Request, timeout: int = 180) -> tuple[dict, object]:
        try:
            with urlopen(request, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8")), response.headers
        except HTTPError as error:
            try:
                detail = error.read().decode("utf-8")[:1500]
            except Exception:
                detail = str(error)
            raise GeminiRequestError(error.code, detail) from error

    def _request(self, key: str, path: Path, mime_type: str, custom_prompt: str, model_override: str | None = None) -> str:
        selected_model = model_override or self.stt_model
        size = path.stat().st_size
        instruction = (
            "محتوای این فایل صوتی یا ویدیویی را بدون خلاصه‌سازی و بدون تغییر معنا، دقیق رونویسی کن. "
            "اصطلاحات تخصصی و کلمات انگلیسی را به همان زبان نگه دار. خروجی فقط Markdown خوانا باشد؛ "
            "جمله‌های مرتبط را در پاراگراف‌های طبیعی و خوانا قرار بده و برای تغییر موضوع یا گوینده پاراگراف تازه بساز. "
            "مگر اینکه کاربر صریحاً خواسته باشد، هیچ تایم‌استمپ، بازه زمانی یا کد زمانی ننویس. "
            "هیچ توضیح اضافه‌ای درباره فرایند ننویس."
        )
        if custom_prompt.strip():
            instruction += f"\n\nدستور تکمیلی کاربر:\n{custom_prompt.strip()}"

        # Short voice notes are faster as one inline request: this removes the
        # separate Files API upload and ACTIVE-state polling round trip.
        dedicated = is_transcriber(selected_model)
        interaction = dedicated or selected_model == "gemini-4-hydrogen"
        if size <= 12 * 1024 * 1024 and not interaction:
            payload={"contents":[{"role":"user","parts":[
                {"text":instruction},
                {"inlineData":{"mimeType":mime_type,"data":base64.b64encode(path.read_bytes()).decode("ascii")}},
            ]}],"generationConfig":{"temperature":0.1}}
            endpoint=f"https://generativelanguage.googleapis.com/v1beta/models/{selected_model}:generateContent?{urlencode({'key':key})}"
            result,_=self._json_request(Request(endpoint,data=json.dumps(payload).encode(),headers={"Content-Type":"application/json"},method="POST"),300)
            return extract_candidate_text(result)
        start = Request(
            f"https://generativelanguage.googleapis.com/upload/v1beta/files?{urlencode({'key': key})}",
            data=json.dumps({"file": {"display_name": path.name}}).encode(),
            headers={
                "Content-Type": "application/json",
                "X-Goog-Upload-Protocol": "resumable",
                "X-Goog-Upload-Command": "start",
                "X-Goog-Upload-Header-Content-Length": str(size),
                "X-Goog-Upload-Header-Content-Type": mime_type,
            },
            method="POST",
        )
        try:
            with urlopen(start, timeout=60) as response:
                upload_url = response.headers.get("X-Goog-Upload-URL")
            if not upload_url:
                raise RuntimeError("آدرس آپلود Gemini دریافت نشد.")
            upload = Request(
                upload_url, data=path.read_bytes(),
                headers={"Content-Type": mime_type, "X-Goog-Upload-Command": "upload, finalize", "X-Goog-Upload-Offset": "0"},
                method="POST",
            )
            uploaded, _ = self._json_request(upload, 300)
            remote = uploaded.get("file", uploaded)
            file_uri = remote.get("uri")
            file_name = remote.get("name")
            if not file_uri:
                raise RuntimeError("فایل صوتی در Gemini آماده نشد.")
            state = str(remote.get("state", "ACTIVE")).upper()
            for _ in range(60):
                if state == "ACTIVE":
                    break
                if state == "FAILED":
                    raise RuntimeError("Gemini نتوانست فایل صوتی را پردازش کند.")
                if not file_name:
                    raise RuntimeError("وضعیت پردازش فایل Gemini قابل پیگیری نیست.")
                time.sleep(1)
                remote, _ = self._json_request(Request(
                    f"https://generativelanguage.googleapis.com/v1beta/{quote(file_name, safe='/')}?{urlencode({'key': key})}",
                    method="GET",
                ), 60)
                state = str(remote.get("state", "ACTIVE")).upper()
            else:
                raise RuntimeError("آماده‌شدن فایل برای تبدیل بیش از حد طول کشید.")
            if interaction:
                payload = {
                    "model": selected_model if selected_model == "gemini-4-hydrogen" else f"models/{selected_model}",
                    "input": [{"type": "file", "file_uri": file_uri}] if dedicated else [
                        {"type": "text", "text": instruction},
                        {"type": "audio", "uri": file_uri, "mime_type": mime_type},
                    ],
                }
                if dedicated and self.stt_mode == "smart":
                    payload["generation_config"] = {"transcription_config": {"mode": "smart"}}
                endpoint = f"https://generativelanguage.googleapis.com/v1beta/interactions?{urlencode({'key': key})}"
                headers = {"Content-Type": "application/json"}
                if selected_model == "gemini-4-hydrogen":
                    headers["Api-Revision"] = "2026-05-20"
                try:
                    result, _ = self._json_request(Request(endpoint, data=json.dumps(payload).encode(), headers=headers, method="POST"), 600)
                except GeminiRequestError as error:
                    if error.status not in {400, 404}:
                        raise
                    # Let the queue announce the model switch and try its
                    # configured fallbacks instead of switching invisibly.
                    raise
                else:
                    status = str(result.get("status") or result.get("state") or "completed").lower()
                    interaction_id = result.get("id") or (result.get("interaction") or {}).get("id")
                    for _ in range(120):
                        if status not in {"pending", "queued", "running", "in_progress", "processing"}:
                            break
                        if not interaction_id:
                            raise RuntimeError("شناسهٔ پردازش Gemini دریافت نشد؛ نتیجه قابل پیگیری نیست.")
                        time.sleep(2)
                        result, _ = self._json_request(Request(
                            f"https://generativelanguage.googleapis.com/v1beta/interactions/{quote(str(interaction_id).split('/')[-1], safe='')}?{urlencode({'key': key})}",
                            method="GET",
                        ), 60)
                        status = str(result.get("status") or result.get("state") or "completed").lower()
                    else:
                        raise TimeoutError("رونویسی Gemini بیش از حد طول کشید.")
                    if status in {"failed", "error", "cancelled", "canceled"}:
                        raise RuntimeError(f"پردازش Gemini با وضعیت {status} پایان یافت.")
                    text = extract_interaction_text(result)
                    if not text:
                        raise RuntimeError("Gemini متن معتبری از فایل برنگرداند.")
                    if custom_prompt.strip() and dedicated:
                        text = self._text_request(key, text, custom_prompt.strip())
                    return text

            payload = {
                "contents": [{"role": "user", "parts": [
                    {"text": instruction},
                    {"fileData": {"mimeType": mime_type, "fileUri": file_uri}},
                ]}],
                "generationConfig": {"temperature": 0.1},
            }
            endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{selected_model}:generateContent?{urlencode({'key': key})}"
            result, _ = self._json_request(Request(endpoint, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}, method="POST"), 600)
            return extract_candidate_text(result)
        finally:
            if 'file_name' in locals() and file_name:
                try:
                    urlopen(Request(f"https://generativelanguage.googleapis.com/v1beta/{quote(file_name, safe='/')}?{urlencode({'key': key})}", method="DELETE"), timeout=30).close()
                except Exception:
                    pass

    @staticmethod
    def _text_payload(content: str, instruction: str) -> dict:
        system_instruction = (
            "You are an expert Persian and multilingual text editor. Apply the user's instruction to the supplied text. "
            "Preserve technical terms, English words, names, numbers and factual meaning unless the user explicitly asks otherwise. "
            "Return only the final edited text as clean Markdown. Do not explain your work and do not wrap the answer in a code fence."
        )
        return {
            "systemInstruction": {"parts": [{"text": system_instruction}]},
            "contents": [{"role": "user", "parts": [{"text": (
                f"دستور کاربر:\n{instruction.strip()}\n\n"
                "متن ورودی بین نشانگرها قرار دارد:\n---BEGIN TEXT---\n"
                f"{content}\n---END TEXT---"
            )}]}],
            "generationConfig": {"temperature": 0.2},
        }

    async def stream_answer(self, content: str, instruction: str):
        """Only switch keys before the first visible chunk to avoid duplicate answers."""
        endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{self.text_model}:streamGenerateContent?alt=sse"
        payload = self._text_payload(content, instruction)
        async with httpx.AsyncClient(timeout=httpx.Timeout(60, connect=10)) as client:
            for key in self._ordered_keys():
                async with client.stream("POST", endpoint, headers={"x-goog-api-key": key}, json=payload) as response:
                    if response.status_code in {401, 403, 429, 500, 502, 503, 504}:
                        continue
                    response.raise_for_status()
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        event = json.loads(line[5:])
                        for candidate in event.get("candidates", [])[:1]:
                            for part in candidate.get("content", {}).get("parts", []):
                                if part.get("text") and not part.get("thought"):
                                    yield part["text"]
                            reason = candidate.get("finishReason")
                            if reason == "STOP":
                                return
                            if reason:
                                raise RuntimeError("Incomplete answer")
                    break
        raise RuntimeError("No complete answer")

    def _text_request(self, key: str, content: str, instruction: str) -> str:
        payload = self._text_payload(content, instruction)
        endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{self.text_model}:generateContent?{urlencode({'key': key})}"
        result, _ = self._json_request(Request(
            endpoint, data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"}, method="POST",
        ), 240)
        return extract_candidate_text(result)


@dataclass
class STTJob:
    user_id: int
    source_file_id: int
    title: str
    folder_id: int | None
    prompt: str = ""
    post_prompts: list[str] | None = None
    output_mode: str = "save"
    telegram_id: int | None = None
    api_keys: list[str] | None = None
    cleanup_source: bool = False
    delete_telegram_source: bool = True
    stt_model: str = ""
    text_model: str = ""
    stt_mode: str = "verbatim"
    output_caption: str | None = None
    status_chat_id: int | None = None
    status_message_id: int | None = None
    request_message_id: int | None = None
    id: str = ""
    output_metadata: dict | None = None
    private_message_id: int | None = None
    lyrics_mode: bool = False
    bot_review: dict | None = None


class STTQueue:
    def __init__(self, provider: GeminiSTTProvider | None = None) -> None:
        self.provider = provider or GeminiSTTProvider(settings.gemini_api_keys)
        self.queue: asyncio.Queue[STTJob] = asyncio.Queue()
        self.statuses: dict[str, dict] = {}
        self.controls: dict[str, bool] = {}
        self.task: asyncio.Task | None = None
        self.tasks: list[asyncio.Task] = []
        self.durable_job_ids: set[str] = set()
        self.request_semaphore = asyncio.Semaphore(6)
        self._recovered = False

    @property
    def available(self) -> bool:
        return bool(settings.transcribe_api_key or self.provider.api_keys)

    async def start(self) -> None:
        if not self._recovered:
            await self._recover()
            self._recovered = True
        if (self.available or not self.queue.empty()) and not any(not task.done() for task in self.tasks):
            # Process files serially. Long-file chunks may still use the
            # provider efficiently inside a job, but two files never overlap.
            worker_count = 1
            self.tasks = [asyncio.create_task(self._run(), name=f"gemini-stt-worker-{index + 1}") for index in range(worker_count)]
            self.task = self.tasks[0]

    async def _recover(self) -> None:
        for payload, status in await load_jobs("stt"):
            if not status or not payload:
                continue
            job_id = str(status.get("id") or payload.get("id") or "")
            if not job_id or job_id in self.statuses:
                continue
            if status.get("state") in TERMINAL_STATES:
                self.statuses[job_id] = status
                continue
            async with async_session() as db:
                user = await db.get(User, int(payload["user_id"]))
            if user is None:
                continue
            job = STTJob(
                user_id=user.id, source_file_id=int(payload["source_file_id"]),
                title=str(payload.get("title") or "رونویسی صدا"), folder_id=payload.get("folder_id"),
                prompt=str(payload.get("prompt") or ""), post_prompts=list(payload.get("post_prompts") or []), output_mode=str(payload.get("output_mode") or "save"),
                telegram_id=payload.get("telegram_id"), api_keys=decrypt_user_keys(user.gemini_api_keys_encrypted),
                cleanup_source=bool(payload.get("cleanup_source", False)), id=job_id,
                delete_telegram_source=bool(payload.get("delete_telegram_source", True)),
                stt_model=str(payload.get("stt_model") or settings.gemini_stt_model),
                text_model=str(payload.get("text_model") or "gemini-3.8-flash"),
                stt_mode=str(payload.get("stt_mode") or "verbatim"), lyrics_mode=bool(payload.get("lyrics_mode")),
                private_message_id=payload.get("private_message_id"),
                output_metadata=payload.get("output_metadata"),
                output_caption=payload.get("output_caption"), status_chat_id=payload.get("status_chat_id"),
                status_message_id=payload.get("status_message_id"),
                request_message_id=payload.get("request_message_id"),
                bot_review=payload.get("bot_review"),
            )
            status.update(state="queued", message="ادامه پس از راه‌اندازی دوباره", progress=0, output_mode=job.output_mode,
                          fingerprint=payload.get("fingerprint") or status.get("fingerprint"))
            self.statuses[job_id] = status
            self.controls[job_id] = False
            self.durable_job_ids.add(job_id)
            await self._persist_status(job_id)
            await self.queue.put(job)

    async def stop(self) -> None:
        for task in self.tasks:
            task.cancel()
        if self.tasks:
            await asyncio.gather(*self.tasks, return_exceptions=True)
        self.tasks = []
        self.task = None

    async def enqueue(self, job: STTJob) -> int:
        if not self.available and not job.api_keys:
            raise RuntimeError("TRANSCRIBE_API_KEY or GEMINI_API_KEYS must be configured")
        if job.api_keys and not self.available and not any(not task.done() for task in self.tasks):
            worker_count = 1
            self.tasks = [asyncio.create_task(self._run(), name=f"gemini-stt-worker-{index + 1}") for index in range(worker_count)]
            self.task = self.tasks[0]
        else:
            await self.start()
        fingerprint = hashlib.sha256(json.dumps({
            "user_id": job.user_id,
            "source_file_id": job.source_file_id,
            "private_message_id": job.private_message_id,
            "telegram_id": job.telegram_id,
            "folder_id": job.folder_id,
            "prompt": job.prompt,
            "post_prompts": job.post_prompts or [],
            "output_mode": job.output_mode,
            "bot_review": job.bot_review,
            "output_metadata": job.output_metadata,
            "stt_model": job.stt_model,
            "text_model": job.text_model,
            "stt_mode": job.stt_mode, "lyrics_mode": job.lyrics_mode,
        }, ensure_ascii=False, sort_keys=True, default=str).encode("utf-8")).hexdigest()
        for existing_id, status in self.statuses.items():
            if status.get("user_id") == job.user_id and status.get("fingerprint") == fingerprint and status.get("state") not in TERMINAL_STATES:
                job.id = existing_id
                return 1 + sum(1 for item in self.statuses.values() if item.get("state") not in TERMINAL_STATES and item.get("created_at", "") < status.get("created_at", ""))
        position = 1 + sum(1 for status in self.statuses.values() if status.get("state") not in {"done", "error", "cancelled"})
        job.id = job.id or uuid.uuid4().hex
        self.statuses[job.id] = {"id": job.id, "user_id": job.user_id, "source_file_id": job.source_file_id, "title": job.title, "output_mode": job.output_mode, "model": job.stt_model or settings.gemini_stt_model, "fingerprint": fingerprint, "state": "queued", "message": "منتظر نوبت", "progress": 0, "created_at": datetime.utcnow().isoformat()}
        self.controls[job.id] = False
        await create_job(
            job_id=job.id, user_id=job.user_id, kind="stt", title=job.title,
            payload={"id": job.id, "user_id": job.user_id, "source_file_id": job.source_file_id,
                     "title": job.title, "folder_id": job.folder_id, "prompt": job.prompt, "post_prompts": job.post_prompts or [],
                     "output_mode": job.output_mode, "telegram_id": job.telegram_id,
                     "private_message_id": job.private_message_id,
                     "cleanup_source": job.cleanup_source, "stt_model": job.stt_model,
                     "delete_telegram_source": job.delete_telegram_source,
                     "text_model": job.text_model, "stt_mode": job.stt_mode, "lyrics_mode": job.lyrics_mode,
                     "output_metadata": job.output_metadata, "output_caption": job.output_caption, "status_chat_id": job.status_chat_id,
                     "status_message_id": job.status_message_id,
                     "request_message_id": job.request_message_id, "bot_review": job.bot_review, "fingerprint": fingerprint},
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
        item = self.statuses.get(job_id)
        return dict(item) if item and item["user_id"] == user_id else None

    def list_statuses(self, user_id: int) -> list[dict]:
        return sorted((dict(item) for item in self.statuses.values() if item["user_id"] == user_id), key=lambda item: item["created_at"], reverse=True)[:50]

    def cancel(self, job_id: str, user_id: int) -> dict | None:
        item = self.statuses.get(job_id)
        if not item or item["user_id"] != user_id:
            return None
        if item["state"] not in TERMINAL_STATES:
            self.controls[job_id] = True
            item.update(state="cancelled", message="لغو شد", finished_at=datetime.utcnow().isoformat())
            self._persist_soon(job_id)
        return dict(item)

    def cancel_all(self,user_id:int) -> int:
        job_ids=[job_id for job_id,item in self.statuses.items() if item.get("user_id")==user_id and item.get("state") not in TERMINAL_STATES]
        for job_id in job_ids:
            self.cancel(job_id,user_id)
        return len(job_ids)

    def clear_finished(self,user_id:int) -> int:
        job_ids=[job_id for job_id,item in self.statuses.items() if item.get("user_id")==user_id and item.get("state") in TERMINAL_STATES]
        for job_id in job_ids:
            self.statuses.pop(job_id,None); self.controls.pop(job_id,None); self.durable_job_ids.discard(job_id)
        return len(job_ids)

    def dismiss(self, job_id: str, user_id: int) -> bool:
        item = self.statuses.get(job_id)
        if not item or item["user_id"] != user_id or item["state"] not in TERMINAL_STATES:
            return False
        self.statuses.pop(job_id, None); self.controls.pop(job_id, None)
        self.durable_job_ids.discard(job_id)
        return True

    async def _run(self) -> None:
        while True:
            job = await self.queue.get()
            try:
                if not self.controls.get(job.id):
                    await self._process(job)
            except asyncio.CancelledError:
                raise
            except Exception as error:
                if not self.controls.get(job.id):
                    logger.exception("STT job %s failed", job.id)
                    self.statuses[job.id].update(state="error", message=str(error) or "تبدیل صدا به متن انجام نشد.", finished_at=datetime.utcnow().isoformat())
                    await self._persist_status(job.id)
            finally:
                if job.status_chat_id and job.status_message_id and self.statuses.get(job.id, {}).get("state") in TERMINAL_STATES:
                    try:
                        await telegram.tg_client.delete_messages(job.status_chat_id, job.status_message_id)
                    except Exception:
                        logger.debug("Could not remove STT status message", exc_info=True)
                if job.cleanup_source and self.statuses.get(job.id, {}).get("state") in TERMINAL_STATES:
                    await self._cleanup_temporary_source(job)
                self.queue.task_done()

    async def _cleanup_temporary_source(self, job: STTJob) -> None:
        async with async_session() as db:
            source = await db.get(File, job.source_file_id)
            if source is None or source.user_id != job.user_id or not source.is_hidden:
                return
            channel_id, message_id = source.storage_channel_id, source.channel_message_id
            await db.delete(source)
            await db.commit()
        if job.delete_telegram_source:
            try:
                await telegram.tg_client.delete_messages(channel_id or settings.telegram_storage_channel_id, message_id)
            except Exception:
                logger.warning("Could not remove temporary STT source %s", message_id, exc_info=True)

    async def _process(self, job: STTJob) -> None:
        provider = GeminiSTTProvider(
            list(dict.fromkeys((job.api_keys or []) + self.provider.api_keys)),
            stt_model=job.stt_model or settings.gemini_stt_model,
            text_model=job.text_model or "gemini-3.8-flash",
            stt_mode=job.stt_mode,
        )
        worker_key = settings.transcribe_api_key.get_secret_value()
        worker_can_transcribe = bool(worker_key and not job.prompt.strip() and job.stt_mode == "verbatim")
        if not provider.api_keys and (not worker_can_transcribe or any(job.post_prompts or [])):
            raise RuntimeError("برای این نوع رونویسی یا ویرایش متن، کلید Gemini لازم است.")
        async with async_session() as db:
            user = await db.get(User, job.user_id)
            message = None
            if job.private_message_id and user:
                # Load direct requests in the signed-in user's private chat.
                # The transient descriptor is never inserted into the library.
                await db.commit()
                message = await telegram.tg_client.get_messages(user.telegram_id, job.private_message_id)
                media = next((getattr(message, kind, None) for kind in ("audio", "voice", "document", "video", "video_note")
                              if getattr(message, kind, None)), None)
                if media is None or getattr(message.chat, "id", None) != user.telegram_id:
                    raise RuntimeError("پیام صوتی اصلی دیگر در دسترس نیست.")
                mime = getattr(media, "mime_type", None) or ("audio/ogg" if message.voice else "video/mp4")
                source = File(file_name=getattr(media, "file_name", None) or "audio",
                              mime_type=mime, duration=getattr(media, "duration", None),
                              file_type="video" if mime.startswith("video/") or message.video or message.video_note else "audio")
            else:
                source = await db.scalar(select(File).where(File.id == job.source_file_id, File.user_id == job.user_id))
            if source is None or user is None:
                raise RuntimeError("فایل صوتی پیدا نشد.")
            has_audio_variant = source.file_type == "video" and bool(source.audio_variant_message_id)
            channel_id = (
                source.audio_variant_storage_channel_id or source.storage_channel_id or user.storage_channel_id or settings.telegram_storage_channel_id
                if has_audio_variant else source.storage_channel_id or user.storage_channel_id or settings.telegram_storage_channel_id
            )
            message_id = source.audio_variant_message_id if has_audio_variant else source.channel_message_id
            await db.commit()  # Release the connection before external work and status writes.
            if message is None:
                message = await telegram.tg_client.get_messages(channel_id, message_id)
            if not message:
                raise RuntimeError("نسخه اصلی فایل در دسترس نیست.")
            with tempfile.TemporaryDirectory(prefix="komod-stt-") as directory:
                suffix = ".m4a" if has_audio_variant else Path(source.file_name).suffix or mimetypes.guess_extension(source.mime_type or "") or ".bin"
                input_path = Path(directory) / f"source{suffix}"
                self.statuses[job.id].update(state="downloading", message="دریافت نسخه کم‌حجم صدا" if has_audio_variant else "دریافت فایل", progress=10)
                await self._persist_status(job.id)
                downloaded = await telegram.tg_client.download_media(message, file_name=str(input_path))
                if not downloaded:
                    raise RuntimeError("دریافت فایل از فضای ذخیره‌سازی انجام نشد.")
                media_path = Path(downloaded)
                mime_type = "audio/mp4" if has_audio_variant else source.mime_type or mimetypes.guess_type(media_path.name)[0] or "audio/ogg"
                if job.lyrics_mode:
                    self.statuses[job.id].update(message="تقویت صدای خواننده", progress=25)
                    await self._persist_status(job.id)
                    focused = Path(directory) / "voice.mp3"
                    if await asyncio.to_thread(enhance_singing, media_path, focused):
                        media_path, mime_type = focused, "audio/mpeg"
                media_size = media_path.stat().st_size
                use_worker = worker_can_transcribe and (media_size <= MAX_FILE_BYTES or not provider.api_keys)
                if use_worker and mime_type == "application/octet-stream":
                    mime_type = mimetypes.guess_type(media_path.name)[0] or mime_type
                source_duration = int(source.duration or 0)
                if source_duration <= 0:
                    source_duration = await asyncio.to_thread(probe_media_duration, media_path)
                resume_worker = bool(self.statuses[job.id].get("worker_background"))
                started_parts = int(self.statuses[job.id].get("worker_parts_started") or 0)
                long_worker_media = source_duration >= BACKGROUND_DURATION_SECONDS or media_size > BACKGROUND_FILE_BYTES
                needs_audio_extraction = source.file_type == "video" and not has_audio_variant
                segment_worker = use_worker and not resume_worker and bool(shutil.which("ffmpeg")) and (
                    started_parts > 0 or (long_worker_media and await supports_background_jobs(worker_key))
                )
                async_worker = use_worker and (segment_worker or resume_worker)
                async def transcribe_with_recovery(path: Path, media_type: str, prompt: str, label: str) -> str:
                    async def notify(message: str) -> None:
                        self.statuses[job.id].update(state="transcribing", message=message)
                        await self._persist_status(job.id)
                    try:
                        async with self.request_semaphore:
                            return await provider.transcribe(path, media_type, prompt, on_fallback=notify)
                    except IncompleteTranscriptError:
                        await notify("پاسخ کامل نبود؛ تقسیم صدا به قطعه‌های کوتاه‌تر و تلاش دوباره")
                        retry_dir = Path(directory) / f"retry-{label}"
                        retry_duration = await asyncio.to_thread(probe_media_duration, path)
                        retry_parts = await asyncio.to_thread(split_long_media, path, retry_dir, retry_duration, 45, True)
                        if len(retry_parts) <= 1:
                            raise
                        recovered = []
                        for retry_part in retry_parts:
                            if self.controls.get(job.id):
                                return ""
                            async with self.request_semaphore:
                                recovered.append(await provider.transcribe(retry_part, "audio/mpeg", prompt, on_fallback=notify))
                        return "\n\n".join(recovered)
                # Hydrogen can handle several minutes of audio in one request.
                # Avoid turning an ordinary voice message into many concurrent
                # API calls, which needlessly consumes project RPM and uploads.
                hydrogen = provider.stt_model == "gemini-4-hydrogen"
                segment_seconds = 8 * 60 if hydrogen else STT_SEGMENT_SECONDS
                segments = []
                if not use_worker and not job.lyrics_mode and (not hydrogen or source_duration > segment_seconds):
                    segments = await asyncio.to_thread(split_long_media, media_path, Path(directory), source_duration, segment_seconds)
                needs_compression = (
                    (media_size > MAX_FILE_BYTES or (async_worker and needs_audio_extraction))
                    if use_worker else
                    (source.file_type == "video" and not has_audio_variant) or media_size > 18 * 1024 * 1024
                )
                if not segment_worker and not segments and needs_compression and shutil.which("ffmpeg"):
                    compressed = Path(directory) / "speech.mp3"
                    command = ["ffmpeg", "-y", "-loglevel", "error", "-i", str(media_path), "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", str(compressed)]
                    await asyncio.to_thread(subprocess.run, command, check=True, capture_output=True)
                    media_path, mime_type = compressed, "audio/mpeg"
                if self.controls.get(job.id):
                    return
                if segment_worker:
                    parts = await asyncio.to_thread(split_worker_media, media_path, Path(directory))

                    async def report_batch(start: int, end: int) -> None:
                        self.statuses[job.id].update(
                            state="transcribing",
                            message=f"رونویسی بخش‌های {start + 1} تا {end} از {len(parts)}",
                            progress=35 + int(start / len(parts) * 42),
                            worker_parts_started=max(started_parts, end),
                        )
                        await self._persist_status(job.id)

                    markdown = await transcribe_worker_segments(
                        parts, worker_key, job.id, started_count=started_parts,
                        cancelled=lambda: bool(self.controls.get(job.id)), on_batch=report_batch,
                    )
                elif segments:
                    total_segments = len(segments)
                    chunks = [""] * total_segments
                    parallelism = min(total_segments, max(1, min(4, len(provider.api_keys))))
                    for batch_start in range(0, total_segments, parallelism):
                        if self.controls.get(job.id):
                            return
                        batch_end = min(total_segments, batch_start + parallelism)
                        progress = 35 + int((batch_start / total_segments) * 42)
                        self.statuses[job.id].update(
                            state="transcribing",
                            message=f"تبدیل هم‌زمان بخش‌های {batch_start + 1} تا {batch_end} از {total_segments}",
                            progress=progress,
                        )
                        await self._persist_status(job.id)

                        async def transcribe_segment(index: int) -> tuple[int, str]:
                            segment_prompt = (
                                f"{job.prompt.strip()}\n\n" if job.prompt.strip() else ""
                            ) + "متن همین قطعه را کامل و بدون خلاصه‌سازی بنویس. عنوان یا شمارهٔ بخش و توضیح اضافی ننویس."
                            content = await transcribe_with_recovery(segments[index], "audio/mpeg", segment_prompt, str(index))
                            content = normalize_transcript(content, keep_timestamps=prompt_requests_timestamps(job.prompt))
                            if not content:
                                raise RuntimeError(f"متن قطعهٔ {index + 1} از فایل خالی برگشت.")
                            return index, content

                        results = await asyncio.gather(*(transcribe_segment(index) for index in range(batch_start, batch_end)))
                        for index, content in results:
                            chunks[index] = content
                        self.statuses[job.id].update(progress=35 + int((batch_end / total_segments) * 42))
                        await self._persist_status(job.id)
                    markdown = "\n\n".join(chunks)
                else:
                    self.statuses[job.id].update(state="transcribing", message="در حال تبدیل", progress=45)
                    await self._persist_status(job.id)
                    if async_worker:
                        self.statuses[job.id].update(
                            worker_background=True, message="در حال پیگیری رونویسی فایل بلند",
                        )
                        await self._persist_status(job.id)
                        async with self.request_semaphore:
                            markdown = await transcribe_background(
                                media_path, mime_type, worker_key, job.id,
                                resume=resume_worker, cancelled=lambda: bool(self.controls.get(job.id)),
                            )
                    elif use_worker:
                        async with self.request_semaphore:
                            markdown = await transcribe_file(media_path, mime_type, worker_key)
                    else:
                        markdown = await transcribe_with_recovery(media_path, mime_type, job.prompt, "full")
                    markdown = normalize_transcript(markdown, keep_timestamps=prompt_requests_timestamps(job.prompt))
            if self.controls.get(job.id):
                return
            for index, instruction in enumerate(job.post_prompts or []):
                if self.controls.get(job.id):
                    return
                progress = min(82, 60 + int((index / max(1, len(job.post_prompts or []))) * 20))
                self.statuses[job.id].update(state="transcribing", message=f"پردازش هوشمند؛ مرحله {index + 1} از {len(job.post_prompts or [])}", progress=progress)
                await self._persist_status(job.id)
                markdown = await provider.refine_text(markdown, instruction)
            timestamp_prompt = "\n".join([job.prompt, *(job.post_prompts or [])])
            markdown = normalize_transcript(markdown, keep_timestamps=prompt_requests_timestamps(timestamp_prompt))
            if job.lyrics_mode:
                markdown = re.sub(r"\n+(?=\[\d+:)", "\n", markdown)
            if job.output_mode == "temporary":
                if job.telegram_id:
                    with tempfile.TemporaryDirectory(prefix="komod-stt-preview-") as directory:
                        path = Path(directory) / f"{sanitize_filename(job.title or 'متن')}.md"
                        path.write_text(markdown, encoding="utf-8")
                        delivered = await telegram.tg_client.send_document(
                            job.telegram_id,
                            str(path),
                            caption=(job.output_caption if job.output_caption is not None else job.title)[:1024],
                            reply_to_message_id=job.request_message_id,
                        )
                self.statuses[job.id].update(state="done", message="متن آماده است", progress=100, content=markdown, finished_at=datetime.utcnow().isoformat())
                await self._persist_status(job.id)
                if job.bot_review and job.telegram_id:
                    await speech_review.offer(job, "stt", delivered)
                return
            self.statuses[job.id].update(state="saving", message="ذخیره Markdown", progress=85)
            await self._persist_status(job.id)
            stored = await self._store(db, user, job, markdown)
            if job.telegram_id:
                try:
                    delivered = await telegram.tg_client.copy_message(
                        job.telegram_id,
                        stored.storage_channel_id or settings.telegram_storage_channel_id,
                        stored.channel_message_id,
                        reply_to_message_id=job.request_message_id,
                    )
                    if job.bot_review:
                        await speech_review.offer(job, "stt", delivered)
                except Exception:
                    self.statuses[job.id].update(delivery_failed=True)
                    logger.warning("STT output was saved but could not be sent to user %s", job.telegram_id, exc_info=True)
            self.statuses[job.id].update(state="done", message="متن ذخیره شد", progress=100, content=markdown, file_id=stored.id, finished_at=datetime.utcnow().isoformat())
            await self._persist_status(job.id)

    async def _store(self, db, user: User, job: STTJob, markdown: str) -> File:
        folder_id = job.folder_id
        if folder_id is None:
            default = (await db.execute(select(Folder).where(Folder.user_id == user.id, Folder.is_default.is_(True)))).scalar_one_or_none()
            if default is None:
                default = Folder(user_id=user.id, name="فایل‌های من", is_default=True); db.add(default); await db.flush()
            folder_id = default.id
        elif (await db.execute(select(Folder.id).where(Folder.id == folder_id, Folder.user_id == user.id))).scalar_one_or_none() is None:
            raise RuntimeError("کشوی مقصد پیدا نشد.")
        title = sanitize_filename(job.title or "رونویسی صدا")
        with tempfile.TemporaryDirectory(prefix="komod-stt-output-") as directory:
            path = Path(directory) / f"{title}.md"; path.write_text(markdown, encoding="utf-8")
            target = user.storage_channel_id or settings.telegram_storage_channel_id
            message = await telegram.tg_client.send_document(target, str(path), caption=job.title[:1024])
            media = message.document
            record = File(activity_source="stt",user_id=user.id, folder_id=folder_id, file_id=media.file_id, file_unique_id=media.file_unique_id, channel_message_id=message.id, storage_channel_id=target, file_name=path.name, description=(job.output_metadata or {}).get("description") or "🎙️ رونویسی‌شده با هوش مصنوعی", search_text=markdown, tags_json=json.dumps((job.output_metadata or {}).get("tags") or ["صدا‌به‌متن"], ensure_ascii=False), file_size=media.file_size or os.path.getsize(path), mime_type="text/markdown", file_type="text")
            db.add(record); await db.commit(); await db.refresh(record)
            return record


stt_queue = STTQueue()
