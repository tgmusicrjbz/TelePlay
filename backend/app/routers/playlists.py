"""Playlist API shared by the web app and Telegram bot."""
import random

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..auth import get_current_user
from ..database import get_db
from ..models import File, Playlist, PlaylistItem, User
from ..schemas import (
    FileResponse, PlaylistAddItems, PlaylistCreate, PlaylistItemResponse,
    PlaylistCatalogReorder, PlaylistReorder, PlaylistResponse, PlaylistSummary, PlaylistUpdate,
)
from ..services import add_urls_to_file

def _reject_shared_workspace(request: Request) -> None:
    if request.headers.get("X-Workspace-User") or request.query_params.get("workspace"):
        raise HTTPException(status_code=403, detail="پلی‌لیست‌ها بخشی از فضای اشتراکی نیستند.")


router = APIRouter(prefix="/playlists", tags=["Playlists"], dependencies=[Depends(_reject_shared_workspace)])


def _file_response(file: File) -> FileResponse:
    return FileResponse(**add_urls_to_file(file))


def _cover_candidates(playlist: Playlist) -> list[int]:
    ordered = sorted((item for item in playlist.items if not item.file.is_hidden), key=lambda item: (item.position, item.id))
    return list(dict.fromkeys(item.file_id for item in ordered if item.file.thumbnail_file_id))


def _selected_cover_ids(playlist: Playlist) -> list[int]:
    return _choose_covers(playlist, _cover_candidates(playlist))


def _choose_covers(playlist, candidates):
    available = set(candidates)
    selected = list(dict.fromkeys(file_id for file_id in (playlist.cover_media_ids or []) if file_id in available))[:4]
    if not playlist.cover_is_manual:
        for file_id in candidates:
            if len(selected) == 4:
                break
            if file_id not in selected:
                selected.append(file_id)
    return selected[:4]


def _refresh_auto_covers(playlist: Playlist) -> None:
    if not playlist.cover_is_manual:
        playlist.cover_media_ids = _selected_cover_ids(playlist)


def _playlist_response(playlist: Playlist) -> PlaylistResponse:
    ordered = sorted((item for item in playlist.items if not item.file.is_hidden), key=lambda item: (item.position, item.id))
    summary = _summary(playlist, [item.file for item in ordered])
    return PlaylistResponse(
        **summary.model_dump(),
        items=[PlaylistItemResponse(id=item.id, position=index, added_at=item.added_at,
                                    display_name=item.display_name, file=_file_response(item.file))
               for index, item in enumerate(ordered)],
    )


def _summary(playlist, files):
    selected_cover_ids = _choose_covers(playlist, list(dict.fromkeys(f.id for f in files if f.thumbnail_file_id)))
    covers = [f"/api/stream/{file_id}/thumbnail?playlist_cover=1&workspace={playlist.user_id}" for file_id in selected_cover_ids]
    custom_cover_id = playlist.cover_file_id if playlist.cover_file and not playlist.cover_file.is_hidden else None
    if custom_cover_id:
        suffix = "/thumbnail?playlist_cover=1&" if playlist.cover_file.thumbnail_file_id else "?"
        cover_url = f"/api/stream/{custom_cover_id}{suffix}workspace={playlist.user_id}"
    else:
        cover_url = covers[0] if covers else None
    return PlaylistSummary(
        id=playlist.id,
        name=playlist.name,
        description=playlist.description,
        item_count=len(files),
        total_duration=sum(item.duration or 0 for item in files),
        cover_url=cover_url,
        cover_file_id=custom_cover_id,
        cover_media_ids=selected_cover_ids,
        cover_is_manual=playlist.cover_is_manual,
        cover_urls=covers,
        audio_count=sum(item.file_type == "audio" for item in files),
        video_count=sum(item.file_type == "video" for item in files),
        preview_names=[item.file_name for item in files[:2]],
        position=playlist.position,
        created_at=playlist.created_at,
        updated_at=playlist.updated_at,
    )


