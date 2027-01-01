"""Browser-session management and Bearer authentication for the remote API."""
from datetime import datetime, timedelta
from typing import Annotated
import hashlib
import secrets

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import case, delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from ..auth import get_current_user, security
from ..config import get_settings
from ..database import get_db
from ..models import RemoteApiGrant, RemoteApiKey, User
from ..services import remote_library

router = APIRouter(prefix="/automation", tags=["Remote API key"])
PREFIX = "komod_api_"


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


SCOPES = {
    "read": "مشاهدهٔ فایل‌ها، متن، کشوها و جعبه‌ها",
    "stream": "پخش و دانلود",
    "upload": "آپلود فایل",
    "edit": "ویرایش فایل و مدیریت کشو و جعبه",
    "delete": "حذف فایل، کشو و جعبه",
    "links": "دریافت لینک",
    "tts": "تبدیل متن به صدا",
    "stt": "تبدیل صدا به متن",
    "refine": "ویرایش هوشمند متن",
    "send": "ارسال به تلگرام",
    "destinations": "مشاهده و مدیریت مقصدهای تلگرام",
    "settings": "مشاهده و تغییر تنظیمات",
}


class ApiPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    limits: dict[str, Annotated[int, Field(strict=True, ge=0, le=1_000_000)]] = Field(max_length=len(SCOPES))


async def policy(db: AsyncSession, user: User):
    if user.telegram_id in get_settings().admin_users:
        return {"limits": dict.fromkeys(SCOPES, 0), "used": {}, "labels": SCOPES}
    rows = (await db.scalars(select(RemoteApiGrant).where(
        RemoteApiGrant.user_id == user.id, RemoteApiGrant.enabled.is_(True),
    ))).all()
    today = datetime.utcnow().date()
    return {
        "limits": {row.scope: row.daily_limit for row in rows if row.scope in SCOPES},
        "used": {row.scope: row.used_today for row in rows if row.usage_date == today},
        "labels": SCOPES,
    }


async def managed_account(user_id: int, request: Request, _: User = Depends(get_current_user),
                          db: AsyncSession = Depends(get_db)):
    if request.state.signed_in_user.telegram_id not in get_settings().admin_users:
        raise HTTPException(403, "فقط مدیر می‌تواند دسترسی‌ها را تغییر دهد.")
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "کاربر پیدا نشد.")
    if user.telegram_id in get_settings().admin_users:
        raise HTTPException(403, "دسترسی مدیر قابل تغییر نیست.")
    return user


@router.get("/users/{user_id}")
async def get_policy(user: User = Depends(managed_account), db: AsyncSession = Depends(get_db)):
    return await policy(db, user)


@router.put("/users/{user_id}")
async def set_policy(payload: ApiPolicy, user: User = Depends(managed_account), db: AsyncSession = Depends(get_db)):
    limits = payload.limits
    if limits.keys() - SCOPES.keys():
        raise HTTPException(422, "قابلیت یا سقف روزانه معتبر نیست.")
    rows = (await db.scalars(select(RemoteApiGrant).where(RemoteApiGrant.user_id == user.id))).all()
    grants = {row.scope: row for row in rows}
    for row in rows:
        row.enabled = row.scope in limits
    for scope, limit in limits.items():
        if scope in grants:
            grants[scope].daily_limit = limit
        else:
            db.add(RemoteApiGrant(user_id=user.id, scope=scope, enabled=True, daily_limit=limit))
    if not limits:
        await db.execute(delete(RemoteApiKey).where(RemoteApiKey.user_id == user.id))
    await db.commit()
    return await policy(db, user)


async def consume(db: AsyncSession, user: User, *scopes: str, count: bool = True):
    """Reserve quota atomically across workers. Polling needs permission but costs no jobs."""
    if user.telegram_id in get_settings().admin_users:
        return
    today = datetime.utcnow().date()
    grant = RemoteApiGrant
    for scope in sorted(set(scopes)):
        permitted = (grant.user_id == user.id, grant.scope == scope, grant.enabled.is_(True))
        if count:
            used = case((grant.usage_date == today, grant.used_today), else_=0)
            accepted = await db.scalar(update(grant).where(
                *permitted, or_(grant.daily_limit == 0, used < grant.daily_limit),
            ).values(usage_date=today, used_today=used + 1).returning(grant.scope))
            if accepted:
                continue
        if not await db.scalar(select(grant.scope).where(*permitted)):
            raise HTTPException(403, f"دسترسی API به «{SCOPES[scope]}» فعال نیست.")
        if count:
            raise HTTPException(429, f"سقف روزانهٔ «{SCOPES[scope]}» تمام شده است.")
    if count:
        await db.commit()


async def key_owner(request: Request, _: User = Depends(get_current_user)) -> User:
    return request.state.signed_in_user


@router.get("/key")
async def key_status(user: User = Depends(key_owner), db: AsyncSession = Depends(get_db)):
    access = await policy(db, user)
    key = await db.get(RemoteApiKey, user.id)
    if key is None or key.auth_version != user.auth_version:
        return {**access, "enabled": False, "created_at": None, "last_used_at": None}
    return {**access, "enabled": True, "created_at": key.created_at, "last_used_at": key.last_used_at}


@router.put("/key")
async def rotate_key(user: User = Depends(key_owner), db: AsyncSession = Depends(get_db)):
    if not (await policy(db, user))["limits"]:
        raise HTTPException(403, "مدیر هنوز دسترسی API را فعال نکرده است.")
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
    if request.headers.get("X-Workspace-User") or "workspace" in request.query_params:
        raise HTTPException(403, "کلید فقط به کمد شخصی دسترسی دارد.")
    request.state.signed_in_user = user
    if not key.last_used_at or key.last_used_at < datetime.utcnow() - timedelta(minutes=1):
        key.last_used_at = datetime.utcnow()
        await db.commit()
    marker = remote_library.set("admin" if user.telegram_id in get_settings().admin_users else "restricted")
    try:
        yield user
    finally:
        remote_library.reset(marker)
