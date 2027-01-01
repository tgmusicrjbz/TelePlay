"""Versioned remote API. Only explicitly selected operations accept personal keys."""
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from pydantic import ConfigDict, Field
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import get_current_user
from ..database import get_db
from ..models import File, Folder, TelegramDestination, User
from ..schemas import FolderResponse, FolderUpdate
from . import accounts, delivery, files, folders, packs, streaming, stt, tts
from .remote_keys import consume, remote_user


async def authorize_operation(request: Request, user: User = Depends(get_current_user),
                              db: AsyncSession = Depends(get_db)):
    endpoint = request.scope["endpoint"]
    if endpoint in (synthesize, transcribe, submit_link):
        # These operations reserve multiple permissions together after body validation.
        return
    scope = OPERATIONS.get(endpoint)
    if not scope:
        raise HTTPException(403, "این عملیات برای API فعال نیست.")
    await consume(db, user, scope, count=endpoint not in JOB_CONTROLS)


api = FastAPI(
    title="Komod Remote API", version="1.0.0", docs_url=None, redoc_url=None,
    description="Send the personal API key in Authorization: Bearer <key>. Use the numeric id of a file as file_id.",
    dependencies=[Depends(authorize_operation)],
)
# Isolate these credentials from session, administration and key management routes.
api.dependency_overrides[get_current_user] = remote_user
limiter = Limiter(key_func=get_remote_address)
api.state.limiter = limiter
api.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


def expose(router: APIRouter, dependencies=None) -> None:
    """Preserve existing validation, response models, dependencies and route order."""
    selected = [route for route in router.routes if route.endpoint in OPERATIONS]
    api.include_router(APIRouter(routes=selected), dependencies=dependencies)


class SpeechRequest(tts.TTSCreate):
    model_config = ConfigDict(extra="forbid")
    text: str | None = Field(default=None, min_length=1, max_length=200_000)
    file_id: int | None = Field(default=None, gt=0)
    destination_id: int | None = Field(default=None, gt=0, description="Enabled Telegram destination for save or telegram output")
    start: int = Field(default=0, ge=0, description="First character, zero-based")
    end: int | None = Field(default=None, gt=0, description="Exclusive character offset")


class TranscriptionRequest(stt.STTCreate):
    model_config = ConfigDict(extra="forbid")
    destination_id: int | None = Field(default=None, gt=0, description="Send the transcript to this Telegram destination")


async def output_chat(db: AsyncSession, user: User, destination_id: int | None) -> int | None:
    if destination_id is None:
        return None
    chat_id = await db.scalar(select(TelegramDestination.chat_id).where(
        TelegramDestination.id == destination_id, TelegramDestination.user_id == user.id,
        TelegramDestination.enabled.is_(True),
    ))
    if chat_id is None:
        raise HTTPException(404, "مقصد تلگرام پیدا نشد یا غیرفعال است.")
    return chat_id


