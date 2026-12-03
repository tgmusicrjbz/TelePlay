"""Media Studio API."""
import json
from typing import Any, Literal
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import delete, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import get_current_user
from ..database import get_db
from ..media_studio import AUDIO_FORMATS, CODEC_COMPATIBILITY, COMPRESSION_PRESETS, IMAGE_FORMATS, RUNNING_STATES, VIDEO_FORMATS, media_studio, new_job_id, output_extension
from ..models import File, Folder, ProcessingJob, User

router = APIRouter(prefix="/media-studio", tags=["Media Studio"])


class MediaJobCreate(BaseModel):
    operation: Literal["compress", "convert", "extract_audio", "trim", "merge"]
    file_ids: list[int] = Field(min_length=1, max_length=12)
    title: str = Field(default="خروجی استودیوی رسانه", min_length=1, max_length=180)
    folder_id: int | None = None
    options: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_count(self):
        if self.operation == "merge" and len(self.file_ids) < 2: raise ValueError("برای ادغام حداقل دو فایل لازم است.")
        if self.operation != "merge" and len(self.file_ids) != 1: raise ValueError("این عملیات هر بار روی یک فایل اجرا می‌شود.")
        return self


def serialize(job: ProcessingJob):
    def decode(value: str):
        try: return json.loads(value or "{}")
        except json.JSONDecodeError: return {}
    request, result = decode(job.payload_json), decode(job.result_json)
    return {"id":job.id,"state":job.state,"progress":job.progress,"message":job.message,"title":job.title,
            "operation":request.get("operation"),"file_ids":request.get("file_ids",[]),"result":result,
            "created_at":job.created_at,"updated_at":job.updated_at,"finished_at":job.finished_at}


@router.get("/capabilities")
async def capabilities(_: User = Depends(get_current_user)):
    codecs=media_studio.cached_supported_codecs()
    media_studio.warm_capabilities()
    return {"available":media_studio.available,"max_batch":12,"max_concurrent":media_studio.max_concurrent,
            "engine":"ffmpeg" if media_studio.available else None,
            "operations":["compress","convert","extract_audio","trim","merge"],
            "formats":{"video":sorted(VIDEO_FORMATS),"audio":sorted(AUDIO_FORMATS),"image":sorted(IMAGE_FORMATS)},
            "codecs":codecs,
            "codec_compatibility":{container:[codec for codec in compatible if codec in codecs] for container,compatible in CODEC_COMPATIBILITY.items()},
            "presets":["smallest","balanced","best","web","social","custom"],
            "compression_profiles":COMPRESSION_PRESETS}


@router.get("/jobs")
async def jobs(current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    rows=(await db.execute(select(ProcessingJob).where(ProcessingJob.user_id==current_user.id,ProcessingJob.kind=="media_studio").order_by(desc(ProcessingJob.created_at)).limit(60))).scalars().all()
    return [serialize(row) for row in rows]


@router.delete("/jobs/history")
async def clear_history(current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Remove completed history entries without touching their saved output files."""
    result = await db.execute(
        delete(ProcessingJob).where(
            ProcessingJob.user_id == current_user.id,
            ProcessingJob.kind == "media_studio",
            ProcessingJob.state.in_(("done", "error", "cancelled")),
        )
    )
    await db.commit()
    return {"deleted": max(0, int(result.rowcount or 0))}


@router.post("/jobs", status_code=202)
async def create(payload: MediaJobCreate, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if not media_studio.available: raise HTTPException(503,"FFmpeg روی سرویس پردازش نصب نیست.")
    active=await db.scalar(select(func.count()).select_from(ProcessingJob).where(ProcessingJob.user_id==current_user.id,ProcessingJob.kind=="media_studio",ProcessingJob.state.in_(RUNNING_STATES)))
    if (active or 0)>=24: raise HTTPException(429,"صف پردازش پر است؛ چند دقیقه دیگر دوباره امتحان کن.")
    if payload.folder_id is not None and not await db.scalar(select(Folder.id).where(Folder.id==payload.folder_id,Folder.user_id==current_user.id)): raise HTTPException(404,"کشوی مقصد پیدا نشد.")
    files=list((await db.execute(select(File).where(File.id.in_(payload.file_ids),File.user_id==current_user.id))).scalars())
    if len(files)!=len(set(payload.file_ids)): raise HTTPException(404,"یکی از فایل‌های ورودی پیدا نشد.")
    source_types={item.file_type for item in files}; source_type=files[0].file_type
    allowed_types={"compress":{"video","audio","image"},"convert":{"video","audio","image"},"extract_audio":{"video"},"trim":{"video","audio"},"merge":{"video","audio"}}[payload.operation]
    if source_type not in allowed_types or any(file_type not in allowed_types for file_type in source_types): raise HTTPException(400,"نوع فایل برای این ابزار مناسب نیست.")
    if payload.operation=="merge" and len(source_types)!=1: raise HTTPException(400,"برای ادغام، نوع همه فایل‌ها باید یکسان باشد.")
    options=dict(payload.options or {}); options["format"]=output_extension(payload.operation,source_type,options)
    if payload.operation=="trim":
        try: start,end=float(options.get("start") or 0),float(options.get("end") or 0)
        except (TypeError,ValueError): raise HTTPException(400,"زمان شروع یا پایان معتبر نیست.")
        if end and end<=start: raise HTTPException(400,"زمان پایان باید بعد از زمان شروع باشد.")
    if source_type=="video" and payload.operation!="extract_audio":
        codec_encoders=await media_studio.supported_codec_encoders(); compatible=CODEC_COMPATIBILITY.get(options["format"],())
        available=[codec for codec in compatible if codec in codec_encoders]
        if not available: raise HTTPException(503,"کدک سازگار برای فرمت خروجی روی سرویس نصب نیست.")
        codec=str(options.get("codec") or available[0]).lower(); codec=codec if codec in available else available[0]
        options["codec"],options["_codec_encoder"]=codec,codec_encoders[codec]
    payload.options=options
    job=ProcessingJob(id=new_job_id(),user_id=current_user.id,kind="media_studio",state="queued",title=payload.title.strip(),progress=0,message="در صف پردازش",payload_json=json.dumps(payload.model_dump(),ensure_ascii=False),result_json="{}")
    db.add(job); await db.commit(); media_studio.start(job.id)
    return serialize(job)


@router.post("/jobs/{job_id}/retry", status_code=202)
async def retry(job_id: str, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    job=await db.get(ProcessingJob,job_id)
    if not job or job.user_id!=current_user.id or job.kind!="media_studio": raise HTTPException(404,"پردازش پیدا نشد.")
    if job.state in RUNNING_STATES: raise HTTPException(409,"پردازش هنوز در حال اجراست.")
    job.state,job.progress,job.message,job.result_json,job.finished_at="queued",0,"در صف پردازش","{}",None
    await db.commit(); media_studio.start(job.id); return serialize(job)


@router.delete("/jobs/{job_id}")
async def remove(job_id: str, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    job=await db.get(ProcessingJob,job_id)
    if not job or job.user_id!=current_user.id or job.kind!="media_studio": raise HTTPException(404,"پردازش پیدا نشد.")
    if job.state in RUNNING_STATES: await media_studio.cancel(job_id); return {"cancelled":True}
    await db.delete(job); await db.commit(); return {"deleted":True}
