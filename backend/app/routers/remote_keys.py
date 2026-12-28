"""Browser-session management and Bearer authentication for the remote API."""
from datetime import datetime, timedelta
import hashlib
import secrets

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from ..auth import get_current_user, security
from ..config import get_settings
from ..database import get_db
from ..models import RemoteApiKey, User
from ..services import remote_library

router = APIRouter(prefix="/automation", tags=["Remote API key"])
PREFIX = "komod_api_"


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _require_admin(user: User) -> User:
    if user.telegram_id not in get_settings().admin_users:
        raise HTTPException(403, "دسترسی به API فقط برای مدیر فعال است.")
    return user


async def key_owner(request: Request, _: User = Depends(get_current_user)) -> User:
    return _require_admin(request.state.signed_in_user)


@router.get("/key")
async def key_status(user: User = Depends(key_owner), db: AsyncSession = Depends(get_db)):
    key = await db.get(RemoteApiKey, user.id)
    if key is None or key.auth_version != user.auth_version:
        return {"enabled": False, "created_at": None, "last_used_at": None}
    return {"enabled": True, "created_at": key.created_at, "last_used_at": key.last_used_at}


@router.put("/key")
async def rotate_key(user: User = Depends(key_owner), db: AsyncSession = Depends(get_db)):
    token = PREFIX + secrets.token_urlsafe(32)
    key = await db.get(RemoteApiKey, user.id)
    if key is None:
        key = RemoteApiKey(user_id=user.id)
        db.add(key)
    key.token_hash = _digest(token)
    key.auth_version = user.auth_version
    key.created_at = datetime.utcnow()
    key.last_used_at = None
    await db.commit()
    return {"token": token, "enabled": True, "created_at": key.created_at, "last_used_at": None}


@router.delete("/key", status_code=204)
async def revoke_key(user: User = Depends(key_owner), db: AsyncSession = Depends(get_db)):
    key = await db.get(RemoteApiKey, user.id)
    if key:
        await db.delete(key)
        await db.commit()


async def remote_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: AsyncSession = Depends(get_db),
):
    token = credentials.credentials if credentials else ""
    invalid = HTTPException(401, "کلید API معتبر نیست.", headers={"WWW-Authenticate": "Bearer"})
    if not token.startswith(PREFIX) or len(token) > 128:
        raise invalid
    row = (await db.execute(
        select(RemoteApiKey, User).join(User, User.id == RemoteApiKey.user_id)
        .options(defer(User.profile_photo))
        .where(RemoteApiKey.token_hash == _digest(token), RemoteApiKey.auth_version == User.auth_version)
    )).one_or_none()
    if row is None:
        raise invalid
    key, user = row
    if not user.is_active:
        raise HTTPException(403, "حساب غیرفعال است.")
    _require_admin(user)
    if request.headers.get("X-Workspace-User") or "workspace" in request.query_params:
        raise HTTPException(403, "کلید فقط به کمد شخصی دسترسی دارد.")
    request.state.signed_in_user = user
    if not key.last_used_at or key.last_used_at < datetime.utcnow() - timedelta(minutes=1):
        key.last_used_at = datetime.utcnow()
        await db.commit()
    marker = remote_library.set(True)
    try:
        yield user
    finally:
        remote_library.reset(marker)