@api.post("/tts/jobs", status_code=202, tags=["Text to speech"])
async def synthesize(
    payload: SpeechRequest, request: Request,
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    """Supply exactly one of text or file_id. Optionally select a character range."""
    if (payload.text is None) == (payload.file_id is None):
        raise HTTPException(422, "فقط یکی از text یا file_id را وارد کن.")
    if payload.destination_id is not None and payload.output_mode == "preview":
        raise HTTPException(422, "برای پیش‌نمایش نمی‌توان مقصد تلگرام تعیین کرد.")
    scopes = ["tts"]
    if payload.output_mode != "preview":
        scopes.append("send")
    if payload.file_id is not None:
        scopes.append("read")
    await consume(db, user, *scopes)
    content = payload.text
    if payload.file_id is not None:
        preview = await files.get_text_preview(payload.file_id, db, user, request)
        # The preview releases its transaction before downloading from Telegram.
        await db.refresh(user)
        content = preview["content"]
    end = payload.end if payload.end is not None else len(content)
    if not payload.start < end <= len(content):
        raise HTTPException(422, "بازهٔ متن معتبر نیست.")
    text = content[payload.start:end].strip()
    if not text or len(text) > 200_000:
        raise HTTPException(422, "متن انتخابی باید بین ۱ تا ۲۰۰٬۰۰۰ نویسه باشد.")
    chat_id = await output_chat(db, user, payload.destination_id)
    options = payload.model_dump(exclude={"file_id", "text", "start", "end", "destination_id"})
    return await tts.enqueue_tts_job(tts.TTSCreate(text=text, **options), user, db, output_chat_id=chat_id)


async def require_owned_file(
    file_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    source = await db.scalar(select(File.id).where(
        File.id == file_id, File.user_id == user.id, File.is_hidden.is_(False),
    ))
    if source is None:
        raise HTTPException(404, "فایل پیدا نشد.")


@api.post("/stt/jobs", status_code=202, tags=["Speech to text"])
async def transcribe(
    payload: TranscriptionRequest, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    """Transcribe a saved audio or video file."""
    await consume(db, user, "stt", *(["send"] if payload.destination_id else []))
    await require_owned_file(payload.file_id, user, db)
    chat_id = await output_chat(db, user, payload.destination_id)
    return await stt.enqueue_stt_job(payload, user, db, output_chat_id=chat_id)


def speech_result(status: dict) -> dict:
    if not status.get("stream_url"):
        return status
    url = status["stream_url"].split("?")[0].replace("/api/", "/api/v1/", 1)
    return {**status, "stream_url": url}


@api.get("/tts/jobs", tags=["Text to speech"])
async def speech_jobs(user: User = Depends(get_current_user)):
    return [speech_result(item) for item in await tts.list_tts_jobs(user)]


@api.get("/tts/jobs/{job_id}", tags=["Text to speech"])
async def speech_status(job_id: str, user: User = Depends(get_current_user)):
    status = tts.tts_queue.status(job_id, user.id) or await tts.job_status(job_id, user.id, "tts")
    if status is None:
        raise HTTPException(404, "این کار پیدا نشد.")
    return speech_result(status)


@api.get("/stt/jobs/{job_id}", tags=["Speech to text"])
async def transcription_status(job_id: str, user: User = Depends(get_current_user)):
    status = stt.stt_queue.status(job_id, user.id) or await stt.job_status(job_id, user.id, "stt")
    if status is None:
        raise HTTPException(404, "این کار پیدا نشد.")
    return status


class RemoteLink(files.LinkImportRequest):
    model_config = ConfigDict(extra="forbid")


class RemoteDelivery(files.SendToTelegramRequest):
    model_config = ConfigDict(extra="forbid")


async def validate_destinations(db: AsyncSession, user: User, ids: list[int]) -> None:
    if not ids:
        return
    found = await db.scalars(select(TelegramDestination.id).where(
        TelegramDestination.user_id == user.id, TelegramDestination.enabled.is_(True),
        TelegramDestination.id.in_(ids),
    ))
    if set(found) != set(ids):
        raise HTTPException(404, "یکی از مقصدها پیدا نشد یا غیرفعال است.")


@api.post("/files/import-link", status_code=202, tags=["Files"])
@limiter.limit("10/minute")
async def submit_link(
    payload: RemoteLink, request: Request,
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    """Import a YouTube, Instagram, Pinterest or Castbox URL."""
    scopes = ["links"]
    if payload.destination_ids or payload.send_to_telegram:
        scopes.append("send")
    if payload.new_folder_name and payload.new_folder_name.strip():
        scopes.append("edit")
    await consume(db, user, *scopes)
    if payload.destination_ids:
        await validate_destinations(db, user, payload.destination_ids)
        payload.send_to_telegram = True
    if not payload.save_to_library and not payload.send_to_telegram:
        raise HTTPException(422, "ذخیره در کمد یا ارسال به تلگرام را فعال کن.")
    if payload.folder_id is not None and await db.scalar(select(Folder.id).where(
        Folder.id == payload.folder_id, Folder.user_id == user.id, Folder.is_hidden.is_(False),
    )) is None:
        raise HTTPException(404, "پوشهٔ مقصد پیدا نشد.")
    return await files.import_link(payload, request, db, user)


@api.post("/files/send-to-telegram", tags=["Files"])
async def send_files(
    payload: RemoteDelivery, request: Request,
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    await validate_destinations(db, user, payload.destination_ids)
    return await files.send_files_to_telegram(payload, request, db, user)


@api.patch("/folders/{folder_id}", response_model=FolderResponse, tags=["Folders"])
async def edit_folder(
    folder_id: int, payload: FolderUpdate, request: Request,
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    # Changing an entire subtree's visibility could expose locked descendants.
    if payload.is_hidden is not None:
        raise HTTPException(403, "تغییر وضعیت گاوصندوق از راه دور مجاز نیست.")
    return await folders.update_folder(folder_id, payload, db, user, request)


@api.delete("/folders/{folder_id}", tags=["Folders"])
async def remove_folder(
    folder_id: int, request: Request, user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Remove the folder, keeping its children at the previous level."""
    if "delete_contents" in request.query_params:
        raise HTTPException(422, "حذف بازگشتی پشتیبانی نمی‌شود.")
    return await folders.delete_folder(folder_id, False, None, db, user, request)


# Use the actual selected handler so aliases, path parameters and trailing slashes
# cannot change the permission applied to a request.
OPERATIONS = {
    handler: scope
    for scope, handlers in {
        "read": (files.list_files, files.get_file, files.get_text_preview, folders.list_folders,
                 folders.get_folder_tree, folders.get_folder, packs.list_packs, packs.get_pack),
        "stream": (streaming.stream_file, streaming.get_thumbnail, streaming.stream_audio_variant,
                   streaming.stream_compatible_video),
        "upload": (files.upload_file,),
        "edit": (files.update_file, files.update_text_content, files.update_file_description,
                 folders.create_folder, edit_folder, packs.create_pack, packs.update_pack,
                 packs.add_pack_items, packs.remove_pack_item, packs.remove_pack_items,
                 packs.reorder_pack, packs.update_pack_caption),
        "delete": (files.delete_file, remove_folder, packs.delete_pack),
        "links": (files.import_link_status, files.import_link_queue, files.cancel_import_link,
                  files.toggle_import_link_pause, files.import_link_metadata),
        "tts": (speech_jobs, speech_status, tts.control_tts_job, tts.get_tts_job_audio),
        "stt": (transcription_status, stt.list_stt_jobs, stt.cancel_stt_job),
        "refine": (stt.create_refine_job, stt.get_refine_job),
        "send": (send_files,),
        "destinations": (delivery.list_destinations, delivery.create_destination,
                         delivery.update_destination, delivery.delete_destination),
        "settings": (tts.get_tts_settings, tts.update_tts_settings, accounts.get_account_preferences,
                     accounts.update_account_preferences, accounts.get_bot_upload_drawer,
                     accounts.update_bot_upload_drawer, accounts.get_tag_settings,
                     accounts.update_tag_settings, accounts.get_saved_filters, accounts.update_saved_filters),
    }.items()
    for handler in handlers
}
JOB_CONTROLS = {
    files.import_link_status, files.import_link_queue, files.cancel_import_link, files.toggle_import_link_pause,
    speech_jobs, speech_status, tts.control_tts_job, tts.get_tts_job_audio,
    transcription_status, stt.list_stt_jobs, stt.cancel_stt_job, stt.get_refine_job,
}

expose(streaming.router, dependencies=[Depends(require_owned_file)])
for router in (files.router, folders.router, packs.router, tts.router, stt.router, delivery.router, accounts.router):
    expose(router)
