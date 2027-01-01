"""Shared access list for bot commands and browser administration."""
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import telegram
from .models import User


async def allow_telegram_user(db: AsyncSession, telegram_id: int, display_name: str | None = None) -> User:
    """Add an allowed Telegram account without deleting any previous data."""
    if not 0 < telegram_id < 2**53:
        raise HTTPException(status_code=422, detail="آیدی تلگرام معتبر نیست.")
    user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
    if user is None:
        user = User(telegram_id=telegram_id, display_name=(display_name or "").strip() or None)
        db.add(user)
    else:
        user.is_active = True
        if display_name is not None:
            user.display_name = display_name.strip() or None
    # If Telegram already knows this account (for example it has started the
    # bot before), fill the real profile automatically. Failure is harmless:
    # Telegram bots cannot resolve an arbitrary numeric id they never met.
    if telegram.tg_client is not None:
        try:
            profile = await telegram.tg_client.get_users(telegram_id)
            user.username = profile.username
            user.first_name = profile.first_name
            user.last_name = profile.last_name
        except Exception:
            pass
    await db.commit()
    await db.refresh(user)
    return user
