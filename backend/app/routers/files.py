"""
File management API endpoints.
"""
from typing import Annotated, Optional
from weakref import WeakValueDictionary
from functools import lru_cache
from collections import OrderedDict
from time import monotonic
import asyncio
import hashlib
from difflib import SequenceMatcher
import json
import re
from fastapi import APIRouter, Depends, File as FormFile, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import RedirectResponse, StreamingResponse
import secrets
import logging
import os
import shutil
import tempfile
from pathlib import Path
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, true, func, delete, update, asc, desc, exists, false, and_, or_
from sqlalchemy.orm import selectinload, defer
from pydantic import BaseModel, Field
from datetime import datetime, timedelta
from passlib.context import CryptContext
from pyrogram.types import InputMediaDocument
from slowapi import Limiter
from slowapi.util import get_remote_address
from urllib.parse import urlparse

from ..database import async_session, get_db
from ..json_fields import bounded_int, load_json_object
from ..models import File, User, WatchProgress, Folder, Playlist, PlaylistItem, Pack, PackItem, TelegramDestination, ProcessingJob
from ..schemas import ActivityResponse, BatchFileUpdate, FileDescriptionUpdate, FileResponse, FileListResponse, FileUpdate, PlayerStateResponse, PlayerStateUpdate, PublicShareCreate, WatchProgressUpdate
from ..auth import get_current_user, has_vault_access, require_scoped_folder, require_vault_access, workspace_scope
from ..telegram import delete_from_storage_channel, get_message_from_channel
from .. import telegram
from ..config import get_settings
from ..media_metadata import extract_audio_metadata
from ..lyrics_sources import fetch_kashoob_lyrics, kashoob_url
from ..downloader import ImportJob, classify_import_url, link_importer, resolve_link_metadata
from ..drive_importer import drive_importer, extract_google_drive_file_id, infer_google_workspace_mime
from ..drive_exporter import drive_exporter
from ..google_drive import authorization_url, decode_state, exchange_code, account_email, access_token as google_access_token, list_files as google_list_files, configured as google_drive_configured, full_configured as google_drive_full_configured, picker_configured as google_picker_configured, picker_bootstrap, active_credentials, account_key, credential_accounts, encrypt_account_store, redirect_uri as google_redirect_uri, web_base_url as google_web_base_url
from ..processing_jobs import update_job
from .folders import ensure_default_folder
from ..services import (
    escape_like, 
    sanitize_filename, 
    add_urls_to_file, 
    fetch_recent_files, 
    fetch_continue_watching_files,
    select_best_thumbnail,
    unreferenced_storage_messages,
    unreferenced_audio_variant_messages,
    telegram_text_with_links,
)
from ..audit import add_security_event
from ..ai_metadata import build_metadata_source, metadata_instruction, parse_metadata_suggestion
from ..ai_insights import insights_instruction, parse_file_insights
from ..ai_organization import folder_suggestion_instruction, parse_folder_suggestions
from ..ai_question import build_question_context, clean_grounded_answer, question_instruction
from ..ai_search import build_related_file_instruction, build_search_expansion_instruction, parse_search_expansion, parse_search_terms
from ..gemini_keys import decrypt_user_keys
from ..stt import GeminiSTTProvider, stt_queue
from ..tts import load_tts_settings, route_ai_model

router = APIRouter(prefix="/files", tags=["Files"])
settings = get_settings()
logger = logging.getLogger(__name__)
limiter = Limiter(key_func=get_remote_address)
share_password_context = CryptContext(schemes=["pbkdf2_sha256"], pbkdf2_sha256__default_rounds=310_000, deprecated="auto")
_text_index_locks = WeakValueDictionary()
_index_retry = OrderedDict()
_search_slots = asyncio.Semaphore(2)
_smart_search_cache: dict[tuple[int, str, str, str], tuple[datetime, dict[str, object]]] = {}
_related_terms_cache: dict[tuple[int, int, str, str, str], tuple[datetime, list[str]]] = {}
_ai_insights_cache: dict[tuple[int, int, str, str], tuple[datetime, dict[str, object]]] = {}
_folder_suggestion_cache: dict[tuple[int, int, str, str, str], tuple[datetime, list[dict[str, object]]]] = {}
_file_question_cache: dict[tuple[int, int, str, str, str], tuple[datetime, str]] = {}


def _require_public_share_owner(request: Request, current_user: User) -> None:
    signed_in_user = getattr(request.state, "signed_in_user", current_user)
    if signed_in_user.id != current_user.id:
        raise HTTPException(status_code=403, detail="فقط صاحب کمد می‌تواند پیوند عمومی را مدیریت کند.")


class TextContentUpdate(BaseModel):
    content: str = Field(min_length=1, max_length=1_000_000)


class TextFirstUpdate(BaseModel):
    enabled: bool


class PublicShareRevokeBatch(BaseModel):
    file_ids: list[int] = Field(min_length=1, max_length=200)


class SmartSearchRequest(BaseModel):
    query: str = Field(min_length=2, max_length=300)


