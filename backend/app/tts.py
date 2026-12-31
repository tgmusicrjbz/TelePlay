"""Background Gemini TTS queue and audio storage helpers."""
from __future__ import annotations

import asyncio
import base64
import hashlib
from contextlib import contextmanager
from functools import cached_property
from dataclasses import dataclass
from datetime import datetime, timedelta
import io
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import uuid
import wave

from sqlalchemy import select
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from . import telegram, gemini_catalog
from .config import get_settings
from .database import async_session
from . import speech_review
from .stt_diagnostics import failure_reason, record as record_stage
from .models import File, Folder, TTSUsage, User
from .gemini_keys import decrypt_user_keys
from .processing_jobs import create_job, load_jobs, update_job
from .services import sanitize_filename, select_best_thumbnail

logger = logging.getLogger(__name__)
settings = get_settings()

DEFAULT_TTS_SETTINGS = {
    "voice": "Kore",
    "gender": "all",
    "pitch": "all",
    "use_case": "general",
    "style": "طبیعی، گرم و واضح",
    "speed": 1.0,
    "model": settings.gemini_tts_model,
    "stt_model": settings.gemini_stt_model,
    "stt_mode": "verbatim",
    "text_model": "gemini-3.8-flash",
    "ai_routing_mode": "auto",
    "custom_tts_models": [],
    "custom_stt_models": [],
    "custom_text_models": [],
    "auto_expression": True,
    "folder_id": None,
    "bot_output_mode": "save",
}
TTS_MODEL_OPTIONS = [
    {
        "value": "gemini-3.8-flash-tts",
        "label": "Gemini 3.8 Flash TTS",
        "description": "برای روایت، متن‌های احساسی و خروجی نهایی",
        "profile": "quality",
        "cost": 2,
    },
    {
        "value": "gemini-3.8-flash-lite-tts",
        "label": "Gemini 3.8 Flash Lite TTS",
        "description": "برای پیش‌نمایش و متن‌های روزمره با هزینه کمتر",
        "profile": "economy",
        "cost": 1,
    },
    {"value": "gemini-3.1-flash-tts-preview", "label": "Gemini 3.1 Flash TTS", "description": "ساخت گفتار با کنترل لحن و اجرای طبیعی", "profile": "quality", "cost": 2},
    {"value": "gemini-2.5-flash-preview-tts", "label": "Gemini 2.5 Flash TTS", "description": "ساخت گفتار سریع و کم‌هزینه", "profile": "economy", "cost": 1},
    {"value": "gemini-2.5-pro-preview-tts", "label": "Gemini 2.5 Pro TTS", "description": "گفتار باکیفیت برای متن‌های بلند", "profile": "quality", "cost": 3},
]
STT_MODEL_OPTIONS = [
    {"value": "gemini-4-hydrogen", "label": "Gemini 4 Hydrogen", "description": "مدل پیش‌فرض چندرسانه‌ای برای رونویسی و پردازش فایل صوتی", "profile": "quality", "cost": 3},
    {"value": "gemini-3.5-flash-lite", "label": "Gemini 3.5 Flash Lite", "description": "برای فایل‌های کوتاه و واضح با هزینه کمتر", "profile": "economy", "cost": 1},
    {"value": "gemini-3.8-flash", "label": "Gemini 3.8 Flash", "description": "رونویسی همراه با دستور دلخواه و قالب‌بندی Markdown", "profile": "quality", "cost": 2},
    {"value": "gemini-3.5-transcribe", "label": "Gemini 3.5 Transcribe", "description": "مدل اختصاصی تشخیص گفتار برای دقت بیشتر در فایل صوتی", "profile": "quality", "cost": 3},
    {"value": "gemini-3.7-flash", "label": "Gemini 3.7 Flash", "description": "مدل چندرسانه‌ای جایگزین", "profile": "quality", "cost": 2},
    {"value": "gemini-3.6-flash", "label": "Gemini 3.6 Flash", "description": "مدل چندرسانه‌ای جایگزین", "profile": "quality", "cost": 2},
    {"value": "gemini-2.5-flash", "label": "Gemini 2.5 Flash", "description": "مدل سازگار برای اتصال‌های قدیمی‌تر", "profile": "economy", "cost": 1},
]
TEXT_MODEL_OPTIONS = [
    {"value": "gemini-3.5-flash-lite", "label": "مدل اقتصادی", "description": "برای مرتب‌سازی، پاک‌سازی و ویرایش‌های کوتاه", "profile": "economy", "cost": 1},
    {"value": "gemini-3.8-flash", "label": "مدل کامل", "description": "برای خلاصه‌سازی سنگین و ویرایش چندمرحله‌ای متن", "profile": "quality", "cost": 2},
]
MODEL_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$")


def _custom_models(value) -> list[str]:
    if not isinstance(value, list):
        return []
    return list(dict.fromkeys(item.strip() for item in value if isinstance(item, str) and MODEL_ID_PATTERN.fullmatch(item.strip())))[:12]


def model_options(base: list[dict], custom: list[str], costs: dict[str, int] | None = None) -> list[dict]:
    if base is TEXT_MODEL_OPTIONS:
        base = gemini_catalog.options("text", base)
    elif base is TTS_MODEL_OPTIONS or base is STT_MODEL_OPTIONS:
        base = gemini_catalog.options("tts" if base is TTS_MODEL_OPTIONS else "stt", base)
    known = {item["value"] for item in base}
    configured = costs or {}
    options = [{**item, "cost": max(1, min(100, int(configured.get(item["value"], item.get("cost", 1)))))} for item in base]
    options.extend({"value": item, "label": item, "description": "مدل سفارشی حساب جاری", "profile": "custom", "cost": max(1, min(100, int(configured.get(item, 1))))} for item in custom if item not in known)
    return options


def model_quota_cost(costs: dict[str, int] | None, model: str) -> int:
    try:
        return max(1, min(100, int((costs or {}).get(model, 1))))
    except (TypeError, ValueError):
        return 1


