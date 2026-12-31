"""Administrator-only Telegram group approval and quota management."""
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from ..bot_ui import group_menu_keyboard

from .. import telegram
from ..database import get_db
from ..models import AppSetting, GroupCabinet, GroupCabinetItem, TelegramDestination, TelegramGroupSettings, TelegramGroupUsage, User
from ..group_tools import GROUP_VOICE_PREFIX, get_or_create_group_cabinet, set_group_voice
from ..tts import VOICE_OPTIONS
from .accounts import require_admin

router = APIRouter(prefix="/admin/groups", tags=["Admin Telegram groups"])
OPERATIONS = ("tts", "stt", "link")
LINK_NOTIFY_SETTING = "telegram_link_notifications_enabled"


class GroupSettingsUpdate(BaseModel):
    approved: bool | None = None
    tts_enabled: bool | None = None
    stt_enabled: bool | None = None
    link_enabled: bool | None = None
    stt_ask_prompt: bool | None = None
    link_notify_enabled: bool | None = None
    tts_daily_limit: int | None = None
    stt_daily_limit: int | None = None
    link_daily_limit: int | None = None
    member_tts_daily_limit: int | None = None
    member_stt_daily_limit: int | None = None
    member_link_daily_limit: int | None = None
    voice_name: str | None = None
    group_cabinet_max_bytes: int | None = None
    group_cabinet_member_daily_limit: int | None = None


class TelegramOptionsUpdate(BaseModel):
    link_notify_enabled: bool


async def _serialize_groups(db: AsyncSession) -> list[dict]:
    groups = (await db.execute(select(TelegramGroupSettings).order_by(TelegramGroupSettings.updated_at.desc()))).scalars().all()
    destinations = (await db.execute(select(TelegramDestination).where(
        TelegramDestination.chat_type.in_(("group", "supergroup", "channel"))
    ).order_by(TelegramDestination.created_at.desc()))).scalars().all()
    by_chat: dict[int, TelegramDestination] = {}
    for item in destinations:
        by_chat.setdefault(item.chat_id, item)
    if not by_chat:
        return []
    # A read must never create cabinets or race with group registration.
    cabinets = {row.chat_id: row for row in (await db.scalars(
        select(GroupCabinet).where(GroupCabinet.chat_id.in_(list(by_chat)))
    )).all()}
    voices = dict((await db.execute(select(AppSetting.key, AppSetting.value).where(
        AppSetting.key.in_([f"{GROUP_VOICE_PREFIX}{chat_id}" for chat_id in by_chat])
    ))).all())
    owner_ids = {item.user_id for item in by_chat.values()}
    owners = (await db.execute(select(User).where(User.id.in_(owner_ids)))).scalars().all() if owner_ids else []
    owner_by_id = {item.id: item for item in owners}
    today = datetime.utcnow().date()
    usage_rows = (await db.execute(select(TelegramGroupUsage).where(
        TelegramGroupUsage.chat_id.in_(list(by_chat)),
        TelegramGroupUsage.usage_date >= today - timedelta(days=29),
    ))).scalars().all()
    usage_by_chat = {item.chat_id: item for item in usage_rows if item.telegram_user_id == 0 and item.usage_date == today}
    period_usage: dict[int, dict] = {}
    for item in usage_rows:
        bucket = period_usage.setdefault(item.chat_id, {
            "seven": {f"{operation}_count": 0 for operation in OPERATIONS},
            "thirty": {f"{operation}_count": 0 for operation in OPERATIONS},
            "members": set(),
        })
        # telegram_user_id=0 is the authoritative group total. Member rows are
        # kept separately to report active member count without double-counting.
        if item.telegram_user_id == 0:
            for operation in OPERATIONS:
                count = int(getattr(item, f"{operation}_count", 0))
                bucket["thirty"][f"{operation}_count"] += count
                if item.usage_date >= today - timedelta(days=6):
                    bucket["seven"][f"{operation}_count"] += count
        elif any(int(getattr(item, f"{operation}_count", 0)) for operation in OPERATIONS):
            bucket["members"].add(item.telegram_user_id)
    result = []
    for group in groups:
        destination = by_chat.get(group.chat_id)
        if destination is None:
            continue
        owner = owner_by_id.get(destination.user_id)
        usage = usage_by_chat.get(group.chat_id)
        periods = period_usage.get(group.chat_id, {
            "seven": {f"{operation}_count": 0 for operation in OPERATIONS},
            "thirty": {f"{operation}_count": 0 for operation in OPERATIONS},
            "members": set(),
        })
        cabinet = cabinets.get(group.chat_id)
        result.append({
            "chat_id": group.chat_id, "title": group.title,
            "approved": bool(group.approved), "chat_type": destination.chat_type,
            "requested_at": destination.created_at,
            "requested_by": ({"telegram_id": owner.telegram_id, "name": owner.display_name or owner.first_name or owner.username or str(owner.telegram_id)} if owner else None),
            **{f"{operation}_enabled": bool(getattr(group, f"{operation}_enabled")) for operation in OPERATIONS},
            **{f"{operation}_daily_limit": int(getattr(group, f"{operation}_daily_limit")) for operation in OPERATIONS},
            **{f"member_{operation}_daily_limit": int(getattr(group, f"member_{operation}_daily_limit")) for operation in OPERATIONS},
            "stt_ask_prompt": bool(group.stt_ask_prompt),
            "link_notify_enabled": bool(group.link_notify_enabled),
            "usage": {f"{operation}_count": int(getattr(usage, f"{operation}_count", 0)) for operation in OPERATIONS},
            "usage_periods": {
                "seven_days": periods["seven"], "thirty_days": periods["thirty"],
                "active_members": len(periods["members"]),
            },
            "voice_name": voices.get(f"{GROUP_VOICE_PREFIX}{group.chat_id}") or "Kore",
            "group_cabinet_max_bytes": int(cabinet.max_storage_bytes or 0) if cabinet else 0,
            "group_cabinet_member_daily_limit": int(cabinet.member_daily_add_limit or 0) if cabinet else 50,
            "group_cabinet_storage_channel_id": cabinet.storage_channel_id if cabinet else None,
        })
    return result


