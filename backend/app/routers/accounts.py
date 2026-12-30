"""Account switching, shared spaces and administrator controls."""
import json
import hashlib
import re
import secrets
import time
from datetime import date, datetime, time as datetime_time, timedelta

from fastapi import APIRouter, Body, Depends, File as FormFile, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from passlib.context import CryptContext
from pyrogram.enums import ChatMemberStatus, ChatType
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..auth import create_vault_token, get_current_user, require_vault_access
from ..config import get_settings
from ..database import get_db
from ..json_fields import load_json_array, load_json_object
from ..visual_defaults import VisualDefaults
from ..models import AppSetting, AuthSession, BotUserState, File, FileActivity, Folder, GroupCabinet, Pack, PackItem, Playlist, PlaylistItem, ProcessingJob, SecurityEvent, SourceMonitor, TTSUsage, TelegramFileLinkUsage, User, WatchRoom, WorkspaceGrant
from ..performance import timing_summary
from ..schemas import AccountPreferences, AccountPreferencesUpdate, AdminHealthResponse, AdminStatsResponse, AdminUserCreate, AdminUserResponse, AdminUserUpdate, SavedFilter, SavedFiltersUpdate, ServiceHealthItem, StorageChannelItem, StorageChannelResponse, StorageChannelUpdate, StuckJobResponse, TagBatchDelete, TagDefinitionResponse, TagSettingsResponse, TagSettingsUpdate, VaultPasswordRequest, VaultStatus, VaultTokenResponse, WorkspaceGrantCreate, WorkspaceResponse
from .. import telegram
from ..audit import add_security_event
from ..build_info import get_build_info
from ..services import sanitize_filename

router = APIRouter(tags=["Accounts"])
settings = get_settings()
vault_password_context = CryptContext(schemes=["pbkdf2_sha256"], pbkdf2_sha256__default_rounds=600_000, deprecated="auto")
limiter = Limiter(key_func=get_remote_address)

PROFILE_PHOTO_TYPES = {"image/jpeg", "image/png", "image/webp"}
PROFILE_PHOTO_MAX_BYTES = 3 * 1024 * 1024


