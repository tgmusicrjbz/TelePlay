"""Production transcription pipeline for the shared, durable STT queue."""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from datetime import datetime
import json
import logging
import mimetypes
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.error import URLError
import uuid

from sqlalchemy import select

from . import speech_review, telegram
from .database import async_session
from .models import File, ProcessingJob, User
from .services import sanitize_filename
from .streaming import playable_message_media
from .stt import (
    GeminiSTTProvider, IncompleteTranscriptError, STTJob, STTQueue, TERMINAL_STATES,
    WORKER_SEGMENT_PARALLELISM, enhance_singing, normalize_transcript, probe_media_duration,
    prompt_requests_timestamps, settings, split_long_media, split_worker_media,
)
from .stt_diagnostics import failure_reason, record, snapshot
from .transcribe_worker import (
    BACKGROUND_DURATION_SECONDS, BACKGROUND_FILE_BYTES, MAX_FILE_BYTES,
    TranscribeConnectionError, TranscribeWorkerError, supports_background_jobs,
    transcribe_background, transcribe_file,
)

logger = logging.getLogger(__name__)
NETWORK_ERRORS = (RuntimeError, TimeoutError, ConnectionError, URLError)
MEDIA_ERRORS = (OSError, subprocess.SubprocessError, RuntimeError)


class SpeechReports:
    """Private diagnostics for both queues, separate from user-facing job results."""
    def __init__(self, queue, kind: str):
        self.kind = kind
        self.queue = queue
        self.traces: OrderedDict[str, dict] = OrderedDict()

    async def _save_trace(self, job_id: str, trace: dict):
        # Input metadata is never returned by the public history or remote API.
        # Keep the same lifetime as the job, including manual deletion.
        try:
            async with async_session() as db:
                row = await db.get(ProcessingJob, job_id)
                if row and row.kind == self.kind:
                    payload = json.loads(row.payload_json)
                    payload["diagnostics"] = trace
                    row.payload_json = json.dumps(payload, ensure_ascii=False)
                    await db.commit()
        except Exception:
            logger.warning("Could not save %s diagnostics for %s", self.kind, job_id)

    async def recent(self, limit: int = 20) -> list[dict]:
        jobs = [s for s in self.queue.statuses.values() if s.get("created_at") and s.get("id")]
        # The worker runs FIFO. Show the jobs nearest the head of the queue first.
        active = [s for s in jobs if s["state"] not in TERMINAL_STATES]
        active.sort(key=lambda s: (s["state"] == "queued", s["created_at"]))
        finished = sorted((s for s in jobs if s["state"] in TERMINAL_STATES),
                          key=lambda s: s["created_at"], reverse=True)
        items = (active + finished)[:limit]
        missing = [s["id"] for s in items if s["id"] not in self.traces and s["state"] in TERMINAL_STATES]
        if missing:
            async with async_session() as db:
                rows = (await db.execute(select(ProcessingJob.id, ProcessingJob.payload_json).where(
                    ProcessingJob.kind == self.kind, ProcessingJob.id.in_(missing),
                ))).all()
            for job_id, payload in rows:
                self.traces.setdefault(job_id, json.loads(payload).get("diagnostics", {}))
            self._trim()
        return [snapshot(item, self.traces.get(item["id"], {})) for item in items
                if item["state"] not in TERMINAL_STATES or self.traces.get(item["id"])
                or item["state"] == "error"]

    def _trim(self):
        while len(self.traces) > 100:
            self.traces.popitem(last=False)


