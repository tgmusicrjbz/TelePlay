"""Personal review queue, independent of the current shared workspace."""
import json
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import telegram, speech_review
from ..auth import get_current_user
from ..bot_chat import clear_private_chat
from ..database import get_db
from ..json_fields import load_json_array, load_json_object
from ..models import BotUserState, File, Folder, ProcessingJob, User
from ..services import sanitize_filename, unreferenced_audio_variant_messages, unreferenced_storage_messages

router = APIRouter(prefix="/accounts/bot-inbox", tags=["bot inbox"])


class ReviewPreference(BaseModel):
    app_only: bool


@router.put("/preference")
async def set_preference(change: ReviewPreference, db: AsyncSession = Depends(get_db),
                         current_user: User = Depends(get_current_user)):
    state = await db.get(BotUserState, current_user.id)
    if state is None:
        state = BotUserState(user_id=current_user.id)
        db.add(state)
    state.app_only_review = change.app_only
    await db.commit()
    return change


class ReviewChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[int] = Field(min_length=1)
    action: Literal["edit", "approve", "delete"]
    file_name: str | None = Field(None, max_length=255)
    folder_id: int | None = None
    description: str | None = Field(None, max_length=1024)
    tags: list[str] | None = Field(None, max_length=20)
    tag_mode: Literal["add", "replace", "remove"] = "replace"
    is_favorite: bool | None = None
    is_pinned: bool | None = None
    is_blurred: bool | None = None


def pending(user: User):
    return select(File).where(File.user_id == user.id, File.pending_review.is_(True), File.is_hidden.is_(True))


async def drawer_paths(db, user):
    rows = (await db.scalars(select(Folder).where(
        Folder.user_id == user.id, Folder.is_hidden.is_(False)
    ))).all()
    by_id = {row.id: row for row in rows}
    paths = {}
    for row in rows:
        parts, seen = [], set()
        node = row
        while node and node.id not in seen:
            seen.add(node.id)
            parts.append(node.name)
            if node.parent_id is None:
                paths[row.id] = " / ".join(reversed(parts))
                break
            node = by_id.get(node.parent_id)
    return paths, next((r.id for r in rows if r.is_default and r.id in paths), None)


class SpeechDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stage: Literal["out", "src"]
    choice: Literal["yes", "no"]


async def speech_items(db, user):
    rows = await db.scalars(select(ProcessingJob).where(
        ProcessingJob.kind == speech_review.KIND, ProcessingJob.user_id == user.id,
        ProcessingJob.state.in_(("out", "src")),
    ).order_by(ProcessingJob.created_at.desc()))
    items = []
    for row in rows:
        info = load_json_object(row.payload_json)
        if (info.get("kind") != "stt" or info.get("uid") != user.telegram_id
                or info.get("deadline", 0) <= time.time()):
            continue
        items.append({
            "id": row.id, "stage": row.state, "title": row.title,
            "source_name": info.get("source_name"), "deadline": info["deadline"],
            "auto": row.state == "out" and bool(info.get("auto")),
            "ask_source": row.state == "out" and not info.get("existing") and not info.get("requested"),
        })
    return items


@router.post("/speech/{key}")
async def decide_speech(key: str, decision: SpeechDecision, current_user: User = Depends(get_current_user)):
    result = await speech_review.decide(telegram.tg_client, key, decision.stage,
                                        choice=decision.choice, owner=current_user)
    if result is None:
        raise HTTPException(409, "این درخواست دیگر فعال نیست. صف به‌روز می‌شود.")
    return result


