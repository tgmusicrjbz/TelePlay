"""
JWT authentication utilities.
"""
from datetime import datetime, timedelta
import base64
import hashlib
import hmac
import secrets
import struct
import time
from typing import Optional

from jose import jwt, JWTError
from fastapi import Depends, HTTPException, status, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import bindparam, select, text, and_
from sqlalchemy.orm import defer

from .config import get_settings
from .database import get_db
from .json_fields import load_json_object
from .models import AuthSession, File, Folder, RoomMember, User, WatchRoom, WorkspaceGrant
from .schemas import TokenPayload

settings = get_settings()
security = HTTPBearer(auto_error=False)


def workspace_scope(request: Request | None) -> dict[str, list[int]] | None:
    return getattr(request.state, "workspace_scope", None) if request else None


def require_scoped_folder(request: Request | None, folder_id: int | None) -> None:
    scope = workspace_scope(request)
    if not scope or not (scope["folder_ids"] or scope["file_ids"]):
        return
    if folder_id is None or folder_id not in getattr(request.state, "workspace_allowed_folder_ids", set()):
        raise HTTPException(status_code=403, detail="این کشوی مقصد با تو به اشتراک گذاشته نشده است.")


async def scoped_folder_ids(db: AsyncSession, owner_user_id: int, roots: list[int]) -> set[int]:
    if not roots:
        return set()
    statement = text("""
        WITH RECURSIVE descendants AS (
            SELECT id FROM folders WHERE user_id = :user_id AND id IN :root_ids
            UNION ALL
            SELECT f.id FROM folders f JOIN descendants d ON f.parent_id = d.id
            WHERE f.user_id = :user_id
        ) SELECT id FROM descendants
    """).bindparams(bindparam("root_ids", expanding=True))
    result = await db.execute(statement, {"user_id": owner_user_id, "root_ids": roots})
    return {int(value) for value in result.scalars().all()}



def create_access_token(telegram_id: int, version: int = 0, session_id: str | None = None) -> str:
    """Create a JWT access token."""
    expire = datetime.utcnow() + timedelta(minutes=settings.jwt_expiry_minutes)
    payload = {
        "sub": str(telegram_id),  # Subject must be string
        "exp": expire,
        "type": "access",
        "ver": version
    }
    if session_id:
        payload["sid"] = session_id
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def create_refresh_token(telegram_id: int, version: int = 0, session_id: str | None = None) -> str:
    """Create a JWT refresh token (longer expiry)."""
    expire = datetime.utcnow() + timedelta(days=settings.refresh_token_expiry_days)
    payload = {
        "sub": str(telegram_id),  # Subject must be string
        "exp": expire,
        "type": "refresh",
        "ver": version
    }
    if session_id:
        payload["sid"] = session_id
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def create_telegram_login_token(telegram_id: int) -> str:
    """Create a short-lived proof that Telegram initiated an interactive login."""
    return jwt.encode({
        "sub": str(telegram_id),
        "exp": datetime.utcnow() + timedelta(minutes=5),
        "type": "telegram-login",
        "nonce": secrets.token_urlsafe(12),
    }, settings.jwt_secret, algorithm="HS256")


