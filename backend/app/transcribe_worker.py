"""Client for the Cloudflare speech-to-text Worker."""

import asyncio
from collections.abc import Callable
import json
import re
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

TRANSCRIBE_URL = "https://mehdi-voice-to-text.cfnew-32b.workers.dev/transcribe"
MAX_FILE_BYTES = 19 * 1024 * 1024
CLIENT_TIMEOUT_SECONDS = 600
RETRY_DELAYS = (5, 15, 30)
RETRY_STATUSES = {429, 502, 503}
BACKGROUND_FILE_BYTES = 8 * 1024 * 1024
BACKGROUND_DURATION_SECONDS = 120
BACKGROUND_POLL_SECONDS = 8
BACKGROUND_VISIBILITY_SECONDS = 90
BACKGROUND_TIMEOUT_SECONDS = 26 * 60


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class TranscribeWorkerError(RuntimeError):
    def __init__(self, status: int) -> None:
        self.status = status
        message = {
            400: "قالب یا محتوای فایل برای سرویس رونویسی معتبر نیست.",
            401: "کلید سرویس رونویسی پذیرفته نشد.",
            413: "فایل از سقف ۱۹ مگابایت سرویس رونویسی بزرگ‌تر است.",
            429: "سهمیه یا محدودیت درخواست سرویس رونویسی پر شده است.",
            502: "سرویس رونویسی موقتاً در دسترس نیست.",
            503: "سرویس رونویسی موقتاً در دسترس نیست.",
        }.get(status, "سرویس رونویسی نتوانست فایل را پردازش کند.")
        super().__init__(f"{message} (HTTP {status})")


class TranscribeConnectionError(RuntimeError):
    pass


def _request_headers(api_key: str) -> dict[str, str]:
    return {"X-API-Key": api_key, "User-Agent": "TelePlay/1.0"}


def _make_request(path: Path, mime_type: str, api_key: str, url: str = TRANSCRIBE_URL, method: str = "POST") -> Request:
    if path.stat().st_size > MAX_FILE_BYTES:
        raise TranscribeWorkerError(413)
    boundary = uuid4().hex
    filename = re.sub(r'[^a-zA-Z0-9_.-]', '_', path.name)
    if not re.fullmatch(r"[\w.+-]+/[\w.+-]+", mime_type, re.ASCII):
        mime_type = "application/octet-stream"
    prefix = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f"Content-Type: {mime_type}\r\n\r\n"
    ).encode("ascii")
    return Request(
        url,
        data=b"".join((prefix, path.read_bytes(), f"\r\n--{boundary}--\r\n".encode("ascii"))),
        headers={
            **_request_headers(api_key),
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method=method,
    )


def _fetch_json(request: Request, timeout: int = CLIENT_TIMEOUT_SECONDS, accepted: tuple[int, ...] = (200,)) -> dict:
    try:
        with build_opener(_NoRedirect()).open(request, timeout=timeout) as response:
            if response.status not in accepted:
                raise TranscribeWorkerError(response.status)
            payload = json.load(response)
    except HTTPError as error:
        with error:
            raise TranscribeWorkerError(error.code) from None
    except OSError as error:
        raise TranscribeConnectionError("ارتباط با سرویس رونویسی برقرار نشد یا زمان انتظار تمام شد.") from error
    except ValueError as error:
        raise RuntimeError("پاسخ سرویس رونویسی JSON معتبر نبود.") from error
    if not isinstance(payload, dict) or payload.get("ok") is not True:
        raise RuntimeError("پاسخ سرویس رونویسی معتبر نبود.")
    return payload


def _transcript(payload: dict) -> str:
    text = payload.get("text")
    if not isinstance(text, str) or not text.strip():
        raise RuntimeError("سرویس رونویسی متن معتبری برنگرداند.")
    return text.strip()


def _send_request(request: Request) -> str:
    return _transcript(_fetch_json(request))


async def transcribe_file(
    path: Path, mime_type: str, api_key: str, *, retry_delays: tuple[int, ...] = RETRY_DELAYS,
    on_retry: Callable[[int, Exception], None] | None = None,
) -> str:
    request = await asyncio.to_thread(_make_request, path, mime_type, api_key)
    for delay in (*retry_delays, None):
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(_send_request, request), timeout=CLIENT_TIMEOUT_SECONDS,
            )
        except TranscribeWorkerError as error:
            if delay is None or error.status not in RETRY_STATUSES:
                raise
            if on_retry:
                on_retry(delay, error)
            await asyncio.sleep(delay)
        except TimeoutError as error:
            raise RuntimeError("زمان انتظار برای پاسخ سرویس رونویسی تمام شد.") from error