@router.patch("/accounts/profile")
async def update_display_name(
    display_name: str = Body(..., embed=True, min_length=1, max_length=80),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    name = " ".join(display_name.split())
    if not name:
        raise HTTPException(status_code=422, detail="نام نمایشی نمی‌تواند خالی باشد.")
    current_user.display_name = name
    await db.commit()
    return {"display_name": name}


@router.get("/accounts/profile-photo")
async def profile_photo(current_user: User = Depends(get_current_user)):
    if not current_user.profile_photo:
        raise HTTPException(status_code=404, detail="عکس پروفایل ثبت نشده است.")
    return Response(
        content=current_user.profile_photo,
        media_type=current_user.profile_photo_mime or "image/jpeg",
        headers={"Cache-Control": "private, no-cache"},
    )


@router.post("/accounts/profile-photo")
async def update_profile_photo(
    upload: UploadFile = FormFile(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    mime = (upload.content_type or "").lower()
    if mime not in PROFILE_PHOTO_TYPES:
        raise HTTPException(status_code=415, detail="عکس باید JPEG، PNG یا WebP باشد.")
    content = await upload.read(PROFILE_PHOTO_MAX_BYTES + 1)
    if not content:
        raise HTTPException(status_code=400, detail="فایل عکس خالی است.")
    if len(content) > PROFILE_PHOTO_MAX_BYTES:
        raise HTTPException(status_code=413, detail="حجم عکس پروفایل نباید بیشتر از ۳ مگابایت باشد.")
    current_user.profile_photo = content
    current_user.profile_photo_mime = mime
    current_user.profile_photo_updated_at = datetime.utcnow()
    await db.commit()
    return {"has_profile_photo": True, "profile_photo_updated_at": current_user.profile_photo_updated_at}


@router.delete("/accounts/profile-photo", status_code=204)
async def delete_profile_photo(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    current_user.profile_photo = None
    current_user.profile_photo_mime = None
    current_user.profile_photo_updated_at = None
    await db.commit()
    return None


@router.get("/accounts/security-events")
async def security_events(
    limit: int = 30,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Return a compact, user-owned audit trail without exposing stored secrets."""
    safe_limit = max(1, min(limit, 100))
    events = (await db.execute(select(SecurityEvent).where(
        SecurityEvent.user_id == current_user.id,
    ).order_by(SecurityEvent.created_at.desc()).limit(safe_limit))).scalars().all()
    return [{
        "id": item.id,
        "event_type": item.event_type,
        "success": item.success,
        "suspicious": item.suspicious,
        "target_type": item.target_type,
        "ip_address": item.ip_address,
        "device": item.user_agent,
        "created_at": item.created_at,
    } for item in events]


@router.delete("/accounts/security-events")
async def clear_security_events(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await db.execute(delete(SecurityEvent).where(SecurityEvent.user_id == current_user.id))
    await db.commit()
    return {"cleared": True}


@router.get("/accounts/export")
async def export_account_data(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Download a portable metadata backup. Passwords, tokens and API keys are excluded."""
    folders = (await db.execute(select(Folder).where(Folder.user_id == current_user.id).order_by(Folder.id))).scalars().all()
    files = (await db.execute(select(File).where(File.user_id == current_user.id).order_by(File.id))).scalars().all()
    playlists = (await db.execute(select(Playlist).where(
        Playlist.user_id == current_user.id,
        Playlist.group_chat_id.is_(None),
    ).options(selectinload(Playlist.items).selectinload(PlaylistItem.file)).order_by(Playlist.position, Playlist.id))).scalars().all()
    packs = (await db.execute(select(Pack).where(
        Pack.user_id == current_user.id,
    ).options(selectinload(Pack.items).selectinload(PackItem.file), selectinload(Pack.cover_file)).order_by(Pack.position, Pack.id))).scalars().all()

    def parsed(value: str | None, fallback):
        try:
            return json.loads(value or "")
        except (TypeError, ValueError, json.JSONDecodeError):
            return fallback

    payload = {
        "format": "komod-account-export",
        "version": 1,
        "exported_at": datetime.utcnow().isoformat() + "Z",
        "account": {
            "telegram_id": current_user.telegram_id,
            "username": current_user.username,
            "display_name": current_user.display_name,
        },
        "preferences": {
            "delete_storage_files": current_user.delete_storage_files,
            "youtube_caption_template": current_user.youtube_caption_template,
            "instagram_caption_template": current_user.instagram_caption_template,
            "show_file_tags": current_user.show_file_tags,
            "file_tag_limit": current_user.file_tag_limit,
            "tag_settings": parsed(current_user.tag_settings_json, []),
            "saved_filters": parsed(current_user.saved_filters_json, []),
            "tts_settings": parsed(current_user.tts_settings_json, {}),
        },
        "folders": [{
            "id": item.id, "parent_id": item.parent_id, "name": item.name,
            "description": item.description, "color": item.color, "icon": item.icon,
            "is_favorite": item.is_favorite, "is_pinned": item.is_pinned,
            "is_hidden": item.is_hidden, "is_default": item.is_default,
        } for item in folders],
        "files": [{
            "file_unique_id": item.file_unique_id, "folder_id": item.folder_id,
            "file_name": item.file_name, "description": item.description,
            "tags": parsed(item.tags_json, []), "file_type": item.file_type,
            "file_size": item.file_size, "duration": item.duration,
            "is_favorite": item.is_favorite, "is_pinned": item.is_pinned,
            "is_hidden": item.is_hidden, "created_at": item.created_at.isoformat(),
        } for item in files],
        "playlists": [{
            "name": item.name, "description": item.description, "position": item.position,
            "items": [entry.file.file_unique_id for entry in item.items if entry.file],
        } for item in playlists],
        "packs": [{
            "name": item.name, "description": item.description, "position": item.position,
            "parent_folder_id": item.parent_folder_id,
            "hide_member_files": item.hide_member_files,
            "cover_file_unique_id": item.cover_file.file_unique_id if item.cover_file else None,
            "items": [entry.file.file_unique_id for entry in item.items if entry.file],
        } for item in packs],
    }
    content = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
    return Response(
        content=content, media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="komod-backup-{current_user.telegram_id}.json"'},
    )


@router.post("/accounts/import")
@limiter.limit("5/hour")
async def import_account_data(
    request: Request,
    payload: dict = Body(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Safely merge settings and metadata from a Komod export into the current account."""
    if payload.get("format") != "komod-account-export" or payload.get("version") != 1:
        raise HTTPException(status_code=422, detail="این فایل نسخهٔ پشتیبان معتبر کمد نیست.")
    raw_folders = payload.get("folders") if isinstance(payload.get("folders"), list) else []
    raw_files = payload.get("files") if isinstance(payload.get("files"), list) else []
    raw_playlists = payload.get("playlists") if isinstance(payload.get("playlists"), list) else []
    raw_packs = payload.get("packs") if isinstance(payload.get("packs"), list) else []
    if len(raw_folders) > 5_000 or len(raw_files) > 100_000 or len(raw_playlists) > 2_000 or len(raw_packs) > 2_000:
        raise HTTPException(status_code=413, detail="نسخهٔ پشتیبان بیش از حد بزرگ است.")

    preferences = payload.get("preferences") if isinstance(payload.get("preferences"), dict) else {}
    if "delete_storage_files" in preferences:
        current_user.delete_storage_files = bool(preferences["delete_storage_files"])
    for field in ("youtube_caption_template", "instagram_caption_template"):
        value = preferences.get(field)
        if isinstance(value, str) and len(value) <= 1000:
            setattr(current_user, field, value.strip())
    current_user.show_file_tags = bool(preferences.get("show_file_tags", current_user.show_file_tags))
    current_user.file_tag_limit = max(1, min(int(preferences.get("file_tag_limit", current_user.file_tag_limit) or 2), 6))
    tag_settings = preferences.get("tag_settings")
    if isinstance(tag_settings, list):
        current_user.tag_settings_json = json.dumps(clean_tag_definitions(tag_settings), ensure_ascii=False)
    saved_filters = preferences.get("saved_filters")
    if isinstance(saved_filters, list):
        current_user.saved_filters_json = json.dumps(clean_saved_filters(saved_filters), ensure_ascii=False)
    tts_settings = preferences.get("tts_settings")
    if isinstance(tts_settings, dict):
        # Preferences contain no API keys; unknown values remain bounded by JSON size.
        encoded_tts = json.dumps(tts_settings, ensure_ascii=False)
        if len(encoded_tts) <= 50_000:
            current_user.tts_settings_json = encoded_tts

    folders = (await db.execute(select(Folder).where(Folder.user_id == current_user.id))).scalars().all()
    folder_by_key = {(item.parent_id, item.name.casefold()): item for item in folders}
    folder_map: dict[int, int] = {}
    pending = [item for item in raw_folders if isinstance(item, dict) and str(item.get("id", "")).isdigit()]
    created_folders = 0
    for _ in range(len(pending) + 1):
        progressed = False
        for item in list(pending):
            old_id = int(item["id"])
            old_parent = item.get("parent_id")
            if old_parent is not None and str(old_parent).isdigit() and int(old_parent) not in folder_map:
                continue
            parent_id = folder_map.get(int(old_parent)) if old_parent is not None and str(old_parent).isdigit() else None
            name = str(item.get("name") or "کشوی بازیابی‌شده").strip()[:255]
            key = (parent_id, name.casefold())
            folder = folder_by_key.get(key)
            if folder is None:
                folder = Folder(user_id=current_user.id, parent_id=parent_id, name=name)
                db.add(folder); await db.flush()
                folder_by_key[key] = folder
                created_folders += 1
            folder.description = str(item.get("description") or "").strip()[:2_000] or None
            color = str(item.get("color") or "")
            folder.color = color.lower() if len(color) == 7 and color.startswith("#") and all(char in "0123456789abcdefABCDEF" for char in color[1:]) else None
            folder.icon = str(item.get("icon") or "").strip()[:16] or None
            folder.is_favorite = bool(item.get("is_favorite"))
            folder.is_pinned = bool(item.get("is_pinned"))
            folder.is_hidden = bool(item.get("is_hidden")) and bool(current_user.vault_password_hash)
            folder_map[old_id] = folder.id
            pending.remove(item); progressed = True
        if not pending or not progressed:
            break

    files = (await db.execute(select(File).where(File.user_id == current_user.id))).scalars().all()
    files_by_unique = {item.file_unique_id: item for item in files}
    restored_files = 0
    for item in raw_files:
        if not isinstance(item, dict):
            continue
        file = files_by_unique.get(str(item.get("file_unique_id") or ""))
        if file is None:
            continue
        file.file_name = sanitize_filename(str(item.get("file_name") or file.file_name))
        file.description = str(item.get("description") or "").strip()[:10_000] or None
        tags = []
        for value in item.get("tags", []) if isinstance(item.get("tags"), list) else []:
            tag = " ".join(str(value).strip().lstrip("#").split())[:40]
            if tag and tag.casefold() not in {current.casefold() for current in tags}:
                tags.append(tag)
            if len(tags) >= 20:
                break
        file.tags_json = json.dumps(tags, ensure_ascii=False)
        old_folder = item.get("folder_id")
        if old_folder is None:
            file.folder_id = None
        elif str(old_folder).isdigit() and int(old_folder) in folder_map:
            file.folder_id = folder_map[int(old_folder)]
        file.is_favorite = bool(item.get("is_favorite"))
        file.is_pinned = bool(item.get("is_pinned"))
        file.is_hidden = bool(item.get("is_hidden")) and bool(current_user.vault_password_hash)
        restored_files += 1

    playlists = (await db.execute(select(Playlist).where(Playlist.user_id == current_user.id, Playlist.group_chat_id.is_(None)))).scalars().all()
    playlist_by_name = {item.name.casefold(): item for item in playlists}
    playlist_entries: dict[int, list[PlaylistItem]] = {item.id: [] for item in playlists}
    if playlists:
        entries = (await db.execute(select(PlaylistItem).where(
            PlaylistItem.playlist_id.in_([item.id for item in playlists]),
        ).order_by(PlaylistItem.position))).scalars().all()
        for entry in entries:
            playlist_entries.setdefault(entry.playlist_id, []).append(entry)
    restored_playlists = 0
    for raw in raw_playlists:
        if not isinstance(raw, dict):
            continue
        name = str(raw.get("name") or "").strip()[:255]
        if not name:
            continue
        playlist = playlist_by_name.get(name.casefold())
        if playlist is None:
            playlist = Playlist(user_id=current_user.id, name=name, position=len(playlist_by_name))
            db.add(playlist); await db.flush()
            playlist_by_name[name.casefold()] = playlist
            playlist_entries[playlist.id] = []
        playlist.description = str(raw.get("description") or "").strip()[:2_000] or None
        existing_counts: dict[int, int] = {}
        current_entries = playlist_entries.get(playlist.id, [])
        for entry in current_entries:
            existing_counts[entry.file_id] = existing_counts.get(entry.file_id, 0) + 1
        desired_counts: dict[int, int] = {}
        position = max((entry.position for entry in current_entries), default=-1) + 1
        for unique_id in raw.get("items", []) if isinstance(raw.get("items"), list) else []:
            file = files_by_unique.get(str(unique_id))
            if file is None or file.file_type not in {"audio", "video"}:
                continue
            desired_counts[file.id] = desired_counts.get(file.id, 0) + 1
            if desired_counts[file.id] <= existing_counts.get(file.id, 0):
                continue
            entry = PlaylistItem(playlist_id=playlist.id, file_id=file.id, position=position)
            db.add(entry)
            current_entries.append(entry)
            position += 1
        restored_playlists += 1

    packs = (await db.execute(select(Pack).where(Pack.user_id == current_user.id))).scalars().all()
    pack_by_key = {(item.parent_folder_id, item.name.casefold()): item for item in packs}
    restored_packs = 0
    for raw in raw_packs:
        if not isinstance(raw, dict):
            continue
        name = str(raw.get("name") or "").strip()[:255]
        if not name:
            continue
        old_parent = raw.get("parent_folder_id")
        parent_id = folder_map.get(int(old_parent)) if str(old_parent).isdigit() else None
        key = (parent_id, name.casefold())
        pack = pack_by_key.get(key)
        if pack is None:
            pack = Pack(user_id=current_user.id, parent_folder_id=parent_id, name=name, position=len(pack_by_key))
            db.add(pack); await db.flush(); pack_by_key[key] = pack
        pack.description = str(raw.get("description") or "").strip()[:2_000] or None
        pack.hide_member_files = bool(raw.get("hide_member_files", False))
        cover = files_by_unique.get(str(raw.get("cover_file_unique_id") or ""))
        pack.cover_file_id = cover.id if cover and cover.file_type == "image" else None
        current_items = (await db.execute(select(PackItem).where(PackItem.pack_id == pack.id))).scalars().all()
        existing_ids = {entry.file_id for entry in current_items}
        position = max((entry.position for entry in current_items), default=-1) + 1
        for unique_id in raw.get("items", []) if isinstance(raw.get("items"), list) else []:
            file = files_by_unique.get(str(unique_id))
            if file is None or file.id in existing_ids:
                continue
            db.add(PackItem(pack_id=pack.id, file_id=file.id, position=position))
            existing_ids.add(file.id); position += 1
        restored_packs += 1

    add_security_event(
        db, "account_backup_restored", user_id=current_user.id, request=request,
        target_type="account", target_id=current_user.id,
        details={"folders_created": created_folders, "files_restored": restored_files, "playlists": restored_playlists, "packs": restored_packs},
    )
    await db.commit()
    return {
        "folders_created": created_folders,
        "folders_skipped": len(pending),
        "files_restored": restored_files,
        "playlists_restored": restored_playlists,
        "packs_restored": restored_packs,
    }


def user_name(user: User) -> str:
    return user.display_name or " ".join(filter(None, [user.first_name, user.last_name])) or user.username or f"کاربر {user.telegram_id}"


def grant_scope(grant: WorkspaceGrant) -> dict[str, list[int]]:
    raw = load_json_object(grant.scope_json)
    raw_folder_ids = raw.get("folder_ids") if isinstance(raw.get("folder_ids"), list) else []
    raw_file_ids = raw.get("file_ids") if isinstance(raw.get("file_ids"), list) else []
    return {
        "folder_ids": [int(value) for value in raw_folder_ids[:5000] if str(value).isdigit()],
        "file_ids": [int(value) for value in raw_file_ids[:100000] if str(value).isdigit()],
    }


def workspace_response(user: User, permission: str, grant: WorkspaceGrant | None = None) -> WorkspaceResponse:
    scope = grant_scope(grant) if grant else {"folder_ids": [], "file_ids": []}
    return WorkspaceResponse(user_id=user.id, telegram_id=user.telegram_id, name=user_name(user), username=user.username, permission=permission, **scope)


def clean_tag_definitions(raw_tags, *, validate=False) -> list[dict]:
    definitions = {}
    for entry in raw_tags:
        item = entry.model_dump() if hasattr(entry, "model_dump") else entry
        if not isinstance(item, dict):
            continue
        name = " ".join(str(item.get("name", "")).strip().lstrip("#").split())[:40]
        color = str(item.get("color", "#a855f7")).lower()
        category = str(item.get("category", "")).strip()[:40]
        parent = str(item.get("parent") or "").strip()[:40]
        key = name.casefold()
        if not name or key in definitions:
            if validate:
                raise HTTPException(422, "نام تگ خالی یا تکراری است.")
            continue
        # Older clients saved the entire discovery list on every settings change.
        # Keep customized entries and let users reclaim unmodified suggestions.
        manual = item.get("manual", bool(category or parent or color != automatic_tag_color(name)))
        definitions[key] = dict(name=name, color=color, category=category, parent=parent,
                                hidden=item.get("hidden") is True, manual=manual is True)
        if len(definitions) == 1000:
            break
    resolved = set()
    for key, item in definitions.items():
        chain = set()
        cursor = key
        while cursor and cursor not in resolved:
            if cursor in chain or cursor not in definitions:
                if validate:
                    raise HTTPException(422, "تگ والد نامعتبر است یا چرخه می‌سازد.")
                definitions[last]["parent"] = ""
                break
            chain.add(cursor)
            last = cursor
            cursor = definitions[cursor]["parent"].casefold()
        resolved.update(chain)
    for item in definitions.values():
        if item["parent"]:
            parent = definitions[item["parent"].casefold()]
            item["parent"] = parent["name"]
            parent["manual"] = True
    return list(definitions.values())


def automatic_tag_color(name: str) -> str:
    """Return a stable readable color for tags first created on a file."""
    palette = ("#a855f7", "#3b82f6", "#06b6d4", "#14b8a6", "#22c55e", "#eab308", "#f97316", "#ec4899")
    digest = hashlib.sha256(name.casefold().encode("utf-8")).digest()
    return palette[digest[0] % len(palette)]


def clean_tag_exclusions(raw_tags) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in raw_tags if isinstance(raw_tags, list) else []:
        name = " ".join(str(value).strip().lstrip("#").split())[:40]
        key = name.casefold()
        if name and key not in seen:
            result.append(name)
            seen.add(key)
    return result[:1000]


@router.get("/accounts/tags", response_model=TagSettingsResponse)
async def get_tag_settings(current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    try:
        stored = json.loads(current_user.tag_settings_json or "[]")
        definitions = clean_tag_definitions(stored if isinstance(stored, list) else [])
    except (TypeError, ValueError, json.JSONDecodeError):
        definitions = []
    try:
        excluded_tags = clean_tag_exclusions(json.loads(current_user.tag_exclusions_json or "[]"))
    except (TypeError, ValueError, json.JSONDecodeError):
        excluded_tags = []
    counts = {item["name"].casefold(): 0 for item in definitions}
    discovered: dict[str, str] = {}
    rows = (await db.execute(select(File.tags_json, func.count()).where(
        File.user_id == current_user.id, File.tags_json != "[]",
    ).group_by(File.tags_json).order_by(func.min(File.id)))).all()
    for raw, occurrences in rows:
        try:
            values = json.loads(raw or "[]")
        except (TypeError, ValueError, json.JSONDecodeError):
            values = []
        unique: dict[str, str] = {}
        for raw_tag in values:
            name = " ".join(str(raw_tag).strip().lstrip("#").split())[:40]
            if name:
                unique.setdefault(name.casefold(), name)
        for key, name in unique.items():
            discovered.setdefault(key, name)
            counts[key] = counts.get(key, 0) + occurrences
    configured = {item["name"].casefold() for item in definitions}
    for key, name in sorted(discovered.items(), key=lambda item: item[1].casefold()):
        if key not in configured and len(definitions) < 1000:
            definitions.append({"name": name, "color": automatic_tag_color(name), "category": "", "manual": False})
            configured.add(key)
    show_tags = current_user.show_file_tags
    limit = max(1, min(current_user.file_tag_limit or 2, 6))
    # Keep explicit choices, including a deliberate return to the original defaults.
    if not show_tags and limit == 2 and not current_user.tag_settings_json.strip(" []"):
        row = await db.get(AppSetting, VISUAL_DEFAULTS)
        if row and not await db.get(AppSetting, f"tag_display_selected:{current_user.id}"):
            defaults = json.loads(row.value)
            show_tags = defaults.get("showTags", show_tags)
            limit = defaults.get("tagLimit", limit)
    return TagSettingsResponse(
        tags=[TagDefinitionResponse(**item, file_count=counts.get(item["name"].casefold(), 0)) for item in definitions],
        excluded_tags=excluded_tags,
        show_file_tags=show_tags,
        display_limit=limit,
    )


@router.put("/accounts/tags", response_model=TagSettingsResponse)
async def update_tag_settings(payload: TagSettingsUpdate, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    definitions = clean_tag_definitions(payload.tags, validate=True)
    if payload.rename:
        previous = payload.rename.previous.casefold()
        target = next((t["name"] for t in definitions if t["name"] == payload.rename.name), None)
        if not target or any(t["name"].casefold() == previous and t["name"] != target for t in definitions):
            raise HTTPException(422, "نام جدید تگ معتبر نیست.")
        files = await db.stream_scalars(select(File).where(File.user_id == current_user.id, File.tags_json != "[]"))
        async for file in files:
            values = load_json_array(file.tags_json)
            updated = [target if str(tag).casefold() == previous else tag for tag in values]
            if values != updated:
                file.tags_json = json.dumps(list(dict.fromkeys(updated)), ensure_ascii=False)
    current_user.tag_settings_json = json.dumps(definitions, ensure_ascii=False)
    current_user.tag_exclusions_json = json.dumps(clean_tag_exclusions(payload.excluded_tags), ensure_ascii=False)
    current_user.show_file_tags = payload.show_file_tags
    current_user.file_tag_limit = payload.display_limit
    await db.merge(AppSetting(key=f"tag_display_selected:{current_user.id}", value="1"))
    await db.commit()
    return await get_tag_settings(current_user, db)


async def _delete_tag_definitions(names: list[str], current_user: User, db: AsyncSession) -> TagSettingsResponse:
    """Delete tag definitions and remove them from every owned file in one pass."""
    keys = {" ".join(name.strip().lstrip("#").split())[:40].casefold() for name in names}
    keys.discard("")
    if not keys:
        raise HTTPException(status_code=400, detail="حداقل یک تگ معتبر انتخاب کن.")
    try:
        stored = json.loads(current_user.tag_settings_json or "[]")
    except (TypeError, ValueError, json.JSONDecodeError):
        stored = []
    definitions = [item for item in clean_tag_definitions(stored if isinstance(stored, list) else []) if item["name"].casefold() not in keys]
    for item in definitions:
        if item["parent"].casefold() in keys:
            item["parent"] = ""
    current_user.tag_settings_json = json.dumps(definitions, ensure_ascii=False)
    from ..caption_metadata import remove_tags_from_caption
    files = (await db.execute(select(File).where(File.user_id == current_user.id))).scalars().all()
    for file in files:
        try:
            tags = json.loads(file.tags_json or "[]")
        except (TypeError, ValueError, json.JSONDecodeError):
            tags = []
        cleaned = [tag for tag in tags if str(tag).strip().lstrip("#").casefold() not in keys]
        if cleaned != tags:
            file.tags_json = json.dumps(cleaned, ensure_ascii=False)
        cleaned_description = remove_tags_from_caption(file.description, keys)
        if cleaned_description != file.description:
            file.description = cleaned_description
    await db.commit()
    return await get_tag_settings(current_user, db)


@router.get("/accounts/tags/captions")
async def caption_tags(current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    from ..caption_metadata import extract_tags_from_caption
    descriptions = await db.stream_scalars(select(File.description).where(
        File.user_id == current_user.id, File.is_hidden.is_(False), File.description.is_not(None),
    ).execution_options(yield_per=200))
    tags = {}
    async for description in descriptions:
        for name in extract_tags_from_caption(description, limit=None):
            item = tags.setdefault(name.casefold(), {"name": name, "count": 0})
            item["count"] += 1
    return sorted(tags.values(), key=lambda item: (-item["count"], item["name"]))


@router.post("/accounts/tags/captions/remove")
async def remove_caption_tags(payload: TagBatchDelete, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    from ..caption_metadata import remove_tags_from_caption
    keys = set(clean_tag_exclusions(payload.names))
    if not keys:
        raise HTTPException(422, "حداقل یک تگ معتبر انتخاب کن.")
    files = await db.stream_scalars(select(File).where(
        File.user_id == current_user.id, File.is_hidden.is_(False), File.description.is_not(None),
    ).execution_options(yield_per=200))
    count = 0
    async for file in files:
        cleaned = remove_tags_from_caption(file.description, keys)
        if cleaned != file.description:
            file.description = cleaned
            count += 1
    await db.commit()
    return {"updated": count}


@router.delete("/accounts/tags/{tag_name}", response_model=TagSettingsResponse)
async def delete_tag_definition(tag_name: str, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    return await _delete_tag_definitions([tag_name], current_user, db)


@router.post("/accounts/tags/delete-batch", response_model=TagSettingsResponse)
async def delete_tag_definitions_batch(payload: TagBatchDelete, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    return await _delete_tag_definitions(payload.names, current_user, db)


@router.get("/accounts/workspaces", response_model=list[WorkspaceResponse])
async def list_workspaces(current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    grants = (await db.execute(select(WorkspaceGrant, User).join(User, User.id == WorkspaceGrant.owner_user_id).where(
        WorkspaceGrant.member_user_id == current_user.id, User.is_active.is_(True)
    ))).all()
    result = [workspace_response(current_user, "owner")]
    result.extend(workspace_response(owner, grant.permission, grant) for grant, owner in grants)
    return result


def clean_saved_filters(raw_filters) -> list[dict]:
    result: list[dict] = []
    seen: set[str] = set()
    for raw in raw_filters if isinstance(raw_filters, list) else []:
        if not isinstance(raw, dict):
            continue
        try:
            item = SavedFilter.model_validate(raw).model_dump()
        except ValueError:
            continue
        if item["id"] in seen:
            continue
        seen.add(item["id"])
        item["name"] = " ".join(item["name"].split())
        item["file_types"] = list(dict.fromkeys(item["file_types"]))
        result.append(item)
        if len(result) >= 20:
            break
    return result


@router.get("/accounts/saved-filters", response_model=list[SavedFilter])
async def get_saved_filters(current_user: User = Depends(get_current_user)):
    try:
        raw = json.loads(current_user.saved_filters_json or "[]")
    except (TypeError, ValueError, json.JSONDecodeError):
        raw = []
    return clean_saved_filters(raw)


@router.put("/accounts/saved-filters", response_model=list[SavedFilter])
async def update_saved_filters(
    payload: SavedFiltersUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    filters = clean_saved_filters([item.model_dump() for item in payload.filters])
    current_user.saved_filters_json = json.dumps(filters, ensure_ascii=False)
    await db.commit()
    return filters


@router.get("/accounts/grants", response_model=list[WorkspaceResponse])
async def list_grants(current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(WorkspaceGrant, User).join(User, User.id == WorkspaceGrant.member_user_id).where(
        WorkspaceGrant.owner_user_id == current_user.id
    ))).all()
    return [workspace_response(member, grant.permission, grant) for grant, member in rows]


@router.post("/accounts/grants", response_model=WorkspaceResponse)
@limiter.limit("20/hour")
async def grant_workspace(request: Request, payload: WorkspaceGrantCreate, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    identifier = (payload.identifier or "").strip().lstrip("@")
    if payload.telegram_id is not None:
        member_query = select(User).where(User.telegram_id == payload.telegram_id)
    elif identifier:
        member_query = select(User).where(func.lower(User.username) == identifier.lower())
    else:
        raise HTTPException(status_code=400, detail="آیدی عددی یا نام کاربری تلگرام را وارد کن.")
    member = (await db.execute(member_query.where(User.is_active.is_(True)))).scalar_one_or_none()
    if member is None:
        raise HTTPException(status_code=404, detail="این کاربر باید حداقل یک بار وارد کمد شده باشد.")
    if member.id == current_user.id:
        raise HTTPException(status_code=400, detail="فضای خودت از قبل در دسترس است.")
    folder_ids = sorted(set(payload.folder_ids))
    file_ids = sorted(set(payload.file_ids))
    if folder_ids:
        valid_folders = set((await db.execute(select(Folder.id).where(Folder.user_id == current_user.id, Folder.id.in_(folder_ids)))).scalars().all())
        if valid_folders != set(folder_ids):
            raise HTTPException(status_code=400, detail="یکی از کشوهای انتخاب‌شده معتبر نیست.")
    if file_ids:
        valid_files = set((await db.execute(select(File.id).where(File.user_id == current_user.id, File.id.in_(file_ids)))).scalars().all())
        if valid_files != set(file_ids):
            raise HTTPException(status_code=400, detail="یکی از فایل‌های انتخاب‌شده معتبر نیست.")
    scope_json = json.dumps({"folder_ids": folder_ids, "file_ids": file_ids}, ensure_ascii=False)
    grant = (await db.execute(select(WorkspaceGrant).where(
        WorkspaceGrant.owner_user_id == current_user.id, WorkspaceGrant.member_user_id == member.id
    ))).scalar_one_or_none()
    if grant is None:
        grant = WorkspaceGrant(owner_user_id=current_user.id, member_user_id=member.id, permission=payload.permission)
        db.add(grant)
    else:
        grant.permission = payload.permission
    grant.scope_json = scope_json
    add_security_event(db, "workspace_grant_updated", user_id=current_user.id, request=request, target_type="user", target_id=member.id, details={"permission":payload.permission,"folders":len(folder_ids),"files":len(file_ids)})
    await db.commit()
    return workspace_response(member, grant.permission, grant)


@router.delete("/accounts/grants/{member_user_id}", status_code=204)
async def revoke_workspace(member_user_id: int, request: Request, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    grant = (await db.execute(select(WorkspaceGrant).where(
        WorkspaceGrant.owner_user_id == current_user.id, WorkspaceGrant.member_user_id == member_user_id
    ))).scalar_one_or_none()
    if grant is None:
        raise HTTPException(status_code=404, detail="دسترسی پیدا نشد")
    await db.delete(grant)
    add_security_event(db, "workspace_grant_revoked", user_id=current_user.id, request=request, target_type="user", target_id=member_user_id)
    await db.commit()
    return Response(status_code=204)


def require_admin(current_user: User = Depends(get_current_user)) -> User:
    if current_user.telegram_id not in settings.admin_users:
        raise HTTPException(status_code=403, detail="Admin access required")
    return current_user


VISUAL_DEFAULTS = "visual_defaults_v1"


@router.get("/accounts/visual-defaults")
async def get_visual_defaults(_: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    row = await db.get(AppSetting, VISUAL_DEFAULTS)
    return json.loads(row.value) if row else None


@router.put("/admin/visual-defaults")
async def publish_visual_defaults(payload: VisualDefaults, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    await db.merge(AppSetting(key=VISUAL_DEFAULTS, value=payload.model_dump_json(exclude_none=True)))
    await db.commit()
    return payload.model_dump(exclude_none=True)


@router.delete("/admin/visual-defaults", status_code=204)
async def reset_visual_defaults(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    await db.execute(delete(AppSetting).where(AppSetting.key == VISUAL_DEFAULTS))
    await db.commit()
    return Response(status_code=204)


def _storage_channel_ids(user: User) -> list[int]:
    values = load_json_array(user.storage_channels_json, max_items=100)
    channel_ids: list[int] = []
    for value in values:
        try:
            channel_id = int(value)
        except (TypeError, ValueError):
            continue
        if channel_id not in channel_ids:
            channel_ids.append(channel_id)
    if user.storage_channel_id is not None and user.storage_channel_id not in channel_ids:
        channel_ids.insert(0, user.storage_channel_id)
    return channel_ids


async def _storage_channel_response(user: User) -> StorageChannelResponse:
    channel_ids = _storage_channel_ids(user)
    channels: list[StorageChannelItem] = []
    for channel_id in channel_ids:
        try:
            chat = await telegram.tg_client.get_chat(channel_id)
            title = chat.title
        except Exception:
            title = "کانال تنظیم‌شده"
        channels.append(StorageChannelItem(channel_id=channel_id, title=title, active=channel_id == user.storage_channel_id))
    active = next((item for item in channels if item.active), None)
    return StorageChannelResponse(
        configured=bool(channels),
        channel_id=active.channel_id if active else None,
        title=active.title if active else None,
        channels=channels,
    )


@router.get("/accounts/storage-channel", response_model=StorageChannelResponse)
async def get_storage_channel(current_user: User = Depends(get_current_user)):
    return await _storage_channel_response(current_user)


@router.put("/accounts/storage-channel", response_model=StorageChannelResponse)
async def set_storage_channel(payload: StorageChannelUpdate, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    channel_id = int(payload.channel_id)
    if channel_id >= 0 or not str(abs(channel_id)).startswith("100"):
        raise HTTPException(status_code=400, detail="آیدی عددی کانال خصوصی باید با ‎-100 شروع شود.")
    try:
        chat = await telegram.tg_client.get_chat(channel_id)
        if chat.type != ChatType.CHANNEL:
            raise HTTPException(status_code=400, detail="فضای انتخاب‌شده باید یک کانال تلگرام باشد.")
        user_member = await telegram.tg_client.get_chat_member(channel_id, current_user.telegram_id)
        bot_id = (await telegram.tg_client.get_me()).id
        bot_member = await telegram.tg_client.get_chat_member(channel_id, bot_id)
        if user_member.status not in {ChatMemberStatus.OWNER, ChatMemberStatus.ADMINISTRATOR}:
            raise HTTPException(status_code=403, detail="برای اتصال این کانال باید مدیر یا مالک آن باشی.")
        if bot_member.status not in {ChatMemberStatus.OWNER, ChatMemberStatus.ADMINISTRATOR}:
            raise HTTPException(status_code=403, detail="ابتدا ربات کمد را با دسترسی ارسال و حذف پیام، مدیر کانال کن.")
        privileges = getattr(bot_member, "privileges", None)
        if privileges and getattr(privileges, "can_post_messages", True) is False:
            raise HTTPException(status_code=403, detail="دسترسی ارسال پیام برای ربات در کانال فعال نیست.")
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=400, detail="کانال در دسترس نیست؛ عضویت و دسترسی مدیریتی ربات را بررسی کن.") from error
    channel_ids = _storage_channel_ids(current_user)
    if channel_id not in channel_ids:
        channel_ids.append(channel_id)
    current_user.storage_channels_json = json.dumps(channel_ids)
    current_user.storage_channel_id = channel_id
    await db.commit()
    return await _storage_channel_response(current_user)


@router.delete("/accounts/storage-channel", status_code=204)
async def reset_storage_channel(current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    current_user.storage_channel_id = None
    current_user.storage_channels_json = "[]"
    await db.commit()
    return Response(status_code=204)


@router.delete("/accounts/storage-channel/{channel_id}", status_code=204)
async def remove_storage_channel(channel_id: int, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    channel_ids = [item for item in _storage_channel_ids(current_user) if item != channel_id]
    current_user.storage_channels_json = json.dumps(channel_ids)
    if current_user.storage_channel_id == channel_id:
        current_user.storage_channel_id = channel_ids[0] if channel_ids else None
    await db.commit()
    return Response(status_code=204)


@router.get("/accounts/preferences", response_model=AccountPreferences)
async def get_account_preferences(current_user: User = Depends(get_current_user)):
    try:
        routing = json.loads(current_user.incoming_file_routing_json or "{}")
    except (TypeError, ValueError, json.JSONDecodeError):
        routing = {}
    return AccountPreferences(
        delete_storage_files=current_user.delete_storage_files,
        youtube_caption_template=current_user.youtube_caption_template,
        instagram_caption_template=current_user.instagram_caption_template,
        incoming_routing_mode=routing.get("mode", "all"),
        incoming_folder_id=routing.get("folder_id"),
        incoming_type_folders=routing.get("types", {}),
    )


class BotUploadDrawerUpdate(BaseModel):
    folder_id: int | None = None


@router.get("/accounts/bot-upload-drawer")
async def get_bot_upload_drawer(current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    state = await db.get(BotUserState, current_user.id)
    return {"folder_id": state.upload_drawer_id if state else None}


@router.put("/accounts/bot-upload-drawer")
async def update_bot_upload_drawer(payload: BotUploadDrawerUpdate, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if payload.folder_id is not None:
        folder = (await db.execute(select(Folder.id).where(Folder.id == payload.folder_id, Folder.user_id == current_user.id, Folder.is_hidden.is_(False)))).scalar_one_or_none()
        if folder is None:
            raise HTTPException(status_code=404, detail="کشوی محل ذخیره پیدا نشد.")
    state = await db.get(BotUserState, current_user.id)
    if state is None:
        state = BotUserState(user_id=current_user.id)
        db.add(state)
    state.upload_drawer_id = payload.folder_id
    await db.commit()
    return {"folder_id": state.upload_drawer_id}


@router.put("/accounts/preferences", response_model=AccountPreferences)
async def update_account_preferences(
    payload: AccountPreferencesUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if payload.delete_storage_files is not None:
        current_user.delete_storage_files = payload.delete_storage_files
    if payload.youtube_caption_template is not None:
        current_user.youtube_caption_template = payload.youtube_caption_template.strip()
    if payload.instagram_caption_template is not None:
        current_user.instagram_caption_template = payload.instagram_caption_template.strip()
    routing_fields = {"incoming_routing_mode", "incoming_folder_id", "incoming_type_folders"}
    if payload.model_fields_set & routing_fields:
        try:
            current = json.loads(current_user.incoming_file_routing_json or "{}")
        except (TypeError, ValueError, json.JSONDecodeError):
            current = {}
        mode = payload.incoming_routing_mode or current.get("mode", "all")
        folder_id = payload.incoming_folder_id if "incoming_folder_id" in payload.model_fields_set else current.get("folder_id")
        type_folders = payload.incoming_type_folders if payload.incoming_type_folders is not None else current.get("types", {})
        allowed_types = {"text", "video", "audio", "image", "document"}
        type_folders = {key: value for key, value in type_folders.items() if key in allowed_types}
        requested_ids = {value for value in [folder_id, *type_folders.values()] if value is not None}
        if requested_ids:
            valid_ids = set((await db.execute(select(Folder.id).where(Folder.user_id == current_user.id, Folder.id.in_(requested_ids)))).scalars().all())
            if valid_ids != requested_ids:
                raise HTTPException(status_code=404, detail="یکی از کشوهای مقصد پیدا نشد.")
        current_user.incoming_file_routing_json = json.dumps({"mode": mode, "folder_id": folder_id, "types": type_folders})
    await db.commit()
    return await get_account_preferences(current_user)


@router.get("/accounts/vault", response_model=VaultStatus)
async def get_vault_status(current_user: User = Depends(get_current_user)):
    return VaultStatus(configured=bool(current_user.vault_password_hash))


@router.put("/accounts/vault", response_model=VaultTokenResponse)
@limiter.limit("10/hour")
async def set_vault_password(
    payload: VaultPasswordRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if current_user.vault_password_hash:
        require_vault_access(request, current_user)
    current_user.vault_password_hash = vault_password_context.hash(payload.password)
    add_security_event(db, "vault_password_updated", user_id=current_user.id, request=request, target_type="account", target_id=current_user.id)
    await db.commit()
    return VaultTokenResponse(token=create_vault_token(current_user.telegram_id, current_user.auth_version))


@router.post("/accounts/vault/unlock", response_model=VaultTokenResponse)
@limiter.limit("10/minute")
async def unlock_vault(request: Request, payload: VaultPasswordRequest, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    valid = bool(current_user.vault_password_hash) and vault_password_context.verify(payload.password, current_user.vault_password_hash)
    add_security_event(db, "vault_unlocked" if valid else "vault_unlock_failed", user_id=current_user.id, request=request, success=valid, suspicious=not valid, target_type="account", target_id=current_user.id)
    await db.commit()
    if not valid:
        raise HTTPException(status_code=401, detail="رمز گاوصندوق درست نیست")
    return VaultTokenResponse(token=create_vault_token(current_user.telegram_id, current_user.auth_version))


@router.get("/admin/stats", response_model=AdminStatsResponse)
async def admin_stats(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    total_users, active_users = (await db.execute(select(
        func.count(User.id), func.count(User.id).filter(User.is_active.is_(True))
    ))).one()
    total_files, total_size = (await db.execute(select(
        func.count(File.id), func.coalesce(func.sum(File.file_size), 0)
    ))).one()
    tts_total_jobs, tts_total_chars, stt_total_jobs, stt_total_seconds = (await db.execute(select(
        func.coalesce(func.sum(TTSUsage.total_jobs), 0),
        func.coalesce(func.sum(TTSUsage.total_chars), 0),
        func.coalesce(func.sum(TTSUsage.stt_total_jobs), 0),
        func.coalesce(func.sum(TTSUsage.stt_total_seconds), 0),
    ))).one()
    tts_jobs_today = (await db.execute(select(
        func.coalesce(func.sum(TTSUsage.used_today), 0)
    ).where(TTSUsage.usage_date == datetime.utcnow().date()))).scalar_one()
    stt_jobs_today = (await db.execute(select(
        func.coalesce(func.sum(TTSUsage.stt_used_today), 0)
    ).where(TTSUsage.usage_date == datetime.utcnow().date()))).scalar_one()
    return AdminStatsResponse(
        active_users=int(active_users or 0), total_users=int(total_users or 0),
        total_files=int(total_files or 0), total_size=int(total_size or 0),
        tts_jobs_today=int(tts_jobs_today or 0), tts_total_jobs=int(tts_total_jobs or 0),
        tts_total_chars=int(tts_total_chars or 0),
        stt_jobs_today=int(stt_jobs_today or 0), stt_total_jobs=int(stt_total_jobs or 0),
        stt_total_seconds=int(stt_total_seconds or 0),
    )


def activity_range(days, start_date, end_date):
    if (start_date is None) != (end_date is None):
        raise HTTPException(status_code=422, detail="تاریخ شروع و پایان باید با هم مشخص شوند.")
    if start_date is None:
        end_date = datetime.utcnow().date()
        start_date = end_date - timedelta(days=days - 1)
    if end_date < start_date or (end_date - start_date).days >= 366:
        raise HTTPException(status_code=422, detail="بازهٔ تاریخ باید بین ۱ تا ۳۶۶ روز باشد.")
    start = datetime.combine(start_date, datetime_time.min)
    end = datetime.combine(end_date + timedelta(days=1), datetime_time.min)
    days = (end_date - start_date).days + 1
    return start, end, days


@router.get("/admin/analytics/users/{user_id}")
async def user_file_activity(
    user_id: int, start_date: date, end_date: date, offset: int = Query(0, ge=0),
    _: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    start, end, _days = activity_range(0, start_date, end_date)
    rows = (await db.execute(
        select(FileActivity, File.file_name)
        .outerjoin(File, (File.id == FileActivity.file_id) & File.is_hidden.is_(False))
        .where(FileActivity.user_id == user_id, FileActivity.created_at >= start, FileActivity.created_at < end)
        .order_by(FileActivity.created_at.desc(), FileActivity.id.desc()).offset(offset).limit(31)
    )).all()
    channel_ids = {row.storage_channel_id for row, _name in rows if row.storage_channel_id}
    group_channels = set((await db.scalars(select(GroupCabinet.storage_channel_id).where(
        GroupCabinet.storage_channel_id.in_(channel_ids)
    ))).all()) if channel_ids else set()

    def storage(channel_id):
        if not channel_id or channel_id == settings.telegram_storage_channel_id:
            return "public"
        return "group" if channel_id in group_channels else "personal"

    return {"has_more": len(rows) > 30, "items": [
        {"id": row.id, "created_at": row.created_at.isoformat() + "Z",
         "kind": row.kind, "source": row.source, "file_type": row.file_type,
         "name": name, "bytes": row.file_size,
         "storage": storage(row.storage_channel_id)}
        for row, name in rows[:30]
    ]}


@router.get("/admin/analytics")
async def admin_analytics(days: int = Query(30, ge=1, le=90), start_date: date | None = None, end_date: date | None = None, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    """Bounded aggregates; one request covers charts and each user's recorded transfers."""
    start, end, days = activity_range(days, start_date, end_date)
    start_date, end_date = start.date(), (end - timedelta(days=1)).date()
    users = (await db.execute(select(User.id, User.display_name, User.first_name, User.username, User.telegram_id).order_by(User.id))).all()
    current_files = (await db.execute(select(File.user_id, func.count(File.id), func.coalesce(func.sum(File.file_size), 0)).group_by(File.user_id))).all()
    activity = FileActivity
    day_column = func.date(activity.created_at)
    transfers = (await db.execute(
        select(activity.user_id, day_column, activity.file_type, activity.kind, activity.source,
               func.count(), func.sum(activity.file_size))
        .where(activity.created_at >= start, activity.created_at < end)
        .group_by(activity.user_id, day_column, activity.file_type, activity.kind, activity.source)
    )).all()
    jobs = (await db.execute(select(ProcessingJob.user_id, func.date(ProcessingJob.created_at), ProcessingJob.kind, ProcessingJob.state, func.count(ProcessingJob.id)).where(ProcessingJob.created_at >= start, ProcessingJob.created_at < end, ProcessingJob.kind.notin_(("link_batch", "speech_review"))).group_by(ProcessingJob.user_id, func.date(ProcessingJob.created_at), ProcessingJob.kind, ProcessingJob.state))).all()
    link_usage = (await db.execute(select(TelegramFileLinkUsage.user_id, func.count(TelegramFileLinkUsage.id)).where(TelegramFileLinkUsage.created_at >= start, TelegramFileLinkUsage.created_at < end).group_by(TelegramFileLinkUsage.user_id))).all()
    current = {user_id: (int(count), int(size)) for user_id, count, size in current_files}
    by_user = {user_id: {"user_id": user_id, "name": name or first_name or username or str(telegram_id), "telegram_id": telegram_id, "current_files": current.get(user_id, (0, 0))[0], "current_bytes": current.get(user_id, (0, 0))[1], "added_files": 0, "added_bytes": 0, "downloads": 0, "sources": {}, "file_types": {}, "features": {}, "failed_jobs": 0} for user_id, name, first_name, username, telegram_id in users}
    daily = {}
    for user_id, day, file_type, kind, source, count, size in transfers:
        if user_id in by_user:
            person = by_user[user_id]
            person["sources"][source] = person["sources"].get(source, 0) + int(count)
            if kind in ("download", "import", "delivery"):
                person["downloads"] += int(count)
        # An import is both a download and an addition. Device downloads and
        # Telegram-only deliveries never increase the cabinet file count.
        if kind not in ("add", "import"):
            continue
        if user_id in by_user:
            by_user[user_id]["added_files"] += int(count)
            by_user[user_id]["added_bytes"] += int(size)
            types = by_user[user_id]["file_types"]
            types[file_type] = types.get(file_type, 0) + int(count)
        point = daily.setdefault(str(day), {"date": str(day), "files": 0, "bytes": 0, "jobs": 0, "errors": 0})
        point["files"] += int(count)
        point["bytes"] += int(size)
    for user_id, day, kind, state, count in jobs:
        if user_id in by_user:
            features = by_user[user_id]["features"]
            features[kind] = features.get(kind, 0) + int(count)
            if state == "error":
                by_user[user_id]["failed_jobs"] += int(count)
        point = daily.setdefault(str(day), {"date": str(day), "files": 0, "bytes": 0, "jobs": 0, "errors": 0})
        point["jobs"] += int(count)
        if state == "error":
            point["errors"] += int(count)
    for user_id, count in link_usage:
        if user_id in by_user:
            by_user[user_id]["features"]["telegram_file_link"] = int(count)
    for model, owner_column, feature in ((Folder, Folder.user_id, "folder_created"), (Playlist, Playlist.user_id, "playlist_created"), (Pack, Pack.user_id, "pack_created"), (SourceMonitor, SourceMonitor.user_id, "monitor_created"), (WatchRoom, WatchRoom.owner_user_id, "room_created")):
        counts = (await db.execute(select(owner_column, func.count()).where(model.created_at >= start, model.created_at < end).group_by(owner_column))).all()
        for user_id, count in counts:
            if user_id in by_user:
                by_user[user_id]["features"][feature] = int(count)
    events = (await db.execute(select(SecurityEvent.user_id, SecurityEvent.event_type, func.count()).where(SecurityEvent.created_at >= start, SecurityEvent.created_at < end, SecurityEvent.user_id.is_not(None), SecurityEvent.event_type.in_(("login_success", "public_view", "public_link_created", "workspace_grant_updated"))).group_by(SecurityEvent.user_id, SecurityEvent.event_type))).all()
    for user_id, event_type, count in events:
        if user_id in by_user:
            by_user[user_id]["features"][event_type] = int(count)
    return {"days": days, "start_date": start_date.isoformat(), "end_date": end_date.isoformat(), "daily": sorted(daily.values(), key=lambda item: item["date"]), "users": sorted(by_user.values(), key=lambda item: (item["added_bytes"], item["added_files"]), reverse=True)}


@router.get("/admin/version")
async def admin_version(_: User = Depends(require_admin)):
    return JSONResponse(get_build_info(), headers={"Cache-Control": "no-store"})


@router.get("/admin/health", response_model=AdminHealthResponse)
async def admin_health(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    """Return a small, non-sensitive operational snapshot for administrators."""
    from ..downloader import link_importer
    from ..monitoring import telegram_monitor_pool
    from ..stt import stt_queue
    from ..tts import tts_queue

    services: list[ServiceHealthItem] = []
    started = time.perf_counter()
    try:
        await db.execute(select(1))
        latency_ms = round((time.perf_counter() - started) * 1000)
        services.append(ServiceHealthItem(
            key="database", label="دیتابیس", status="healthy",
            message=f"پاسخ‌گو در {latency_ms} میلی‌ثانیه", latency_ms=latency_ms,
        ))
    except Exception:
        try:
            await db.rollback()
        except Exception:
            pass
        services.append(ServiceHealthItem(
            key="database", label="دیتابیس", status="error",
            message="اتصال دیتابیس برقرار نیست",
        ))

    connected_bots = sum(1 for client in telegram.clients if getattr(client, "is_connected", False))
    bot_status = "healthy" if connected_bots else "error"
    services.append(ServiceHealthItem(
        key="telegram", label="ربات تلگرام", status=bot_status,
        message=f"{connected_bots} اتصال فعال" if connected_bots else "ربات به تلگرام متصل نیست",
        active=connected_bots,
    ))

    link_workers = [task for task in getattr(link_importer, "tasks", []) if not task.done()]
    link_worker_alive = bool(link_workers)
    if not link_importer.available:
        link_status, link_message = "disabled", "سشن دریافت لینک تنظیم نشده"
    elif link_worker_alive and bool(getattr(link_importer, "clients", [])):
        link_status, link_message = "healthy", "دریافت لینک آماده است"
    else:
        link_status, link_message = "error", "پردازشگر لینک متوقف شده"
    services.append(ServiceHealthItem(
        key="links", label="افزودن با لینک", status=link_status, message=link_message,
        queued=link_importer.queue.qsize(), active=len(getattr(link_importer, "active_job_ids", set())),
    ))

    monitor_accounts = len(getattr(telegram_monitor_pool, "clients", []))
    if not telegram_monitor_pool.available:
        monitor_status, monitor_message = "disabled", "حساب پایش تلگرام تنظیم نشده"
    elif monitor_accounts:
        monitor_status, monitor_message = "healthy", f"{monitor_accounts} حساب پایش مستقل متصل است"
    else:
        monitor_status, monitor_message = "error", "حساب‌های پایش تلگرام متصل نشدند"
    services.append(ServiceHealthItem(
        key="telegram_monitors", label="پایش تلگرام", status=monitor_status,
        message=monitor_message, active=monitor_accounts,
    ))

    def speech_service(key: str, label: str, queue_service) -> ServiceHealthItem:
        workers = sum(1 for task in queue_service.tasks if not task.done())
        queued = queue_service.queue.qsize()
        if queue_service.available:
            status = "healthy" if workers else "warning"
            message = f"{workers} پردازشگر آماده" if workers else "کلید فعال است؛ پردازشگر هنگام درخواست اجرا می‌شود"
        elif queued or workers:
            status, message = "warning", "فقط با کلیدهای شخصی کاربران فعال است"
        else:
            status, message = "disabled", "کلید سراسری تنظیم نشده"
        active = len(getattr(queue_service, "active_job_ids", set()))
        if key == "stt":
            active = sum(1 for item in queue_service.statuses.values() if item.get("state") in {"downloading", "transcribing", "saving"})
        return ServiceHealthItem(key=key, label=label, status=status, message=message, queued=queued, active=active)

    services.append(speech_service("tts", "متن به صدا", tts_queue))
    services.append(speech_service("stt", "صدا به متن", stt_queue))

    active_states = ("queued", "paused", "downloading", "synthesizing", "merging", "uploading", "transcribing", "saving", "processing")
    cutoff = datetime.utcnow() - timedelta(minutes=15)
    try:
        stuck_rows = (await db.execute(
            select(ProcessingJob)
            .where(ProcessingJob.state.in_(active_states), ProcessingJob.updated_at < cutoff)
            .order_by(ProcessingJob.updated_at.asc())
            .limit(20)
        )).scalars().all()
    except Exception:
        stuck_rows = []
    stuck_jobs = [StuckJobResponse(
        id=job.id, kind=job.kind, title=job.title, state=job.state,
        progress=max(0, min(job.progress or 0, 100)), updated_at=job.updated_at,
    ) for job in stuck_rows]

    statuses = {item.status for item in services}
    overall = "error" if "error" in statuses else "warning" if stuck_jobs or "warning" in statuses else "healthy"
    return AdminHealthResponse(timings=timing_summary(), checked_at=datetime.utcnow(), overall=overall, services=services, stuck_jobs=stuck_jobs)


@router.get("/admin/users", response_model=list[AdminUserResponse])
async def admin_users(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    file_stats = select(
        File.user_id.label("user_id"),
        func.coalesce(func.sum(File.file_size), 0).label("total_size"),
        func.count(File.id).label("file_count"),
    ).group_by(File.user_id).subquery()
    session_stats = select(
        AuthSession.user_id.label("user_id"),
        func.count(AuthSession.id).label("session_count"),
    ).where(AuthSession.revoked_at.is_(None)).group_by(AuthSession.user_id).subquery()
    rows = (await db.execute(
        select(
            User,
            func.coalesce(file_stats.c.total_size, 0),
            func.coalesce(file_stats.c.file_count, 0),
            func.coalesce(session_stats.c.session_count, 0),
            TTSUsage,
        )
        .outerjoin(file_stats, file_stats.c.user_id == User.id)
        .outerjoin(session_stats, session_stats.c.user_id == User.id)
        .outerjoin(TTSUsage, TTSUsage.user_id == User.id)
        .order_by(User.created_at.desc())
    )).all()
    return [
        AdminUserResponse.model_validate(user, from_attributes=True).model_copy(update={
            "is_admin": user.telegram_id in settings.admin_users,
            "can_use_monitors": user.telegram_id in settings.admin_users or user.can_use_monitors,
            "can_create_rooms": user.telegram_id in settings.admin_users or user.can_create_rooms,
            "total_size": int(size or 0), "file_count": int(files or 0), "session_count": int(sessions or 0),
            "tts_daily_limit": usage.daily_limit if usage else 0,
            "tts_max_chars": usage.max_chars if usage else 200_000,
            "tts_used_today": usage.used_today if usage and usage.usage_date == datetime.utcnow().date() else 0,
            "tts_total_jobs": usage.total_jobs if usage else 0,
            "tts_total_chars": usage.total_chars if usage else 0,
            "stt_daily_limit": usage.stt_daily_limit if usage else 0,
            "stt_max_seconds": usage.stt_max_seconds if usage else 0,
            "stt_used_today": usage.stt_used_today if usage and usage.usage_date == datetime.utcnow().date() else 0,
            "stt_total_jobs": usage.stt_total_jobs if usage else 0,
            "stt_total_seconds": usage.stt_total_seconds if usage else 0,
            "link_hourly_limit": usage.link_hourly_limit if usage else 0,
            "link_daily_limit": usage.link_daily_limit if usage else 0,
            "link_monthly_limit": usage.link_monthly_limit if usage else 0,
        })
        for user, size, files, sessions, usage in rows
    ]


@router.post("/admin/users", response_model=AdminUserResponse)
async def add_authorized_user(payload: AdminUserCreate, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    """Add an allowed Telegram account without deleting any previous data."""
    if payload.telegram_id <= 0:
        raise HTTPException(status_code=422, detail="آیدی تلگرام معتبر نیست.")
    user = (await db.execute(select(User).where(User.telegram_id == payload.telegram_id))).scalar_one_or_none()
    if user is None:
        user = User(telegram_id=payload.telegram_id, display_name=(payload.display_name or "").strip() or None)
        db.add(user)
    else:
        user.is_active = True
        if payload.display_name is not None:
            user.display_name = payload.display_name.strip() or None
    # If Telegram already knows this account (for example it has started the
    # bot before), fill the real profile automatically. Failure is harmless:
    # Telegram bots cannot resolve an arbitrary numeric id they never met.
    if telegram.tg_client is not None:
        try:
            profile = await telegram.tg_client.get_users(payload.telegram_id)
            user.username = profile.username
            user.first_name = profile.first_name
            user.last_name = profile.last_name
        except Exception:
            pass
    await db.commit()
    await db.refresh(user)
    return AdminUserResponse.model_validate(user, from_attributes=True).model_copy(update={
        "is_admin": user.telegram_id in settings.admin_users,
        "can_use_monitors": user.telegram_id in settings.admin_users or user.can_use_monitors,
        "can_create_rooms": user.telegram_id in settings.admin_users or user.can_create_rooms,
    })


@router.delete("/admin/users/{user_id}", status_code=204)
async def remove_authorized_user(user_id: int, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    """Revoke access while preserving the user's files and account record."""
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="کاربر پیدا نشد.")
    if user.id == admin.id:
        raise HTTPException(status_code=400, detail="نمی‌توانی دسترسی حساب مدیر فعلی را حذف کنی.")
    # A local account that has never been approved is still a registration
    # request, not an established user. Rejecting it must remove the reserved
    # username as well, otherwise the rejected person cannot register again.
    # Delete the small set of rows created by registration explicitly. This
    # also behaves consistently on SQLite installations where FK cascades may
    # not be enabled for every connection.
    if user.telegram_id < 0 and not user.is_active:
        await db.execute(delete(SecurityEvent).where(SecurityEvent.user_id == user.id))
        await db.execute(delete(TTSUsage).where(TTSUsage.user_id == user.id))
        await db.execute(delete(Folder).where(Folder.user_id == user.id))
        await db.delete(user)
        await db.commit()
        return Response(status_code=204)
    user.is_active = False
    user.auth_version += 1
    sessions = (await db.execute(select(AuthSession).where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None)))).scalars().all()
    for session in sessions:
        session.revoked_at = datetime.utcnow()
    await db.commit()
    return Response(status_code=204)


@router.patch("/admin/users/{user_id}", response_model=AdminUserResponse)
async def update_admin_user(user_id: int, payload: AdminUserUpdate, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    if user.id == admin.id and payload.is_active is False:
        raise HTTPException(status_code=400, detail="نمی‌توانی حساب ادمین فعلی را غیرفعال کنی.")
    # `null` explicitly clears the administrator's alias. Checking only the
    # value made the "use Telegram name" action a no-op.
    if "display_name" in payload.model_fields_set:
        user.display_name = (payload.display_name or "").strip() or None
    # Refresh the underlying Telegram identity when possible. The custom alias
    # stays separate, so administrators can rename the card without losing the
    # real username/name shown below it.
    if telegram.tg_client is not None:
        try:
            profile = await telegram.tg_client.get_users(user.telegram_id)
            user.username = profile.username
            user.first_name = profile.first_name
            user.last_name = profile.last_name
        except Exception:
            pass
    if payload.is_active is not None:
        user.is_active = payload.is_active
        if not user.is_active:
            user.auth_version += 1
            sessions = (await db.execute(select(AuthSession).where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None)))).scalars().all()
            for session in sessions:
                session.revoked_at = datetime.utcnow()
    if payload.can_use_monitors is not None and user.telegram_id not in settings.admin_users:
        user.can_use_monitors = payload.can_use_monitors
        if not user.can_use_monitors:
            await db.execute(
                SourceMonitor.__table__.update()
                .where(SourceMonitor.user_id == user.id)
                .values(enabled=False, last_error="دسترسی پایش این حساب توسط مدیر غیرفعال شده است.")
            )
    if payload.can_create_rooms is not None and user.telegram_id not in settings.admin_users:
        user.can_create_rooms = payload.can_create_rooms
    usage = await db.get(TTSUsage, user.id)
    if any(value is not None for value in (
        payload.tts_daily_limit, payload.tts_max_chars, payload.stt_daily_limit, payload.stt_max_seconds,
        payload.link_hourly_limit, payload.link_daily_limit, payload.link_monthly_limit,
    )):
        if usage is None:
            usage = TTSUsage(user_id=user.id, usage_date=datetime.utcnow().date())
            db.add(usage)
        if payload.tts_daily_limit is not None:
            usage.daily_limit = payload.tts_daily_limit
        if payload.tts_max_chars is not None:
            usage.max_chars = payload.tts_max_chars
        if payload.stt_daily_limit is not None:
            usage.stt_daily_limit = payload.stt_daily_limit
        if payload.stt_max_seconds is not None:
            usage.stt_max_seconds = payload.stt_max_seconds
        if payload.link_hourly_limit is not None:
            usage.link_hourly_limit = payload.link_hourly_limit
        if payload.link_daily_limit is not None:
            usage.link_daily_limit = payload.link_daily_limit
        if payload.link_monthly_limit is not None:
            usage.link_monthly_limit = payload.link_monthly_limit
    await db.commit()
    size = (await db.execute(select(func.coalesce(func.sum(File.file_size), 0)).where(File.user_id == user.id))).scalar_one()
    files = (await db.execute(select(func.count(File.id)).where(File.user_id == user.id))).scalar_one()
    sessions = (await db.execute(select(func.count(AuthSession.id)).where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None)))).scalar_one()
    return AdminUserResponse.model_validate(user, from_attributes=True).model_copy(update={
        "is_admin": user.telegram_id in settings.admin_users,
        "can_use_monitors": user.telegram_id in settings.admin_users or user.can_use_monitors,
        "can_create_rooms": user.telegram_id in settings.admin_users or user.can_create_rooms,
        "total_size": int(size or 0), "file_count": int(files or 0), "session_count": int(sessions or 0),
        "tts_daily_limit": usage.daily_limit if usage else 0,
        "tts_max_chars": usage.max_chars if usage else 200_000,
        "tts_used_today": usage.used_today if usage and usage.usage_date == datetime.utcnow().date() else 0,
        "tts_total_jobs": usage.total_jobs if usage else 0,
        "tts_total_chars": usage.total_chars if usage else 0,
        "stt_daily_limit": usage.stt_daily_limit if usage else 0,
        "stt_max_seconds": usage.stt_max_seconds if usage else 0,
        "stt_used_today": usage.stt_used_today if usage and usage.usage_date == datetime.utcnow().date() else 0,
        "stt_total_jobs": usage.stt_total_jobs if usage else 0,
        "stt_total_seconds": usage.stt_total_seconds if usage else 0,
        "link_hourly_limit": usage.link_hourly_limit if usage else 0,
        "link_daily_limit": usage.link_daily_limit if usage else 0,
        "link_monthly_limit": usage.link_monthly_limit if usage else 0,
    })


@router.post("/accounts/client-errors")
@limiter.limit("20/minute")
async def report_client_error(
    request: Request,
    payload: dict = Body(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Record a bounded browser crash so its visible code is useful to admins."""
    from ..models import ErrorLog
    proposed = str(payload.get("error_id") or "").strip().upper()
    error_id = proposed if re.fullmatch(r"UI-[A-Z0-9]{4,13}", proposed) else f"UI-{secrets.token_hex(5).upper()}"
    message = str(payload.get("message") or "خطای رابط کاربری")[:1500]
    stack = str(payload.get("stack") or "")[-8000:] or None
    client_path = str(payload.get("path") or request.headers.get("referer") or "/")[:420]
    db.add(ErrorLog(
        error_id=error_id,
        method="CLIENT",
        path=f"user:{current_user.id} {client_path}"[:512],
        message=message,
        traceback=stack,
    ))
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        error_id = f"UI-{secrets.token_hex(5).upper()}"
        db.add(ErrorLog(error_id=error_id, method="CLIENT", path=f"user:{current_user.id} {client_path}"[:512], message=message, traceback=stack))
        await db.commit()
    return {"error_id": error_id}


@router.get("/admin/errors")
async def admin_error_logs(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    """Return recent unexpected failures without exposing credentials or tracebacks."""
    from ..models import ErrorLog
    rows = (await db.execute(select(ErrorLog).order_by(ErrorLog.created_at.desc()).limit(50))).scalars().all()
    return [{
        "id": row.id, "error_id": row.error_id, "method": row.method,
        "path": row.path, "message": row.message, "resolved": row.resolved,
        "created_at": row.created_at,
    } for row in rows]


@router.delete("/admin/errors")
async def clear_admin_error_logs(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    from ..models import ErrorLog
    await db.execute(delete(ErrorLog))
    await db.commit()
    return {"cleared": True}


@router.patch("/admin/errors/{error_id}")
async def resolve_admin_error(error_id: str, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    from ..models import ErrorLog
    row = (await db.execute(select(ErrorLog).where(ErrorLog.error_id == error_id))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="گزارش خطا پیدا نشد")
    row.resolved = True
    await db.commit()
    return {"error_id": error_id, "resolved": True}