def create_vault_token(telegram_id: int, version: int = 0) -> str:
    """Create a short-lived token for viewing protected hidden content."""
    payload = {
        "sub": str(telegram_id), "exp": datetime.utcnow() + timedelta(minutes=30),
        "type": "vault", "ver": version,
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def create_public_share_token(public_hash: str) -> str:
    """Create a short-lived bearer used after unlocking a protected share."""
    return jwt.encode({
        "sub": public_hash,
        "exp": datetime.utcnow() + timedelta(hours=12),
        "type": "public-share",
    }, settings.jwt_secret, algorithm="HS256")


def create_private_file_link_token(owner_id: int, file_id: int, download: bool = False) -> str:
    """Create a temporary link scoped to one file and one disposition."""
    return jwt.encode({
        "sub": str(owner_id), "fid": file_id, "download": bool(download),
        "exp": datetime.utcnow() + timedelta(hours=24), "type": "private-file-link",
    }, settings.jwt_secret, algorithm="HS256")


def create_telegram_message_link_token(chat_id: int, message_id: int, file_name: str, mime_type: str | None, file_type: str, file_size: int | None = None, download: bool = False) -> str:
    """Create a temporary link to replied Telegram media without indexing it."""
    return jwt.encode({
        "sub": str(chat_id), "mid": int(message_id), "name": file_name[:255],
        "mime": (mime_type or "")[:120], "kind": file_type[:24], "size": int(file_size or 0), "download": bool(download),
        "exp": datetime.utcnow() + timedelta(hours=24), "type": "telegram-message-link",
    }, settings.jwt_secret, algorithm="HS256")


_SHORT_LINK_STRUCT = struct.Struct(">BqqIB")
_SHORT_LINK_SIGNATURE_BYTES = 12
_RECIPIENT_DELIVERY_STRUCT = struct.Struct(">qqqI")
_RECIPIENT_DELIVERY_SIGNATURE_BYTES = 8


def create_short_link_token(kind: str, owner_or_chat_id: int, object_id: int, download: bool = False) -> str:
    """Create a compact 24-hour link without server-side URL state."""
    kind_code = {"file": 1, "message": 2}.get(kind)
    if kind_code is None:
        raise ValueError("Unsupported short-link kind")
    body = _SHORT_LINK_STRUCT.pack(
        kind_code, int(owner_or_chat_id), int(object_id), int(time.time()) + 24 * 60 * 60, int(download),
    )
    signature = hmac.new(settings.jwt_secret.encode(), body, hashlib.sha256).digest()[:_SHORT_LINK_SIGNATURE_BYTES]
    return base64.urlsafe_b64encode(body + signature).decode().rstrip("=")


def verify_short_link_token(token: str) -> Optional[dict]:
    """Verify and unpack a compact file/message link."""
    try:
        raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
        # Only accept the canonical unpadded encoding emitted by this service.
        if base64.urlsafe_b64encode(raw).decode().rstrip("=") != token:
            return None
        expected_size = _SHORT_LINK_STRUCT.size + _SHORT_LINK_SIGNATURE_BYTES
        if len(raw) != expected_size:
            return None
        body, received_signature = raw[:-_SHORT_LINK_SIGNATURE_BYTES], raw[-_SHORT_LINK_SIGNATURE_BYTES:]
        expected_signature = hmac.new(settings.jwt_secret.encode(), body, hashlib.sha256).digest()[:_SHORT_LINK_SIGNATURE_BYTES]
        if not hmac.compare_digest(received_signature, expected_signature):
            return None
        kind_code, owner_or_chat_id, object_id, expires_at, download = _SHORT_LINK_STRUCT.unpack(body)
        if expires_at < int(time.time()) or kind_code not in {1, 2}:
            return None
        return {
            "kind": "file" if kind_code == 1 else "message",
            "sub": owner_or_chat_id,
            "oid": object_id,
            "exp": expires_at,
            "download": bool(download),
        }
    except (ValueError, TypeError, struct.error):
        return None


def create_recipient_delivery_token(recipient_telegram_id: int, chat_id: int, message_id: int) -> str:
    """Create a compact deep-link proof bound to exactly one Telegram recipient."""
    body = _RECIPIENT_DELIVERY_STRUCT.pack(
        int(recipient_telegram_id), int(chat_id), int(message_id), int(time.time()) + 10 * 60,
    )
    signature = hmac.new(settings.jwt_secret.encode(), body, hashlib.sha256).digest()[:_RECIPIENT_DELIVERY_SIGNATURE_BYTES]
    return base64.urlsafe_b64encode(body + signature).decode().rstrip("=")


def verify_recipient_delivery_token(token: str) -> Optional[dict]:
    try:
        raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
        # Only accept the canonical unpadded encoding emitted by this service.
        if base64.urlsafe_b64encode(raw).decode().rstrip("=") != token:
            return None
        expected_size = _RECIPIENT_DELIVERY_STRUCT.size + _RECIPIENT_DELIVERY_SIGNATURE_BYTES
        if len(raw) != expected_size:
            return None
        body, received_signature = raw[:-_RECIPIENT_DELIVERY_SIGNATURE_BYTES], raw[-_RECIPIENT_DELIVERY_SIGNATURE_BYTES:]
        expected_signature = hmac.new(settings.jwt_secret.encode(), body, hashlib.sha256).digest()[:_RECIPIENT_DELIVERY_SIGNATURE_BYTES]
        if not hmac.compare_digest(received_signature, expected_signature):
            return None
        recipient_id, chat_id, message_id, expires_at = _RECIPIENT_DELIVERY_STRUCT.unpack(body)
        if expires_at < int(time.time()):
            return None
        return {"recipient_id": recipient_id, "chat_id": chat_id, "message_id": message_id, "exp": expires_at}
    except (ValueError, TypeError, struct.error):
        return None


def create_collection_file_token(public_hash: str, file_id: int) -> str:
    return jwt.encode({
        "sub": public_hash, "fid": file_id,
        "exp": datetime.utcnow() + timedelta(hours=12), "type": "collection-file",
    }, settings.jwt_secret, algorithm="HS256")


def create_room_stream_token(owner_telegram_id: int, viewer_user_id: int, room_id: str, file_id: int, expires_at: datetime) -> str:
    """Short-lived proof allowing one room item to stream as its owner."""
    return jwt.encode({
        "sub": str(owner_telegram_id), "uid": viewer_user_id, "rid": room_id, "fid": file_id,
        "exp": expires_at + timedelta(minutes=5), "type": "room-stream",
    }, settings.jwt_secret, algorithm="HS256")


def verify_public_share_token(token: str | None, public_hash: str) -> bool:
    payload = verify_token_payload(token or "", "public-share")
    return bool(payload and payload.get("sub") == public_hash)


def has_vault_access(request: Request | None, user: User) -> bool:
    if not user.vault_password_hash:
        return False
    token = None
    if request is not None:
        token = request.headers.get("X-Komod-Vault-Token") or request.query_params.get("vault_token")
    payload = verify_token_payload(token, "vault") if token else None
    return bool(payload and payload.get("sub") == str(user.telegram_id) and payload.get("ver") == user.auth_version)


def require_vault_access(request: Request | None, user: User) -> None:
    if not has_vault_access(request, user):
        raise HTTPException(status_code=423, detail="گاوصندوق قفل است")


def verify_token_payload(token: str, token_type: str = "access") -> Optional[dict]:
    """Verify JWT token and return full payload if valid."""
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
        if payload.get("type") != token_type:
            return None
        return payload
    except (JWTError, ValueError):
        return None


def verify_token(token: str, token_type: str = "access") -> Optional[int]:
    """Verify JWT token and return telegram_id if valid."""
    payload = verify_token_payload(token, token_type)
    if not payload:
        return None
    
    sub = payload.get("sub")
    return int(sub) if sub is not None else None



async def get_current_user(
    request: Request = None,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    db: AsyncSession = Depends(get_db)
) -> User:
    """Dependency to get current authenticated user. Supports Bearer token or query param."""
    token = None
    
    # Try getting token from Authorization header
    if credentials:
        token = credentials.credentials
    
    # If not in header, try query parameter (for streaming/images)
    if not token and request and "token" in request.query_params:
        token = request.query_params["token"]
        
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    # Verify token
    try:
        payload = verify_token_payload(token)
        if not payload and request and request.url.path.startswith("/api/stream/"):
            room_payload = verify_token_payload(token, "room-stream")
            path_parts = request.url.path.rstrip("/").split("/")
            requested_file = next((int(part) for part in reversed(path_parts) if part.isdigit()), None)
            if room_payload and requested_file == room_payload.get("fid"):
                access = (await db.execute(
                    select(RoomMember.id).join(WatchRoom, WatchRoom.id == RoomMember.room_id).where(
                        RoomMember.room_id == room_payload.get("rid"),
                        RoomMember.user_id == room_payload.get("uid"),
                        WatchRoom.expires_at > datetime.utcnow(),
                    )
                )).scalar_one_or_none()
                if access: payload = room_payload
        telegram_id = int(payload.get("sub")) if payload and payload.get("sub") else None
        token_version = payload.get("ver") if payload else None
    except Exception:
        telegram_id = None
        token_version = None
    
    if not telegram_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    session_id = payload.get("sid") if payload else None
    statement = select(User).where(User.telegram_id == telegram_id)
    if request and request.url.path.startswith(("/api/files", "/api/folders", "/api/stream/", "/api/playlists", "/api/packs")):
        statement = statement.options(defer(User.profile_photo))
    if session_id:
        statement = statement.add_columns(AuthSession).outerjoin(AuthSession, and_(
            AuthSession.id == session_id, AuthSession.user_id == User.id,
        ))
        row = (await db.execute(statement)).one_or_none()
        user, session = row if row else (None, None)
    else:
        user = (await db.execute(statement)).scalar_one_or_none()
    
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
        )
    if not user.is_active:
        raise HTTPException(status_code=403, detail="User account is inactive")
    if request:
        # Keep the signed-in identity available when get_current_user switches
        # to the owner of a shared workspace.
        request.state.signed_in_user = user
    
    # Check token version for global logout
    if token_version is not None and token_version < user.auth_version:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has been invalidated",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if session_id:
        if session is None or session.revoked_at is not None:
            raise HTTPException(status_code=401, detail="Session has been revoked")
        if session.last_seen_at < datetime.utcnow() - timedelta(minutes=5):
            session.last_seen_at = datetime.utcnow()
            await db.commit()

    # Auth, administration and private playback/offline state always operate
    # on the signed-in identity.  A shared workspace only changes which
    # library is being browsed; it must never expose the owner's queue,
    # playback history or offline selections to a member.
    private_identity_paths = {
        "/api/files/player-state",
        "/api/files/play-history",
        "/api/files/offline-manifest",
    }
    if request and request.url.path not in private_identity_paths and not request.url.path.startswith(("/api/auth", "/api/admin", "/api/accounts", "/api/automation/")):
        workspace_raw = request.headers.get("X-Workspace-User") or request.query_params.get("workspace")
        if workspace_raw:
            try:
                workspace_user_id = int(workspace_raw)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid workspace")
            if workspace_user_id != user.id:
                grant = (await db.execute(select(WorkspaceGrant).where(
                    WorkspaceGrant.owner_user_id == workspace_user_id,
                    WorkspaceGrant.member_user_id == user.id,
                ))).scalar_one_or_none()
                if grant is None:
                    raise HTTPException(status_code=403, detail="Workspace access was not granted")
                if request.method not in {"GET", "HEAD", "OPTIONS"} and grant.permission != "write":
                    raise HTTPException(status_code=403, detail="This workspace is read-only")
                owner = await db.get(User, workspace_user_id)
                if owner is None or not owner.is_active:
                    raise HTTPException(status_code=404, detail="Workspace is unavailable")
                raw_scope = load_json_object(grant.scope_json)
                raw_folder_ids = raw_scope.get("folder_ids") if isinstance(raw_scope.get("folder_ids"), list) else []
                raw_file_ids = raw_scope.get("file_ids") if isinstance(raw_scope.get("file_ids"), list) else []
                scope = {
                    "folder_ids": [int(value) for value in raw_folder_ids[:5000] if str(value).isdigit()],
                    "file_ids": [int(value) for value in raw_file_ids[:100000] if str(value).isdigit()],
                }
                request.state.workspace_scope = scope
                if scope["folder_ids"] or scope["file_ids"]:
                    allowed_folders = await scoped_folder_ids(db, owner.id, scope["folder_ids"])
                    request.state.workspace_allowed_folder_ids = allowed_folders
                    file_id = request.path_params.get("file_id")
                    if file_id is not None:
                        item = await db.get(File, int(file_id))
                        if item is None or item.user_id != owner.id or (item.id not in scope["file_ids"] and item.folder_id not in allowed_folders):
                            raise HTTPException(status_code=403, detail="این فایل با تو به اشتراک گذاشته نشده است.")
                    folder_id = request.path_params.get("folder_id")
                    if folder_id is not None and int(folder_id) not in allowed_folders:
                        raise HTTPException(status_code=403, detail="این کشو با تو به اشتراک گذاشته نشده است.")
                    if request.method not in {"GET", "HEAD", "OPTIONS"} and file_id is None and folder_id is None and request.url.path not in {"/api/files/upload", "/api/files/import-link"}:
                        raise HTTPException(status_code=403, detail="این عملیات خارج از محدودهٔ اشتراک‌گذاری است.")
                return owner

    return user