@router.get("/count")
async def count_inbox(db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    files = await db.scalar(pending(current_user).with_only_columns(func.count(File.id)))
    return files + len(await speech_items(db, current_user))


@router.get("")
async def inbox(db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    paths, default = await drawer_paths(db, current_user)
    state = await db.get(BotUserState, current_user.id)
    active = state.upload_drawer_id if state else None
    routing = load_json_object(current_user.incoming_file_routing_json)
    general = paths.get(active) or paths.get(routing.get("folder_id")) or paths.get(default) or "فایل‌های من"
    types = load_json_object(routing.get("types")) if routing.get("mode") == "type" and active not in paths else {}
    files = (await db.scalars(pending(current_user).order_by(File.id.desc()))).all()
    return {
        "speech": await speech_items(db, current_user),
        "active_folder_id": active if active in paths else None,
        "destination": general, "per_type": {k: paths[v] for k, v in types.items() if v in paths},
        "review": state.app_only_review or state.review_uploads if state else True,
        "app_only": state.app_only_review if state else False,
        "storage": str(current_user.storage_channel_id) if current_user.storage_channel_id else None,
        "folders": [{"id": key, "name": value} for key, value in sorted(paths.items(), key=lambda pair: pair[1])],
        "items": [{
            "id": f.id, "file_name": f.file_name, "description": f.description,
            "tags": load_json_array(f.tags_json), "file_type": f.file_type, "file_size": f.file_size,
            "folder_id": f.folder_id, "is_favorite": f.is_favorite, "is_pinned": f.is_pinned,
            "is_blurred": f.is_blurred, "mime_type": f.mime_type,
            "text": f.search_text if f.file_type == "text" else None,
        } for f in files],
    }


def changed_tags(file, change):
    tags = [tag.strip().lstrip("#").strip() for tag in change.tags]
    if any(not tag or len(tag) > 64 for tag in tags):
        raise HTTPException(422, "هر تگ باید بین ۱ تا ۶۴ نویسه باشد.")
    current = load_json_array(file.tags_json)
    if change.tag_mode == "add":
        tags = current + tags
    elif change.tag_mode == "remove":
        removed = {t.casefold() for t in tags}
        tags = [t for t in current if t.casefold() not in removed]
    unique = {}
    for tag in tags:
        unique.setdefault(tag.casefold(), tag)
    if len(unique) > 20:
        raise HTTPException(422, "هر فایل حداکثر ۲۰ تگ می‌پذیرد.")
    return json.dumps(list(unique.values()), ensure_ascii=False)


@router.post("")
async def review(change: ReviewChange, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    ids = set(change.ids)
    files = list(await db.scalars(pending(current_user).where(File.id.in_(ids)).order_by(File.id).with_for_update()))
    if len(files) != len(ids):
        raise HTTPException(409, "صف تغییر کرده است. آن را تازه کن و دوباره انتخاب کن.")
    if change.action == "delete":
        await db.execute(delete(File).where(File.user_id == current_user.id, File.id.in_(ids), File.pending_review.is_(True)))
        cleanup = []
        if current_user.delete_storage_files:
            for offset in range(0, len(files), 100):
                batch = files[offset:offset + 100]
                for lookup in (unreferenced_storage_messages, unreferenced_audio_variant_messages):
                    cleanup.extend((await lookup(db, batch)).items())
        await db.commit()
        failed = False
        for channel, messages in cleanup:
            if not await telegram.delete_from_storage_channel(messages, channel):
                failed = True
        return {"count": len(files), "cleanup_failed": failed}

    paths, _ = await drawer_paths(db, current_user)
    if change.folder_id is not None and change.folder_id not in paths:
        raise HTTPException(422, "کشوی انتخابی در دسترس نیست.")
    if change.file_name is not None:
        name = change.file_name.strip()
        if len(files) != 1 or not name or sanitize_filename(name) != name:
            raise HTTPException(422, "نام معتبر را برای یک فایل وارد کن.")
        files[0].file_name = name
    for file in files:
        if "description" in change.model_fields_set:
            file.description = (change.description or "").strip() or None
        if change.tags is not None:
            file.tags_json = changed_tags(file, change)
        for field in ("folder_id", "is_favorite", "is_pinned", "is_blurred"):
            value = getattr(change, field)
            if value is not None:
                setattr(file, field, value)
        if change.action == "approve":
            if file.folder_id is not None and file.folder_id not in paths:
                raise HTTPException(422, "برای فایل‌های بدون مقصد معتبر یک کشو انتخاب کن.")
            file.pending_review = file.is_hidden = False
    await db.commit()
    return {"count": len(files)}


@router.post("/clear-chat")
async def clear_chat(current_user: User = Depends(get_current_user)):
    try:
        return await clear_private_chat(telegram.tg_client, current_user.telegram_id)
    except ValueError as exc:
        raise HTTPException(503, str(exc)) from exc