class SpeechProcessor(SpeechReports):
    def __init__(self, queue: STTQueue):
        super().__init__(queue, "stt")

    async def process(self, job: STTJob):
        status = self.queue.statuses[job.id]
        trace = self.traces.setdefault(job.id, {})
        trace.update(started=datetime.utcnow().isoformat(), active={}, active_since={})
        if trace.get("events"):
            last = trace["events"][-1]
            record(trace, last["stage"], part=last["part"], reason="راه‌اندازی مجدد سرویس · شروع دوبارهٔ پردازش")
            for key in ("download", "total", "completed"):
                trace.pop(key, None)
        self._trim()
        run = Transcription(self.queue, job, status, trace)
        task = asyncio.create_task(run.execute())
        loop = asyncio.get_running_loop()
        changed = checkpoint = loop.time()
        marker = None
        try:
            while not task.done():
                await asyncio.wait({task}, timeout=1)
                if run.cancelled() and not task.done():
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
                    break
                if task.done():
                    break
                now = loop.time()
                current = ((trace.get("events") or [{}])[-1].get("at"), trace.get("download"), status.get("progress"))
                if current != marker:
                    marker, changed = current, now
                elif now - changed >= 630:
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
                    raise TimeoutError("توقف پیشرفت برای بیش از ۱۰ دقیقه")
                if job.id in self.queue.durable_job_ids and now - checkpoint >= 30:
                    checkpoint = now
                    try:
                        await asyncio.wait_for(self._save_trace(job.id, trace), 5)
                    except TimeoutError:
                        logger.warning("STT checkpoint timeout for %s", job.id)
            if task.cancelled() and not run.cancelled():
                raise RuntimeError("پردازش در میانهٔ کار قطع شد")
            if run.cancelled():
                await asyncio.gather(task, return_exceptions=True)
            else:
                await task
        except asyncio.CancelledError:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            if job.id in self.queue.durable_job_ids and status["state"] not in TERMINAL_STATES:
                try:
                    await asyncio.wait_for(self._save_trace(job.id, trace), 5)
                except TimeoutError:
                    logger.warning("STT shutdown checkpoint timeout for %s", job.id)
            raise
        except Exception as error:
            if not run.cancelled():
                previous = (trace.get("events") or [{"stage": "شروع پردازش", "part": 0, "reason": ""}])[-1]
                if not previous["reason"] or str(error) == "توقف پیشرفت برای بیش از ۱۰ دقیقه":
                    run.note(previous["stage"], error, previous["part"])
                logger.error("STT job %s failed at %s: %s", job.id, previous["stage"], failure_reason(error))
                # Keep raw HTTP bodies, request URLs, local paths and RPC details private.
                message = str(error) if isinstance(error, TranscribeWorkerError) else "تبدیل صدا به متن انجام نشد."
                if str(error) in ("پیام صوتی اصلی دیگر در دسترس نیست.", "فایل صوتی پیدا نشد.",
                                  "نسخه اصلی فایل در دسترس نیست.", "کشوی مقصد پیدا نشد.",
                                  "برای این نوع رونویسی یا ویرایش متن، کلید Gemini لازم است."):
                    message = str(error)
                await run.update(state="error", message=message, finished_at=datetime.utcnow().isoformat())
        finally:
            if status["state"] in TERMINAL_STATES:
                info = snapshot(status, trace)
                logger.info("STT job %s state=%s elapsed=%s queue=%s audio=%s", job.id, status["state"],
                            info["elapsed"], info["queue"], info["audio"])
                if job.id in self.queue.durable_job_ids:
                    try:
                        await asyncio.wait_for(self._save_trace(job.id, trace), 10)
                    except TimeoutError:
                        logger.warning("Timed out saving STT diagnostics for %s", job.id)