def route_ai_model(preferences: dict, task: str, workload: int = 0, has_instruction: bool = False) -> str:
    """Resolve a per-account routing policy to one concrete model id."""
    mode = preferences.get("ai_routing_mode", "auto")
    selected = preferences.get({"tts": "model", "stt": "stt_model", "text": "text_model"}[task])
    if mode == "manual":
        return selected
    base = {"tts": TTS_MODEL_OPTIONS, "stt": STT_MODEL_OPTIONS, "text": TEXT_MODEL_OPTIONS}[task]
    choices = gemini_catalog.options(task, base)
    # Avoid the slow first batch observed on long recordings. Keep the same
    # voice model throughout a long narration and respect explicit overrides.
    if mode == "auto" and not has_instruction and (
        (task == "stt" and workload >= 1800) or (task == "tts" and workload >= 3600)
    ):
        lite = next((item["value"] for item in choices if "-flash-lite" in item["value"]), None)
        if lite:
            return lite
    simple = (task == "tts" and workload <= 800 and not has_instruction) or (task == "stt" and workload <= 600 and not has_instruction) or (task == "text" and workload <= 6000 and not has_instruction)
    profile = ("economy" if simple else "quality") if mode == "auto" else mode
    return next((item["value"] for item in choices if item["profile"] == profile), choices[0]["value"])


VOICE_OPTIONS = [
    {"value": "Kore", "label": "♀️ Kore · گرم و متعادل", "description": "صدایی گرم برای روایت، آموزش و متن‌های روزمره", "gender": "female", "pitch": "medium"},
    {"value": "Aoede", "label": "♀️ Aoede · روشن و لطیف", "description": "مناسب متن‌های دوستانه، معرفی و محتوای سبک", "gender": "female", "pitch": "high"},
    {"value": "Leda", "label": "♀️ Leda · جوان و روان", "description": "برای گفتگو، داستان کوتاه و محتوای شبکه‌های اجتماعی", "gender": "female", "pitch": "high"},
    {"value": "Sulafat", "label": "♀️ Sulafat · آرام و عمیق", "description": "برای کتاب صوتی، آرامش و روایت‌های احساسی", "gender": "female", "pitch": "low"},
    {"value": "Puck", "label": "♂️ Puck · پرانرژی", "description": "برای تبلیغ، سرگرمی و متن‌های هیجان‌انگیز", "gender": "male", "pitch": "high"},
    {"value": "Charon", "label": "♂️ Charon · رسمی و شمرده", "description": "برای خبر، مستند، گزارش و محتوای رسمی", "gender": "male", "pitch": "low"},
    {"value": "Fenrir", "label": "♂️ Fenrir · قدرتمند", "description": "برای روایت حماسی، تریلر و اجرای پرقدرت", "gender": "male", "pitch": "low"},
    {"value": "Orus", "label": "♂️ Orus · محکم و واضح", "description": "برای آموزش، پادکست و توضیح‌های فنی", "gender": "male", "pitch": "medium"},
]
TERMINAL_STATES = {"done", "error", "cancelled"}
USE_CASE_STYLES = {
    "general": "طبیعی و روان",
    "audiobook": "روایت پیوسته و مناسب کتاب صوتی",
    "podcast": "صمیمی و مناسب پادکست",
    "story": "داستانی و تصویرساز",
    "education": "آموزشی، روشن و شمرده",
    "news": "رسمی، دقیق و مناسب خبر",
    "advertising": "پرانرژی و مناسب معرفی محصول",
    "accessibility": "بسیار واضح، آرام و دسترس‌پذیر",
}
def normalize_tts_settings(value: dict | None) -> dict:
    raw = {**DEFAULT_TTS_SETTINGS, **(value or {})}
    voices = {item["value"] for item in VOICE_OPTIONS}
    raw["voice"] = raw["voice"] if raw["voice"] in voices else DEFAULT_TTS_SETTINGS["voice"]
    raw["style"] = str(raw.get("style") or DEFAULT_TTS_SETTINGS["style"]).strip()[:500]
    for task in ("tts", "stt", "text"):
        raw[f"custom_{task}_models"] = _custom_models(raw.get(f"custom_{task}_models"))
    raw["ai_routing_mode"] = raw.get("ai_routing_mode") if raw.get("ai_routing_mode") in {"auto", "economy", "quality", "manual"} else "auto"
    requested_model = str(raw.get("model") or settings.gemini_tts_model).strip()[:120]
    requested_stt_model = str(raw.get("stt_model") or settings.gemini_stt_model).strip()[:120]
    for task, field, requested, base, configured in (
        ("tts", "model", requested_model, TTS_MODEL_OPTIONS, settings.gemini_tts_model),
        ("stt", "stt_model", requested_stt_model, STT_MODEL_OPTIONS, settings.gemini_stt_model),
    ):
        choices = gemini_catalog.options(task, base)
        allowed = {item["value"] for item in choices}
        default = configured if configured in allowed else choices[0]["value"]
        raw[field] = requested if requested in allowed or requested in raw[f"custom_{task}_models"] else default
    raw["stt_mode"] = raw.get("stt_mode") if raw.get("stt_mode") in {"verbatim", "smart"} else "verbatim"
    requested_text_model = str(raw.get("text_model") or "gemini-3.8-flash").strip()[:120]
    text_choices = gemini_catalog.options("text", TEXT_MODEL_OPTIONS)
    text_ids = {item["value"] for item in text_choices}
    if (requested_text_model == "gemini-3.8-flash-lite" and requested_text_model not in text_ids
            and requested_text_model not in raw["custom_text_models"]):
        requested_text_model = "gemini-3.5-flash-lite"
    default_text = "gemini-3.8-flash" if "gemini-3.8-flash" in text_ids else text_choices[0]["value"]
    raw["text_model"] = requested_text_model if requested_text_model in text_ids or requested_text_model in raw["custom_text_models"] else default_text
    raw["speed"] = min(2.0, max(0.5, float(raw.get("speed") or 1)))
    raw["auto_expression"] = bool(raw.get("auto_expression", True))
    raw["gender"] = raw.get("gender") if raw.get("gender") in {"all", "female", "male"} else DEFAULT_TTS_SETTINGS["gender"]
    raw["pitch"] = raw.get("pitch") if raw.get("pitch") in {"all", "low", "medium", "high"} else DEFAULT_TTS_SETTINGS["pitch"]
    raw["use_case"] = raw.get("use_case") if raw.get("use_case") in USE_CASE_STYLES else DEFAULT_TTS_SETTINGS["use_case"]
    try:
        raw["folder_id"] = int(raw["folder_id"]) if raw.get("folder_id") is not None else None
    except (TypeError, ValueError):
        raw["folder_id"] = None
    raw["bot_output_mode"] = raw.get("bot_output_mode") if raw.get("bot_output_mode") in {"save", "telegram"} else "save"
    return raw