class FileQuestionTurn(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str = Field(min_length=1, max_length=3000)


class FileQuestionRequest(BaseModel):
    question: str = Field(min_length=2, max_length=2000)
    history: list[FileQuestionTurn] = Field(default_factory=list, max_length=6)


@router.post("/search/expand")
@limiter.limit("12/minute")
async def expand_smart_search(
    payload: SmartSearchRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Expand one explicit query without exposing library contents to Gemini."""
    personal_keys = decrypt_user_keys(current_user.gemini_api_keys_encrypted)
    keys = list(dict.fromkeys(personal_keys + stt_queue.provider.api_keys))
    if not keys:
        raise HTTPException(status_code=503, detail="برای جست‌وجوی هوشمند، کلید Gemini تنظیم نشده است.")
    try:
        stored_tags = json.loads(current_user.tag_settings_json or "[]")
    except (TypeError, ValueError, json.JSONDecodeError):
        stored_tags = []
    known_tags = [str(item.get("name") or "").strip() for item in stored_tags if isinstance(item, dict) and item.get("name")]
    preferences = load_tts_settings(current_user)
    normalized_query = re.sub(r"\s+", " ", payload.query).strip()
    text_model = route_ai_model(preferences, "text", len(normalized_query))
    tag_fingerprint = hashlib.sha256("\0".join(known_tags).encode("utf-8")).hexdigest()[:12]
    cache_key = (current_user.id, text_model, normalized_query.casefold(), tag_fingerprint)
    cached = _smart_search_cache.get(cache_key)
    if cached and cached[0] > datetime.utcnow():
        return cached[1]
    provider = GeminiSTTProvider(keys, text_model=text_model)
    try:
        raw = await provider.refine_text(normalized_query, build_search_expansion_instruction(known_tags))
        result = parse_search_expansion(raw, normalized_query)
        if len(_smart_search_cache) >= 500:
            now = datetime.utcnow()
            for key, (expires_at, _) in list(_smart_search_cache.items()):
                if expires_at <= now:
                    _smart_search_cache.pop(key, None)
            if len(_smart_search_cache) >= 500:
                _smart_search_cache.pop(next(iter(_smart_search_cache)))
        _smart_search_cache[cache_key] = (datetime.utcnow() + timedelta(minutes=20), result)
        return result
    except (RuntimeError, ValueError) as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@router.post("/{file_id}/ai-metadata")
async def suggest_file_metadata(
    file_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    file = (await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if file is None:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد.")
    if file.is_hidden and not has_vault_access(request, current_user):
        require_vault_access(request, current_user)
    personal_keys = decrypt_user_keys(current_user.gemini_api_keys_encrypted)
    keys = list(dict.fromkeys(personal_keys + stt_queue.provider.api_keys))
    if not keys:
        raise HTTPException(status_code=503, detail="برای پیشنهاد هوشمند، کلید Gemini تنظیم نشده است.")
    try:
        stored_tags = json.loads(current_user.tag_settings_json or "[]")
    except (TypeError, ValueError, json.JSONDecodeError):
        stored_tags = []
    known_tags = [str(item.get("name") or "").strip() for item in stored_tags if isinstance(item, dict) and item.get("name")]
    try:
        excluded_tags = [str(item) for item in json.loads(current_user.tag_exclusions_json or "[]")]
    except (TypeError, ValueError, json.JSONDecodeError):
        excluded_tags = []
    preferences = load_tts_settings(current_user)
    metadata_source = build_metadata_source(file)
    provider = GeminiSTTProvider(keys, text_model=route_ai_model(preferences, "text", len(metadata_source)))
    try:
        raw = await provider.refine_text(metadata_source, metadata_instruction(known_tags, excluded_tags))
        return parse_metadata_suggestion(raw, file.file_name, excluded_tags)
    except (RuntimeError, ValueError) as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@router.post("/{file_id}/related")
@limiter.limit("8/minute")
async def find_related_files(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    source = (await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if source is None:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد.")
    if source.is_hidden and not has_vault_access(request, current_user):
        require_vault_access(request, current_user)
    personal_keys = decrypt_user_keys(current_user.gemini_api_keys_encrypted)
    keys = list(dict.fromkeys(personal_keys + stt_queue.provider.api_keys))
    if not keys:
        raise HTTPException(status_code=503, detail="برای پیدا کردن فایل‌های مرتبط، کلید Gemini تنظیم نشده است.")
    try:
        stored_tags = json.loads(current_user.tag_settings_json or "[]")
    except (TypeError, ValueError, json.JSONDecodeError):
        stored_tags = []
    known_tags = [str(item.get("name") or "").strip() for item in stored_tags if isinstance(item, dict) and item.get("name")]
    source_text = build_metadata_source(source)
    # A short sample is enough for topic extraction and keeps token usage low.
    source_text = source_text[:3500]
    preferences = load_tts_settings(current_user)
    text_model = route_ai_model(preferences, "text", len(source_text))
    tag_fingerprint = hashlib.sha256("\0".join(known_tags).encode("utf-8")).hexdigest()[:12]
    source_version = (source.updated_at or source.created_at).isoformat()
    cache_key = (current_user.id, source.id, source_version, text_model, tag_fingerprint)
    cached = _related_terms_cache.get(cache_key)
    if cached and cached[0] > datetime.utcnow():
        terms = cached[1]
    else:
        provider = GeminiSTTProvider(keys, text_model=text_model)
        try:
            raw = await provider.refine_text(source_text, build_related_file_instruction(known_tags))
            terms = parse_search_terms(raw)
        except (RuntimeError, ValueError) as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        _related_terms_cache[cache_key] = (datetime.utcnow() + timedelta(hours=1), terms)
    if not terms:
        return {"files": [], "terms": []}

    await index_missing_text_notes(db, current_user.id)
    term_clauses = []
    for term in terms:
        escaped = f"%{escape_like(term)}%"
        term_clauses.append(or_(
            File.file_name.ilike(escaped, escape="\\"),
            File.description.ilike(escaped, escape="\\"),
            File.tags_json.ilike(escaped, escape="\\"),
            File.search_text.ilike(escaped, escape="\\"),
        ))
    candidate_query = select(File).where(
        File.user_id == current_user.id,
        File.id != source.id,
        or_(*term_clauses),
        ~exists().where(
            PackItem.file_id == File.id,
            PackItem.pack_id == Pack.id,
            Pack.user_id == current_user.id,
            Pack.hide_member_files.is_(True),
        ),
    )
    if not has_vault_access(request, current_user):
        candidate_query = candidate_query.where(File.is_hidden.is_(False))
    candidates = (await db.execute(candidate_query.limit(250))).scalars().all()

    def relevance(candidate: File) -> tuple[int, datetime, int]:
        try:
            candidate_tags = " ".join(str(tag) for tag in json.loads(candidate.tags_json or "[]"))
        except (TypeError, ValueError, json.JSONDecodeError):
            candidate_tags = ""
        name = (candidate.file_name or "").casefold()
        description = (candidate.description or "").casefold()
        tags = candidate_tags.casefold()
        content = (candidate.search_text or "").casefold()
        score = sum(
            (4 if term.casefold() in tags else 0)
            + (3 if term.casefold() in name else 0)
            + (2 if term.casefold() in description else 0)
            + (1 if term.casefold() in content else 0)
            for term in terms
        )
        return score, candidate.updated_at or candidate.created_at, candidate.id

    ranked = sorted(candidates, key=relevance, reverse=True)[:8]
    return {"files": [add_urls_to_file(item) for item in ranked], "terms": terms}


@router.post("/{file_id}/ai-insights")
@limiter.limit("8/minute")
async def create_file_insights(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    source = (await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if source is None:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد.")
    if source.is_hidden and not has_vault_access(request, current_user):
        require_vault_access(request, current_user)
    if source.file_type == "text" and source.search_text is None:
        await index_missing_text_notes(db, current_user.id)
        await db.refresh(source)
    if not (source.search_text or "").strip() and len((source.description or "").strip()) < 40:
        raise HTTPException(status_code=400, detail="برای خلاصه‌سازی این فایل هنوز متن یا توضیحات کافی وجود ندارد.")

    personal_keys = decrypt_user_keys(current_user.gemini_api_keys_encrypted)
    keys = list(dict.fromkeys(personal_keys + stt_queue.provider.api_keys))
    if not keys:
        raise HTTPException(status_code=503, detail="برای خلاصه هوشمند، کلید Gemini تنظیم نشده است.")
    preferences = load_tts_settings(current_user)
    source_text = build_metadata_source(source)[:16_000]
    text_model = route_ai_model(preferences, "text", len(source_text), True)
    source_version = (source.updated_at or source.created_at).isoformat()
    cache_key = (current_user.id, source.id, source_version, text_model)
    cached = _ai_insights_cache.get(cache_key)
    if cached and cached[0] > datetime.utcnow():
        return cached[1]

    provider = GeminiSTTProvider(keys, text_model=text_model)
    try:
        raw = await provider.refine_text(source_text, insights_instruction())
        result = parse_file_insights(raw)
    except (RuntimeError, ValueError) as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    _ai_insights_cache[cache_key] = (datetime.utcnow() + timedelta(hours=1), result)
    return result


@router.post("/{file_id}/ai-folder-suggestions")
@limiter.limit("8/minute")
async def suggest_file_folders(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    source = (await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if source is None:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد.")
    vault_open = has_vault_access(request, current_user)
    if source.is_hidden and not vault_open:
        require_vault_access(request, current_user)
    if source.file_type == "text" and source.search_text is None:
        await index_missing_text_notes(db, current_user.id)
        await db.refresh(source)
    folders = (await db.execute(select(Folder).where(Folder.user_id == current_user.id).order_by(Folder.id))).scalars().all()
    by_id = {folder.id: folder for folder in folders}

    def folder_path(folder: Folder) -> tuple[str, bool]:
        names: list[str] = []
        hidden = False
        seen: set[int] = set()
        current: Folder | None = folder
        while current is not None and current.id not in seen:
            seen.add(current.id)
            names.append(current.name)
            hidden = hidden or bool(current.is_hidden)
            current = by_id.get(current.parent_id) if current.parent_id is not None else None
        return " / ".join(reversed(names)), hidden

    allowed: dict[int, dict[str, str]] = {}
    for folder in folders:
        path, hidden = folder_path(folder)
        if folder.id == source.folder_id or (hidden and not vault_open):
            continue
        allowed[folder.id] = {"name": folder.name, "path": path}
    if not allowed:
        return {"suggestions": []}

    personal_keys = decrypt_user_keys(current_user.gemini_api_keys_encrypted)
    keys = list(dict.fromkeys(personal_keys + stt_queue.provider.api_keys))
    if not keys:
        raise HTTPException(status_code=503, detail="برای پیشنهاد کشو، کلید Gemini تنظیم نشده است.")
    preferences = load_tts_settings(current_user)
    folder_source = build_metadata_source(source)[:5000]
    text_model = route_ai_model(preferences, "text", len(folder_source))
    folder_fingerprint = hashlib.sha256("\0".join(f"{key}:{value['path']}" for key, value in allowed.items()).encode("utf-8")).hexdigest()[:16]
    source_version = (source.updated_at or source.created_at).isoformat()
    cache_key = (current_user.id, source.id, source_version, text_model, folder_fingerprint)
    cached = _folder_suggestion_cache.get(cache_key)
    if cached and cached[0] > datetime.utcnow():
        return {"suggestions": cached[1]}

    folder_lines = [f"{folder_id}: {value['path']}" for folder_id, value in list(allowed.items())[:250]]
    listed_ids = {int(line.split(":", 1)[0]) for line in folder_lines}
    listed = {folder_id: value for folder_id, value in allowed.items() if folder_id in listed_ids}
    provider = GeminiSTTProvider(keys, text_model=text_model)
    try:
        raw = await provider.refine_text(folder_source, folder_suggestion_instruction(folder_lines))
        suggestions = parse_folder_suggestions(raw, listed)
    except (RuntimeError, ValueError) as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    _folder_suggestion_cache[cache_key] = (datetime.utcnow() + timedelta(hours=1), suggestions)
    return {"suggestions": suggestions}


@router.post("/{file_id}/ask")
@limiter.limit("15/minute")
async def ask_file_question(
    file_id: int,
    payload: FileQuestionRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    source = (await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if source is None:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد.")
    if source.is_hidden and not has_vault_access(request, current_user):
        require_vault_access(request, current_user)
    if source.file_type == "text" and source.search_text is None:
        await index_missing_text_notes(db, current_user.id)
        await db.refresh(source)
    content = (source.search_text or "").strip()
    if not content and len((source.description or "").strip()) < 40:
        raise HTTPException(status_code=400, detail="برای پرسش از این فایل هنوز متن یا توضیحات کافی وجود ندارد.")

    personal_keys = decrypt_user_keys(current_user.gemini_api_keys_encrypted)
    keys = list(dict.fromkeys(personal_keys + stt_queue.provider.api_keys))
    if not keys:
        raise HTTPException(status_code=503, detail="برای پرسش از فایل، کلید Gemini تنظیم نشده است.")
    try:
        tags = [str(item) for item in json.loads(source.tags_json or "[]") if str(item).strip()]
    except (TypeError, ValueError, json.JSONDecodeError):
        tags = []
    history = [turn.model_dump() for turn in payload.history]
    preferences = load_tts_settings(current_user)
    text_model = route_ai_model(preferences, "text", len(content) + len(payload.question), True)
    source_version = (source.updated_at or source.created_at).isoformat()
    conversation_fingerprint = hashlib.sha256(json.dumps({"q": payload.question, "h": history}, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()[:20]
    cache_key = (current_user.id, source.id, source_version, text_model, conversation_fingerprint)
    cached = _file_question_cache.get(cache_key)
    if cached and cached[0] > datetime.utcnow():
        return {"answer": cached[1]}

    context = build_question_context(
        file_name=source.file_name,
        description=source.description or "",
        tags=tags,
        content=content or source.description or "",
        question=payload.question,
    )
    provider = GeminiSTTProvider(keys, text_model=text_model)
    instruction = question_instruction(payload.question, history)
    # Release the DB connection before waiting on an external model.
    await db.commit()

    def complete(raw: str) -> dict:
        answer = clean_grounded_answer(raw)
        if len(_file_question_cache) >= 256:
            _file_question_cache.pop(next(iter(_file_question_cache)))
        _file_question_cache[cache_key] = (datetime.utcnow() + timedelta(minutes=20), answer)
        return {"answer": answer}

    if request.query_params.get("stream") == "1":
        async def frames():
            result = ""
            try:
                async with asyncio.timeout(110):
                    async for chunk in provider.stream_answer(context, instruction):
                        if len(result) < 6000:
                            delta = chunk[:6000 - len(result)]
                            result += delta
                            yield json.dumps({"delta": delta}, ensure_ascii=False) + "\n"
                final = complete(result)
            except Exception:
                # Never send credentials, provider details or a partial success.
                final = {"error": "پاسخ کامل دریافت نشد. دوباره تلاش کنید."}
            yield json.dumps(final, ensure_ascii=False) + "\n"

        return StreamingResponse(frames(), media_type="application/x-ndjson",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
    try:
        return complete(await provider.refine_text(context, instruction))
    except (RuntimeError, ValueError) as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


class LinkImportRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    folder_id: Optional[int] = None
    new_folder_name: Optional[str] = Field(default=None, max_length=255)
    quality: Optional[str] = Field(default="480", pattern="^(auto|audio|480|720|1080)$")
    save_to_library: bool = True
    send_to_telegram: bool = False
    destination_ids: list[int] = Field(default_factory=list, max_length=20)
    title: Optional[str] = Field(default=None, max_length=300)
    author: Optional[str] = Field(default=None, max_length=180)
    batch_id: Optional[str] = Field(default=None, pattern="^[a-f0-9]{32}$")


class LinkBatchRejected(BaseModel):
    url: str = Field(max_length=2048)
    title: str = Field(max_length=300)
    message: str = Field(max_length=300)


class LinkBatchFinalize(BaseModel):
    batch_id: str = Field(pattern="^[a-f0-9]{32}$")
    job_ids: list[str] = Field(default_factory=list, max_length=100)
    rejected: list[LinkBatchRejected] = Field(default_factory=list, max_length=100)


class LinkMetadataRequest(BaseModel):
    urls: list[str] = Field(min_length=1, max_length=20)


class DriveImportRequest(BaseModel):
    url: str = Field(min_length=20, max_length=2048)
    folder_id: Optional[int] = None
    send_to_telegram: bool = False
    destination_ids: list[int] = Field(default_factory=list, max_length=20)

class DriveSelectionImportRequest(BaseModel):
    file_ids: list[str] = Field(min_length=1,max_length=50)
    file_names: dict[str,str] = Field(default_factory=dict)
    mime_types: dict[str,str] = Field(default_factory=dict)
    folder_id: Optional[int] = None
    send_to_telegram: bool = False
    destination_ids: list[int] = Field(default_factory=list, max_length=20)

class DriveUploadRequest(BaseModel):
    file_ids: list[int] = Field(min_length=1,max_length=50)
    folder_id: str = Field(default="root",min_length=1,max_length=200,pattern=r"^(root|[A-Za-z0-9_-]+)$")

class DriveAccountRequest(BaseModel):
    email: str = Field(min_length=3,max_length=255)
    mode: Optional[str] = None


class SendToTelegramRequest(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=50)
    destination_ids: list[int] = Field(default_factory=list, max_length=20)


class OfflineManifestUpdate(BaseModel):
    file_ids: list[int] = Field(default_factory=list, max_length=1000)


class OfflineManifestResponse(BaseModel):
    file_ids: list[int] = Field(default_factory=list)
    files: list[FileResponse] = Field(default_factory=list)
    updated_at: Optional[datetime] = None


FILE_SORT_FIELDS = {
    "name": func.lower(File.file_name),
    "type": File.file_type,
    "size": File.file_size,
    "duration": File.duration,
    "created": File.created_at,
    "updated": File.updated_at,
}


def detect_upload_type(filename: str, mime_type: str | None) -> str:
    mime = (mime_type or "").lower()
    extension = Path(filename).suffix.lower()
    if mime.startswith("text/") or extension in {".txt", ".md", ".log", ".csv", ".json", ".xml", ".yaml", ".yml"}:
        return "text"
    if mime.startswith("audio/"):
        return "audio"
    if mime.startswith("video/") or extension in {".mp4", ".mkv", ".mov", ".webm", ".avi"}:
        return "video"
    if extension in {".mp3", ".m4a", ".aac", ".wav", ".ogg", ".flac", ".opus"}:
        return "audio"
    if mime.startswith("image/") or extension in {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"}:
        return "image"
    return "document"


def decode_searchable_text(raw: bytes) -> str | None:
    """Decode supported small text files for private full-content search."""
    if not raw or len(raw) > 1024 * 1024:
        return None

    encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    try:
        return raw.decode(encoding)[:1_000_000]
    except UnicodeDecodeError:
        return None


def normalize_fuzzy_text(value: str) -> str:
    """Normalize common Persian/Arabic variants before typo comparison."""
    value = (value or "").casefold().replace("ي", "ی").replace("ك", "ک")
    value = value.replace("ة", "ه").replace("ۀ", "ه").replace("ؤ", "و")
    value = re.sub(r"[\u064b-\u065f\u0670\u200c\u200d]", "", value)
    value = re.sub(r"[^0-9a-zآ-ی]+", " ", value)
    return " ".join(value.split())


def fuzzy_text_score(needle: str, value: str, ratio=None) -> float:
    """Return the best bounded similarity against words and short phrases."""
    if ratio is None:
        ratio = lambda text: SequenceMatcher(None, needle, text).ratio()
    sampled = value if len(value) <= 20_000 else f"{value[:10_000]} {value[-10_000:]}"
    normalized = normalize_fuzzy_text(sampled)
    if not needle or not normalized:
        return 0.0
    if needle in normalized:
        return 1.0
    needle_words = needle.split()
    words = normalized.split()[:600]
    if not words:
        return 0.0
    if len(needle_words) == 1:
        target = needle_words[0]
        target_chars = set(target)
        compatible = [word for word in words if abs(len(word) - len(target)) <= max(2, len(target) // 3)]
        likely = sorted(
            compatible,
            key=lambda word: len(target_chars & set(word)) / max(1, len(target_chars | set(word))),
            reverse=True,
        )[:24]
        return max((ratio(word) for word in likely), default=0.0)
    best = 0.0
    width = len(needle_words)
    needle_chars = set(needle)
    for size in {max(1, width - 1), width, width + 1}:
        phrases = (" ".join(words[index:index + size]) for index in range(0, max(0, len(words) - size + 1)))
        likely = sorted(
            phrases,
            key=lambda phrase: len(needle_chars & set(phrase)) / max(1, len(needle_chars | set(phrase))),
            reverse=True,
        )[:24]
        for phrase in likely:
            best = max(best, ratio(phrase))
            if best >= 0.94:
                return best
    return best


def rank_candidates(candidates, needle, threshold):
    """Keep similarity caches local to this search, including private note text."""
    @lru_cache(maxsize=8192)
    def ratio(value):
        matcher = SequenceMatcher(None, needle, value)
        # Neither bound can reject a match above the original threshold.
        if matcher.real_quick_ratio() < threshold or matcher.quick_ratio() < threshold:
            return 0.0
        return matcher.ratio()

    @lru_cache(maxsize=256)
    def score(value):
        return fuzzy_text_score(needle, value, ratio)

    ranked = []
    for file in candidates:
        try:
            tags = " ".join(map(str, json.loads(file.tags_json or "[]")))
        except (TypeError, ValueError):
            tags = ""
        title = Path(file.file_name).stem
        best = max(score(title), score(tags), score(file.description or ""), score(file.search_text or ""))
        if best >= threshold:
            ranked.append((-best, file.file_name.casefold(), file.id, title.strip()))
    ranked.sort()
    return ranked


async def index_missing_text_notes(db: AsyncSession, user_id: int) -> int:
    """Backfill in bounded batches. Keep first-search results complete."""
    lock = _text_index_locks.setdefault(user_id, asyncio.Lock())
    indexed = 0
    async with lock:
        cursor = 0
        while True:
            rows = (await db.execute(select(
                File.id, File.channel_message_id, File.storage_channel_id, File.file_size, File.description,
            ).where(File.user_id == user_id, File.file_type == "text",
                    File.search_text.is_(None), File.id > cursor).order_by(File.id).limit(32))).all()
            if not rows:
                break
            cursor = rows[-1].id
            await db.commit()

            async def fetch(note):
                key = (user_id, note.id, note.channel_message_id)
                if _index_retry.get(key, 0) > monotonic():
                    return None
                try:
                    message = await get_message_from_channel(note.channel_message_id, note.storage_channel_id)
                    if message is not None:
                        if getattr(message, "document", None) is None:
                            return getattr(message, "text", None) or note.description or ""
                        if (note.file_size or 0) > 1024 * 1024:
                            return ""
                        data = await telegram.tg_client.download_media(message, in_memory=True)
                        if data is not None:
                            content = decode_searchable_text(data.getvalue())
                            if content is not None:
                                return content
                except Exception:
                    logger.warning("Could not index text note %s", note.id, exc_info=True)
                _index_retry[key] = monotonic() + 60
                if len(_index_retry) > 2048:
                    _index_retry.popitem(last=False)
                return None

            for i in range(0, len(rows), 4):
                group = rows[i:i + 4]
                results = await asyncio.gather(*(fetch(note) for note in group))
                for note, content in zip(group, results):
                    if content is not None:
                        result = await db.execute(update(File).where(
                            File.id == note.id, File.user_id == user_id,
                            File.channel_message_id == note.channel_message_id,
                            File.search_text.is_(None),
                        ).values(search_text=content))
                        indexed += result.rowcount
                await db.commit()
            if len(rows) < 32:
                break
    return indexed


@router.post("/import-link/metadata")
async def import_link_metadata(payload: LinkMetadataRequest, _: User = Depends(get_current_user)):
    semaphore = asyncio.Semaphore(4)

    async def resolve(raw_url: str) -> dict[str, str | None]:
        url = raw_url.strip()
        if classify_import_url(url) not in {"youtube", "castbox"}:
            return {"url": url, "title": None, "author": None}
        try:
            async with semaphore:
                title, author = await asyncio.to_thread(resolve_link_metadata, url)
        except Exception:
            if classify_import_url(url) == "castbox":
                from ..castbox import title_from_url
                return {"url": url, "title": title_from_url(url), "author": None}
            return {"url": url, "title": None, "author": None}
        clean_title = re.sub(r"\s+", " ", title).strip()
        return {
            "url": url,
            "title": clean_title[:300] if clean_title and clean_title.casefold() not in {"youtube", "castbox"} else None,
            "author": author[:180] if author else None,
        }
    return {"items": await asyncio.gather(*(resolve(url) for url in dict.fromkeys(payload.urls)))}


@router.post("/import-link", status_code=202)
async def import_link(
    payload: LinkImportRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    source_url = payload.url.strip()
    host = (urlparse(source_url).hostname or "").lower()
    platform = classify_import_url(source_url)
    if platform is None:
        raise HTTPException(status_code=400, detail="فعلاً لینک یوتیوب، اینستاگرام، پینترست و Castbox پشتیبانی می‌شود.")
    if platform == "pinterest" and host != "pin.it" and not re.search(r"/pin/[^/?#]+", urlparse(source_url).path, re.IGNORECASE):
        raise HTTPException(status_code=400, detail="فعلاً فقط لینک یک پین پشتیبانی می‌شود؛ لینک برد یا مجموعه را نمی‌توان افزود.")
    if not link_importer.available:
        raise HTTPException(status_code=503, detail="دانلود از لینک هنوز روی سرور تنظیم نشده است.")
    folder_id = payload.folder_id
    scoped_new_folder = bool(payload.new_folder_name and payload.new_folder_name.strip())
    if folder_id is not None:
        folder = (await db.execute(select(Folder).where(Folder.id == folder_id, Folder.user_id == current_user.id))).scalar_one_or_none()
        if folder is None:
            # A destination stored by the PWA can outlive a deleted folder. Falling
            # back here keeps link imports usable on a new or recently cleaned account.
            folder_id = (await ensure_default_folder(db, current_user.id)).id
            await db.commit()
    if scoped_new_folder:
        require_scoped_folder(request, folder_id)
    if payload.new_folder_name and payload.new_folder_name.strip():
        name = payload.new_folder_name.strip()
        folder = Folder(user_id=current_user.id, parent_id=folder_id, name=name)
        db.add(folder)
        await db.commit()
        await db.refresh(folder)
        folder_id = folder.id
    elif folder_id is None:
        folder_id = (await ensure_default_folder(db, current_user.id)).id
        await db.commit()
    if not scoped_new_folder:
        require_scoped_folder(request, folder_id)
    quality = "auto" if platform in {"instagram", "pinterest", "castbox"} else (payload.quality or "480")
    title = (payload.title or "").strip() or None
    author = (payload.author or "").strip() or None
    if platform == "castbox" and not title:
        try:
            title, author = await asyncio.wait_for(asyncio.to_thread(resolve_link_metadata, source_url), timeout=12)
        except Exception:
            logger.debug("Castbox title lookup failed for %s", source_url, exc_info=True)
            from ..castbox import title_from_url
            title = title_from_url(source_url)
    job = ImportJob(
        url=source_url, user_id=current_user.id, telegram_id=current_user.telegram_id,
        folder_id=folder_id, quality=quality, notify=not bool(payload.batch_id), batch_id=payload.batch_id,
        save_to_library=payload.save_to_library, send_to_telegram=payload.send_to_telegram,
        destination_ids=payload.destination_ids,
        title=title, author=author,
    )
    position = await link_importer.enqueue(job)
    return {"message": "لینک رفت توی صف؛ وضعیتش همین‌جا هم به‌روز می‌شه.", "queue_position": position, "job_id": job.id, "title": job.title}


@router.post("/import-link/batch/finalize", status_code=202)
async def finalize_link_batch(payload: LinkBatchFinalize, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    rows = (await db.execute(select(ProcessingJob).where(ProcessingJob.id.in_(payload.job_ids), ProcessingJob.user_id == current_user.id, ProcessingJob.kind == "link"))).scalars().all() if payload.job_ids else []
    if len(rows) != len(payload.job_ids) or any(load_json_object(row.result_json).get("batch_id") != payload.batch_id for row in rows):
        raise HTTPException(status_code=400, detail="فهرست لینک‌های این گزارش معتبر نیست.")
    if await db.get(ProcessingJob, payload.batch_id):
        raise HTTPException(status_code=409, detail="این گزارش قبلاً ثبت شده است.")
    user_id, telegram_id = current_user.id, current_user.telegram_id
    await db.rollback()
    from ..link_batch_reports import create_batch_report
    await create_batch_report(payload.batch_id, user_id, telegram_id, payload.job_ids, [item.model_dump() for item in payload.rejected])
    return {"message": "گزارش ثبت شد و پس از پایان دریافت‌ها در ربات فرستاده می‌شود."}


@router.get("/import-link/batch/reports")
async def link_batch_reports(current_user: User = Depends(get_current_user)):
    from ..link_batch_reports import list_batch_reports
    return await list_batch_reports(current_user.id)


@router.get("/import-link/status/{job_id}")
async def import_link_status(job_id: str, current_user: User = Depends(get_current_user)):
    status = link_importer.status(job_id, current_user.id)
    if status is None:
        raise HTTPException(status_code=404, detail="وضعیت این لینک پیدا نشد.")
    return status


@router.get("/import-link/status")
async def import_link_queue(current_user: User = Depends(get_current_user)):
    return link_importer.list_statuses(current_user.id)


@router.post("/import-link/status/{job_id}/pause")
async def toggle_import_link_pause(job_id: str, current_user: User = Depends(get_current_user)):
    status = link_importer.toggle_pause(job_id, current_user.id)
    if status is None:
        raise HTTPException(status_code=404, detail="وضعیت این لینک پیدا نشد.")
    return status


@router.post("/import-link/status/{job_id}/cancel")
async def cancel_import_link(job_id: str, current_user: User = Depends(get_current_user)):
    status = link_importer.cancel(job_id, current_user.id)
    if status is None:
        raise HTTPException(status_code=404, detail="وضعیت این لینک پیدا نشد.")
    return status


@router.post("/import-link/cancel-all")
async def cancel_all_import_links(current_user: User = Depends(get_current_user)):
    return {"cancelled": link_importer.cancel_all(current_user.id)}


@router.post("/import-link/status/{job_id}/retry", status_code=202)
async def retry_import_link(job_id: str, current_user: User = Depends(get_current_user)):
    previous = link_importer.status(job_id, current_user.id)
    if previous is None:
        raise HTTPException(status_code=404, detail="وضعیت این لینک پیدا نشد.")
    if previous.get("state") not in {"error", "cancelled"}:
        raise HTTPException(status_code=409, detail="این مورد هنوز در حال پردازش است.")
    job = ImportJob(
        url=str(previous.get("url") or ""), user_id=current_user.id,
        telegram_id=current_user.telegram_id, folder_id=previous.get("folder_id"),
        quality=str(previous.get("quality") or "480"), notify=True,
        retry_count=int(previous.get("retry_count") or 0) + 1,
        title=str(previous.get("title") or "").strip() or None,
        author=str(previous.get("author") or "").strip() or None,
    )
    position = await link_importer.enqueue(job)
    return {"message": "دوباره به صف اضافه شد.", "queue_position": position, "job_id": job.id, "status": link_importer.status(job.id, current_user.id)}


@router.delete("/import-link/status")
async def clear_finished_import_links(current_user: User = Depends(get_current_user)):
    removed = link_importer.clear_finished(current_user.id)
    return {"removed": removed}


@router.post("/import-drive", status_code=202)
async def import_from_google_drive(
    payload: DriveImportRequest, request: Request, db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    drive_file_id=extract_google_drive_file_id(payload.url)
    if not drive_file_id:
        raise HTTPException(status_code=400,detail="لینک فایل گوگل درایو معتبر نیست.")
    folder_id=payload.folder_id
    if folder_id is None:
        folder_id=(await ensure_default_folder(db,current_user.id)).id
        await db.commit()
    else:
        folder=(await db.execute(select(Folder).where(Folder.id==folder_id,Folder.user_id==current_user.id))).scalar_one_or_none()
        if folder is None:
            folder_id=(await ensure_default_folder(db,current_user.id)).id
            await db.commit()
    require_scoped_folder(request,folder_id)
    workspace_mime=infer_google_workspace_mime(payload.url)
    # Native Docs/Sheets/Slides must be exported through an authenticated Drive
    # request. Ordinary public Drive files keep working without an account.
    authenticated=bool(workspace_mime and current_user.google_drive_credentials_encrypted)
    if workspace_mime and not authenticated:
        raise HTTPException(status_code=401,detail="برای افزودن Google Docs، Sheets یا Slides ابتدا حساب گوگل را متصل کن.")
    job_id=await drive_importer.enqueue(url=payload.url.strip(),file_id=drive_file_id,user_id=current_user.id,folder_id=folder_id,authenticated=authenticated,mime_type=workspace_mime,send_to_telegram=payload.send_to_telegram,destination_ids=payload.destination_ids)
    return {"job_id":job_id,"message":"انتقال از گوگل درایو شروع شد."}

@router.get("/drive/status")
async def google_drive_status(current_user:User=Depends(get_current_user)):
    accounts,active=credential_accounts(current_user.google_drive_credentials_encrypted,current_user.google_drive_email)
    active_account=next((item for item in accounts if account_key(item)==active),None)
    scope=str((active_account or {}).get("scope") or "")
    can_upload="https://www.googleapis.com/auth/drive.file" in scope or "https://www.googleapis.com/auth/drive " in f"{scope} "
    return {"configured":google_drive_configured(),"full_configured":google_drive_full_configured(),"picker_configured":google_picker_configured(),"connected":bool(accounts),"can_upload":can_upload,"email":(active_account or {}).get("email"),"mode":(active_account or {}).get("mode") if active_account else None,"accounts":[{"email":item.get("email"),"mode":item.get("mode","full")} for item in accounts],"redirect_uri":google_redirect_uri((active_account or {}).get("mode","picker"))}

@router.get("/drive/connect")
async def connect_google_drive(mode:str="picker",current_user:User=Depends(get_current_user)):
    if mode not in {"full","picker"}: raise HTTPException(status_code=400,detail="نوع اتصال گوگل معتبر نیست.")
    try: return {"url":authorization_url(current_user.id,mode)}
    except ValueError as error: raise HTTPException(status_code=503,detail=str(error))

@router.get("/drive/oauth/callback")
async def google_drive_callback(code:str,state:str,db:AsyncSession=Depends(get_db)):
    try:
        (user_id,mode)=decode_state(state); token=await exchange_code(code,mode)
        user=await db.get(User,user_id)
        if user is None: raise ValueError("user")
        email=await account_email(token["access_token"])
        if not email: raise ValueError("email")
        accounts,_=credential_accounts(user.google_drive_credentials_encrypted,user.google_drive_email)
        previous=next((item for item in accounts if item.get("email")==email and item.get("mode","full")==mode),{})
        if previous.get("mode","full")==mode and previous.get("refresh_token") and not token.get("refresh_token"): token["refresh_token"]=previous["refresh_token"]
        import time
        token["expires_at"]=time.time()+int(token.get("expires_in",3600))
        token["email"]=email
        token["mode"]=mode
        accounts=[item for item in accounts if not (item.get("email")==email and item.get("mode","full")==mode)]+[token]
        user.google_drive_credentials_encrypted=encrypt_account_store(accounts,account_key(token))
        user.google_drive_email=email
        await db.commit()
        return RedirectResponse(f"{google_web_base_url()}?drive=connected")
    except Exception:
        logger.exception("Google Drive OAuth callback failed")
        return RedirectResponse(f"{google_web_base_url()}?drive=error")

@router.post("/drive/switch")
async def switch_google_drive(payload:DriveAccountRequest,current_user:User=Depends(get_current_user),db:AsyncSession=Depends(get_db)):
    accounts,_=credential_accounts(current_user.google_drive_credentials_encrypted,current_user.google_drive_email)
    target=next((item for item in accounts if item.get("email")==payload.email and (not payload.mode or item.get("mode","full")==payload.mode)),None)
    if not target: raise HTTPException(status_code=404,detail="این اتصال گوگل پیدا نشد.")
    current_user.google_drive_credentials_encrypted=encrypt_account_store(accounts,account_key(target));current_user.google_drive_email=target.get("email");await db.commit()
    return {"ok":True,"email":target.get("email"),"mode":target.get("mode","full")}

@router.delete("/drive/disconnect")
async def disconnect_google_drive(email:Optional[str]=None,mode:Optional[str]=None,current_user:User=Depends(get_current_user),db:AsyncSession=Depends(get_db)):
    accounts,active=credential_accounts(current_user.google_drive_credentials_encrypted,current_user.google_drive_email)
    target=next((item for item in accounts if account_key(item)==active),None) if not email else next((item for item in accounts if item.get("email")==email and (not mode or item.get("mode","full")==mode)),None)
    if target: accounts=[item for item in accounts if account_key(item)!=account_key(target)]
    next_key=active if any(account_key(item)==active for item in accounts) else (account_key(accounts[0]) if accounts else None)
    next_account=next((item for item in accounts if account_key(item)==next_key),None)
    current_user.google_drive_credentials_encrypted=encrypt_account_store(accounts,next_key);current_user.google_drive_email=(next_account or {}).get("email");await db.commit()
    return {"ok":True,"email":(next_account or {}).get("email"),"mode":(next_account or {}).get("mode")}

@router.get("/drive/browse")
async def browse_google_drive(folder_id:str="root",q:str="",current_user:User=Depends(get_current_user),db:AsyncSession=Depends(get_db)):
    try:
        _,credentials=active_credentials(current_user)
        if credentials and credentials.get("mode","full")!="full": raise ValueError("برای مرور همه پوشه‌ها، اتصال کامل آزمایشی را انتخاب کن.")
        token=await google_access_token(current_user,db); return await google_list_files(token,folder_id,q)
    except ValueError as error: raise HTTPException(status_code=401,detail=str(error))

@router.get("/drive/picker-config")
async def google_drive_picker_config(current_user:User=Depends(get_current_user),db:AsyncSession=Depends(get_db)):
    if not google_picker_configured(): raise HTTPException(status_code=503,detail="انتخاب‌گر عمومی گوگل هنوز روی سرور تنظیم نشده است.")
    try: return await picker_bootstrap(current_user,db)
    except ValueError as error: raise HTTPException(status_code=401,detail=str(error))

@router.post("/drive/import-selected",status_code=202)
async def import_selected_google_drive(payload:DriveSelectionImportRequest,request:Request,current_user:User=Depends(get_current_user),db:AsyncSession=Depends(get_db)):
    folder_id=payload.folder_id
    if folder_id is None: folder_id=(await ensure_default_folder(db,current_user.id)).id; await db.commit()
    else:
        folder=(await db.execute(select(Folder).where(Folder.id==folder_id,Folder.user_id==current_user.id))).scalar_one_or_none()
        if folder is None:
            folder_id=(await ensure_default_folder(db,current_user.id)).id
            await db.commit()
    require_scoped_folder(request,folder_id)
    if not current_user.google_drive_credentials_encrypted: raise HTTPException(status_code=401,detail="اول حساب گوگل را متصل کن.")
    jobs=[]
    for file_id in payload.file_ids:
        if not re.fullmatch(r"[A-Za-z0-9_-]{10,}",file_id): continue
        jobs.append(await drive_importer.enqueue(url=f"drive://{file_id}",file_id=file_id,user_id=current_user.id,folder_id=folder_id,authenticated=True,file_name=payload.file_names.get(file_id),mime_type=payload.mime_types.get(file_id),send_to_telegram=payload.send_to_telegram,destination_ids=payload.destination_ids))
    if not jobs: raise HTTPException(status_code=400,detail="فایل معتبری انتخاب نشده است.")
    return {"job_ids":jobs,"message":f"{len(jobs)} فایل به صف انتقال اضافه شد."}


@router.post("/drive/upload",status_code=202)
async def upload_cabinet_files_to_google_drive(payload:DriveUploadRequest,current_user:User=Depends(get_current_user),db:AsyncSession=Depends(get_db)):
    if not current_user.google_drive_credentials_encrypted:
        raise HTTPException(status_code=401,detail="اول حساب گوگل را متصل کن.")
    _,credentials=active_credentials(current_user)
    scope=str((credentials or {}).get("scope") or "")
    if "https://www.googleapis.com/auth/drive.file" not in scope and "https://www.googleapis.com/auth/drive " not in f"{scope} ":
        raise HTTPException(status_code=403,detail="اتصال فعلی فقط خواندنی است؛ حساب گوگل را دوباره متصل کن تا ارسال به درایو فعال شود.")
    unique_ids=list(dict.fromkeys(payload.file_ids))
    files=(await db.execute(select(File).where(File.user_id==current_user.id,File.id.in_(unique_ids)))).scalars().all()
    by_id={item.id:item for item in files}
    if len(by_id)!=len(unique_ids):
        raise HTTPException(status_code=404,detail="یکی از فایل‌های انتخاب‌شده دیگر در کمد نیست.")
    jobs=[]
    for file_id in unique_ids:
        item=by_id[file_id]
        jobs.append(await drive_exporter.enqueue(file_id=file_id,user_id=current_user.id,drive_folder_id=payload.folder_id,title=item.file_name))
    return {"job_ids":jobs,"message":f"{len(jobs)} فایل به صف ارسال به گوگل درایو اضافه شد."}


@router.get("/import-drive/status")
async def google_drive_import_queue(current_user: User = Depends(get_current_user)):
    return drive_importer.list(current_user.id)+drive_exporter.list(current_user.id)


@router.get("/import-drive/status/{job_id}")
async def google_drive_import_status(job_id: str,current_user: User = Depends(get_current_user)):
    status=drive_exporter.status(job_id,current_user.id) if job_id.startswith("upload-") else drive_importer.status(job_id,current_user.id)
    if status is None: raise HTTPException(status_code=404,detail="وضعیت این انتقال پیدا نشد.")
    return status


@router.post("/import-drive/status/{job_id}/cancel")
async def cancel_google_drive_import(job_id: str,current_user: User = Depends(get_current_user)):
    status=drive_exporter.cancel(job_id,current_user.id) if job_id.startswith("upload-") else drive_importer.cancel(job_id,current_user.id)
    if status is None: raise HTTPException(status_code=404,detail="وضعیت این انتقال پیدا نشد.")
    await update_job(job_id,status)
    return status


@router.post("/import-drive/status/{job_id}/retry",status_code=202)
async def retry_google_drive_import(job_id:str,current_user:User=Depends(get_current_user)):
    exporter=job_id.startswith("upload-")
    new_job_id=await drive_exporter.retry(job_id,current_user.id) if exporter else await drive_importer.retry(job_id,current_user.id)
    if new_job_id is None:
        raise HTTPException(status_code=409,detail="این انتقال قابل تلاش دوباره نیست.")
    return {"job_id":new_job_id,"status":drive_exporter.status(new_job_id,current_user.id) if exporter else drive_importer.status(new_job_id,current_user.id)}


@router.post("/import-drive/cancel-all")
async def cancel_all_google_drive_imports(current_user: User = Depends(get_current_user)):
    imported,exported=await asyncio.gather(drive_importer.cancel_all(current_user.id),drive_exporter.cancel_all(current_user.id))
    return {"cancelled":imported+exported}


@router.delete("/import-drive/status")
async def clear_finished_google_drive_imports(current_user: User = Depends(get_current_user)):
    imported,exported=await asyncio.gather(drive_importer.clear_finished(current_user.id),drive_exporter.clear_finished(current_user.id))
    return {"removed":imported+exported}


@router.get("/offline-manifest", response_model=OfflineManifestResponse)
async def get_offline_manifest(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return the media the user selected for optional cross-device offline sync."""
    state = load_json_object(current_user.offline_manifest_json)
    raw_ids = state.get("file_ids") if isinstance(state.get("file_ids"), list) else []
    ids = list(dict.fromkeys(int(value) for value in raw_ids[:1000] if str(value).isdigit()))
    files = (await db.execute(select(File).where(
        File.user_id == current_user.id,
        File.id.in_(ids),
        File.is_hidden.is_(False),
    ).options(selectinload(File.watch_progress)))).scalars().all() if ids else []
    by_id = {item.id: item for item in files}
    ordered = [by_id[file_id] for file_id in ids if file_id in by_id]
    return OfflineManifestResponse(
        file_ids=[item.id for item in ordered],
        files=[FileResponse(**add_urls_to_file(item)) for item in ordered],
        updated_at=state.get("updated_at") if isinstance(state.get("updated_at"), (str, datetime)) else None,
    )


@router.put("/offline-manifest", response_model=OfflineManifestResponse)
async def save_offline_manifest(
    payload: OfflineManifestUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ids = list(dict.fromkeys(payload.file_ids))
    files = (await db.execute(select(File).where(
        File.user_id == current_user.id,
        File.id.in_(ids),
        File.is_hidden.is_(False),
    ).options(selectinload(File.watch_progress)))).scalars().all() if ids else []
    by_id = {item.id: item for item in files}
    ordered = [by_id[file_id] for file_id in ids if file_id in by_id]
    now = datetime.utcnow()
    current_user.offline_manifest_json = json.dumps({"file_ids": [item.id for item in ordered], "updated_at": now.isoformat()})
    await db.commit()
    return OfflineManifestResponse(
        file_ids=[item.id for item in ordered],
        files=[FileResponse(**add_urls_to_file(item)) for item in ordered],
        updated_at=now,
    )


@router.get("/player-state", response_model=PlayerStateResponse)
async def get_player_state(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Restore the latest queue and position on another signed-in device."""
    state = load_json_object(current_user.player_state_json)
    raw_ids = state.get("file_ids") if isinstance(state.get("file_ids"), list) else []
    ids = [int(value) for value in raw_ids[:250] if str(value).isdigit()]
    files = (await db.execute(select(File).where(
        File.user_id == current_user.id, File.id.in_(ids),
        File.file_type.in_(("audio", "video")), File.is_hidden.is_(False),
    ).options(selectinload(File.watch_progress)))).scalars().all() if ids else []
    by_id = {item.id: item for item in files}
    ordered = [by_id[file_id] for file_id in ids if file_id in by_id]
    index = bounded_int(state.get("current_index"), -1, minimum=-1, maximum=len(ordered) - 1)
    return PlayerStateResponse(
        files=[FileResponse(**add_urls_to_file(item)) for item in ordered],
        current_index=index,
        repeat_mode=state.get("repeat_mode") if state.get("repeat_mode") in {"off", "all", "one"} else "off",
        position=bounded_int(state.get("position"), 0, minimum=0, maximum=31_536_000),
        updated_at=state.get("updated_at") if isinstance(state.get("updated_at"), (str, datetime)) else None,
    )


@router.put("/player-state", response_model=PlayerStateResponse)
async def save_player_state(
    payload: PlayerStateUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    unique_ids = list(dict.fromkeys(payload.file_ids))
    files = (await db.execute(select(File).where(
        File.user_id == current_user.id, File.id.in_(unique_ids),
        File.file_type.in_(("audio", "video")), File.is_hidden.is_(False),
    ).options(selectinload(File.watch_progress)))).scalars().all() if unique_ids else []
    by_id = {item.id: item for item in files}
    ordered = [by_id[file_id] for file_id in unique_ids if file_id in by_id]
    index = min(max(payload.current_index, -1), len(ordered) - 1)
    now = datetime.utcnow()
    current_user.player_state_json = json.dumps({
        "file_ids": [item.id for item in ordered], "current_index": index,
        "repeat_mode": payload.repeat_mode, "position": payload.position,
        "updated_at": now.isoformat(),
    })
    await db.commit()
    return PlayerStateResponse(
        files=[FileResponse(**add_urls_to_file(item)) for item in ordered],
        current_index=index, repeat_mode=payload.repeat_mode,
        position=payload.position, updated_at=now,
    )


@router.get("/play-history", response_model=FileListResponse)
async def playback_history(
    page: int = Query(1, ge=1), per_page: int = Query(30, ge=1, le=100),
    db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user),
):
    base = select(File).join(WatchProgress, WatchProgress.file_id == File.id).where(
        WatchProgress.user_id == current_user.id, File.user_id == current_user.id,
        File.file_type.in_(("audio", "video")), File.is_hidden.is_(False),
    )
    total = (await db.execute(select(func.count()).select_from(base.subquery()))).scalar_one()
    files = (await db.execute(base.options(selectinload(File.watch_progress)).order_by(
        WatchProgress.updated_at.desc()
    ).offset((page - 1) * per_page).limit(per_page))).scalars().unique().all()
    return FileListResponse(
        files=[FileResponse(**add_urls_to_file(item)) for item in files],
        total=total, page=page, per_page=per_page,
    )


@router.get("/recommendations", response_model=list[FileResponse])
async def playback_recommendations(
    after_file_id: Optional[int] = Query(None), limit: int = Query(12, ge=1, le=30),
    db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """Suggest media using the current file, tags, folders and recent playback."""
    current = await db.get(File, after_file_id) if after_file_id else None
    if current is not None and current.user_id != current_user.id:
        current = None
    recent = (await db.execute(select(File).join(WatchProgress, WatchProgress.file_id == File.id).where(
        File.user_id == current_user.id, WatchProgress.user_id == current_user.id,
    ).order_by(WatchProgress.updated_at.desc()).limit(40))).scalars().all()
    folder_affinity: dict[int | None, int] = {}
    tag_affinity: dict[str, int] = {}
    for rank, item in enumerate(recent):
        weight = max(1, 10 - rank // 4)
        folder_affinity[item.folder_id] = folder_affinity.get(item.folder_id, 0) + weight
        try:
            tags = json.loads(item.tags_json or "[]")
        except (TypeError, ValueError, json.JSONDecodeError):
            tags = []
        for tag in tags:
            tag_affinity[str(tag).casefold()] = tag_affinity.get(str(tag).casefold(), 0) + weight
    candidates = (await db.execute(select(File).where(
        File.user_id == current_user.id, File.file_type.in_(("audio", "video")),
        File.is_hidden.is_(False), File.id != (after_file_id or -1),
    ).options(selectinload(File.watch_progress)).order_by(File.created_at.desc()).limit(500))).scalars().all()
    current_tags: set[str] = set()
    if current:
        try: current_tags = {str(tag).casefold() for tag in json.loads(current.tags_json or "[]")}
        except (TypeError, ValueError, json.JSONDecodeError): pass
    def score(item: File) -> tuple[float, int]:
        try: tags = {str(tag).casefold() for tag in json.loads(item.tags_json or "[]")}
        except (TypeError, ValueError, json.JSONDecodeError): tags = set()
        value = float(folder_affinity.get(item.folder_id, 0))
        value += sum(tag_affinity.get(tag, 0) for tag in tags)
        if current:
            value += 30 if item.folder_id == current.folder_id else 0
            value += 18 * len(tags & current_tags)
            value += 8 if item.file_type == current.file_type else 0
        value += 3 if item.is_favorite else 0
        return value, item.id
    selected = sorted(candidates, key=score, reverse=True)[:limit]
    return [FileResponse(**add_urls_to_file(item)) for item in selected]


async def load_kashoob_lyrics(raw_url: str):
    try:
        url = kashoob_url(raw_url)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    try:
        source = await asyncio.wait_for(asyncio.to_thread(fetch_kashoob_lyrics, url), timeout=12)
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="صفحهٔ کاشوب در دسترس نبود. دوباره تلاش کن.") from exc
    if not source.text:
        raise HTTPException(status_code=422, detail="متن مداحی در این صفحه پیدا نشد.")
    return source


@router.post("/upload", response_model=FileResponse, status_code=201)
async def upload_file(
    upload: UploadFile = FormFile(...),
    folder_id: Optional[int] = Form(None),
    description: Optional[str] = Form(None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
    embedded: bool = Form(False),
    kashoob_source_url: Annotated[str | None, Form(max_length=2000)] = None,
):
    """Upload a browser file into the Telegram storage channel."""
    actor = getattr(request.state, "signed_in_user", current_user) if request else current_user
    filename = sanitize_filename(upload.filename or "file")
    file_type = detect_upload_type(filename, upload.content_type)
    if kashoob_source_url is not None:
        if not settings.can_attach_kashoob_lyrics(actor.telegram_id):
            raise HTTPException(status_code=403, detail="دسترسی افزودن مداحی از کاشوب برای این حساب فعال نیست.")
        if file_type != "audio":
            raise HTTPException(status_code=422, detail="برای مداحی یک فایل صوتی انتخاب کن.")
    if folder_id is None:
        folder_id = (await ensure_default_folder(db, current_user.id)).id
        await db.commit()
    if folder_id is not None:
        folder = (await db.execute(select(Folder).where(Folder.id == folder_id, Folder.user_id == current_user.id))).scalar_one_or_none()
        if folder is None:
            raise HTTPException(status_code=404, detail="Folder not found")
    require_scoped_folder(request, folder_id)
    await db.commit()

    temporary_dir: str | None = None
    temporary_path: str | None = None
    sent_message = None
    try:
        temporary_dir = tempfile.mkdtemp(prefix="komod-upload-")
        temporary_path = str(Path(temporary_dir) / filename)
        digest = hashlib.sha256()
        with open(temporary_path, "wb") as temporary:
            def write_chunk(data):
                temporary.write(data)
                digest.update(data)

            while chunk := await upload.read(1024 * 1024):
                await asyncio.to_thread(write_chunk, chunk)
        file_size = os.path.getsize(temporary_path)
        if file_size == 0:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")

        lyrics_fields = {}
        if kashoob_source_url is not None:
            source = await load_kashoob_lyrics(kashoob_source_url)
            lyrics_fields = {"custom_lyrics": source.text, "lyrics_source_url": source.url}
        content_hash = digest.hexdigest()
        search_text = decode_searchable_text(Path(temporary_path).read_bytes()) if file_type == "text" and file_size <= 1024 * 1024 else None
        duplicate_query = select(File).where(
            File.user_id == current_user.id, File.content_hash == content_hash,
        )
        if kashoob_source_url is not None:
            duplicate_query = duplicate_query.where(File.file_type == "audio")
        duplicate = (await db.execute(duplicate_query.order_by(File.id.asc()).limit(1))).scalars().first()
        if duplicate is not None:
            shortcut = File(
                activity_source="upload", activity_actor_id=actor.id,
                user_id=current_user.id, folder_id=folder_id,
                file_id=duplicate.file_id, file_unique_id=duplicate.file_unique_id,
                channel_message_id=duplicate.channel_message_id,
                storage_channel_id=duplicate.storage_channel_id,
                file_name=filename, description=(description or "").strip()[:20_000] or None,
                search_text=duplicate.search_text, content_hash=content_hash, is_shortcut=True, is_embedded=embedded,
                file_size=duplicate.file_size, mime_type=duplicate.mime_type,
                file_type=duplicate.file_type, duration=duplicate.duration,
                artist=duplicate.artist if not duplicate.is_hidden else None,
                width=duplicate.width, height=duplicate.height,
                thumbnail_file_id=duplicate.thumbnail_file_id,
                audio_variant_file_id=duplicate.audio_variant_file_id,
                audio_variant_unique_id=duplicate.audio_variant_unique_id,
                audio_variant_message_id=duplicate.audio_variant_message_id,
                audio_variant_storage_channel_id=duplicate.audio_variant_storage_channel_id,
                audio_variant_size=duplicate.audio_variant_size,
                compatible_video_file_id=duplicate.compatible_video_file_id,
                compatible_video_unique_id=duplicate.compatible_video_unique_id,
                compatible_video_message_id=duplicate.compatible_video_message_id,
                compatible_video_storage_channel_id=duplicate.compatible_video_storage_channel_id,
                compatible_video_size=duplicate.compatible_video_size,
                **lyrics_fields,
            )
            db.add(shortcut)
            await db.commit()
            shortcut = (await db.execute(select(File).where(File.id == shortcut.id).options(
                selectinload(File.watch_progress)
            ))).scalar_one()
            return FileResponse(**add_urls_to_file(shortcut))
        await db.commit()  # No duplicate. Release the read transaction before upload.
        embedded_cover_path: str | None = None
        # The original is local during upload. Read its tags once, before
        # subsequent playback would need a separate round trip to storage.
        embedded_artist = None
        if file_type == "audio":
            metadata = await asyncio.to_thread(extract_audio_metadata, temporary_path)
            embedded_artist = metadata.artist
            cover_bytes = metadata.cover
            if cover_bytes and Path(filename).suffix.lower() == ".mp3":
                embedded_cover_path = str(Path(temporary_dir) / "embedded-cover.jpg")
                Path(embedded_cover_path).write_bytes(cover_bytes)
        target_channel_id = current_user.storage_channel_id or settings.telegram_storage_channel_id
        common = {
            "chat_id": target_channel_id,
            "caption": (description or "").strip()[:20_000] or None,
            "parse_mode": None,
        }
        if embedded_cover_path:
            common["thumb"] = embedded_cover_path
        try:
            if file_type == "video":
                sent_message = await telegram.tg_client.send_video(video=temporary_path, supports_streaming=True, **common)
            elif file_type == "audio":
                sent_message = await telegram.tg_client.send_audio(audio=temporary_path, **common)
            else:
                sent_message = await telegram.tg_client.send_document(document=temporary_path, **common)
        except Exception:
            logger.exception("Typed Telegram upload failed; retrying as document")
            common.pop("thumb", None)
            sent_message = await telegram.tg_client.send_document(document=temporary_path, **common)
            file_type = detect_upload_type(filename, upload.content_type)

        media = sent_message.video or sent_message.audio or sent_message.document
        if media is None:
            raise RuntimeError("Telegram returned a message without uploaded media")
        stored = File(
            activity_source="upload", activity_actor_id=actor.id,
            user_id=current_user.id,
            folder_id=folder_id,
            file_id=media.file_id,
            file_unique_id=media.file_unique_id,
            channel_message_id=sent_message.id,
            storage_channel_id=target_channel_id,
            file_name=filename,
            description=(description or "").strip()[:20_000] or None,
            search_text=search_text,
            content_hash=content_hash,
            is_embedded=embedded,
            file_size=media.file_size or file_size,
            mime_type=getattr(media, "mime_type", None) or upload.content_type,
            file_type=file_type,
            artist=embedded_artist or (getattr(media, "performer", None) or "").strip()[:512] or None,
            duration=getattr(media, "duration", None),
            width=getattr(media, "width", None),
            height=getattr(media, "height", None),
            thumbnail_file_id=(select_best_thumbnail(getattr(media, "thumbs", None)).file_id if select_best_thumbnail(getattr(media, "thumbs", None)) else None),
            **lyrics_fields,
        )
        db.add(stored)
        await db.commit()
        stored = (await db.execute(
            select(File).where(File.id == stored.id).options(selectinload(File.watch_progress))
        )).scalar_one()
        return FileResponse(**add_urls_to_file(stored))
    except HTTPException:
        raise
    except Exception as error:
        await db.rollback()
        if sent_message is not None:
            try:
                await delete_from_storage_channel(sent_message.id, target_channel_id if 'target_channel_id' in locals() else None)
            except Exception:
                pass
        logger.exception("Web upload failed")
        raise HTTPException(status_code=502, detail="Could not save this file in Telegram") from error
    finally:
        await upload.close()
        if temporary_dir:
            shutil.rmtree(temporary_dir, ignore_errors=True)


def file_order(sort: Optional[str]):
    """One source of truth for ORDER BY and the sequential seek predicate."""
    if sort == "chat:desc":
        return [("created", True)]
    criteria = []
    for raw in (sort or "created:desc").split(",")[:6]:
        field, _, direction = raw.strip().partition(":")
        if field in FILE_SORT_FIELDS:
            criteria.append((field, direction.lower() == "desc"))
    return criteria or [("created", True)]


def apply_file_sort(query, sort: Optional[str]):
    # Chat pages run backwards through the timeline, independent of library pins.
    if sort == "chat:desc":
        return query.order_by(File.created_at.desc(), File.id.desc())
    criteria = [(desc if reverse else asc)(FILE_SORT_FIELDS[field])
                for field, reverse in file_order(sort)]
    return query.order_by(desc(File.is_pinned), *criteria, asc(File.id))


async def page_boundary(db, query, count_query, sort, after_id):
    """Fetch an authorized anchor with the exact total in one round trip.

    The client only passes the last id. Read sort keys from the same filtered
    query, including vault/workspace restrictions. Missing or moved anchors
    fall back to the original numbered page. Duration comparisons respect the
    native NULL ordering of each supported database.
    """
    order = file_order(sort)
    if not after_id:
        return (await db.execute(count_query)).scalar_one(), None
    columns = [FILE_SORT_FIELDS[field] for field, _ in order]
    anchor = query.with_only_columns(
        File.id, File.is_pinned, *(col.label(f"k{i}") for i, col in enumerate(columns))
    ).where(File.id == after_id).subquery()
    totals = count_query.subquery()
    row = (await db.execute(select(totals, anchor).select_from(totals.outerjoin(anchor, true())))).one()
    total, last_id, pinned, *values = row
    if last_id is None:
        return total, None
    if sort == "chat:desc":
        return total, or_(File.created_at < values[0],
                          and_(File.created_at == values[0], File.id < last_id))

    # Stable tie-break on id, with mixed ascending/descending keys. An
    # explicit leading range lets SQLite seek directly into the sort index.
    tail = File.id > last_id
    for col, (field, reverse), value in reversed(list(zip(columns, order, values))):
        if field == "duration":
            # NULL compares low on SQLite and high on PostgreSQL.
            nulls_first = (db.get_bind().dialect.name == "sqlite") != reverse
            if value is None:
                tail = and_(col.is_(None), tail)
                if nulls_first:
                    tail = or_(col.isnot(None), tail)
                continue
            if not nulls_first:
                tail = or_(col.is_(None), col < value if reverse else col > value,
                           and_(col == value, tail))
                continue
        elif value is None:
            return total, None
        later = col < value if reverse else col > value
        tail = or_(later, and_(col == value, tail))
    if order[0][0] != "duration":
        first = columns[0]
        bound = first <= values[0] if order[0][1] else first >= values[0]
        tail = and_(bound, tail)
    if pinned:
        return total, or_(File.is_pinned.is_(False), tail)
    return total, and_(File.is_pinned.is_(False), tail)


@router.get("/chat-texts")
async def chat_texts(
    request: Request, ids: str = Query(..., max_length=500),
    db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user),
) -> dict[int, str]:
    """Read short, exact note bodies in one trip. Missing ids use normal previews."""
    parts = ids.split(",")
    if len(parts) > 24 or any(not part.isdecimal() or len(part) > 18 for part in parts):
        raise HTTPException(status_code=422, detail="Invalid note selection")
    query = select(File.id, File.file_id, File.search_text, File.content_hash).where(
        File.id.in_([int(part) for part in parts]), File.user_id == current_user.id,
        File.is_hidden.is_(False), File.is_embedded.is_(False), File.file_type == "text",
        File.file_size <= 16 * 1024, File.search_text.isnot(None),
    )
    scope = workspace_scope(request)
    if scope and (scope["folder_ids"] or scope["file_ids"]):
        query = query.where(or_(
            File.id.in_(scope["file_ids"]),
            File.folder_id.in_(getattr(request.state, "workspace_allowed_folder_ids", set())),
        ))
    bodies = {}
    for file_id, storage_id, text, digest in await db.execute(query):
        # Indexed Telegram messages can omit links or contain cleaned captions.
        # Only use authoritative local posts or byte-identical uploaded notes.
        if storage_id.startswith("text-post:") and text:
            bodies[file_id] = text
        elif digest and hashlib.sha256(text.encode("utf-8")).hexdigest() == digest:
            bodies[file_id] = text
    return bodies


@router.get("/{file_id}/text")
async def get_text_preview(
    file_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Preview a saved text message or a small UTF-8 text document."""
    file = (await db.execute(select(File).where(
        File.id == file_id, File.user_id == current_user.id
    ))).scalar_one_or_none()
    if file is None:
        raise HTTPException(status_code=404, detail="File not found")
    if file.is_hidden:
        require_vault_access(request, current_user)
    is_text_document = file.file_type == "document" and (
        (file.mime_type or "").startswith("text/")
        or (file.mime_type or "") in {"application/json", "application/xml"}
        or file.file_name.lower().endswith((".txt", ".md", ".json", ".csv", ".log", ".xml", ".yaml", ".yml"))
    )
    if file.file_type != "text" and not is_text_document:
        raise HTTPException(status_code=415, detail="Text preview is not available for this file")
    if file.file_size > 1024 * 1024:
        raise HTTPException(status_code=413, detail="Text preview is limited to 1 MB")
    if (file.file_id or "").startswith("text-post:"):
        return {"content": file.search_text or file.description or ""}
    channel_message_id = file.channel_message_id
    storage_channel_id = file.storage_channel_id
    file_type = file.file_type
    previous_search_text = file.search_text
    # Telegram downloads may take many seconds. End the read transaction first
    # so opening several previews cannot occupy every database connection and
    # starve time-sensitive requests such as the Instagram webhook.
    await db.rollback()
    message = await get_message_from_channel(channel_message_id, storage_channel_id)
    if message is None:
        raise HTTPException(status_code=404, detail="Message not found in storage")
    if file_type == "text" and getattr(message, "document", None) is None:
        content = telegram_text_with_links(message.text)
        if previous_search_text != content:
            async with async_session() as write_db:
                await write_db.execute(update(File).where(File.id == file_id).values(search_text=content))
                await write_db.commit()
        return {"content": content}
    contents = await telegram.tg_client.download_media(message, in_memory=True)
    if contents is None:
        raise HTTPException(status_code=502, detail="Could not load text document")
    try:
        raw = contents.getvalue()
        encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
        content = raw.decode(encoding)
        if previous_search_text != content:
            async with async_session() as write_db:
                await write_db.execute(update(File).where(File.id == file_id).values(search_text=content))
                await write_db.commit()
        return {"content": content}
    except UnicodeDecodeError:
        raise HTTPException(status_code=415, detail="Only UTF-8 and UTF-16 text preview is supported")


@router.patch("/{file_id}/text")
async def update_text_content(
    file_id: int,
    payload: TextContentUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Edit a saved Telegram text note and keep the file metadata in sync."""
    file = (await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))).scalar_one_or_none()
    if file is None:
        raise HTTPException(status_code=404, detail="File not found")
    if file.is_hidden:
        require_vault_access(request, current_user)
    if file.file_type != "text":
        raise HTTPException(status_code=415, detail="Only saved text notes can be edited")
    content_hash = hashlib.sha256(payload.content.encode("utf-8")).hexdigest()
    if file.content_hash == content_hash or (file.content_hash is None and file.search_text == payload.content):
        stored = (await db.execute(select(File).where(
            File.id == file_id, File.user_id == current_user.id
        ).options(selectinload(File.watch_progress)))).scalar_one()
        return {"content": payload.content, "file": add_urls_to_file(stored)}
    if (file.file_id or "").startswith("text-post:"):
        file.search_text = payload.content
        file.file_size = len(payload.content.encode("utf-8"))
        file.description = next((line.strip() for line in payload.content.splitlines() if line.strip()), file.description or "")[:240] or None
        file.updated_at = datetime.utcnow()
        file.content_hash = content_hash
        await db.commit()
        stored = (await db.execute(select(File).where(
            File.id == file_id, File.user_id == current_user.id
        ).options(selectinload(File.watch_progress)))).scalar_one()
        return {"content": payload.content, "file": add_urls_to_file(stored)}
    old_message_id = file.channel_message_id
    storage_channel_id = file.storage_channel_id
    target_channel_id = storage_channel_id or settings.telegram_storage_channel_id
    file_name = file.file_name
    description = file.description
    user_id = current_user.id
    other_reference = (await db.execute(select(File.id).where(
        File.id != file_id,
        func.coalesce(File.storage_channel_id, settings.telegram_storage_channel_id) == target_channel_id,
        File.channel_message_id == old_message_id,
    ).limit(1))).scalar_one_or_none()
    # Do not reserve a database connection while Telegram uploads the edited document.
    # This operation may take several seconds on a busy storage channel.
    await db.rollback()
    replacement = None
    edited_in_place = False
    original_document_id = None
    original_caption = ""
    committed = False
    try:
        message = await get_message_from_channel(old_message_id, storage_channel_id)
        if message is None:
            raise RuntimeError("Telegram storage message was not found")
        if message.document is not None:
            suffix = Path(file_name).suffix or ".md"
            with tempfile.TemporaryDirectory(prefix="komod-text-") as temporary_dir:
                text_path = Path(temporary_dir) / f"note{suffix}"
                text_path.write_text(payload.content, encoding="utf-8")
                original_document_id = message.document.file_id
                original_caption = message.caption or ""
                edited = None
                if other_reference is None:
                    try:
                        edited = await telegram.tg_client.edit_message_media(
                            chat_id=target_channel_id,
                            message_id=old_message_id,
                            media=InputMediaDocument(str(text_path), caption=description or "", parse_mode=None),
                        )
                        if edited.document is None:
                            raise RuntimeError("Telegram returned no document for edited note")
                        edited_in_place = True
                    except Exception:
                        logger.info("Could not edit text document in place; replacing storage message", exc_info=True)
                if edited is None or not edited_in_place:
                    replacement = await telegram.tg_client.send_document(
                        chat_id=target_channel_id,
                        document=str(text_path),
                        caption=description,
                        parse_mode=None,
                    )
                    edited = replacement
            media = edited.document
            if media is None:
                raise RuntimeError("Telegram returned no document for edited note")
            await db.execute(update(File).where(File.id == file_id, File.user_id == user_id).values(
                file_id=media.file_id,
                file_unique_id=media.file_unique_id,
                channel_message_id=old_message_id if edited_in_place else replacement.id,
                file_size=media.file_size or len(payload.content.encode("utf-8")),
                mime_type=media.mime_type or "text/markdown",
                updated_at=datetime.utcnow(),
                search_text=payload.content,
                content_hash=content_hash,
                is_shortcut=False,
            ))
        else:
            await telegram.tg_client.edit_message_text(target_channel_id, old_message_id, payload.content)
            await db.execute(update(File).where(File.id == file_id, File.user_id == user_id).values(
                file_name=sanitize_filename(payload.content.strip().splitlines()[0][:80]),
                file_size=len(payload.content.encode("utf-8")),
                updated_at=datetime.utcnow(),
                search_text=payload.content,
                content_hash=content_hash,
                is_shortcut=False,
            ))
        await db.commit()
        committed = True
    except Exception as error:
        await db.rollback()
        if replacement is not None and not committed:
            try:
                await delete_from_storage_channel(replacement.id, storage_channel_id)
            except Exception:
                logger.warning("Could not clean up replacement text message %s", replacement.id, exc_info=True)
        if edited_in_place and not committed and original_document_id:
            try:
                await telegram.tg_client.edit_message_media(
                    chat_id=target_channel_id,
                    message_id=old_message_id,
                    media=InputMediaDocument(original_document_id, caption=original_caption, parse_mode=None),
                )
            except Exception:
                logger.warning("Could not restore text message %s after a failed update", old_message_id, exc_info=True)
        logger.exception("Could not edit text note %s", file_id)
        raise HTTPException(status_code=502, detail="Could not update text in Telegram") from error
    if replacement is not None:
        try:
            remaining = (await db.execute(select(File.id).where(
                File.id != file_id,
                func.coalesce(File.storage_channel_id, settings.telegram_storage_channel_id) == target_channel_id,
                File.channel_message_id == old_message_id,
            ).limit(1))).scalar_one_or_none()
            await db.rollback()
            if remaining is None:
                await delete_from_storage_channel(old_message_id, storage_channel_id)
        except Exception:
            logger.warning("Could not remove the previous text message %s", old_message_id, exc_info=True)
            await db.rollback()
    stored = (await db.execute(select(File).where(
        File.id == file_id, File.user_id == user_id
    ).options(selectinload(File.watch_progress)))).scalar_one()
    return {"content": payload.content, "file": add_urls_to_file(stored)}


@router.post("/{file_id}/text-first")
async def set_text_first_mode(
    file_id: int,
    payload: TextFirstUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Persist whether a captioned attachment opens as a readable document."""
    source = (await db.execute(select(File).where(
        File.id == file_id, File.user_id == current_user.id
    ).options(selectinload(File.watch_progress)))).scalar_one_or_none()
    if source is None:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد.")
    if (source.file_id or "").startswith("text-post:"):
        try:
            media_id = int(source.file_id.split(":", 1)[1])
        except (TypeError, ValueError):
            raise HTTPException(status_code=409, detail="پیوست این متن پیدا نشد.")
        media = (await db.execute(select(File).where(
            File.id == media_id, File.user_id == current_user.id
        ).options(selectinload(File.watch_progress)))).scalar_one_or_none()
        companion = source
    else:
        media = source
        companion = (await db.execute(select(File).where(
            File.user_id == current_user.id,
            File.file_id == f"text-post:{source.id}",
        ).options(selectinload(File.watch_progress)))).scalar_one_or_none()
    if media is None or media.file_type not in {"image", "video", "audio", "document"}:
        raise HTTPException(status_code=415, detail="این حالت فقط برای پست‌های دارای پیوست است.")
    # Older versions stored the caption on a generated companion text record.
    # Migrate it before removing that duplicate so switching modes can never
    # make the original caption disappear.
    if companion is not None and companion.id != media.id and not (media.description or "").strip() and (companion.description or "").strip():
        media.description = companion.description.strip()
    if payload.enabled and not (media.description or "").strip():
        raise HTTPException(status_code=422, detail="ابتدا متن یا کپشن این فایل را در توضیحات ذخیره کن.")
    media.prefer_text_view = payload.enabled
    # Remove records made by the former companion-file implementation. They
    # duplicated one post in the library and are no longer needed.
    if companion is not None and companion.id != media.id:
        await db.delete(companion)
    await db.commit()
    media = (await db.execute(select(File).where(
        File.id == media.id
    ).options(selectinload(File.watch_progress)))).scalar_one()
    return {"enabled": payload.enabled, "media_file": add_urls_to_file(media)}


async def _library_queries(
    db, current_user, request, *, folder_id, file_type, search, favorite_only,
    include_hidden, hidden_only, all_levels, root_only=False, selected_ids=None, exact_tag=None,
):
    """Share the full visibility and filtering rules with bulk selection."""
    query = select(File).where(File.user_id == current_user.id, File.is_embedded.is_(False)).options(defer(File.search_text), selectinload(File.watch_progress))
    scope = workspace_scope(request)
    if scope and (scope["folder_ids"] or scope["file_ids"]):
        allowed_folders = getattr(request.state, "workspace_allowed_folder_ids", set())
        clauses = []
        if scope["file_ids"]:
            clauses.append(File.id.in_(scope["file_ids"]))
        if allowed_folders:
            clauses.append(File.folder_id.in_(allowed_folders))
        query = query.where(or_(*clauses))
    if hidden_only:
        require_vault_access(request, current_user)
        query = query.where(File.is_hidden.is_(True), File.pending_review.is_(False))
    elif include_hidden:
        require_vault_access(request, current_user)
        query = query.where(File.pending_review.is_(False))
    else:
        query = query.where(File.is_hidden.is_(False))

    # A regular uploaded file can also be chosen as a cover. Using it as a
    # cover must not hide that file from the cabinet or search results.

    # The picker can restore a selection without walking every preceding page.
    # Keep workspace, vault and pack filters on both paths.
    if selected_ids is not None:
        ids = selected_ids.split(",")
        if len(ids) > 100 or any(not v.isdecimal() or len(v) > 18 for v in ids):
            raise HTTPException(status_code=422, detail="Invalid file selection")
        query = query.where(File.id.in_([int(v) for v in ids]))
    if root_only:
        query = query.where(File.folder_id.is_(None))
    elif folder_id is not None:
        query = query.where(File.folder_id == folder_id)
    elif not all_levels and scope and (scope["folder_ids"] or scope["file_ids"]) and not search and not file_type and not favorite_only:
        query = query.where(File.id.in_(scope["file_ids"]) if scope["file_ids"] else false())
    elif not all_levels and not hidden_only and not search and not file_type and not favorite_only and not (scope and (scope["folder_ids"] or scope["file_ids"])):
        # If simply browsing (no search/filter), only show files in root (folder_id is NULL)
        query = query.where(File.folder_id.is_(None))

    # A pack marked as exclusive owns the visibility of its members regardless
    # of where the pack and source files live. Stable file ids still keep the
    # members available inside the pack itself.
    # PackItem.file_id is non-null. Materialize the user's excluded ids once,
    # rather than probing the pack tables for every row skipped by OFFSET.
    hidden_members = select(PackItem.file_id).join(Pack, Pack.id == PackItem.pack_id).where(
        Pack.user_id == current_user.id, Pack.hide_member_files.is_(True),
    )
    query = query.where(File.id.not_in(hidden_members))

    if file_type:
        file_types = [item.strip() for item in file_type.split(",") if item.strip()]
        if file_types:
            query = query.where(File.file_type.in_(file_types))
    if favorite_only:
        query = query.where(File.is_favorite.is_(True))
    if exact_tag:
        # Match a complete JSON string so pagination counts only this tag.
        value = json.dumps(exact_tag, ensure_ascii=False)
        query = query.where(File.tags_json.ilike(f"%{escape_like(value)}%", escape="\\"))
    base_query = query
    if search:
        # Older notes predate the local content index. Populate them on the
        # first content search so existing libraries become searchable too.
        search_terms = [term.strip() for term in re.split(r"[;؛,،]+", search.strip()) if term.strip()]
        # Media-only searches never need the text-note backfill. Running that
        # migration from Media Studio made the first search unnecessarily slow.
        searches_text = not file_type or bool({item.strip() for item in file_type.split(",")} & {"text", "document"})
        if searches_text and any(not term.startswith("#") for term in search_terms):
            await index_missing_text_notes(db, current_user.id)
        # Semicolon-separated groups are alternatives (OR). Terms separated by a
        # comma inside each group must all match (AND). Persian punctuation is
        # accepted too: `درس،مهم؛موسیقی`.
        or_groups = []
        for raw_group in re.split(r"[;؛]+", search.strip()):
            and_terms = []
            for raw_term in re.split(r"[,،]+", raw_group):
                raw_term = raw_term.strip()
                if not raw_term:
                    continue
                tag_only = raw_term.startswith("#")
                normalized = raw_term[1:].strip() if tag_only else raw_term
                if not normalized:
                    continue
                escaped = f"%{escape_like(normalized)}%"
                if tag_only:
                    and_terms.append(File.tags_json.ilike(escaped, escape="\\"))
                else:
                    and_terms.append(or_(
                        File.file_name.ilike(escaped, escape="\\"),
                        File.description.ilike(escaped, escape="\\"),
                        File.tags_json.ilike(escaped, escape="\\"),
                        File.search_text.ilike(escaped, escape="\\"),
                    ))
            if and_terms:
                or_groups.append(and_(*and_terms))
        if or_groups:
            query = query.where(or_(*or_groups))
    return query, base_query


async def _fuzzy_matches(db, base_query, search):
    if not search or re.search(r"[#;؛,،]", search):
        return []
    needle = normalize_fuzzy_text(search)
    if len(needle) < 3:
        return []
    threshold = 0.72 if len(needle) <= 5 else 0.64
    candidates = (await db.execute(base_query.with_only_columns(
        File.id, File.file_name, File.tags_json, File.description, File.search_text,
    ).limit(2000))).all()
    await db.commit()
    async with _search_slots:
        return await asyncio.to_thread(rank_candidates, candidates, needle, threshold)


class FileIdPage(BaseModel):
    ids: list[int]
    has_more: bool


@router.get("/ids", response_model=FileIdPage)
async def list_file_ids(
    request: Request,
    db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user),
    folder_id: Optional[int] = None, file_type: Optional[str] = None,
    search: Optional[str] = None, sort: Optional[str] = None,
    favorite_only: bool = False, include_hidden: bool = False,
    hidden_only: bool = False, all_levels: bool = False,
    page: Annotated[int, Query(ge=1, le=2**31 - 1)] = 1,
):
    """Select in library order without loading file metadata or watch progress."""
    query, base_query = await _library_queries(
        db, current_user, request, folder_id=folder_id, file_type=file_type, search=search,
        favorite_only=favorite_only, include_hidden=include_hidden, hidden_only=hidden_only,
        all_levels=all_levels,
    )
    size = 5000
    ordered = apply_file_sort(query.with_only_columns(File.id), sort)
    ids = (await db.scalars(ordered.offset((page - 1) * size).limit(size + 1))).all()
    # Fuzzy ranking considers at most 2000 candidates, all on the first page.
    if page == 1 and not ids:
        ids = [row[2] for row in await _fuzzy_matches(db, base_query, search)]
    return FileIdPage(ids=ids[:size], has_more=len(ids) > size)


@router.get("", response_model=FileListResponse)
async def list_files(
    folder_id: Optional[int] = Query(None, description="Filter by folder ID (null for root)"),
    file_type: Optional[str] = Query(None, description="Comma-separated file types"),
    search: Optional[str] = Query(None, description="Search by filename"),
    page: int = Query(1, ge=1),
    per_page: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    sort: Optional[str] = None,
    favorite_only: bool = False,
    include_playlist_covers: bool = False,
    include_hidden: bool = False,
    request: Request = None,
    hidden_only: bool = False,
    all_levels: bool = Query(False, description="List files from every folder level"),
    root_only: bool = False,
    selected_ids: Optional[str] = None,
    after_id: Optional[int] = None,
    exact_tag: Optional[str] = None,
):
    """List user's files with optional filtering."""
    query, base_query = await _library_queries(
        db, current_user, request, folder_id=folder_id, file_type=file_type, search=search,
        favorite_only=favorite_only, include_hidden=include_hidden, hidden_only=hidden_only,
        all_levels=all_levels, root_only=root_only, selected_ids=selected_ids, exact_tag=exact_tag,
    )
    # Get total count
    count_query = select(func.count()).select_from(query.with_only_columns(File.id).subquery())
    total, boundary = await page_boundary(
        db, query, count_query, sort,
        after_id if page > 1 and after_id and 0 < after_id < 2**63 else None,
    )

    # Preserve exact search semantics first. A single plain phrase falls back
    # to typo-tolerant ranking only when there are no exact matches.
    if not total:
        ranked = await _fuzzy_matches(db, base_query, search)
        if ranked:
            ids = [row[2] for row in ranked[(page - 1) * per_page:page * per_page]]
            page_query = base_query.where(File.id.in_(ids))
            by_id = {item.id: item for item in (await db.scalars(page_query)).all()} if ids else {}
            suggestions = []
            for _, _, _, suggestion in ranked:
                if suggestion and suggestion.casefold() not in {item.casefold() for item in suggestions}:
                    suggestions.append(suggestion)
                if len(suggestions) == 5:
                    break
            return FileListResponse(
                files=[FileResponse(**add_urls_to_file(by_id[i])) for i in ids if i in by_id],
                total=len(ranked), page=page, per_page=per_page,
                search_mode="fuzzy", suggestions=suggestions,
            )

        return FileListResponse(files=[], total=0, page=page, per_page=per_page, search_mode="exact")

    # For deep pages, only walk index keys until the requested slice.
    # Hydrate large metadata columns for those ids, preserving the same order.
    query = apply_file_sort(query, sort)
    offset = (page - 1) * per_page
    if boundary is not None:
        query = query.where(boundary).limit(per_page)
    elif offset:
        page_ids = query.with_only_columns(File.id).offset(offset).limit(per_page)
        query = apply_file_sort(select(File).where(File.id.in_(page_ids)).options(
            defer(File.search_text), selectinload(File.watch_progress),
        ), sort)
    else:
        query = query.limit(per_page)
    
    result = await db.execute(query)
    files = result.scalars().all()
    
    return FileListResponse(
        files=[FileResponse(**add_urls_to_file(f)) for f in files],
        total=total,
        page=page,
        per_page=per_page,
        search_mode="exact",
        suggestions=[],
    )


@router.get("/bootstrap")
async def library_bootstrap(
    request: Request, folder_sort: Optional[str] = None, file_sort: Optional[str] = None,
    db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """Resolve the default drawer and first page under one authorization check."""
    from .folders import list_folders
    folders = await list_folders(parent_id=None, sort=folder_sort, db=db,
                                 current_user=current_user, request=request)
    default_id = next((folder.id for folder in folders if folder.is_default), None)
    page = await list_files(folder_id=default_id, file_type=None, search=None,
                            page=1, per_page=50, sort=file_sort, all_levels=False,
                            db=db, current_user=current_user, request=request)
    return {"folders": folders, "page": page, "folder_id": default_id}


@router.get("/recent", response_model=FileListResponse)
async def get_recent_files(
    limit: int = Query(20, ge=1, le=100),
    sort: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get recently added files across all folders."""
    query = select(File).where(
        File.user_id == current_user.id, File.is_hidden.is_(False),
    ).options(selectinload(File.watch_progress))
    files = (await db.execute(apply_file_sort(query, sort).limit(limit))).scalars().all()
    
    return FileListResponse(
        files=[FileResponse(**add_urls_to_file(f)) for f in files],
        total=len(files),
        page=1,
        per_page=limit,
    )


@router.get("/activity", response_model=ActivityResponse)
async def get_activity(
    limit: int = Query(50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return both activity feeds in one request, ordered by their natural timestamps."""
    continue_watching = await fetch_continue_watching_files(db, current_user.id, limit)
    recent = await fetch_recent_files(db, current_user.id, limit)
    favorites = (await db.execute(
        select(File)
        .where(
            File.user_id == current_user.id, File.is_hidden.is_(False), File.is_favorite.is_(True),
        )
        .options(selectinload(File.watch_progress))
        .order_by(File.updated_at.desc(), File.id.desc())
        .limit(limit)
    )).scalars().all()
    return ActivityResponse(
        continue_watching=[FileResponse(**add_urls_to_file(file)) for file in continue_watching],
        recent=[FileResponse(**add_urls_to_file(file)) for file in recent],
        favorites=[FileResponse(**add_urls_to_file(file)) for file in favorites],
    )


@router.get("/continue-watching", response_model=FileListResponse)
async def get_continue_watching(
    limit: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    sort: Optional[str] = None,
):
    """Get files with watch progress."""
    if sort:
        query = (
            select(File)
            .join(WatchProgress, File.id == WatchProgress.file_id)
            .where(
                File.user_id == current_user.id,
                File.is_hidden.is_(False),
                WatchProgress.user_id == current_user.id,
                WatchProgress.position > 0,
                WatchProgress.completed == False,
            )
            .options(selectinload(File.watch_progress))
        )
        files = (await db.execute(apply_file_sort(query, sort).limit(limit))).scalars().unique().all()
    else:
        files = await fetch_continue_watching_files(db, current_user.id, limit)
    
    return FileListResponse(
        files=[FileResponse(**add_urls_to_file(f)) for f in files],
        total=len(files),
        page=1,
        per_page=limit,
    )


@router.get("/storage", response_model=dict)
async def get_storage_stats(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Get total storage usage."""
    conditions = [File.user_id == current_user.id]
    scope = workspace_scope(request)
    if scope and (scope["folder_ids"] or scope["file_ids"]):
        clauses = []
        if scope["file_ids"]:
            clauses.append(File.id.in_(scope["file_ids"]))
        allowed_folders = getattr(request.state, "workspace_allowed_folder_ids", set())
        if allowed_folders:
            clauses.append(File.folder_id.in_(allowed_folders))
        if clauses:
            conditions.append(or_(*clauses))
    breakdown_result = await db.execute(
        select(File.file_type, func.count(File.id), func.sum(File.file_size))
        .where(*conditions)
        .group_by(File.file_type)
    )
    by_type = [
        {"type": file_type or "document", "count": count or 0, "size": size or 0}
        for file_type, count, size in breakdown_result.all()
    ]
    
    return {
        "total_size": sum(entry["size"] for entry in by_type),
        "total_files": sum(entry["count"] for entry in by_type),
        "by_type": by_type,
        "limit": -1  # Unlimited
    }


@router.get("/public-shares")
async def list_public_shares(
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """List every public link owned by the signed-in user."""
    _require_public_share_owner(request, current_user)
    files = (await db.execute(select(File).where(
        File.user_id == current_user.id,
        File.public_hash.is_not(None),
    ).order_by(desc(File.updated_at)).limit(500))).scalars().all()
    now = datetime.utcnow()
    return [{
        "file_id": item.id,
        "file_name": item.file_name,
        "file_type": item.file_type,
        "file_size": item.file_size,
        "public_hash": item.public_hash,
        "expires_at": item.public_expires_at,
        "expired": bool(item.public_expires_at and item.public_expires_at <= now),
        "password_protected": bool(item.public_password_hash),
        "allow_download": item.public_allow_download,
        "view_limit": item.public_view_limit,
        "view_count": item.public_view_count,
        "created_at": item.updated_at,
    } for item in files]


@router.post("/public-shares/revoke")
@limiter.limit("20/minute")
async def revoke_public_shares(
    payload: PublicShareRevokeBatch,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Revoke selected public links without touching the underlying files."""
    _require_public_share_owner(request, current_user)
    unique_ids = list(dict.fromkeys(payload.file_ids))
    files = (await db.execute(select(File).where(
        File.user_id == current_user.id,
        File.id.in_(unique_ids),
        File.public_hash.is_not(None),
    ))).scalars().all()
    for item in files:
        item.public_hash = None
        item.public_expires_at = None
        item.public_password_hash = None
        item.public_view_limit = None
        item.public_view_count = 0
    if files:
        add_security_event(
            db, "public_links_revoked", user_id=current_user.id, request=request,
            target_type="file", details={"count": len(files), "file_ids": [item.id for item in files]},
        )
        await db.commit()
    return {"revoked": len(files), "file_ids": [item.id for item in files]}


@router.get("/{file_id}", response_model=FileResponse)
async def get_file(
    file_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Get a specific file by ID."""
    result = await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id).options(selectinload(File.watch_progress))
    )
    file = result.scalar_one_or_none()
    
    if not file:
        raise HTTPException(status_code=404, detail="File not found")
    if file.is_hidden:
        require_vault_access(request, current_user)
    
    return FileResponse(**add_urls_to_file(file))


@router.get("/{file_id}/image-neighbors")
async def image_neighbors(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return a small, permission-scoped strip around an image."""
    current = (await db.execute(select(File).where(File.id == file_id).options(selectinload(File.watch_progress)))).scalar_one_or_none()
    if current is None or current.user_id != current_user.id or current.file_type != "image" or current.is_embedded:
        raise HTTPException(status_code=404, detail="عکس پیدا نشد.")
    if current.is_hidden:
        require_vault_access(request, current_user)
    scope = workspace_scope(request)
    conditions = [File.user_id == current_user.id, File.file_type == "image", File.is_embedded.is_(False), File.is_hidden.is_(current.is_hidden)]
    if scope and (scope["folder_ids"] or scope["file_ids"]):
        allowed_folders = getattr(request.state, "workspace_allowed_folder_ids", set())
        if current.id not in scope["file_ids"] and current.folder_id not in allowed_folders:
            raise HTTPException(status_code=404, detail="عکس پیدا نشد.")
        clauses = []
        if scope["file_ids"]:
            clauses.append(File.id.in_(scope["file_ids"]))
        if allowed_folders:
            clauses.append(File.folder_id.in_(allowed_folders))
        conditions.append(or_(*clauses))
    base = select(File).where(*conditions).options(defer(File.search_text), selectinload(File.watch_progress))
    newer = (await db.execute(base.where(or_(File.created_at > current.created_at, and_(File.created_at == current.created_at, File.id > current.id))).order_by(File.created_at.asc(), File.id.asc()).limit(2))).scalars().all()
    older = (await db.execute(base.where(or_(File.created_at < current.created_at, and_(File.created_at == current.created_at, File.id < current.id))).order_by(File.created_at.desc(), File.id.desc()).limit(2))).scalars().all()
    items = [*reversed(newer), current, *older]
    return {"items": [FileResponse(**add_urls_to_file(item)) for item in items]}


@router.put("/{file_id}/description", response_model=FileResponse)
async def update_file_description(
    file_id: int,
    update_data: FileDescriptionUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Persist a caption and verify the committed value before reporting success."""
    file = (await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id)
    )).scalar_one_or_none()
    if file is None:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد.")
    if file.is_hidden and not has_vault_access(request, current_user):
        require_vault_access(request, current_user)

    expected = (update_data.description or "").strip()[:20_000] or None
    file.description = expected
    await db.commit()

    persisted = (await db.execute(
        select(File)
        .where(File.id == file_id, File.user_id == current_user.id)
        .options(selectinload(File.watch_progress))
        .execution_options(populate_existing=True)
    )).scalar_one_or_none()
    if persisted is None or persisted.description != expected:
        logger.error("Description verification failed for file %s", file_id)
        raise HTTPException(status_code=500, detail="توضیحات در دیتابیس تأیید نشد؛ دوباره تلاش کن.")
    return FileResponse(**add_urls_to_file(persisted))


@router.patch("/{file_id}", response_model=FileResponse)
async def update_file(
    file_id: int,
    update_data: FileUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Update file metadata (rename, move to folder)."""
    result = await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id)
    )
    file = result.scalar_one_or_none()
    
    if not file:
        raise HTTPException(status_code=404, detail="File not found")
    if file.is_hidden and not has_vault_access(request, current_user):
        require_vault_access(request, current_user)
    
    # Update fields
    if "lyrics" in update_data.model_fields_set:
        if file.file_type != "audio":
            raise HTTPException(status_code=422, detail="متن آهنگ فقط برای فایل صوتی است.")
        file.custom_lyrics = (update_data.lyrics or "").strip() or None
        file.lyrics_source_url = None
        file.lyrics_lookup_after = datetime.max
    if "artist" in update_data.model_fields_set:
        if file.file_type != "audio":
            raise HTTPException(status_code=422, detail="فقط فایل صوتی خواننده دارد.")
        artist = (update_data.artist or "").strip() or None
        if artist != file.artist and "lyrics" not in update_data.model_fields_set:
            file.lyrics_lookup_after = None
        file.artist = artist
    if update_data.file_name is not None:
        file_name = sanitize_filename(update_data.file_name)
        if file_name != file.file_name and "lyrics" not in update_data.model_fields_set:
            file.lyrics_lookup_after = None
        file.file_name = file_name
    if "description" in update_data.model_fields_set:
        file.description = (update_data.description or "").strip()[:20_000] or None
    if update_data.is_favorite is not None:
        file.is_favorite = update_data.is_favorite
    if update_data.is_pinned is not None:
        file.is_pinned = update_data.is_pinned
    if update_data.is_blurred is not None:
        file.is_blurred = update_data.is_blurred
    if update_data.is_hidden is not None:
        if update_data.is_hidden and not current_user.vault_password_hash:
            raise HTTPException(status_code=409, detail="ابتدا برای گاوصندوق رمز تعیین کن")
        file.pending_review = False
        file.is_hidden = update_data.is_hidden
        if file.is_hidden:
            file.public_hash = None
    if update_data.tags is not None:
        tags: list[str] = []
        for raw in update_data.tags:
            tag = " ".join(str(raw).strip().lstrip("#").split())[:40]
            if tag and tag.casefold() not in {item.casefold() for item in tags}:
                tags.append(tag)
            if len(tags) >= 20:
                break
        file.tags_json = json.dumps(tags, ensure_ascii=False)
    if update_data.folder_id is not None:
        target_id = update_data.folder_id or None
        if target_id is not None:
            target = (await db.execute(select(Folder).where(
                Folder.id == target_id, Folder.user_id == current_user.id
            ))).scalar_one_or_none()
            if target is None:
                raise HTTPException(status_code=404, detail="Destination folder not found")
        file.folder_id = target_id
    
    await db.commit()
    
    # Re-fetch with relationships
    result = await db.execute(
        select(File).where(File.id == file_id).options(selectinload(File.watch_progress))
    )
    file = result.scalar_one()
    
    return FileResponse(**add_urls_to_file(file))


class KashoobLyricsRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2000)


@router.post("/{file_id:int}/lyrics/kashoob")
@limiter.limit("5/minute")
async def attach_kashoob_lyrics(
    file_id: int,
    payload: KashoobLyricsRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    signed_in = getattr(request.state, "signed_in_user", current_user)
    if not settings.can_attach_kashoob_lyrics(signed_in.telegram_id):
        raise HTTPException(status_code=403, detail="دسترسی افزودن متن از کاشوب برای این حساب فعال نیست.")
    owned_audio = (
        File.id == file_id, File.user_id == current_user.id, File.file_type == "audio",
    )
    file = await db.scalar(select(File).where(*owned_audio))
    if file is None:
        raise HTTPException(status_code=404, detail="فایل صوتی پیدا نشد.")
    if file.is_hidden:
        require_vault_access(request, current_user)
    await db.commit()
    source = await load_kashoob_lyrics(payload.url)
    result = await db.execute(
        update(File).where(
            *owned_audio, File.updated_at == file.updated_at, File.is_hidden == file.is_hidden,
            File.folder_id == file.folder_id,
        ).values(custom_lyrics=source.text, lyrics_source_url=source.url, lyrics_lookup_after=datetime.max)
    )
    if not result.rowcount:
        raise HTTPException(status_code=409, detail="فایل در این فاصله تغییر کرد. دوباره تلاش کن.")
    await db.commit()
    return {"source_url": source.url}


@router.delete("/{file_id}")
async def delete_file(
    file_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Delete a file from database and Telegram channel."""
    result = await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id)
    )
    file = result.scalar_one_or_none()
    if file is not None and file.is_hidden:
        require_vault_access(request, current_user)
    
    if not file:
        raise HTTPException(status_code=404, detail="File not found")
    
    # Old Telegram messages may already be gone or belong to a previous storage
    # channel.  Their stale metadata must still be removable from Komod.
    storage_deleted = False
    storage_cleanup_failed = False
    if current_user.delete_storage_files:
        try:
            messages = await unreferenced_storage_messages(db, [file])
            for channel_id, message_ids in messages.items():
                storage_deleted = bool(await delete_from_storage_channel(message_ids, channel_id)) or storage_deleted
            for channel_id, message_ids in (await unreferenced_audio_variant_messages(db, [file])).items():
                await delete_from_storage_channel(message_ids, channel_id)
        except Exception:
            storage_cleanup_failed = True
            logger.warning("Storage cleanup failed for file %s; deleting cabinet record anyway", file.id, exc_info=True)
    
    # Delete from database
    try:
        await db.execute(update(Folder).where(Folder.cover_file_id == file.id).values(cover_file_id=None))
        await db.execute(update(Playlist).where(Playlist.cover_file_id == file.id).values(cover_file_id=None))
        await db.execute(update(Pack).where(Pack.cover_file_id == file.id).values(cover_file_id=None))
        await db.execute(delete(PlaylistItem).where(PlaylistItem.file_id == file.id))
        await db.delete(file)
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("Database deletion failed for file %s", file.id)
        raise HTTPException(status_code=500, detail="حذف فایل از کمد انجام نشد. کد خطا در گزارش سرور ثبت شد.")
    
    return {"message": "File deleted successfully", "deleted_ids": [file_id], "storage_deleted": storage_deleted, "storage_cleanup_failed": storage_cleanup_failed}


@router.post("/batch-delete")
async def batch_delete_files(
    file_ids: list[int],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Delete multiple files."""
    # Fetch all files
    result = await db.execute(
        select(File).where(File.id.in_(file_ids), File.user_id == current_user.id)
    )
    files = result.scalars().all()
    if any(file.is_hidden for file in files):
        require_vault_access(request, current_user)
    if not files:
        return {"message": "No files found to delete"}
    
    # Telegram message ids are only unique inside their own channel.
    if current_user.delete_storage_files:
        messages_by_channel = await unreferenced_storage_messages(db, files)
        audio_messages_by_channel = await unreferenced_audio_variant_messages(db, files)
        for channel_id, msg_ids in messages_by_channel.items():
            for start in range(0, len(msg_ids), 100):
                batch = msg_ids[start:start + 100]
                try:
                    if channel_id is None:
                        await delete_from_storage_channel(batch)
                    else:
                        await delete_from_storage_channel(batch, channel_id)
                except Exception:
                    # A stale Telegram message must not keep the database item
                    # and the whole bulk-delete dialog stuck forever.
                    logger.warning("Could not delete one storage batch", exc_info=True)
        for channel_id, msg_ids in audio_messages_by_channel.items():
            for start in range(0, len(msg_ids), 100):
                try:
                    await delete_from_storage_channel(msg_ids[start:start + 100], channel_id)
                except Exception:
                    logger.warning("Could not delete one audio variant batch", exc_info=True)
    
    # Cover references can exist on old records created before FK cascade rules
    # were installed. Clear them explicitly, then delete in one transaction.
    ids = [file.id for file in files]
    try:
        await db.execute(update(Folder).where(Folder.cover_file_id.in_(ids)).values(cover_file_id=None))
        await db.execute(update(Playlist).where(Playlist.cover_file_id.in_(ids)).values(cover_file_id=None))
        await db.execute(update(Pack).where(Pack.cover_file_id.in_(ids)).values(cover_file_id=None))
        await db.execute(delete(PlaylistItem).where(PlaylistItem.file_id.in_(ids)))
        for file in files:
            await db.delete(file)
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("Batch database deletion failed for files %s", ids)
        raise HTTPException(status_code=500, detail="حذف بعضی فایل‌ها از کمد انجام نشد. کد خطا در گزارش سرور ثبت شد.")
    
    return {"message": f"Deleted {len(files)} files", "deleted_ids": ids, "missing_ids": [item for item in file_ids if item not in set(ids)]}


@router.post("/send-to-telegram")
async def send_files_to_telegram(
    payload: SendToTelegramRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Copy selected stored files to the signed-in user's Telegram chat."""
    unique_ids = list(dict.fromkeys(payload.ids))
    files = (await db.execute(select(File).where(
        File.id.in_(unique_ids), File.user_id == current_user.id,
    ))).scalars().all()
    if not files:
        raise HTTPException(status_code=404, detail="فایلی برای ارسال پیدا نشد.")
    if any(item.is_hidden for item in files):
        require_vault_access(request, current_user)
    signed_in_user = getattr(request.state, "signed_in_user", current_user)
    chat_ids: list[int] = []
    if payload.destination_ids:
        destinations = (await db.execute(select(TelegramDestination).where(
            TelegramDestination.id.in_(payload.destination_ids),
            TelegramDestination.user_id == current_user.id,
            TelegramDestination.enabled.is_(True),
        ))).scalars().all()
        chat_ids = [destination.chat_id for destination in destinations]
    else:
        default_destination = (await db.execute(select(TelegramDestination).where(
            TelegramDestination.user_id == current_user.id,
            TelegramDestination.enabled.is_(True),
            TelegramDestination.is_default.is_(True),
        ))).scalars().first()
        if default_destination is not None:
            chat_ids = [default_destination.chat_id]
    if not chat_ids:
        chat_ids = [signed_in_user.telegram_id]
    by_id = {item.id: item for item in files}
    sent = 0
    failed: list[int] = []
    for file_id in unique_ids:
        item = by_id.get(file_id)
        if item is None:
            failed.append(file_id)
            continue
        try:
            for chat_id in dict.fromkeys(chat_ids):
                await telegram.copy_message_balanced(
                    chat_id=chat_id,
                    from_chat_id=item.storage_channel_id or settings.telegram_storage_channel_id,
                    message_id=item.channel_message_id,
                    caption=item.description or "",
                )
                sent += 1
        except Exception:
            logger.warning("Could not send file %s to Telegram user %s", item.id, signed_in_user.telegram_id, exc_info=True)
            failed.append(item.id)
    if sent == 0:
        raise HTTPException(status_code=502, detail="ارسال فایل‌ها به تلگرام انجام نشد؛ اول یک‌بار ربات را باز کن.")
    return {"sent": sent, "failed": failed}


@router.post("/batch-update")
async def batch_update_files(
    update_data: BatchFileUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Edit descriptions and names for a selected group of files."""
    files = (await db.execute(select(File).where(
        File.id.in_(dict.fromkeys(update_data.ids)), File.user_id == current_user.id
    ))).scalars().all()
    if not files:
        raise HTTPException(status_code=404, detail="No files found")
    if any(file.is_hidden for file in files):
        require_vault_access(request, current_user)
    if update_data.is_hidden and not current_user.vault_password_hash:
        raise HTTPException(status_code=409, detail="ابتدا برای گاوصندوق رمز تعیین کن")
    if update_data.description_mode in {"set", "append"} and update_data.description is None:
        raise HTTPException(status_code=400, detail="Description is required")
    if update_data.rename_mode in {"prefix", "suffix"} and not update_data.rename_value:
        raise HTTPException(status_code=400, detail="Rename value is required")
    if update_data.rename_mode == "replace" and not update_data.rename_search:
        raise HTTPException(status_code=400, detail="Search text is required")

    def clean_tags(values: list[str]) -> list[str]:
        cleaned: list[str] = []
        seen: set[str] = set()
        for raw in values:
            tag = raw.strip()[:40]
            key = tag.casefold()
            if tag and key not in seen:
                cleaned.append(tag)
                seen.add(key)
            if len(cleaned) >= 20:
                break
        return cleaned

    description = (update_data.description or "").strip()[:20_000]
    tags_to_add = clean_tags(update_data.tags_add)
    tags_to_remove = {tag.casefold() for tag in clean_tags(update_data.tags_remove)}
    replacement_tags = clean_tags(update_data.tags_replace) if update_data.tags_replace is not None else None
    def clean_description(value: str | None) -> str | None:
        if not value:
            return None
        cleaned = value
        if update_data.cleanup_links:
            cleaned = re.sub(r"\[([^\]]+)\]\(https?://[^)]+\)", r"\1", cleaned, flags=re.IGNORECASE)
            cleaned = re.sub(r"<a\s+[^>]*href=[\"']https?://[^\"']+[\"'][^>]*>(.*?)</a>", r"\1", cleaned, flags=re.IGNORECASE | re.DOTALL)
            cleaned = re.sub(r"https?://\S+", "", cleaned, flags=re.IGNORECASE)
        if update_data.cleanup_mentions:
            cleaned = re.sub(r"(?<![\w@])@[A-Za-z0-9_]{3,}", "", cleaned)
        if update_data.cleanup_hashtags:
            cleaned = re.sub(r"(?<![\w#])#[^\s#]+", "", cleaned)
        cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
        cleaned = re.sub(r"[ \t]+\n", "\n", cleaned)
        cleaned = re.sub(r"\n[ \t]+", "\n", cleaned)
        cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
        return cleaned[:1024] or None
    for file in files:
        if update_data.is_hidden is not None:
            file.pending_review = False
            file.is_hidden = update_data.is_hidden
            if update_data.is_hidden:
                file.public_hash = None
        if update_data.description_mode == "clear":
            file.description = None
        elif update_data.description_mode == "set":
            file.description = description or None
        elif update_data.description_mode == "append" and description:
            file.description = f"{file.description}\n{description}".strip()[:20_000] if file.description else description
        if update_data.cleanup_links or update_data.cleanup_mentions or update_data.cleanup_hashtags:
            file.description = clean_description(file.description)

        if update_data.rename_mode:
            name = file.file_name
            stem, dot, extension = name.rpartition(".")
            if not dot or not stem:
                stem, extension = name, ""
            if update_data.rename_mode == "prefix":
                stem = f"{update_data.rename_value}{stem}"
            elif update_data.rename_mode == "suffix":
                stem = f"{stem}{update_data.rename_value}"
            else:
                stem = stem.replace(update_data.rename_search or "", update_data.rename_value or "")
            file.file_name = sanitize_filename(f"{stem}.{extension}" if extension else stem)

        if update_data.prefer_text_view is not None and file.file_type in {"image", "video", "audio", "document"}:
            if not update_data.prefer_text_view or (file.description or "").strip():
                file.prefer_text_view = update_data.prefer_text_view
        if replacement_tags is None and not tags_to_add and not tags_to_remove:
            continue
        if replacement_tags is not None:
            tags = list(replacement_tags)
        else:
            try:
                stored_tags = json.loads(file.tags_json or "[]")
                tags = clean_tags(stored_tags if isinstance(stored_tags, list) else [])
            except (TypeError, ValueError, json.JSONDecodeError):
                tags = []
            if tags_to_remove:
                tags = [tag for tag in tags if tag.casefold() not in tags_to_remove]
            existing = {tag.casefold() for tag in tags}
            for tag in tags_to_add:
                if tag.casefold() not in existing and len(tags) < 20:
                    tags.append(tag)
                    existing.add(tag.casefold())
        file.tags_json = json.dumps(tags, ensure_ascii=False)

    await db.commit()
    updated_files = (await db.execute(select(File).where(
        File.id.in_([file.id for file in files]), File.user_id == current_user.id
    ).options(selectinload(File.watch_progress)))).scalars().all()
    return {
        "message": f"Updated {len(updated_files)} files",
        "updated": len(updated_files),
        "files": [FileResponse(**add_urls_to_file(file)) for file in updated_files],
    }


@router.post("/{file_id}/progress")
@router.put("/{file_id}/progress")
async def update_progress(
    file_id: int,
    progress: WatchProgressUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Update watch progress. Supports both POST and PUT."""
    # Check file exists
    result = await db.execute(select(File).where(File.id == file_id, File.user_id == current_user.id))
    file = result.scalar_one_or_none()
    if not file:
        raise HTTPException(status_code=404, detail="File not found")
        
    # Get or create progress
    result = await db.execute(
        select(WatchProgress).where(WatchProgress.file_id == file_id, WatchProgress.user_id == current_user.id)
    )
    watch_progress = result.scalar_one_or_none()
    
    if not watch_progress:
        watch_progress = WatchProgress(
            user_id=current_user.id,
            file_id=file_id,
            position=progress.position,
            duration=int(progress.duration) if progress.duration else None,
            completed=False
        )
        db.add(watch_progress)
    else:
        watch_progress.position = progress.position
        if progress.duration:
             watch_progress.duration = int(progress.duration)
    try:
        player_state = json.loads(current_user.player_state_json or "{}")
    except (TypeError, ValueError, json.JSONDecodeError):
        player_state = {}
    file_ids = player_state.get("file_ids") or []
    current_index = int(player_state.get("current_index", -1))
    if 0 <= current_index < len(file_ids) and file_ids[current_index] == file_id:
        player_state["position"] = progress.position
        player_state["updated_at"] = datetime.utcnow().isoformat()
        current_user.player_state_json = json.dumps(player_state)
        
    await db.commit()
    await db.refresh(watch_progress)
    return watch_progress


@router.get("/{file_id}/progress")
async def get_progress(
    file_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get watch progress for a file."""
    result = await db.execute(
        select(WatchProgress).where(
            WatchProgress.file_id == file_id, 
            WatchProgress.user_id == current_user.id
        )
    )
    progress = result.scalar_one_or_none()
    
    if not progress:
        return {"position": 0, "duration": 0, "completed": False}
    
    return {
        "position": progress.position,
        "duration": progress.duration or 0,
        "completed": progress.completed
    }


@router.post("/{file_id}/share", response_model=FileResponse)
@limiter.limit("20/minute")
async def share_file(
    file_id: int,
    request: Request,
    payload: PublicShareCreate = PublicShareCreate(),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Create or replace a configurable public link for the file."""
    result = await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id).options(selectinload(File.watch_progress))
    )
    file = result.scalar_one_or_none()
    
    if not file:
        raise HTTPException(status_code=404, detail="File not found")
    _require_public_share_owner(request, current_user)
    if file.is_hidden:
        raise HTTPException(status_code=409, detail="فایل مخفی را نمی‌توان عمومی کرد")
    
    # Generate hash if not exists or regenerate
    # Using 16 bytes = 32 hex chars
    file.public_hash = secrets.token_hex(16)
    file.public_expires_at = datetime.utcnow() + timedelta(hours=payload.expires_in_hours) if payload.expires_in_hours else None
    file.public_password_hash = share_password_context.hash(payload.password) if payload.password else None
    file.public_allow_download = payload.allow_download
    file.public_view_limit = payload.view_limit
    file.public_view_count = 0
    add_security_event(
        db, "public_link_created", user_id=current_user.id, request=request,
        target_type="file", target_id=file.id,
        details={"expires": bool(payload.expires_in_hours), "password": bool(payload.password), "download": payload.allow_download, "view_limit": payload.view_limit},
    )
    
    await db.commit()
    
    # Re-fetch with relationships
    result = await db.execute(
        select(File).where(File.id == file_id).options(selectinload(File.watch_progress))
    )
    file = result.scalar_one()
    
    return FileResponse(**add_urls_to_file(file))


@router.delete("/{file_id}/share", response_model=FileResponse)
async def revoke_share(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Revoke the public link for the file."""
    result = await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id).options(selectinload(File.watch_progress))
    )
    file = result.scalar_one_or_none()
    
    if not file:
        raise HTTPException(status_code=404, detail="File not found")
    _require_public_share_owner(request, current_user)
    
    file.public_hash = None
    file.public_expires_at = None
    file.public_password_hash = None
    file.public_view_limit = None
    file.public_view_count = 0
    add_security_event(db, "public_link_revoked", user_id=current_user.id, request=request, target_type="file", target_id=file.id)
    
    await db.commit()
    
    # Re-fetch with relationships
    result = await db.execute(
        select(File).where(File.id == file_id).options(selectinload(File.watch_progress))
    )
    file = result.scalar_one()
    
    return FileResponse(**add_urls_to_file(file))
@router.post("/batch-move")
async def batch_move_files(
    move_data: dict,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Move multiple files to a folder."""
    file_ids = move_data.get("ids", [])
    folder_id = move_data.get("folder_id")
    selected = (await db.execute(select(File).where(
        File.id.in_(file_ids), File.user_id == current_user.id
    ))).scalars().all()
    if any(file.is_hidden for file in selected):
        require_vault_access(request, current_user)
    
    if folder_id == 0:
        folder_id = None
        
    # Verify target folder belongs to user
    if folder_id is not None:
        from ..models import Folder
        folder_check = await db.execute(
            select(Folder).where(Folder.id == folder_id, Folder.user_id == current_user.id)
        )
        if not folder_check.scalar_one_or_none():
            raise HTTPException(status_code=404, detail="Target folder not found")
            
    # Update files
    from sqlalchemy import update
    await db.execute(
        update(File)
        .where(File.id.in_(file_ids), File.user_id == current_user.id)
        .values(folder_id=folder_id)
    )
    
    await db.commit()
    return {"message": f"Moved {len(file_ids)} files"}
