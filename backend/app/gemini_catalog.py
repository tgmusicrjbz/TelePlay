"""Refresh the speech models supported by our Gemini request adapters."""
import asyncio
import json
import logging
import re
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .config import get_settings
from .database import async_session
from .models import AppSetting

logger = logging.getLogger(__name__)
CACHE_KEY = "gemini_speech_models_v1"
INTERVAL = 24 * 60 * 60
RETRY_INTERVAL = 6 * 60 * 60
MODEL = re.compile(
    r"gemini-(\d{1,2})(?:\.(\d{1,2}))?-"
    r"(flash(?:-lite)?(?:-preview)?-tts|pro(?:-preview)?-tts|transcribe|flash(?:-lite)?|pro|hydrogen)"
    r"(?:-preview(?:-\d{2}-\d{2})?)?"
)
_available: dict[str, list[str]] = {}


def is_transcriber(name: str) -> bool:
    return bool(MODEL.fullmatch(name) and "-transcribe" in name)


def uses_audio_interactions(name: str) -> bool:
    match = MODEL.fullmatch(name)
    return bool(match and "-tts" in name and (int(match[1]), int(match[2] or 0)) >= (3, 8))


def _rank(name: str):
    match = MODEL.fullmatch(name)
    return ("preview" not in name, int(match[1]), int(match[2] or 0), is_transcriber(name), name)


def classify(rows: list[dict]) -> dict[str, list[str]]:
    groups = {"tts": set(), "stt": set(), "text": set()}
    for row in rows:
        name = row["name"].removeprefix("models/")
        if not MODEL.fullmatch(name):
            continue
        methods = row.get("supportedGenerationMethods", [])
        speech = "-tts" in name
        dedicated = is_transcriber(name) or uses_audio_interactions(name) or name == "gemini-4-hydrogen"
        if not dedicated and "generateContent" not in methods:
            continue
        if "hydrogen" in name and name != "gemini-4-hydrogen":
            continue
        # Generic Flash/Pro variants must explicitly support audio input or
        # belong to a family already supported by the STT adapter.
        if not speech and not dedicated:
            inputs = row.get("inputModalities")
            if (not inputs or "TEXT" in inputs) and "TEXT" in (row.get("outputModalities") or ["TEXT"]):
                groups["text"].add(name)
            if inputs is not None and "AUDIO" not in inputs:
                continue
            if not inputs and "audio" not in row.get("description", "").lower() and name not in {
                "gemini-2.5-flash", "gemini-3.5-flash-lite", "gemini-3.8-flash",
                "gemini-3.6-flash", "gemini-3.7-flash",
            }:
                continue
        groups["tts" if speech else "stt"].add(name)
    return {task: sorted(names, key=_rank, reverse=True) for task, names in groups.items() if names}


def fetch_models(key: str) -> dict[str, list[str]]:
    params = {"pageSize": 1000}
    rows = []
    for _ in range(10):
        request = Request("https://generativelanguage.googleapis.com/v1beta/models?" + urlencode(params),
                          headers={"x-goog-api-key": key})
        with urlopen(request, timeout=15) as response:
            page = json.loads(response.read(4_000_000))
        rows.extend(page["models"])
        token = page.get("nextPageToken")
        if not token:
            return classify(rows)
        params["pageToken"] = token
    raise ValueError("Incomplete Gemini model listing")


def options(task: str, base: list[dict]) -> list[dict]:
    names = _available.get(task)
    if not names:
        return base
    known = {item["value"]: item for item in base}
    result = []
    for name in names:
        if name in known:
            result.append(known[name])
            continue
        lite = "-lite" in name
        result.append({
            "value": name, "label": name, "profile": "economy" if lite else "quality",
            "cost": 1 if lite else 3 if "-pro" in name or is_transcriber(name) else 2,
            "description": "تبدیل متن به صدا" if task == "tts" else "پردازش متن" if task == "text" else "تبدیل صدا به متن",
        })
    return result


async def monitor_models():
    keys = get_settings().gemini_api_keys
    if not keys:
        return
    try:
        async with async_session() as db:
            row = await db.get(AppSetting, CACHE_KEY)
            if row:
                cached = json.loads(row.value)
                for task in ("tts", "stt", "text"):
                    names = cached.get(task)
                    if names and isinstance(names, list) and all(
                        isinstance(name, str) and MODEL.fullmatch(name) and (task != "text" or not is_transcriber(name)) and ("-tts" in name) == (task == "tts") for name in names
                    ):
                        _available[task] = names
    except Exception:
        logger.warning("Could not load cached speech models")
    while True:
        for key in keys:
            try:
                discovered = await asyncio.to_thread(fetch_models, key)
            except Exception:
                # Do not log request headers or a provider error containing a key.
                continue
            if not discovered:
                continue
            _available.update(discovered)
            try:
                async with async_session() as db:
                    await db.merge(AppSetting(key=CACHE_KEY, value=json.dumps(_available)))
                    await db.commit()
            except Exception:
                logger.warning("Could not persist refreshed speech models")
            logger.info("Updated Gemini speech catalog: %s", {k: len(v) for k, v in discovered.items()})
            break
        else:
            logger.warning("Gemini model listing unavailable, retaining previous speech catalog")
            await asyncio.sleep(RETRY_INTERVAL)
            continue
        await asyncio.sleep(INTERVAL)