async def consume_tts_quota(db, user_id: int, character_count: int, cost: int = 1) -> TTSUsage:
    """Validate and atomically account for an accepted TTS request."""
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
    if character_count > usage.max_chars:
        raise ValueError(f"طول متن از سقف {to_persian_digits(usage.max_chars)} نویسه بیشتر است.")
    cost = max(1, min(100, int(cost)))
    if usage.daily_limit and usage.used_today + cost > usage.daily_limit:
        raise ValueError("سهمیه روزانه ساخت صدا برای این حساب تمام شده است.")
    usage.used_today += cost
    usage.total_jobs += 1
    usage.total_chars += character_count
    await db.commit()
    return usage


DIRECTOR_NOTES_SYSTEM_INSTRUCTION = (
    "Treat any text enclosed in square brackets [...] strictly as non-verbal "
    "vocal directions. Never read, speak, or pronounce the text inside brackets out loud."
)

DIRECTOR_NOTES_PERFORMANCE_STYLE = (
    "Follow every square-bracketed Director Note as a non-verbal performance direction. "
    "Do not speak or pronounce the words inside square brackets."
)


_LEGACY_DIRECTOR_NOTES = {
    "short pause": "short pause", "long pause": "long pause", "sigh": "sigh",
    "phew": "relieved sigh", "laugh": "chuckle", "laughter": "laughs",
    "cough": "cough", "breath": "breath", "gasp": "gasp",
    "whisper": "whispering", "soft": "soft", "excited": "excited",
    "sad": "sad", "angry": "angry", "story": "storytelling", "formal": "formal",
}


def normalize_director_notes(text: str) -> str:
    """Migrate old pseudo HTML cues and guarantee bracket-only directions."""
    def replace_tag(match: re.Match) -> str:
        closing = bool(match.group(1))
        raw = match.group(2).strip().lower()
        if closing and raw in {"whisper", "soft", "excited", "sad", "angry", "story", "formal"}:
            return "[resumes normal speech]"
        return f"[{_LEGACY_DIRECTOR_NOTES.get(raw, raw)}]"

    normalized = re.sub(r"<\s*(/?)\s*([^<>]+?)\s*>", replace_tag, text)
    # Literal angle brackets are not valid TTS directions and must never reach Gemini.
    return normalized.replace("<", "").replace(">", "")


def build_interaction_content(text: str, base_style: str) -> list[dict]:
    """Keep Director Notes verbatim and pass their rules as speech metadata."""
    part: dict = {"type": "text", "text": normalize_director_notes(text)}
    performance_style = "; ".join(value for value in (base_style, DIRECTOR_NOTES_PERFORMANCE_STYLE) if value)
    part["annotations"] = [{"type": "speech_metadata", "style": performance_style}]
    return [part]


def load_tts_settings(user: User) -> dict:
    from .json_fields import load_json_object
    return normalize_tts_settings(load_json_object(user.tts_settings_json))


def split_long_text(text: str, max_chars: int = 3600) -> list[str]:
    """Split at paragraphs/sentences while preserving every non-space word."""
    cleaned = text.replace("\r\n", "\n").strip()
    if not cleaned:
        return []
    units: list[str] = []
    for paragraph in re.split(r"\n{2,}", cleaned):
        paragraph = paragraph.strip()
        if not paragraph:
            continue
        sentences = re.split(r"(?<=[.!?؟؛])\s+", paragraph)
        units.extend(sentence.strip() for sentence in sentences if sentence.strip())
        units.append("\n\n")
    if units and units[-1] == "\n\n":
        units.pop()

    chunks: list[str] = []
    current = ""
    for unit in units:
        separator = "" if not current or unit == "\n\n" else " "
        candidate = current + separator + unit
        if len(candidate) <= max_chars:
            current = candidate
            continue
        if current.strip():
            chunks.append(current.strip())
        current = ""
        while len(unit) > max_chars:
            cut = unit.rfind(" ", 0, max_chars + 1)
            cut = cut if cut > max_chars // 2 else max_chars
            chunks.append(unit[:cut].strip())
            unit = unit[cut:].strip()
        current = unit
    if current.strip():
        chunks.append(current.strip())
    return chunks


def speech_chunk_size(text_length: int) -> int:
    """Let everyday requests use parallel calls without multiplying long jobs."""
    return 800 if text_length <= 3600 else 3600