async def _owned_playlist(db: AsyncSession, playlist_id: int, user_id: int) -> Playlist:
    playlist = (await db.execute(
        select(Playlist)
        .where(Playlist.id == playlist_id, Playlist.user_id == user_id, Playlist.group_chat_id.is_(None))
        .options(selectinload(Playlist.items).selectinload(PlaylistItem.file).selectinload(File.watch_progress), selectinload(Playlist.cover_file))
        .execution_options(populate_existing=True)
    )).scalar_one_or_none()
    if playlist is None:
        raise HTTPException(status_code=404, detail="Playlist not found")
    return playlist


@router.get("", response_model=list[PlaylistSummary])
async def list_playlists(db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    playlists = (await db.execute(
        select(Playlist)
        .where(Playlist.user_id == current_user.id, Playlist.group_chat_id.is_(None))
        .options(selectinload(Playlist.cover_file).load_only(File.id, File.thumbnail_file_id, File.is_hidden))
        .order_by(Playlist.position.asc(), Playlist.updated_at.desc(), Playlist.id.desc())
    )).scalars().unique().all()
    if not playlists:
        return []
    # No item ORM graphs, progress, private text or per-file response objects.
    grouped = {p.id: [] for p in playlists}
    rows = await db.execute(select(
        PlaylistItem.playlist_id, File.id, File.file_name, File.file_type, File.duration, File.thumbnail_file_id,
    ).join(File, File.id == PlaylistItem.file_id).join(Playlist, Playlist.id == PlaylistItem.playlist_id)
        .where(Playlist.user_id == current_user.id, Playlist.group_chat_id.is_(None), File.is_hidden.is_(False))
        .order_by(PlaylistItem.playlist_id, PlaylistItem.position, PlaylistItem.id))
    for row in rows:
        if row.playlist_id in grouped:
            grouped[row.playlist_id].append(row)
    return [_summary(p, grouped[p.id]) for p in playlists]


@router.post("", response_model=PlaylistResponse, status_code=201)
async def create_playlist(payload: PlaylistCreate, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Playlist name is required")
    duplicate = (await db.execute(select(Playlist.id).where(Playlist.user_id == current_user.id, Playlist.group_chat_id.is_(None), func.lower(Playlist.name) == name.lower()))).scalar_one_or_none()
    if duplicate:
        raise HTTPException(status_code=409, detail="A playlist with this name already exists")
    last_position = (await db.execute(select(func.coalesce(func.max(Playlist.position), -1)).where(Playlist.user_id == current_user.id, Playlist.group_chat_id.is_(None)))).scalar_one()
    playlist = Playlist(user_id=current_user.id, name=name, description=(payload.description or "").strip() or None, position=last_position + 1)
    db.add(playlist)
    await db.commit()
    return _playlist_response(await _owned_playlist(db, playlist.id, current_user.id))


@router.put("/reorder/catalog", response_model=list[PlaylistSummary])
async def reorder_playlist_catalog(payload: PlaylistCatalogReorder, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    playlists = (await db.execute(select(Playlist).where(Playlist.user_id == current_user.id, Playlist.group_chat_id.is_(None)))).scalars().all()
    current_ids = {playlist.id for playlist in playlists}
    if len(payload.playlist_ids) != len(set(payload.playlist_ids)) or set(payload.playlist_ids) != current_ids:
        raise HTTPException(status_code=400, detail="ترتیب باید همه پلی‌لیست‌ها را دقیقاً یک بار داشته باشد.")
    by_id = {playlist.id: playlist for playlist in playlists}
    for position, playlist_id in enumerate(payload.playlist_ids):
        by_id[playlist_id].position = position
    await db.commit()
    ordered = [await _owned_playlist(db, playlist_id, current_user.id) for playlist_id in payload.playlist_ids]
    return [PlaylistSummary(**_playlist_response(playlist).model_dump(exclude={"items"})) for playlist in ordered]


@router.get("/{playlist_id}", response_model=PlaylistResponse)
async def get_playlist(playlist_id: int, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _playlist_response(await _owned_playlist(db, playlist_id, current_user.id))


@router.patch("/{playlist_id}", response_model=PlaylistResponse)
async def update_playlist(playlist_id: int, payload: PlaylistUpdate, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    playlist = await _owned_playlist(db, playlist_id, current_user.id)
    changes = payload.model_dump(exclude_unset=True)
    if "name" in changes:
        name = (changes["name"] or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="Playlist name is required")
        duplicate = (await db.execute(select(Playlist.id).where(Playlist.user_id == current_user.id, Playlist.group_chat_id.is_(None), func.lower(Playlist.name) == name.lower(), Playlist.id != playlist_id))).scalar_one_or_none()
        if duplicate:
            raise HTTPException(status_code=409, detail="A playlist with this name already exists")
        playlist.name = name
    if "description" in changes:
        playlist.description = (changes["description"] or "").strip() or None
    if "cover_file_id" in changes:
        cover_id = changes["cover_file_id"]
        if cover_id is not None:
            cover = (await db.execute(select(File).where(File.id == cover_id, File.user_id == current_user.id, File.is_hidden.is_(False), File.file_type == "image"))).scalar_one_or_none()
            if cover is None:
                raise HTTPException(status_code=400, detail="Cover must be one of your image files")
        playlist.cover_file_id = cover_id
    if "cover_media_ids" in changes:
        requested = changes["cover_media_ids"]
        if requested is None:
            playlist.cover_is_manual = False
            playlist.cover_media_ids = _cover_candidates(playlist)[:4]
        else:
            candidates = set(_cover_candidates(playlist))
            if not requested or len(requested) != len(set(requested)) or any(file_id not in candidates for file_id in requested):
                raise HTTPException(status_code=400, detail="Choose one to four different covers from this playlist")
            playlist.cover_is_manual = True
            playlist.cover_media_ids = requested
    await db.commit()
    return _playlist_response(await _owned_playlist(db, playlist_id, current_user.id))


@router.delete("/{playlist_id}", status_code=204)
async def delete_playlist(playlist_id: int, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    playlist = await _owned_playlist(db, playlist_id, current_user.id)
    await db.delete(playlist)
    await db.commit()
    return Response(status_code=204)


@router.post("/{playlist_id}/items", response_model=PlaylistResponse)
async def add_playlist_items(playlist_id: int, payload: PlaylistAddItems, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    playlist = await _owned_playlist(db, playlist_id, current_user.id)
    requested_ids = payload.file_ids if payload.allow_duplicates else list(dict.fromkeys(payload.file_ids))
    unique_ids = list(dict.fromkeys(requested_ids))
    files = (await db.execute(select(File).where(File.user_id == current_user.id, File.id.in_(unique_ids), File.is_hidden.is_(False), File.file_type.in_(("audio", "video"))))).scalars().all()
    found = {file.id for file in files}
    if found != set(unique_ids):
        raise HTTPException(status_code=400, detail="Only owned audio and video files can be added")
    existing = {item.file_id for item in playlist.items}
    position = max((item.position for item in playlist.items), default=-1) + 1
    for file_id in requested_ids:
        if payload.allow_duplicates or file_id not in existing:
            db.add(PlaylistItem(playlist_id=playlist.id, file_id=file_id, position=position))
            position += 1
    await db.flush()
    _refresh_auto_covers(await _owned_playlist(db, playlist_id, current_user.id))
    await db.commit()
    return _playlist_response(await _owned_playlist(db, playlist_id, current_user.id))


@router.delete("/{playlist_id}/items/{file_id}", response_model=PlaylistResponse)
async def remove_playlist_item(playlist_id: int, file_id: int, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    playlist = await _owned_playlist(db, playlist_id, current_user.id)
    if file_id not in {item.file_id for item in playlist.items}:
        raise HTTPException(status_code=404, detail="Playlist item not found")
    await db.execute(delete(PlaylistItem).where(PlaylistItem.playlist_id == playlist.id, PlaylistItem.file_id == file_id))
    await db.flush()
    await _normalize_positions(db, playlist.id)
    _refresh_auto_covers(await _owned_playlist(db, playlist_id, current_user.id))
    await db.commit()
    return _playlist_response(await _owned_playlist(db, playlist_id, current_user.id))


async def _normalize_positions(db: AsyncSession, playlist_id: int, file_ids: list[int] | None = None):
    if file_ids is None:
        items = (await db.execute(select(PlaylistItem).where(PlaylistItem.playlist_id == playlist_id).order_by(PlaylistItem.position, PlaylistItem.id))).scalars().all()
    else:
        items_by_file = {item.file_id: item for item in (await db.execute(select(PlaylistItem).where(PlaylistItem.playlist_id == playlist_id))).scalars().all()}
        items = [items_by_file[file_id] for file_id in file_ids]
    for position, item in enumerate(items):
        item.position = position


async def _normalize_item_positions(db: AsyncSession, playlist_id: int, item_ids: list[int]):
    items_by_id = {item.id: item for item in (await db.execute(select(PlaylistItem).where(PlaylistItem.playlist_id == playlist_id))).scalars().all()}
    for position, item_id in enumerate(item_ids):
        items_by_id[item_id].position = position


@router.put("/{playlist_id}/reorder", response_model=PlaylistResponse)
async def reorder_playlist(playlist_id: int, payload: PlaylistReorder, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    playlist = await _owned_playlist(db, playlist_id, current_user.id)
    if payload.item_ids is not None:
        current_ids = [item.id for item in playlist.items]
        if len(payload.item_ids) != len(set(payload.item_ids)) or set(payload.item_ids) != set(current_ids):
            raise HTTPException(status_code=400, detail="Reorder must include every playlist item exactly once")
        await _normalize_item_positions(db, playlist.id, payload.item_ids)
    elif payload.file_ids is not None:
        current_ids = [item.file_id for item in playlist.items]
        if len(payload.file_ids) != len(set(payload.file_ids)) or set(payload.file_ids) != set(current_ids):
            raise HTTPException(status_code=400, detail="Reorder must include every playlist file exactly once")
        await _normalize_positions(db, playlist.id, payload.file_ids)
    else:
        raise HTTPException(status_code=400, detail="No playlist order supplied")
    await db.commit()
    return _playlist_response(await _owned_playlist(db, playlist_id, current_user.id))


@router.delete("/{playlist_id}/items/item/{item_id}", response_model=PlaylistResponse)
async def remove_playlist_item_by_id(playlist_id: int, item_id: int, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    playlist = await _owned_playlist(db, playlist_id, current_user.id)
    item = next((candidate for candidate in playlist.items if candidate.id == item_id), None)
    if item is None:
        raise HTTPException(status_code=404, detail="Playlist item not found")
    await db.delete(item)
    await db.flush()
    await _normalize_positions(db, playlist.id)
    _refresh_auto_covers(await _owned_playlist(db, playlist_id, current_user.id))
    await db.commit()
    return _playlist_response(await _owned_playlist(db, playlist_id, current_user.id))


@router.post("/{playlist_id}/shuffle", response_model=PlaylistResponse)
async def shuffle_playlist(playlist_id: int, db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    playlist = await _owned_playlist(db, playlist_id, current_user.id)
    file_ids = [item.file_id for item in playlist.items]
    random.shuffle(file_ids)
    if file_ids:
        await _normalize_positions(db, playlist.id, file_ids)
        await db.commit()
    return _playlist_response(await _owned_playlist(db, playlist_id, current_user.id))
