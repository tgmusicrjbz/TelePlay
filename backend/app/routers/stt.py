"""Speech-to-text queue endpoints."""
import asyncio
import json
from datetime import datetime, timedelta
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import get_current_user
from ..database import get_db
from ..models import AppSetting, File, Folder, User
from ..processing_jobs import TERMINAL_STATES, delete_finished_jobs, delete_job, job_status, list_job_statuses
from ..stt import GeminiSTTProvider, STTJob, consume_stt_quota, stt_queue
from ..gemini_keys import decrypt_user_keys
from .tts import load_model_catalog, validate_job_model
from ..tts import STT_MODEL_OPTIONS, load_tts_settings, model_options, model_quota_cost, route_ai_model

router = APIRouter(prefix="/stt", tags=["Speech to text"])
AI_MODEL_COSTS_KEY = "ai_model_quota_costs"
_refine_jobs: dict[str, dict] = {}


class STTCreate(BaseModel):
    model: str | None = Field(default=None, min_length=1, max_length=120)
    file_id: int
    title: str = Field(default="رونویسی صدا", min_length=1, max_length=180)
    prompt: str = Field(default="", max_length=4000)
    post_prompts: list[str] = Field(default_factory=list, max_length=5)
    folder_id: int | None = None
    output_mode: Literal["temporary", "save"] = "save"
    lyrics_mode: bool = False


class STTRefine(BaseModel):
    content: str = Field(min_length=1, max_length=200_000)
    prompt: str = Field(min_length=1, max_length=4_000)


@router.post("/refine")
async def refine_stt_text(payload: STTRefine, current_user: User = Depends(get_current_user)):
    personal_keys = decrypt_user_keys(current_user.gemini_api_keys_encrypted)
    keys = list(dict.fromkeys(personal_keys + stt_queue.provider.api_keys))
    if not keys:
        raise HTTPException(status_code=503, detail="برای ویرایش متن، کلید Gemini تنظیم نشده است.")
    try:
        preferences = load_tts_settings(current_user)
        text_model = route_ai_model(preferences, "text", len(payload.content), len(payload.prompt.strip()) > 300)
        content = await GeminiSTTProvider(keys, text_model=text_model).refine_text(payload.content.strip(), payload.prompt.strip())
    except RuntimeError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return {"content": content}


async def _run_refine_job(job_id: str, keys: list[str], content: str, prompt: str, text_model: str) -> None:
    job = _refine_jobs[job_id]
    job.update(state="processing", message="هوش مصنوعی در حال ویرایش متن است.", progress=35)
    try:
        result = await GeminiSTTProvider(keys, text_model=text_model).refine_text(content, prompt)
        job.update(state="done", message="نسخه تازه آماده شد.", progress=100, content=result, finished_at=datetime.utcnow().isoformat())
    except Exception as error:
        job.update(state="error", message=str(error) or "ویرایش متن انجام نشد.", progress=100, finished_at=datetime.utcnow().isoformat())


@router.post("/refine/jobs", status_code=202)
async def create_refine_job(payload: STTRefine, current_user: User = Depends(get_current_user)):
    personal_keys = decrypt_user_keys(current_user.gemini_api_keys_encrypted)
    keys = list(dict.fromkeys(personal_keys + stt_queue.provider.api_keys))
    if not keys:
        raise HTTPException(status_code=503, detail="برای ویرایش متن، کلید Gemini تنظیم نشده است.")
    cutoff = datetime.utcnow() - timedelta(hours=2)
    for stale_id, stale in list(_refine_jobs.items()):
        finished = stale.get("finished_at")
        if finished and datetime.fromisoformat(finished) < cutoff:
            _refine_jobs.pop(stale_id, None)
    job_id = uuid4().hex
    _refine_jobs[job_id] = {
        "id": job_id, "user_id": current_user.id, "state": "queued",
        "message": "درخواست ویرایش ثبت شد.", "progress": 10, "content": None,
    }
    preferences = load_tts_settings(current_user)
    text_model = route_ai_model(preferences, "text", len(payload.content), len(payload.prompt.strip()) > 300)
    asyncio.create_task(_run_refine_job(job_id, keys, payload.content.strip(), payload.prompt.strip(), text_model))
    return {"job_id": job_id, "state": "queued", "message": "درخواست ویرایش ثبت شد.", "progress": 10}


@router.get("/refine/jobs/{job_id}")
async def get_refine_job(job_id: str, current_user: User = Depends(get_current_user)):
    job = _refine_jobs.get(job_id)
    if not job or job["user_id"] != current_user.id:
        raise HTTPException(status_code=404, detail="این درخواست ویرایش پیدا نشد.")
    return {key: value for key, value in job.items() if key != "user_id"}


