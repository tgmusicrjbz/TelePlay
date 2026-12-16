"""Whole-file waveform summaries with bounded PCM memory usage."""
from array import array
import asyncio
import hashlib
import json
import math
from pathlib import Path
import sys
import tempfile
import wave

CACHE_DIR = Path(tempfile.gettempdir()) / "komod-waveforms-v1"


def cache_path(file_id: int, unique_id: str, size: int) -> Path:
    key = hashlib.sha256(f"{file_id}:{unique_id}:{size}".encode()).hexdigest()
    return CACHE_DIR / f"{key}.json"


def summarize_pcm(path: Path, bins: int = 192) -> dict:
    """Measure RMS energy in equally spaced bins, including silence and the tail."""
    with wave.open(str(path), "rb") as audio:
        if audio.getnchannels() != 1 or audio.getsampwidth() != 2:
            raise ValueError("Expected mono 16-bit PCM")
        frames = audio.getnframes()
        peaks = []
        for index in range(bins):
            start, end = index * frames // bins, (index + 1) * frames // bins
            audio.setpos(start)
            remaining = end - start
            energy = 0
            count = 0
            while remaining:
                values = array("h", audio.readframes(min(4096, remaining)))
                if sys.byteorder != "little":
                    values.byteswap()
                if not values:
                    break
                energy += sum(value * value for value in values)
                count += len(values)
                remaining -= len(values)
            peaks.append(math.sqrt(energy / count) if count else 0)
        maximum = max(peaks, default=0) or 1
        return {"state": "ready", "duration": frames / audio.getframerate(), "peaks": [round(value / maximum, 5) for value in peaks]}


async def build_waveform(source: Path, target: Path) -> dict:
    with tempfile.TemporaryDirectory(prefix="komod-wave-pcm-") as temporary:
        pcm = Path(temporary) / "audio.wav"
        process = await asyncio.create_subprocess_exec(
            "ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-i", str(source),
            "-vn", "-ac", "1", "-ar", "8000", "-c:a", "pcm_s16le", str(pcm),
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            await asyncio.wait_for(process.wait(), timeout=1800)
        except BaseException:
            if process.returncode is None:
                process.kill()
                await process.wait()
            raise
        if process.returncode:
            raise RuntimeError("Waveform decoding failed")
        result = await asyncio.to_thread(summarize_pcm, pcm)
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary_target = target.with_suffix(".tmp")
        temporary_target.write_text(json.dumps(result), encoding="utf-8")
        temporary_target.replace(target)
        return result