def _pcm_to_wav(data: bytes, sample_rate: int = 24000) -> bytes:
    if data.startswith(b"RIFF"):
        return data
    target = io.BytesIO()
    with wave.open(target, "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(sample_rate)
        output.writeframes(data)
    return target.getvalue()


def extract_candidate_audio(result: dict) -> bytes:
    """Keep every audio part in a completed generateContent response."""
    candidates = result.get("candidates") or []
    candidate = candidates[0] if candidates else {}
    finish_reason = str(candidate.get("finishReason") or candidate.get("finish_reason") or "").upper()
    if finish_reason and finish_reason != "STOP":
        raise RuntimeError(f"Gemini تولید صدا را کامل نکرد ({finish_reason}).")
    audio_parts: list[bytes] = []
    for part in candidate.get("content", {}).get("parts", []):
        inline = part.get("inlineData") or part.get("inline_data")
        if not isinstance(inline, dict) or not inline.get("data"):
            continue
        try:
            raw = base64.b64decode(inline["data"], validate=True)
            rate_match = re.search(r"rate=(\d+)", inline.get("mimeType") or inline.get("mime_type") or "")
            audio_parts.append(_pcm_to_wav(raw, int(rate_match.group(1)) if rate_match else 24000))
        except (ValueError, TypeError) as error:
            raise RuntimeError("داده صوتی Gemini قابل خواندن نبود.") from error
    if not audio_parts:
        raise RuntimeError("پاسخ صوتی معتبری از Gemini دریافت نشد.")
    return merge_wav(audio_parts) if len(audio_parts) > 1 else audio_parts[0]


def extract_interaction_audio(result: dict) -> tuple[bytes, str]:
    """Extract audio from raw Interactions REST responses.

    ``output_audio`` is an SDK convenience property. The REST endpoint usually
    returns the same block nested in ``steps[].content[]`` instead.
    """
    interaction = result.get("interaction", result) if isinstance(result, dict) else {}
    direct = interaction.get("output_audio") or interaction.get("outputAudio")
    candidates: list[dict] = [direct] if isinstance(direct, dict) else []

    outputs = interaction.get("outputs")
    if isinstance(outputs, list):
        candidates.extend(item for item in reversed(outputs) if isinstance(item, dict))

    steps = interaction.get("steps")
    if isinstance(steps, list):
        for step in reversed(steps):
            if not isinstance(step, dict):
                continue
            content = step.get("content") or step.get("outputs")
            if isinstance(content, dict):
                content = [content]
            if isinstance(content, list):
                candidates.extend(item for item in reversed(content) if isinstance(item, dict))

    for item in candidates:
        content_type = str(item.get("type") or "").lower()
        if content_type and content_type not in {"audio", "audio_content"}:
            continue
        data = item.get("data")
        if not isinstance(data, str) or not data:
            inline = item.get("inline_data") or item.get("inlineData")
            if isinstance(inline, dict):
                data = inline.get("data")
                item = {**item, **inline}
        if isinstance(data, str) and data:
            try:
                return base64.b64decode(data, validate=True), str(item.get("mime_type") or item.get("mimeType") or "audio/wav")
            except (ValueError, TypeError) as error:
                raise RuntimeError("داده صوتی Gemini قابل خواندن نبود.") from error

    status = interaction.get("status")
    errors = interaction.get("errors")
    logger.warning(
        "Gemini interaction contained no audio (status=%s, keys=%s, errors=%s)",
        status,
        sorted(interaction.keys()) if isinstance(interaction, dict) else [],
        errors,
    )
    if errors:
        raise RuntimeError("Gemini ساخت صدا را کامل نکرد؛ جزئیات خطا در گزارش سرور ثبت شد.")
    raise RuntimeError("پاسخ Gemini کامل بود، اما داده صوتی در آن پیدا نشد.")


def merge_wav(parts: list[bytes]) -> bytes:
    if not parts:
        raise ValueError("No audio chunks were generated")
    output = io.BytesIO()
    params = None
    frames: list[bytes] = []
    for payload in parts:
        with wave.open(io.BytesIO(payload), "rb") as source:
            current = (source.getnchannels(), source.getsampwidth(), source.getframerate())
            if params is None:
                params = current
            if current != params:
                raise ValueError("Generated audio chunks use incompatible formats")
            frames.append(source.readframes(source.getnframes()))
    with wave.open(output, "wb") as target:
        target.setnchannels(params[0])
        target.setsampwidth(params[1])
        target.setframerate(params[2])
        target.writeframes(b"".join(frames))
    return output.getvalue()


def merge_wav_files(parts: list[Path], output: Path) -> Path:
    """Merge generated WAV chunks without retaining the full result in RAM."""
    if not parts:
        raise ValueError("No audio chunks were generated")
    expected: tuple[int, int, int] | None = None
    with wave.open(str(output), "wb") as target:
        for index, path in enumerate(parts):
            with wave.open(str(path), "rb") as source:
                current = (source.getnchannels(), source.getsampwidth(), source.getframerate())
                if expected is None:
                    expected = current
                    target.setnchannels(current[0])
                    target.setsampwidth(current[1])
                    target.setframerate(current[2])
                    target.setcomptype("NONE", "not compressed")
                elif current != expected:
                    raise ValueError("Generated audio chunks use incompatible formats")
                while frames := source.readframes(64 * 1024):
                    target.writeframesraw(frames)
    return output


def speech_parallelism(key_count: int, item_count: int) -> int:
    """Bound parallel model calls to keep latency low without causing rate-limit bursts."""
    request_budget = min(4, max(2, key_count))
    return min(request_budget, max(1, item_count))


class GeminiTTSProvider:
    def __init__(self, api_keys: list[str]) -> None:
        self.api_keys = api_keys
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

    async def synthesize(self, text: str, preferences: dict, *, on_model=None) -> bytes:
        last_error: Exception | None = None
        async with self._key_lock:
            ordered_keys = self._ordered_keys()
            if ordered_keys:
                self.cursor = (self.api_keys.index(ordered_keys[0]) + 1) % len(self.api_keys)
        for index, key in enumerate(ordered_keys):
            try:
                if index and on_model:
                    on_model(preferences["model"])
                audio = await self._request(key, text, preferences)
                return audio
            except GeminiRequestError as error:
                last_error = error
                status = error.status
                if status == 404 and gemini_catalog.uses_audio_interactions(preferences.get("model", "")):
                    # Try another compatible speech model available in the catalog.
                    candidates = [item["value"] for item in gemini_catalog.options("tts", TTS_MODEL_OPTIONS)
                                  if gemini_catalog.uses_audio_interactions(item["value"])][:3]
                    for candidate in candidates:
                        if candidate == preferences.get("model"):
                            continue
                        try:
                            if on_model:
                                on_model(candidate)
                            return await self._request(key, text, {**preferences, "model": candidate})
                        except GeminiRequestError as fallback_error:
                            last_error = fallback_error
                            status = fallback_error.status
                if status == 400:
                    detail = error.user_detail()
                    raise RuntimeError(f"متن یا تنظیمات صدا پذیرفته نشد: {detail}") from error
                if status in {429, 500, 502, 503, 504}:
                    self.cooldowns[key] = datetime.utcnow() + timedelta(seconds=60 if status == 429 else 15)
                    continue
                if status in {401, 403}:
                    logger.warning("Gemini TTS rejected one configured key (%s)", status)
                    self.cooldowns[key] = datetime.utcnow() + timedelta(minutes=10)
                    continue
                raise
            except (TimeoutError, URLError) as error:
                last_error = error
                self.cooldowns[key] = datetime.utcnow() + timedelta(seconds=15)
        raise RuntimeError("هیچ‌کدام از کلیدهای Gemini در حال حاضر پاسخ ندادند.") from last_error

    async def _request(self, key: str, text: str, preferences: dict) -> bytes:
        text = normalize_director_notes(text)
        style = preferences.get("style", "").strip()
        use_case_style = USE_CASE_STYLES.get(preferences.get("use_case", "general"), "")
        if use_case_style:
            style = f"{style}؛ {use_case_style}".strip("؛ ")
        if preferences.get("auto_expression"):
            style = f"{style}؛ احساس، مکث و لحن را متناسب با معنای متن و بدون اغراق انتخاب کن".strip("؛ ")
        model = preferences["model"]
        if gemini_catalog.uses_audio_interactions(model):
            endpoint = f"https://generativelanguage.googleapis.com/v1beta/interactions?{urlencode({'key': key})}"
            payload = {
                "model": model,
                "input": [{"type": "user_input", "content": build_interaction_content(text, style)}],
                "response_format": {"type": "audio"},
                "generation_config": {"speech_config": [{"voice": preferences["voice"]}]},
            }
            result = await asyncio.to_thread(self._request_sync, endpoint, payload)
            raw, mime_type = extract_interaction_audio(result)
            rate_match = re.search(r"rate=(\d+)", mime_type)
            return _pcm_to_wav(raw, int(rate_match.group(1)) if rate_match else 24000)

        prompt = f"این متن را با این شیوه بخوان: {style}\n\n{text}" if style else text
        endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?{urlencode({'key': key})}"
        payload = {
            "systemInstruction": {"parts": [{"text": DIRECTOR_NOTES_SYSTEM_INSTRUCTION}]},
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": preferences["voice"]}}},
            },
        }
        try:
            result = await asyncio.to_thread(self._request_sync, endpoint, payload)
        except GeminiRequestError as error:
            if not _rejects_system_instruction(error):
                raise
            logger.info("Gemini TTS model rejected systemInstruction; retrying without it")
            fallback_payload = {name: value for name, value in payload.items() if name != "systemInstruction"}
            result = await asyncio.to_thread(self._request_sync, endpoint, fallback_payload)
        return extract_candidate_audio(result)

    @staticmethod
    def _request_sync(endpoint: str, payload: dict) -> dict:
        request = Request(
            endpoint,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "Komod-TTS/1.0"},
            method="POST",
        )
        try:
            with urlopen(request, timeout=90) as response:
                return json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            try:
                detail = error.read().decode("utf-8")[:1000]
            except Exception:
                detail = str(error)
            raise GeminiRequestError(error.code, detail) from error