@router.get("")
async def list_groups(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    return await _serialize_groups(db)


@router.get("/options")
async def telegram_options(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    row = await db.get(AppSetting, LINK_NOTIFY_SETTING)
    return {"link_notify_enabled": row is None or row.value.strip().lower() not in {"0", "false", "off"}}


@router.patch("/options")
async def update_telegram_options(payload: TelegramOptionsUpdate, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    row = await db.get(AppSetting, LINK_NOTIFY_SETTING)
    value = "true" if payload.link_notify_enabled else "false"
    if row is None:
        db.add(AppSetting(key=LINK_NOTIFY_SETTING, value=value))
    else:
        row.value = value
    await db.commit()
    return {"link_notify_enabled": payload.link_notify_enabled}


@router.patch("/{chat_id}")
async def update_group(chat_id: int, payload: GroupSettingsUpdate, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    group = await db.get(TelegramGroupSettings, chat_id)
    destinations = (await db.execute(select(TelegramDestination).where(TelegramDestination.chat_id == chat_id))).scalars().all()
    if group is None or not destinations:
        raise HTTPException(status_code=404, detail="گروه پیدا نشد.")
    values = payload.model_dump(exclude_unset=True)
    approved = values.pop("approved", None)
    voice_name = values.pop("voice_name", None)
    cabinet_max_bytes = values.pop("group_cabinet_max_bytes", None)
    cabinet_member_limit = values.pop("group_cabinet_member_daily_limit", None)
    if cabinet_max_bytes is not None and not 0 <= int(cabinet_max_bytes) <= 1_000_000_000_000:
        raise HTTPException(status_code=422, detail="سقف فضای کمد گروه معتبر نیست.")
    if cabinet_member_limit is not None and not 0 <= int(cabinet_member_limit) <= 100_000:
        raise HTTPException(status_code=422, detail="سقف افزودن روزانهٔ عضو معتبر نیست.")
    if voice_name is not None and voice_name not in {item["value"] for item in VOICE_OPTIONS}:
        raise HTTPException(status_code=422, detail="گوینده انتخاب‌شده معتبر نیست.")
    for key, value in values.items():
        if key.endswith("_daily_limit") and not 0 <= int(value) <= 100_000:
            raise HTTPException(status_code=422, detail="سقف مصرف باید بین صفر تا ۱۰۰٬۰۰۰ باشد.")
        setattr(group, key, value)
    if approved is not None:
        group.approved = approved
        for destination in destinations:
            destination.enabled = approved
    if cabinet_max_bytes is not None or cabinet_member_limit is not None:
        cabinet = await get_or_create_group_cabinet(db, chat_id, title="کمد گروه")
        if cabinet_max_bytes is not None:
            cabinet.max_storage_bytes = int(cabinet_max_bytes)
        if cabinet_member_limit is not None:
            cabinet.member_daily_add_limit = int(cabinet_member_limit)
    await db.commit()
    if voice_name is not None:
        await set_group_voice(db, chat_id, voice_name)
    if approved and telegram.tg_client is not None:
        try:
            await telegram.tg_client.send_message(
                chat_id,
                "✅ اتصال این گروه توسط مدیر کمد تأیید شد. ابزارهای فعال از حالا قابل استفاده‌اند.",
                reply_markup=group_menu_keyboard(),
            )
        except Exception:
            pass
    return next(item for item in await _serialize_groups(db) if item["chat_id"] == chat_id)


@router.delete("/{chat_id}")
async def reject_group(chat_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    await db.execute(delete(TelegramDestination).where(TelegramDestination.chat_id == chat_id))
    await db.execute(delete(TelegramGroupUsage).where(TelegramGroupUsage.chat_id == chat_id))
    cabinet = (await db.execute(select(GroupCabinet).where(GroupCabinet.chat_id == chat_id))).scalar_one_or_none()
    if cabinet is not None:
        await db.execute(delete(GroupCabinetItem).where(GroupCabinetItem.cabinet_id == cabinet.id))
        await db.delete(cabinet)
    await db.execute(delete(TelegramGroupSettings).where(TelegramGroupSettings.chat_id == chat_id))
    await db.commit()
    return {"removed": True}
