"""Narrow HTTP automation for importing YouTube and Instagram links."""
from datetime import datetime
import hashlib
import secrets

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import get_current_user
from ..config import get_settings
from ..database import get_db
from ..downloader import classify_import_url
from ..models import LinkAutomationKey, User
from .files import LinkImportRequest, import_link

router = APIRouter(prefix="/automation/links", tags=["Link automation"])
limiter = Limiter(key_func=get_remote_address)
TOKEN_PREFIX = "komod_link_"
settings = get_settings()


class AutomationLinkRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    folder_id: int | None = None


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _require_admin(user: User) -> None:
    if user.telegram_id not in settings.admin_users:
        raise HTTPException(403, "ارسال لینک با API فقط برای مدیر فعال است.")


@router.get("/key")
async def key_status(request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)):
    # Key management must always refer to the account that signed in, even if a
    # client accidentally carries a shared-workspace header.
    user = request.state.signed_in_user
    _require_admin(user)
    row = await db.get(LinkAutomationKey, user.id)
    return {"enabled": row is not None, "telegram_id": user.telegram_id,
            "created_at": row.created_at if row else None, "last_used_at": row.last_used_at if row else None}


@router.put("/key")
async def rotate_key(request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)):
    user = request.state.signed_in_user
    _require_admin(user)
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    row = await db.get(LinkAutomationKey, user.id)
    if row is None:
        row = LinkAutomationKey(user_id=user.id, token_hash=_token_hash(token))
        db.add(row)
    else:
        row.token_hash = _token_hash(token)
        row.created_at = datetime.utcnow()
        row.last_used_at = None
    await db.commit()
    return {"token": token, "telegram_id": user.telegram_id,
            "message": "کلید فقط همین یک‌بار نمایش داده می‌شود. کلید قبلی از اعتبار افتاد."}


@router.delete("/key")
async def revoke_key(request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)):
    user = request.state.signed_in_user
    _require_admin(user)
    row = await db.get(LinkAutomationKey, user.id)
    if row:
        await db.delete(row)
        await db.commit()
    return {"revoked": row is not None}


@router.post("", status_code=202)
@limiter.limit("10/minute")
async def submit_link(
    request: Request,
    payload: AutomationLinkRequest,
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    token = authorization.removeprefix("Bearer ").strip() if authorization and authorization.startswith("Bearer ") else ""
    if not token.startswith(TOKEN_PREFIX) or len(token) > 160:
        raise HTTPException(401, "کلید ارسال لینک معتبر نیست.")
    row = (await db.execute(select(LinkAutomationKey).where(LinkAutomationKey.token_hash == _token_hash(token)))).scalar_one_or_none()
    if row is None:
        raise HTTPException(401, "کلید ارسال لینک معتبر نیست.")
    user = await db.get(User, row.user_id)
    if user is None or not user.is_active:
        raise HTTPException(403, "حساب مقصد غیرفعال است.")
    _require_admin(user)
    if classify_import_url(payload.url.strip()) not in {"youtube", "instagram"}:
        raise HTTPException(400, "فقط لینک یوتیوب و اینستاگرام پذیرفته می‌شود.")
    result = await import_link(
        LinkImportRequest(url=payload.url, folder_id=payload.folder_id), request, db, user,
    )
    row.last_used_at = datetime.utcnow()
    await db.commit()
    return {**result, "telegram_id": user.telegram_id}