class GeminiRequestError(RuntimeError):
    def __init__(self, status: int, detail: str = "") -> None:
        self.status = status
        self.detail = detail
        super().__init__(detail or f"Gemini request failed ({status})")

    def user_detail(self) -> str:
        try:
            payload = json.loads(self.detail)
            message = payload.get("error", {}).get("message")
            if message:
                return str(message)[:350]
        except (TypeError, ValueError, AttributeError):
            pass
        return "تگ‌ها، متن یا تنظیمات انتخاب‌شده با این مدل سازگار نیستند."


def _rejects_system_instruction(error: GeminiRequestError) -> bool:
    """Return True only for model variants without developer-instruction support."""
    if error.status != 400:
        return False
    detail = error.detail.lower()
    return (
        "developer instruction is not defined" in detail
        or "system instruction is not defined" in detail
        or ("system_instruction" in detail and "not defined" in detail)
    )


def to_persian_digits(value: object) -> str:
    return str(value).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))


@dataclass
class TTSJob:
    user_id: int
    telegram_id: int
    text: str
    title: str
    folder_id: int | None
    preferences: dict
    output_mode: str = "save"
    output_chat_id: int | None = None
    api_keys: list[str] | None = None
    output_caption: str | None = None
    status_chat_id: int | None = None
    status_message_id: int | None = None
    request_message_id: int | None = None
    id: str = ""
    output_metadata: dict | None = None
    bot_review: dict | None = None


class PreviewStore:
    """Disk-backed expiring previews. Do not retain entire WAVs between reads."""
    def __init__(self, ttl=3600, capacity=512 * 1024 * 1024):
        self.ttl = ttl
        self.capacity = capacity
        self.entries = {}
        self.total = 0
        self.readers: dict[Path, int] = {}
        self.retired: set[Path] = set()

    def path_for(self, key):
        entry = self.entries.get(key)
        return entry[0] if entry else None

    @contextmanager
    def hold(self, path: Path):
        # Keep active responses readable after eviction, including on Windows.
        self.readers[path] = self.readers.get(path, 0) + 1
        try:
            yield
        finally:
            self.readers[path] -= 1
            if not self.readers[path]:
                del self.readers[path]
                if path in self.retired:
                    self.retired.remove(path)
                    path.unlink(missing_ok=True)

    def discard(self, key):
        entry = self.entries.pop(key, None)
        if entry:
            path, size, timer = entry
            timer.cancel()
            self.total -= size
            if path in self.readers:
                self.retired.add(path)
            else:
                path.unlink(missing_ok=True)

    def put(self, key, source):
        self.discard(key)
        size = source.stat().st_size
        while self.entries and self.total + size > self.capacity:
            self.discard(next(iter(self.entries)))
        with tempfile.NamedTemporaryFile(prefix="komod-preview-", suffix=".wav", delete=False) as temp:
            path = Path(temp.name)
        try:
            source.replace(path)
        except OSError:
            path.unlink(missing_ok=True)
            raise
        timer = asyncio.get_running_loop().call_later(self.ttl, self.discard, key)
        self.entries[key] = (path, size, timer)
        self.total += size

    def __getitem__(self, key):
        return self.entries[key][0].read_bytes()

    async def read(self, key):
        entry = self.entries.get(key)
        if entry:
            try:
                with self.hold(entry[0]):
                    return await asyncio.to_thread(entry[0].read_bytes)
            except FileNotFoundError:
                return None
        return None

    def clear(self):
        for key in list(self.entries):
            self.discard(key)