class Transcription:
    def __init__(self, queue: STTQueue, job: STTJob, status: dict, trace: dict):
        self.queue, self.job, self.status, self.trace = queue, job, status, trace
        self.worker_key = settings.transcribe_api_key.get_secret_value()
        self.provider = GeminiSTTProvider(
            list(dict.fromkeys((job.api_keys or []) + queue.provider.api_keys)),
            stt_model=job.stt_model or settings.gemini_stt_model,
            text_model=job.text_model or "gemini-3.8-flash", stt_mode=job.stt_mode,
        )
        self.use_worker = bool(self.worker_key and not job.prefer_gemini and not job.prompt.strip() and job.stt_mode == "verbatim")
        self.keep_time = prompt_requests_timestamps(job.prompt)
        self.lock = asyncio.Lock()

    def cancelled(self):
        return self.queue.controls.get(self.job.id, True)

    def note(self, stage: str, error: Exception | None = None, part: int = 0):
        record(self.trace, stage, reason=failure_reason(error) if error else "", part=part)
        if part:
            self.trace["active"][str(part)] = stage
            self.trace.setdefault("active_since", {})[str(part)] = self.trace["events"][-1]["at"]

    async def update(self, **changes):
        async with self.lock:
            if not self.cancelled():
                self.status.update(changes)
                await self.queue._persist_status(self.job.id)

    def checked(self, content: str):
        text = normalize_transcript(content, keep_timestamps=self.keep_time)
        if not text:
            raise IncompleteTranscriptError("پاسخ خالی")
        return text

    async def gemini(self, path: Path, mime: str, part: int):
        prompt = self.job.prompt
        if part:
            prompt += "\nمتن همین قطعه را کامل و بدون خلاصه‌سازی بنویس. عنوان یا شمارهٔ بخش و توضیح اضافی ننویس."

        async def fallback(message: str):
            # These notifications are local model/key switch descriptions.
            self.note(message, part=part)
            await self.update(message=message)

        async def request(source: Path, media_type: str):
            self.note("انتظار برای اتصال به Gemini", part=part)
            async with self.queue.request_semaphore:
                model = (self.provider.segment_fallback if part else None) or self.provider.stt_model
                self.note(f"Gemini · {model}", part=part)
                result = await asyncio.wait_for(
                    self.provider.transcribe(source, media_type, prompt, on_fallback=fallback,
                                             on_stage=lambda stage: self.note(stage, part=part), segment=bool(part)),
                    220 if part else 600,
                )
            return self.checked(result)

        try:
            return await request(path, mime)
        except IncompleteTranscriptError as error:
            self.note("پاسخ ناقص · تقسیم به قطعه‌های ۴۵ ثانیه‌ای", error, part)
            pieces = await asyncio.wait_for(asyncio.to_thread(split_long_media, path, path.parent / f"retry-{part}", 0, 45, True), 180)
            if len(pieces) <= 1:
                raise
            return "\n\n".join([await request(piece, "audio/mpeg") for piece in pieces])

    async def worker(self, path: Path, mime: str, part: int, background: bool, resume: bool):
        def stage(label: str, error: Exception | None):
            self.note(label, error, part)

        def retry(delay: int, error: Exception):
            stage(f"تلاش مجدد Worker پس از {delay} ثانیه", error)

        if background:
            job_id = uuid.uuid5(uuid.UUID(self.job.id), f"opus-90s:{part - 1}").hex if part else self.job.id
            self.note("رونویسی پس‌زمینه با Worker", part=part)
            try:
                result = await asyncio.wait_for(transcribe_background(
                    path, mime, self.worker_key, job_id, resume=resume, cancelled=self.cancelled, on_stage=stage,
                ), 180 if part else 600)
                return self.checked(result)
            except NETWORK_ERRORS as error:
                self.note("رونویسی پس‌زمینه با Worker", error, part)
                if getattr(error, "status", None) in (401, 403, 429):
                    raise

        for attempt in range(2):
            self.note("درخواست مستقیم Worker" if not attempt else "تلاش دوم Worker", part=part)
            try:
                result = await asyncio.wait_for(
                    transcribe_file(path, mime, self.worker_key,
                                    retry_delays=() if self.provider.api_keys else (5, 15, 30), on_retry=retry),
                    150 if part or (self.trace.get("audio") or 600) < BACKGROUND_DURATION_SECONDS else 600,
                )
                return self.checked(result)
            except NETWORK_ERRORS as error:
                self.note("درخواست مستقیم Worker", error, part)
                if self.provider.api_keys:
                    raise
                if (not attempt and not background and not part and mime.startswith("audio/")
                        and getattr(error, "status", 0) in {500, 502, 503, 504, 524}):
                    self.note("بررسی مسیر پس‌زمینه پس از خطای Worker")
                    try:
                        supported = await asyncio.wait_for(supports_background_jobs(self.worker_key), 10)
                    except NETWORK_ERRORS as probe_error:
                        self.note("بررسی قابلیت‌های Worker", probe_error)
                        supported = False
                    if supported:
                        self.note("تلاش پس‌زمینه با Worker")
                        await self.update(worker_background=True)
                        result = await asyncio.wait_for(transcribe_background(
                            path, mime, self.worker_key, self.job.id, resume=False, cancelled=self.cancelled, on_stage=stage,
                        ), 300)
                        return self.checked(result)
                if attempt:
                    raise
                if isinstance(error, (TranscribeConnectionError, TimeoutError, ConnectionError)) or getattr(error, "status", 0) in {408, 500, 504, 524}:
                    self.note("تلاش مجدد Worker پس از ۲ ثانیه", part=part)
                    await asyncio.sleep(2)
                elif getattr(error, "status", 0) in {400, 413, 415, 422} or type(error) in (RuntimeError, IncompleteTranscriptError):
                    self.note("تبدیل قالب به MP3", part=part)
                    path = await self.compress(path)
                    mime = "audio/mpeg"
                else:
                    raise

    async def convert(self, path: Path, mime: str, part: int, worker: bool, background: bool, resume: bool):
        if worker:
            try:
                return await self.worker(path, mime, part, background, resume)
            except NETWORK_ERRORS as error:
                if not self.provider.api_keys:
                    if (not part and (self.trace.get("audio") or 0) >= BACKGROUND_DURATION_SECONDS
                            and getattr(error, "status", 0) not in (401, 403, 429) and shutil.which("ffmpeg")):
                        self.note("تلاش مستقیم با قطعه‌های ۴۵ ثانیه‌ای", error)
                        pieces = await asyncio.to_thread(split_long_media, path, path.parent / "short", 0, 45, True)
                        if len(pieces) > 1:
                            return await self.batch(pieces, "audio/mpeg", worker=True)
                    raise
                self.note("تغییر مسیر از Worker به Gemini", error, part)
                if not part and not self.job.lyrics_mode and self.trace.get("audio", 0) >= BACKGROUND_DURATION_SECONDS:
                    pieces = await asyncio.wait_for(asyncio.to_thread(split_long_media, path, path.parent / "direct", self.trace["audio"]), 180)
                    if pieces:
                        return await self.batch(pieces, "audio/mpeg", worker=False)
        return await self.gemini(path, mime, part)

    async def batch(self, parts: list[Path], mime: str, *, worker: bool, background: bool = False):
        total = len(parts)
        self.trace.update(total=total, completed=0)
        parallel = WORKER_SEGMENT_PARALLELISM if worker else max(1, min(4, len(self.provider.api_keys)))
        started = self.status.get("worker_parts_started", 0)

        failed = {}

        async def one(index: int):
            try:
                result = await self.convert(parts[index], mime, index + 1, worker, background, index < started)
            except Exception as error:
                stage = self.trace["active"].get(str(index + 1), "تبدیل قطعه")
                failed[id(error)] = (stage, index + 1)
                raise
            finally:
                self.trace.get("active_since", {}).pop(str(index + 1), None)
                self.trace["active"].pop(str(index + 1), None)
            self.trace["completed"] += 1
            record(self.trace, "تکمیل قطعه", part=index + 1)
            self.status["progress"] = 35 + int(self.trace["completed"] / total * 42)
            return result

        chunks = []
        for start in range(0, total, parallel):
            end = min(start + parallel, total)
            await self.update(state="transcribing", message=f"رونویسی بخش‌های {start + 1} تا {end} از {total}",
                              progress=35 + int(start / total * 42),
                              **({"worker_parts_started": max(started, end)} if background else {}))
            tasks = [asyncio.create_task(one(i)) for i in range(start, end)]
            try:
                chunks.extend(await asyncio.gather(*tasks))
            except BaseException as error:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                if id(error) in failed:
                    stage, part = failed[id(error)]
                    record(self.trace, stage, reason=failure_reason(error), part=part)
                raise
        return "\n\n".join(chunks)

    async def compress(self, path: Path):
        target = path.with_name(path.stem + "-mono.mp3")
        await asyncio.to_thread(subprocess.run, [
            "ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-protocol_whitelist", "file", "-i", str(path), "-vn",
            "-ac", "1", "-ar", "16000", "-b:a", "48k", str(target),
        ], check=True, capture_output=True, timeout=180)
        return target

    async def transcribe(self, path: Path, mime: str, duration: int, video: bool):
        self.note("بررسی مدت و قالب صدا")
        size = path.stat().st_size
        duration = duration or await asyncio.to_thread(probe_media_duration, path)
        self.trace["audio"] = duration
        worker = self.use_worker
        long = duration >= BACKGROUND_DURATION_SECONDS or size > BACKGROUND_FILE_BYTES
        resume = bool(self.status.get("worker_background"))
        ffmpeg = shutil.which("ffmpeg")
        if worker and ffmpeg and long and not resume:
            self.note("بررسی پشتیبانی Worker از پردازش پس‌زمینه")
            try:
                background = bool(self.status.get("worker_parts_started")) or await asyncio.wait_for(
                    supports_background_jobs(self.worker_key), 10,
                )
            except NETWORK_ERRORS as error:
                self.note("بررسی قابلیت‌های Worker", error)
                background = False
                # Use small synchronous parts if the capability probe is down.
                split = True
            else:
                split = background or size > MAX_FILE_BYTES
            if split:
                self.note("تقسیم صدا به قطعه‌های ۹۰ ثانیه‌ای")
                try:
                    parts = await asyncio.wait_for(asyncio.to_thread(split_worker_media, path, path.parent), 180)
                except MEDIA_ERRORS as error:
                    self.note("تقسیم صدا با FFmpeg", error)
                else:
                    return await self.batch(parts, "audio/ogg", worker=True, background=background)

        if size > MAX_FILE_BYTES and self.provider.api_keys and not resume:
            worker = False
        if not worker and not self.job.lyrics_mode and duration >= BACKGROUND_DURATION_SECONDS:
            seconds = 120
            self.note("تقسیم صدا به قطعه‌های ۲ دقیقه‌ای")
            pieces = await asyncio.wait_for(asyncio.to_thread(split_long_media, path, path.parent, duration, seconds), 180)
            if pieces:
                return await self.batch(pieces, "audio/mpeg", worker=False)

        if ffmpeg and (size > (MAX_FILE_BYTES if worker else 18 * 1024 * 1024) or (video and (not worker or resume))):
            self.note("استخراج و فشرده‌سازی صدا")
            path, mime = await self.compress(path), "audio/mpeg"
        await self.update(state="transcribing", message="در حال تبدیل", progress=45)
        return await self.convert(path, mime, 0, worker, worker and resume, resume)

    async def download(self, user: User, source: File | None, directory: Path):
        """Resolve only the requested user's references, never a message number alone."""
        private = source is None
        original_chat = None if private else source.storage_channel_id or user.storage_channel_id or settings.telegram_storage_channel_id
        review = self.job.bot_review or {}
        candidates = []
        if private:
            candidates.append(("پیام خصوصی", user.telegram_id, self.job.private_message_id,
                               review.get("source_unique"), None, False))
        else:
            if source.file_type == "video" and source.audio_variant_message_id:
                candidates.append(("نسخه کم‌حجم", source.audio_variant_storage_channel_id or original_chat,
                                   source.audio_variant_message_id, source.audio_variant_unique_id,
                                   source.audio_variant_file_id, True))
            candidates.append(("نسخه اصلی", original_chat, source.channel_message_id,
                               source.file_unique_id, source.file_id, False))
            # Older files have no explicit channel. The user's default may have changed.
            if (not source.storage_channel_id and original_chat != settings.telegram_storage_channel_id
                    and source.file_unique_id):
                candidates.append(("کانال پیش‌فرض کمد", settings.telegram_storage_channel_id,
                                   source.channel_message_id, source.file_unique_id, None, False))
            if review.get("source_id") and review.get("source_unique") == source.file_unique_id:
                candidates.append(("پیام خصوصی اولیه", user.telegram_id, review["source_id"],
                                   source.file_unique_id, None, False))

        await self.update(state="downloading", message="دریافت فایل", progress=10)
        tried = set()
        for label, chat, message_id, unique, saved_id, variant in candidates:
            stage = f"بررسی {label} در تلگرام"
            self.note(stage)
            media = message = None
            try:
                message = await asyncio.wait_for(telegram.tg_client.get_messages(chat, message_id), 45)
                media = playable_message_media(message)
                if not media or getattr(message, "empty", False):
                    raise RuntimeError("پیام تلگرام رسانهٔ قابل دریافت ندارد.")
                if (getattr(getattr(message, "chat", None), "id", None) != chat
                        or (unique and getattr(media, "file_unique_id", None) != unique)):
                    raise RuntimeError("مشخصات رسانه با فایل درخواستی یکسان نیست.")
            except Exception as error:
                self.note(stage, error)
                media = message = None

            mime = "audio/mp4" if variant else (
                getattr(source, "mime_type", None) or getattr(media, "mime_type", None)
                or ("audio/ogg" if getattr(message, "voice", None) else "video/mp4")
            )
            name = getattr(source, "file_name", None) or getattr(media, "file_name", None) or ""
            suffix = ".m4a" if variant else Path(name).suffix or mimetypes.guess_extension(mime) or ".bin"
            duration = int(getattr(source, "duration", None) or getattr(media, "duration", None) or 0)
            video = not variant and (source.file_type == "video" if source else bool(
                mime.startswith("video/") or getattr(message, "video", None) or getattr(message, "video_note", None)
            ))
            if duration:
                self.trace["audio"] = duration
            expected = getattr(media, "file_size", None) or (
                source.audio_variant_size if variant else getattr(source, "file_size", None)
            )

            async def progress(current, total):
                size = total or expected
                if size:
                    self.trace["download"] = min(100, int(100 * current / size))

            # Bypass Message.media, which can be missing even on valid voice documents.
            fresh = getattr(media, "file_id", None)
            refs = [(fresh or message, f"دریافت {label} از تلگرام"), (saved_id, "دریافت با شناسه ذخیره‌شده")]
            if fresh and (not saved_id or fresh == saved_id):
                # Passing the typed Telegram object preserves the size and media
                # metadata that are absent when downloading by file_id alone.
                refs.append((media, "تلاش مجدد با مشخصات رسانهٔ تلگرام"))
            for ref, stage in refs:
                if not ref or (isinstance(ref, str) and ref in tried):
                    continue
                if isinstance(ref, str):
                    tried.add(ref)
                self.note(stage)
                self.trace.pop("download", None)
                target = directory / f"source-{len(tried)}{suffix}"
                try:
                    downloaded = await asyncio.wait_for(telegram.tg_client.download_media(
                        ref, file_name=str(target), **({"progress": progress} if expected else {}),
                    ), 600)
                    if not downloaded or not Path(downloaded).stat().st_size:
                        raise RuntimeError("دریافت فایل از فضای ذخیره‌سازی انجام نشد.")
                    if expected and Path(downloaded).stat().st_size < expected:
                        raise RuntimeError("دریافت فایل ناقص بود.")
                    self.trace["download"] = 100
                    return Path(downloaded), mime, duration, video
                except Exception as error:
                    self.note(stage, error)
        raise RuntimeError("پیام صوتی اصلی دیگر در دسترس نیست." if private else "نسخه اصلی فایل در دسترس نیست.")

    async def execute(self):
        job = self.job
        self.note("بررسی تنظیمات سرویس")
        if not self.provider.api_keys and (not self.use_worker or any(job.post_prompts or [])):
            raise RuntimeError("برای این نوع رونویسی یا ویرایش متن، کلید Gemini لازم است.")
        self.note("یافتن پیام و فایل صوتی")
        async with async_session() as db:
            user = await db.get(User, job.user_id)
            source = None
            if not job.private_message_id:
                source = await db.scalar(select(File).where(File.id == job.source_file_id, File.user_id == job.user_id))
            if user is None or (source is None and not job.private_message_id):
                raise RuntimeError("فایل صوتی پیدا نشد.")
            await db.commit()
            with tempfile.TemporaryDirectory(prefix="komod-stt-") as directory:
                media_path, mime_type, duration, video = await asyncio.wait_for(
                    self.download(user, source, Path(directory)), 720,
                )
                if job.lyrics_mode:
                    self.note("تقویت صدای خواننده")
                    await self.update(message="تقویت صدای خواننده", progress=25)
                    focused = Path(directory) / "voice.mp3"
                    if await asyncio.to_thread(enhance_singing, media_path, focused):
                        media_path, mime_type = focused, "audio/mpeg"

                if mime_type == "application/octet-stream":
                    mime_type = mimetypes.guess_type(media_path.name)[0] or mime_type
                markdown = await self.transcribe(
                    media_path, mime_type, duration, video,
                )
            for index, instruction in enumerate(job.post_prompts or []):
                if self.cancelled():
                    return
                stage = f"پردازش هوشمند · مرحله {index + 1} از {len(job.post_prompts)}"
                self.note(stage)
                await self.update(state="transcribing", message=stage, progress=max(77, self.status["progress"]))
                markdown = await asyncio.wait_for(self.provider.refine_text(markdown, instruction), 300)

            if self.cancelled():
                return
            self.note("آماده‌سازی متن نهایی")
            self.keep_time = prompt_requests_timestamps("\n".join([job.prompt, *(job.post_prompts or [])]))
            markdown = self.checked(markdown)
            if job.lyrics_mode:
                markdown = re.sub(r"\n+(?=\[\d+:)", "\n", markdown)
            delivered = None
            extra = {}
            if job.output_mode == "temporary":
                message = "متن آماده است"
                if job.telegram_id:
                    self.note("ارسال متن به تلگرام")
                    await self.update(state="saving", message="ارسال متن به تلگرام", progress=90)
                    with tempfile.TemporaryDirectory(prefix="komod-stt-preview-") as directory:
                        path = Path(directory) / f"{sanitize_filename(job.title or 'متن')}.md"
                        path.write_text(markdown, encoding="utf-8")
                        try:
                            delivered = await asyncio.wait_for(telegram.tg_client.send_document(
                                job.telegram_id, str(path),
                                caption=(job.output_caption if job.output_caption is not None else job.title)[:1024],
                                reply_to_message_id=job.request_message_id,
                            ), 90)
                        except Exception as error:
                            self.note("ارسال متن به تلگرام", error)
                            extra["delivery_failed"] = True
                            message = "ارسال به تلگرام ناموفق بود. متن در تاریخچهٔ تبدیل آماده است."
            else:
                message = "متن ذخیره شد"
                self.note("ذخیره در کمد")
                await self.update(state="saving", message="ذخیره Markdown", progress=85)
                if self.cancelled():
                    return
                stored = await asyncio.wait_for(self.queue._store(db, user, job, markdown), 120)
                extra["file_id"] = stored.id
                if job.telegram_id:
                    self.note("ارسال نسخه ذخیره‌شده به تلگرام")
                    try:
                        delivered = await asyncio.wait_for(telegram.tg_client.copy_message(
                            job.telegram_id, stored.storage_channel_id or settings.telegram_storage_channel_id,
                            stored.channel_message_id, reply_to_message_id=job.request_message_id,
                        ), 60)
                    except Exception as error:
                        extra["delivery_failed"] = True
                        message = "متن در کمد ذخیره شد. ارسال به تلگرام ناموفق بود."
                        self.note("ارسال به تلگرام", error)
            self.note(message)
            await self.update(state="done", message=message, progress=100, content=markdown,
                              finished_at=datetime.utcnow().isoformat(), **extra)
            if job.bot_review and delivered:
                try:
                    await asyncio.wait_for(speech_review.offer(job, "stt", delivered), 30)
                except Exception as error:
                    self.note("ارسال پیشنهاد ذخیره", error)
