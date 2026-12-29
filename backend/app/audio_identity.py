"""Explicit, bounded AcoustID lookup. Neither audio nor keys are persisted."""
import asyncio
from collections import OrderedDict
from io import BytesIO
import json
import re
import shutil
import subprocess
from time import monotonic
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener
import wave

from .lyrics_sources import USER_AGENT
from .track_identity import Track, clean

MAX_SAMPLE = 4 * 1024 * 1024
_busy = asyncio.Semaphore(1)
_recent = OrderedDict()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fingerprint(sample: bytes) -> str:
    # Only FFmpeg sees the original input. Decode from stdin without any
    # sidecar, network or filesystem protocols. fpcalc gets a local PCM stream.
    pcm = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-threads", "1", "-filter_threads", "1",
         "-protocol_whitelist", "pipe", "-i", "pipe:0", "-vn", "-t", "90",
         "-ac", "1", "-ar", "11025", "-f", "s16le", "pipe:1"],
        input=sample, capture_output=True, timeout=9, check=True,
    ).stdout
    if len(pcm) < 11025 * 2 * 12:
        raise ValueError("Sample too short")
    buffer = BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, 11025, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    result = subprocess.run(["fpcalc", "-length", "90", "-"],
                            input=buffer.getvalue(), capture_output=True, timeout=6)
    # fpcalc can report EOF after successfully processing a short sample.
    match = re.search(rb"(?m)^FINGERPRINT=([A-Za-z0-9_-]{16,16384})\r?$", result.stdout)
    if not match:
        raise ValueError("No fingerprint")
    return match[1].decode("ascii")


def lookup_recording(signature, duration, client, user_key):
    fields = dict(client=client, duration=duration, fingerprint=signature, meta="recordings compress")
    if user_key:
        fields["user"] = user_key
    request = Request("https://api.acoustid.org/v2/lookup",
                      data=urlencode(fields).encode(), headers={"User-Agent": USER_AGENT})
    with build_opener(NoRedirect()).open(request, timeout=7) as response:
        data = json.loads(response.read(512_000))
    if data.get("status") != "ok":
        raise ValueError("AcoustID unavailable")
    ranked = {}
    for item in data.get("results", [])[:8]:
        score = float(item.get("score", 0))
        if score < .7:
            continue
        for recording in item.get("recordings", [])[:8]:
            if recording.get("duration") and abs(recording["duration"] - duration) > 8:
                continue
            names = [clean(a.get("name")) for a in recording.get("artists", [])[:5]]
            title = clean(recording.get("title"))
            if title and any(names):
                candidate = Track(", ".join(filter(None, names)), title)
                ranked[candidate] = max(score, ranked.get(candidate, 0))
    return sorted(ranked, key=ranked.get, reverse=True)[:3]


async def recognize(file, message, duration, client, user_key):
    from .routers.streaming import stream_file_generator, telegram
    if not client or not shutil.which("fpcalc") or not shutil.which("ffmpeg"):
        raise RuntimeError("Fingerprinting not configured")
    if not duration or duration < 12 or not file.file_size:
        raise ValueError("Missing duration")
    key = (file.user_id, file.file_unique_id, file.id, duration)
    cached = _recent.get(key)
    if cached and cached[0] > monotonic():
        return cached[1]
    if _busy.locked():
        raise BlockingIOError()
    async with _busy:
        size = min(MAX_SAMPLE, file.file_size)
        async with asyncio.timeout(18):
            sample = bytearray()
            async for block in stream_file_generator(telegram.tg_client, message, 0, size - 1):
                sample.extend(block[:size-len(sample)])
                if len(sample) == size:
                    break
        signature = await asyncio.to_thread(fingerprint, bytes(sample))
        matches = await asyncio.to_thread(lookup_recording, signature, duration, client, user_key)
        _recent[key] = (monotonic() + (3600 if matches else 300), matches)
        while len(_recent) > 100:
            _recent.popitem(last=False)
        return matches