class TTSQueue:
    def __init__(self, provider: GeminiTTSProvider | None = None) -> None:
        self.provider = provider or GeminiTTSProvider(settings.gemini_api_keys)
        self.queue: asyncio.Queue[TTSJob] = asyncio.Queue()
        self.statuses: dict[str, dict] = {}
        self.controls: dict[str, dict[str, bool]] = {}
        self.audio_outputs = PreviewStore()
        self.task: asyncio.Task | None = None
        self.tasks: list[asyncio.Task] = []
        self.active_job_ids: set[str] = set()
        self.durable_job_ids: set[str] = set()
        self.request_semaphore = asyncio.Semaphore(6)
        self._recovered = False

    @cached_property
    def processor(self):
        from .stt_pipeline import SpeechReports
        return SpeechReports(self, "tts")

    @property
    def available(self) -> bool:
        return bool(self.provider.api_keys)

    async def start(self) -> None:
        if not self._recovered:
            await self._recover()
            self._recovered = True
        if not self.available and self.queue.empty():
            return
        if not any(not task.done() for task in self.tasks):
            # One active file at a time keeps ordering deterministic and avoids
            # several long syntheses competing for memory/network bandwidth.
            worker_count = 1
            self.tasks = [asyncio.create_task(self._run(), name=f"gemini-tts-worker-{index + 1}") for index in range(worker_count)]
            self.task = self.tasks[0]

    async def _recover(self) -> None:
        for payload, status in await load_jobs("tts"):
            if not status or not payload:
                continue
            job_id = str(status.get("id") or payload.get("id") or "")
            if not job_id or job_id in self.statuses:
                continue
            if status.get("state") in TERMINAL_STATES:
                # Keep the history entry. Temporary audio bytes cannot survive a
                # process restart, so only its stale playback link is removed.
                if payload.get("output_mode") == "preview":
                    status.pop("stream_url", None)
                    if status.get("state") == "done":
                        status["message"] = "پیش‌نمایش موقت ساخته شد"
                self.statuses[job_id] = status
                continue
            async with async_session() as db:
                user = await db.get(User, int(payload["user_id"]))
            if user is None:
                continue
            job = TTSJob(
                user_id=user.id,
                telegram_id=int(payload.get("telegram_id") or user.telegram_id),
                text=str(payload.get("text") or ""),
                title=str(payload.get("title") or "صدای ساخته‌شده"),
                folder_id=payload.get("folder_id"),
                preferences=dict(payload.get("preferences") or {}),
                output_mode=str(payload.get("output_mode") or "save"),
                output_chat_id=payload.get("output_chat_id"),
                api_keys=decrypt_user_keys(user.gemini_api_keys_encrypted),
                output_metadata=payload.get("output_metadata"),
                output_caption=payload.get("output_caption"),
                status_chat_id=payload.get("status_chat_id"),
                status_message_id=payload.get("status_message_id"),
                request_message_id=payload.get("request_message_id"),
                bot_review=payload.get("bot_review"),
                id=job_id,
            )
            status.update(state="queued", message="ادامه پس از راه‌اندازی دوباره", progress=0,
                          fingerprint=payload.get("fingerprint") or status.get("fingerprint"))
            self.statuses[job_id] = status
            self.processor.traces[job_id] = payload.get("diagnostics") or {}
            if (job.telegram_id == user.telegram_id and job.telegram_id in settings.admin_users
                    and job.request_message_id and not job.output_chat_id and not job.status_chat_id):
                from .bot import watch_private_speech
                watch_private_speech(job, None, self, diagnostics=True, resume=True)
            self.controls[job_id] = {"paused": False, "cancelled": False}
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
        self.audio_outputs.clear()

    async def enqueue(self, job: TTSJob) -> int:
        if not self.available and not job.api_keys:
            raise RuntimeError("GEMINI_API_KEYS is not configured")
        if job.api_keys and not self.available and not any(not task.done() for task in self.tasks):
            worker_count = 1
            self.tasks = [asyncio.create_task(self._run(), name=f"gemini-tts-worker-{index + 1}") for index in range(worker_count)]
            self.task = self.tasks[0]
        else:
            await self.start()
        fingerprint = hashlib.sha256(json.dumps({
            "user_id": job.user_id,
            "text": job.text,
            "title": job.title,
            "folder_id": job.folder_id,
            "preferences": job.preferences,
            "output_mode": job.output_mode,
            "bot_review": job.bot_review,
            "output_metadata": job.output_metadata,
            "output_chat_id": job.output_chat_id,
        }, ensure_ascii=False, sort_keys=True, default=str).encode("utf-8")).hexdigest()
        for existing_id, status in self.statuses.items():
            if status.get("user_id") == job.user_id and status.get("fingerprint") == fingerprint and status.get("state") not in TERMINAL_STATES:
                job.id = existing_id
                return 1 + sum(1 for item in self.statuses.values() if item.get("state") not in TERMINAL_STATES and item.get("created_at", "") < status.get("created_at", ""))
        position = 1 + sum(1 for status in self.statuses.values() if status.get("state") not in {"done", "error", "cancelled"})
        job.id = job.id or uuid.uuid4().hex
        chunks = split_long_text(job.text, speech_chunk_size(len(job.text)))
        self.statuses[job.id] = {
            "id": job.id, "user_id": job.user_id, "state": "queued", "message": "منتظر نوبت",
            "progress": 0, "chunks_total": len(chunks), "chunks_done": 0,
            "title": job.title, "model": job.preferences.get("model"), "fingerprint": fingerprint,
            "created_at": datetime.utcnow().isoformat(),
        }
        self.controls[job.id] = {"paused": False, "cancelled": False}
        await create_job(
            job_id=job.id, user_id=job.user_id, kind="tts", title=job.title,
            payload={
                "id": job.id, "user_id": job.user_id, "telegram_id": job.telegram_id,
                "text": job.text, "title": job.title, "folder_id": job.folder_id,
                "preferences": job.preferences, "output_mode": job.output_mode,
                "output_chat_id": job.output_chat_id,
                "output_metadata": job.output_metadata, "output_caption": job.output_caption,
                "status_chat_id": job.status_chat_id,
                "status_message_id": job.status_message_id,
                "request_message_id": job.request_message_id, "bot_review": job.bot_review,
                "fingerprint": fingerprint,
            },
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
        return sorted((dict(item) for item in self.statuses.values() if item["user_id"] == user_id), key=lambda item: item["created_at"], reverse=True)[:100]

    def dismiss(self, job_id: str, user_id: int) -> bool:
        item = self.statuses.get(job_id)
        if not item or item["user_id"] != user_id or item["state"] not in TERMINAL_STATES:
            return False
        self.statuses.pop(job_id, None)
        self.controls.pop(job_id, None)
        self.audio_outputs.discard(job_id)
        self.durable_job_ids.discard(job_id)
        return True

    def clear_finished(self, user_id: int) -> int:
        job_ids = [job_id for job_id, item in self.statuses.items() if item["user_id"] == user_id and item["state"] in TERMINAL_STATES]
        for job_id in job_ids:
            self.statuses.pop(job_id, None)
            self.controls.pop(job_id, None)
            self.audio_outputs.discard(job_id)
            self.durable_job_ids.discard(job_id)
        return len(job_ids)

    def toggle_pause(self, job_id: str, user_id: int) -> dict | None:
        item = self.statuses.get(job_id)
        control = self.controls.get(job_id)
        if not item or item["user_id"] != user_id or not control or item["state"] in TERMINAL_STATES:
            return dict(item) if item and item["user_id"] == user_id else None
        control["paused"] = not control["paused"]
        item.update(state="paused" if control["paused"] else ("synthesizing" if job_id in self.active_job_ids else "queued"), message="متوقف شد" if control["paused"] else "ادامه یافت")
        self._persist_soon(job_id)
        return dict(item)

    def cancel(self, job_id: str, user_id: int) -> dict | None:
        item = self.statuses.get(job_id)
        control = self.controls.get(job_id)
        if not item or item["user_id"] != user_id or not control or item["state"] in TERMINAL_STATES:
            return dict(item) if item and item["user_id"] == user_id else None
        control.update(cancelled=True, paused=False)
        item.update(state="cancelled", message="لغو شد", finished_at=datetime.utcnow().isoformat())
        self._persist_soon(job_id)
        return dict(item)

    def cancel_all(self,user_id:int) -> int:
        job_ids=[job_id for job_id,item in self.statuses.items() if item.get("user_id")==user_id and item.get("state") not in TERMINAL_STATES]
        for job_id in job_ids:
            self.cancel(job_id,user_id)
        return len(job_ids)

    async def _checkpoint(self, job: TTSJob) -> bool:
        control = self.controls[job.id]
        while control["paused"] and not control["cancelled"]:
            await asyncio.sleep(.25)
        return not control["cancelled"]

    async def _run(self) -> None:
        while True:
            job = await self.queue.get()
            try:
                self.active_job_ids.add(job.id)
                await self._process(job)
            except asyncio.CancelledError:
                raise
            except Exception as error:
                trace = self.processor.traces.setdefault(job.id, {})
                previous = (trace.get("events") or [{"stage": "شروع ساخت صدا"}])[-1]
                if not previous.get("reason"):
                    record_stage(trace, previous["stage"], reason=failure_reason(error))
                logger.error("TTS job %s failed: %s", job.id, failure_reason(error))
                if self.statuses.get(job.id, {}).get("state") == "cancelled":
                    continue
                self.statuses[job.id].update(state="error", message="ساخت صدا انجام نشد.", finished_at=datetime.utcnow().isoformat())
                await self._persist_status(job.id)
            finally:
                if job.id in self.durable_job_ids and job.id in self.processor.traces:
                    try:
                        await asyncio.wait_for(self.processor._save_trace(job.id, self.processor.traces[job.id]), 5)
                    except TimeoutError:
                        logger.warning("Could not checkpoint TTS job %s", job.id)
                if job.status_chat_id and job.status_message_id and self.statuses.get(job.id, {}).get("state") in TERMINAL_STATES:
                    try:
                        await telegram.tg_client.delete_messages(job.status_chat_id, job.status_message_id)
                    except Exception:
                        logger.debug("Could not remove TTS status message", exc_info=True)
                self.active_job_ids.discard(job.id)
                self.queue.task_done()

    async def _process(self, job: TTSJob) -> None:
        trace = self.processor.traces.setdefault(job.id, {})
        trace.update(started=datetime.utcnow().isoformat(), active={}, active_since={}, completed=0)
        self.processor._trim()
        record_stage(trace, "تقسیم متن")
        started = time.perf_counter()
        provider = GeminiTTSProvider(list(dict.fromkeys((job.api_keys or []) + self.provider.api_keys))) if job.api_keys else self.provider
        chunks = split_long_text(job.text, speech_chunk_size(len(job.text)))
        if not chunks:
            raise RuntimeError("متنی برای ساخت صدا وجود ندارد.")
        trace["total"] = len(chunks)
        parallelism = speech_parallelism(len(provider.api_keys), len(chunks))
        with tempfile.TemporaryDirectory(prefix="komod-tts-build-") as build_dir:
            build_path = Path(build_dir)
            part_paths = [build_path / f"part-{index:04d}.wav" for index in range(len(chunks))]
            for batch_start in range(0, len(chunks), parallelism):
                if not await self._checkpoint(job):
                    return
                batch_end = min(len(chunks), batch_start + parallelism)
                self.statuses[job.id].update(
                    state="synthesizing",
                    message=f"ساخت هم‌زمان بخش‌های {to_persian_digits(batch_start + 1)} تا {to_persian_digits(batch_end)} از {to_persian_digits(len(chunks))}",
                )
                await self._persist_status(job.id)

                async def synthesize_part(index: int) -> None:
                    part = str(index + 1)

                    def on_model(model):
                        stage = f"ساخت صدا با {model}"
                        trace["active"][part] = stage
                        trace["active_since"][part] = datetime.utcnow().isoformat()
                        record_stage(trace, stage, part=index + 1)

                    on_model(job.preferences.get("model") or "Gemini")
                    try:
                        async with self.request_semaphore:
                            options = {"on_model": on_model} if isinstance(provider, GeminiTTSProvider) else {}
                            payload = await provider.synthesize(chunks[index], job.preferences, **options)
                        await asyncio.to_thread(part_paths[index].write_bytes, payload)
                        trace["completed"] += 1
                        record_stage(trace, "تکمیل قطعه", part=index + 1)
                        self.statuses[job.id].update(
                            chunks_done=trace["completed"], progress=round(trace["completed"] / len(chunks) * 80),
                        )
                    except Exception as error:
                        record_stage(trace, trace["active"][part], reason=failure_reason(error), part=index + 1)
                        raise
                    finally:
                        trace["active"].pop(part, None)
                        trace["active_since"].pop(part, None)

                tasks = [asyncio.create_task(synthesize_part(i)) for i in range(batch_start, batch_end)]
                try:
                    await asyncio.gather(*tasks)
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                await self._persist_status(job.id)
            if not await self._checkpoint(job):
                return
            record_stage(trace, "اتصال قطعه‌های صدا")
            synthesized = time.perf_counter()
            self.statuses[job.id].update(state="merging", message="آماده‌سازی نهایی", progress=85)
            await self._persist_status(job.id)
            merged_path = await asyncio.to_thread(merge_wav_files, part_paths, build_path / "merged.wav")
            with wave.open(str(merged_path), "rb") as audio:
                trace["audio"] = round(audio.getnframes() / audio.getframerate(), 1)
            merged = time.perf_counter()
            if job.output_mode == "preview":
                record_stage(trace, "پیش‌نمایش آماده شد")
                self.audio_outputs.put(job.id, merged_path)
                self.statuses[job.id].update(
                    state="done", message="آمادهٔ پخش", progress=100,
                    stream_url=f"/api/tts/jobs/{job.id}/audio", finished_at=datetime.utcnow().isoformat(),
                )
                await self._persist_status(job.id)
                logger.info("TTS job %s finished: chunks=%d parallelism=%d synth=%.2fs merge=%.2fs output=%.2fs", job.id, len(chunks), parallelism, synthesized - started, merged - synthesized, time.perf_counter() - merged)
                return
            if job.output_mode == "telegram":
                record_stage(trace, "ارسال صدا به تلگرام")
                delivered = await self._send_only(job, merged_path)
                media = getattr(delivered, "voice", None) or getattr(delivered, "audio", None)
                record_stage(trace, "صدا به تلگرام ارسال شد")
                trace["audio"] = getattr(media, "duration", None) or trace["audio"]
                self.statuses[job.id].update(
                    state="done", message="در تلگرام فرستاده شد", progress=100,
                    finished_at=datetime.utcnow().isoformat(),
                )
                await self._persist_status(job.id)
                if job.bot_review:
                    await speech_review.offer(job, "tts", delivered)
                logger.info("TTS job %s finished: chunks=%d parallelism=%d synth=%.2fs merge=%.2fs output=%.2fs", job.id, len(chunks), parallelism, synthesized - started, merged - synthesized, time.perf_counter() - merged)
                return
            record_stage(trace, "ذخیره در کمد")
            stored = await self._store(job, merged_path)
            trace["audio"] = getattr(stored, "duration", None) or trace["audio"]
            record_stage(trace, "صدا در کمد ذخیره شد")
            self.statuses[job.id].update(
                state="done", message="صدا آماده شد", progress=100, file_id=stored.id,
                stream_url=f"/api/stream/{stored.id}?workspace={stored.user_id}", finished_at=datetime.utcnow().isoformat(),
            )
            await self._persist_status(job.id)
            logger.info("TTS job %s finished: chunks=%d parallelism=%d synth=%.2fs merge=%.2fs output=%.2fs", job.id, len(chunks), parallelism, synthesized - started, merged - synthesized, time.perf_counter() - merged)

    async def _send_only(self, job: TTSJob, wav_source: Path):
        with tempfile.TemporaryDirectory(prefix="komod-tts-send-") as temporary_dir:
            safe_title = sanitize_filename(job.title or "صدای ساخته‌شده")
            wav_path = Path(temporary_dir) / f"{safe_title}.wav"
            ogg_path = Path(temporary_dir) / f"{safe_title}.ogg"
            output_path = wav_path
            if shutil.which("ffmpeg"):
                command = ["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav_source)]
                speed = float(job.preferences.get("speed", 1))
                if abs(speed - 1) > .01:
                    command.extend(["-filter:a", f"atempo={speed:.2f}"])
                command.extend(["-c:a", "libopus", "-b:a", "48k", str(ogg_path)])
                await asyncio.to_thread(subprocess.run, command, check=True, capture_output=True)
                output_path = ogg_path
            else:
                await asyncio.to_thread(shutil.copyfile, wav_source, wav_path)
            self.statuses[job.id].update(state="uploading", message="ارسال به تلگرام", progress=90)
            await self._persist_status(job.id)
            if output_path.suffix == ".ogg":
                return await telegram.tg_client.send_voice(
                    job.output_chat_id or job.telegram_id,
                    str(output_path),
                    caption=(job.output_caption if job.output_caption is not None else job.title)[:1024],
                    reply_to_message_id=job.request_message_id,
                )
            else:
                return await telegram.tg_client.send_audio(
                    job.output_chat_id or job.telegram_id,
                    str(output_path),
                    caption=(job.output_caption if job.output_caption is not None else job.title)[:1024],
                    reply_to_message_id=job.request_message_id,
                )

    async def _store(self, job: TTSJob, wav_source: Path) -> File:
        with tempfile.TemporaryDirectory(prefix="komod-tts-") as temporary_dir:
            safe_title = sanitize_filename(job.title or "صدای ساخته‌شده")
            wav_path = Path(temporary_dir) / f"{safe_title}.wav"
            ogg_path = Path(temporary_dir) / f"{safe_title}.ogg"
            output_path = wav_path
            is_voice = False
            if shutil.which("ffmpeg"):
                command = ["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav_source)]
                speed = float(job.preferences.get("speed", 1))
                if abs(speed - 1) > .01:
                    command.extend(["-filter:a", f"atempo={speed:.2f}"])
                command.extend(["-c:a", "libopus", "-b:a", "48k", str(ogg_path)])
                await asyncio.to_thread(subprocess.run, command, check=True, capture_output=True)
                output_path, is_voice = ogg_path, True
            else:
                await asyncio.to_thread(shutil.copyfile, wav_source, wav_path)

            async with async_session() as db:
                user = await db.get(User, job.user_id)
                if user is None:
                    raise RuntimeError("حساب کاربر پیدا نشد.")
                folder_id = job.folder_id
                if folder_id is None:
                    default_folder = (await db.execute(select(Folder).where(Folder.user_id == user.id, Folder.is_default.is_(True)))).scalar_one_or_none()
                    if default_folder is None:
                        default_folder = Folder(user_id=user.id, name="فایل‌های من", is_default=True)
                        db.add(default_folder)
                        await db.flush()
                    folder_id = default_folder.id
                if folder_id is not None:
                    folder = (await db.execute(select(Folder).where(Folder.id == folder_id, Folder.user_id == user.id))).scalar_one_or_none()
                    if folder is None:
                        raise RuntimeError("کشوی مقصد پیدا نشد.")
                target_channel = user.storage_channel_id or settings.telegram_storage_channel_id
                self.statuses[job.id].update(state="uploading", message="ذخیره در کمد", progress=90)
                await self._persist_status(job.id)
                if is_voice:
                    message = await telegram.tg_client.send_voice(target_channel, str(output_path), caption=job.title[:1024])
                    media = message.voice
                else:
                    message = await telegram.tg_client.send_audio(target_channel, str(output_path), caption=job.title[:1024])
                    media = message.audio
                if media is None:
                    raise RuntimeError("ذخیره خروجی صوتی در کمد کامل نشد.")
                record = File(activity_source="tts",
                    user_id=user.id, folder_id=folder_id, file_id=media.file_id,
                    file_unique_id=media.file_unique_id, channel_message_id=message.id,
                    storage_channel_id=target_channel, file_name=output_path.name,
                    description=(job.output_metadata or {}).get("description") or "🤖 تولیدشده با هوش مصنوعی", file_size=media.file_size or os.path.getsize(output_path),
                    tags_json=json.dumps((job.output_metadata or {}).get("tags") or ["متن‌به‌صدا"], ensure_ascii=False),
                    mime_type=getattr(media, "mime_type", None) or ("audio/ogg" if is_voice else "audio/wav"),
                    file_type="audio", duration=getattr(media, "duration", None),
                    thumbnail_file_id=(select_best_thumbnail(getattr(media, "thumbs", None)).file_id if select_best_thumbnail(getattr(media, "thumbs", None)) else None),
                )
                db.add(record)
                await db.commit()
                await db.refresh(record)
                try:
                    delivered = await telegram.tg_client.copy_message(
                        job.output_chat_id or job.telegram_id,
                        target_channel,
                        message.id,
                        reply_to_message_id=job.request_message_id,
                    )
                    if job.bot_review:
                        await speech_review.offer(job, "tts", delivered)
                except Exception as error:
                    record_stage(self.processor.traces[job.id], "ارسال صدا به تلگرام", reason=failure_reason(error))
                    self.statuses[job.id].update(delivery_failed=True)
                    logger.warning("TTS output was saved but could not be copied to chat %s", job.output_chat_id or job.telegram_id, exc_info=True)
                return record


tts_queue = TTSQueue()
