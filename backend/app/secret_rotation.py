"""Best-effort migration of legacy encrypted user fields to the active key."""

from __future__ import annotations

import logging

from sqlalchemy import or_, select

from .config import get_settings
from .database import async_session
from sqlalchemy.orm import load_only

from .encrypted_data import needs_rotation, rotate_value
from .instagram_inbox import INSTAGRAM_TOKEN_ENCRYPTION_CONTEXT, INSTAGRAM_TOKEN_KEY
from .models import AppSetting, User


logger = logging.getLogger(__name__)

_FIELDS = (
    ("totp_secret_encrypted", "komod-2fa"),
    ("gemini_api_keys_encrypted", "gemini-user-keys:v1"),
    ("google_drive_credentials_encrypted", "google-drive:v1"),
)


async def rotate_persisted_user_secrets() -> tuple[int, int]:
    """Re-encrypt readable legacy values; return (rotated, unreadable)."""
    if not get_settings().data_encryption_key.strip():
        return 0, 0
    rotated = 0
    unreadable = 0
    async with async_session() as db:
        batch_size = 128
        query = select(User).options(load_only(
            User.id, *(getattr(User, field) for field, _ in _FIELDS)
        )).where(or_(*(
            getattr(User, field).isnot(None) for field, _ in _FIELDS
        ))).order_by(User.id).limit(batch_size)
        last_id = None
        while True:
            users = (await db.execute(query if last_id is None else query.where(User.id > last_id))).scalars().all()
            if not users:
                break
            last_id = users[-1].id
            for user in users:
                for field, context in _FIELDS:
                    current = getattr(user, field)
                    if not needs_rotation(current):
                        continue
                    updated = rotate_value(current, context=context)
                    if updated is None:
                        unreadable += 1
                        logger.error("Could not rotate encrypted field user=%s field=%s", user.id, field)
                        continue
                    setattr(user, field, updated)
                    rotated += 1
            if len(users) < batch_size:
                break
            # Release dirty ORM instances while keeping the original atomic commit.
            await db.flush()
        token_setting = await db.get(AppSetting, INSTAGRAM_TOKEN_KEY)
        if token_setting is not None and needs_rotation(token_setting.value):
            updated_setting = rotate_value(token_setting.value, context=INSTAGRAM_TOKEN_ENCRYPTION_CONTEXT)
            if updated_setting is None:
                unreadable += 1
                logger.error("Could not rotate encrypted app setting key=%s", INSTAGRAM_TOKEN_KEY)
            else:
                token_setting.value = updated_setting
                rotated += 1
        if rotated:
            await db.commit()
    return rotated, unreadable