@router.post("/jobs", status_code=202)
async def create_stt_job(payload: STTCreate, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    return await enqueue_stt_job(payload, current_user, db)


async def enqueue_stt_job(
    payload: STTCreate, current_user: User, db: AsyncSession, *, output_chat_id: int | None = None,
):
    personal_keys = decrypt_user_keys(current_user.gemini_api_keys_encrypted)
    if not stt_queue.available and not personal_keys:
        raise HTTPException(status_code=503, detail="سرویس رونویسی روی سرور تنظیم نشده است.")
    source = (await db.execute(select(File).where(File.id == payload.file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if source is None or source.file_type not in {"audio", "video"}:
        raise HTTPException(status_code=404, detail="فایل صوتی یا ویدیویی پیدا نشد.")
    if payload.lyrics_mode:
        if source.file_type != "audio" or source.is_hidden or source.pending_review:
            raise HTTPException(status_code=404, detail="آهنگ در دسترس نیست.")
        if not (0 < (source.duration or 0) <= 480) or payload.output_mode != "temporary":
            raise HTTPException(status_code=422, detail="تقویت صدای خواننده برای آهنگ‌های تا ۸ دقیقه با مدت مشخص فعال است.")
        if personal_keys or stt_queue.provider.api_keys:
            payload = payload.model_copy(update={"prompt": (
                "زبان اجرا را از صدا تشخیص بده. فقط کلام شنیده‌شده را به زبان اصلی بنویس. "
                "هر سطر را جداگانه با زمان‌بندی LRC و ارقام لاتین مثل [00:12.34] شروع کن. "
                "سطر نامفهوم را حدس نزن، تکرارهای شنیده‌شده را حفظ کن و توضیح اضافه نده."
            )})
    folder_id = payload.folder_id if payload.output_mode == "save" else None
    if folder_id is not None and (await db.execute(select(Folder.id).where(Folder.id == folder_id, Folder.user_id == current_user.id))).scalar_one_or_none() is None:
        raise HTTPException(status_code=404, detail="کشوی مقصد پیدا نشد.")
    post_prompts = [item.strip() for item in payload.post_prompts if item.strip()][:5]
    if any(len(item) > 4_000 for item in post_prompts):
        raise HTTPException(status_code=422, detail="هر دستور پس از تبدیل باید حداکثر ۴۰۰۰ نویسه باشد.")
    preferences = load_tts_settings(current_user)
    if (payload.model or payload.prompt.strip() or post_prompts or preferences["stt_mode"] != "verbatim") and not (personal_keys or stt_queue.provider.api_keys):
        raise HTTPException(status_code=503, detail="برای این نوع رونویسی یا ویرایش متن، کلید Gemini لازم است.")
    stt_model = (
        validate_job_model("stt", payload.model, await load_model_catalog(db)) if payload.model
        else route_ai_model(preferences, "stt", int(source.duration or 0), bool(payload.prompt.strip()))
    )
    text_model = route_ai_model(preferences, "text", sum(len(item) for item in post_prompts), sum(len(item) for item in post_prompts) > 300)
    costs: dict[str, int] = {item["value"]: int(item.get("cost", 1)) for item in model_options(STT_MODEL_OPTIONS, [])}
    costs_row = await db.get(AppSetting, AI_MODEL_COSTS_KEY)
    if costs_row:
        try:
            parsed = json.loads(costs_row.value)
            if isinstance(parsed, dict):
                costs.update(parsed)
        except (TypeError, ValueError, json.JSONDecodeError):
            pass
    quota_cost = model_quota_cost(costs, stt_model)
    try:
        usage = await consume_stt_quota(db, current_user.id, int(source.duration or 0), quota_cost)
    except ValueError as error:
        raise HTTPException(status_code=429, detail=str(error)) from error
    job = STTJob(
        user_id=current_user.id, source_file_id=source.id, title=payload.title.strip(),
        folder_id=folder_id, prompt=payload.prompt.strip(), post_prompts=post_prompts,
        output_mode=payload.output_mode, api_keys=personal_keys, telegram_id=output_chat_id,
        stt_model=stt_model, text_model=text_model, prefer_gemini=bool(payload.model),
        stt_mode=preferences["stt_mode"], lyrics_mode=payload.lyrics_mode,
    )
    position = await stt_queue.enqueue(job)
    remaining = max(0, usage.stt_daily_limit-usage.stt_used_today) if usage.stt_daily_limit else None
    return {"job_id": job.id, "queue_position": position, "message": "تبدیل صدا به متن شروع شد.", "quota_cost": quota_cost, "quota_remaining": remaining}


@router.get("/jobs")
async def list_stt_jobs(current_user: User = Depends(get_current_user)):
    persisted = {item["id"]: item for item in await list_job_statuses("stt", current_user.id)}
    persisted.update({item["id"]: item for item in stt_queue.list_statuses(current_user.id)})
    return sorted(persisted.values(), key=lambda item: item.get("created_at", ""), reverse=True)[:100]


@router.delete("/jobs")
async def clear_finished_stt_jobs(current_user:User=Depends(get_current_user)):
    stt_queue.clear_finished(current_user.id)
    return {"removed":await delete_finished_jobs("stt",current_user.id)}


@router.post("/jobs/cancel-all")
async def cancel_all_stt_jobs(current_user:User=Depends(get_current_user)):
    return {"cancelled":stt_queue.cancel_all(current_user.id)}


@router.get("/jobs/{job_id}")
async def get_stt_job(job_id: str, current_user: User = Depends(get_current_user)):
    status = stt_queue.status(job_id, current_user.id)
    if status is None:
        raise HTTPException(status_code=404, detail="این کار پیدا نشد.")
    return status


@router.post("/jobs/{job_id}/cancel")
async def cancel_stt_job(job_id: str, current_user: User = Depends(get_current_user)):
    status = stt_queue.cancel(job_id, current_user.id)
    if status is None:
        raise HTTPException(status_code=404, detail="این کار پیدا نشد.")
    return status


@router.delete("/jobs/{job_id}", status_code=204)
async def dismiss_stt_job(job_id: str, current_user: User = Depends(get_current_user)):
    status = stt_queue.status(job_id, current_user.id) or await job_status(job_id, current_user.id, "stt")
    if not status or status.get("state") not in TERMINAL_STATES:
        raise HTTPException(status_code=409, detail="فقط کار پایان‌یافته را می‌توان پاک کرد.")
    stt_queue.dismiss(job_id, current_user.id)
    await delete_job(job_id, current_user.id)