async def supports_background_jobs(api_key: str) -> bool:
    request = Request(TRANSCRIBE_URL, headers=_request_headers(api_key))
    payload = await asyncio.to_thread(_fetch_json, request, 20)
    return payload.get("async_jobs") is True


async def transcribe_background(
    path: Path, mime_type: str, api_key: str, job_id: str, *, resume: bool, cancelled: Callable[[], bool],
    on_stage: Callable[[str, Exception | None], None] | None = None,
) -> str:
    if not re.fullmatch(r"[a-f0-9]{32}", job_id):
        raise ValueError("Invalid transcription job ID")
    url = f"{TRANSCRIBE_URL}/jobs/{job_id}"
    status_request = Request(url, headers=_request_headers(api_key))

    async def lookup(visibility_deadline: float) -> dict | None:
        while not cancelled():
            try:
                return await asyncio.to_thread(_fetch_json, status_request, 25)
            except TranscribeWorkerError as error:
                if error.status != 404:
                    raise
                if asyncio.get_running_loop().time() >= visibility_deadline:
                    return None
                await asyncio.sleep(BACKGROUND_POLL_SECONDS)
        return None

    loop = asyncio.get_running_loop()
    if resume and on_stage:
        on_stage("بررسی نتیجهٔ قبلی Worker", None)
    payload = await lookup(loop.time() + BACKGROUND_VISIBILITY_SECONDS) if resume else None
    if payload is None and not cancelled():
        if on_stage:
            on_stage("ارسال صدا به Worker", None)
        upload = await asyncio.to_thread(_make_request, path, mime_type, api_key, url, "PUT")
        try:
            payload = await asyncio.to_thread(_fetch_json, upload, CLIENT_TIMEOUT_SECONDS, (200, 202))
        except TranscribeConnectionError as error:
            if on_stage:
                on_stage("بررسی رسید ارسال به Worker", error)
            # The upload may have been accepted before the connection dropped.
            payload = await lookup(loop.time() + BACKGROUND_VISIBILITY_SECONDS)
            if payload is None and not cancelled():
                raise error

    visibility_deadline = loop.time() + BACKGROUND_VISIBILITY_SECONDS
    deadline = loop.time() + BACKGROUND_TIMEOUT_SECONDS
    waiting = False
    while not cancelled() and loop.time() < deadline:
        state = payload.get("state") if payload else "pending"
        if state == "done":
            return _transcript(payload)
        if state == "failed":
            raise RuntimeError("سرویس رونویسی نتوانست تبدیل فایل بلند را کامل کند.")
        if state != "pending":
            raise RuntimeError("وضعیت کار از سرویس رونویسی معتبر نبود.")
        if on_stage and not waiting:
            on_stage("انتظار برای نتیجهٔ Worker", None)
            waiting = True
        await asyncio.sleep(BACKGROUND_POLL_SECONDS)
        if cancelled():
            break
        try:
            payload = await lookup(visibility_deadline)
        except (TranscribeConnectionError, TranscribeWorkerError) as error:
            if isinstance(error, TranscribeWorkerError) and error.status not in RETRY_STATUSES:
                raise
            if on_stage and waiting:
                on_stage("تلاش دوباره برای دریافت نتیجهٔ Worker", error)
                waiting = False
            continue
        if payload is None and not cancelled():
            raise RuntimeError("کار رونویسی در سرویس پیدا نشد.")
    if cancelled():
        return ""
    raise RuntimeError("زمان انتظار برای رونویسی فایل بلند تمام شد.")
