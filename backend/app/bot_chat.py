"""Private-message receipts. Never infer message IDs from gaps in a chat."""
import logging
from datetime import datetime, timedelta

from pyrogram import raw
from pyrogram.errors import MessageDeleteForbidden, MessageIdInvalid
from sqlalchemy import delete, select

from .database import async_session
from .json_fields import load_json_object
from .models import BotChatMessage as Receipt, ProcessingJob, User
from .processing_jobs import TERMINAL_STATES

logger = logging.getLogger(__name__)


async def remember_messages(client, chat_id: int, ids: list[int]) -> None:
    if chat_id <= 0 or not ids or not getattr(client, "me", None):
        return
    try:
        async with async_session() as db:
            await db.execute(delete(Receipt).where(Receipt.created_at < datetime.utcnow() - timedelta(hours=48)))
            for mid in set(ids):
                if mid > 0:
                    await db.merge(Receipt(bot_id=client.me.id, chat_id=chat_id, message_id=mid))
            await db.commit()
    except Exception:
        logger.warning("Could not record Telegram private message IDs", exc_info=True)


async def remember_sent(client, query, result) -> None:
    # Pyrogram replies, media, copies and forwards all pass through invoke.
    peer = getattr(query, "to_peer", None) or getattr(query, "peer", None)
    if not isinstance(peer, raw.types.InputPeerUser):
        return
    if isinstance(result, raw.types.UpdateShortSentMessage):
        ids = [result.id]
    else:
        ids = [update.message.id for update in getattr(result, "updates", ())
               if isinstance(update, raw.types.UpdateNewMessage)
               and getattr(update.message, "out", False)
               and getattr(update.message.peer_id, "user_id", None) == peer.user_id]
    await remember_messages(client, peer.user_id, ids)


async def clear_private_chat(client, chat_id: int, through: int | None = None) -> dict[str, int]:
    if chat_id <= 0 or not getattr(client, "me", None):
        raise ValueError("گفت‌وگوی خصوصی ربات در دسترس نیست.")
    scope = [Receipt.bot_id == client.me.id, Receipt.chat_id == chat_id,
             Receipt.created_at >= datetime.utcnow() - timedelta(hours=48)]
    if through is not None:
        scope.append(Receipt.message_id <= through)
    async with async_session() as db:
        # Direct conversions and pending save choices still need their messages.
        active = await db.execute(select(ProcessingJob.kind, ProcessingJob.payload_json).join(User).where(
            User.telegram_id == chat_id, ProcessingJob.kind.in_(("stt","tts","speech_review")),
            ProcessingJob.state.notin_(TERMINAL_STATES),
        ))
        protected = set()
        for kind, raw in active:
            payload = load_json_object(raw)
            if kind == "speech_review":
                protected.update(payload.get(field) for field in ("source_id", "out_id", "panel"))
            else:
                protected.add(payload.get("private_message_id"))
                protected.add((payload.get("bot_review") or {}).get("source_id"))
        ids = list(await db.scalars(select(Receipt.message_id).where(*scope).order_by(Receipt.message_id)))
        waiting = len(protected.intersection(ids))
        ids = [mid for mid in ids if mid not in protected]

    async def remove(batch):
        try:
            affected = await client.delete_messages(chat_id, batch, revoke=True)
            return batch, min(len(batch), int(affected or 0))
        except (MessageIdInvalid, MessageDeleteForbidden):
            if len(batch) == 1:
                return [], 0
            middle = len(batch) // 2
            left, a = await remove(batch[:middle])
            right, b = await remove(batch[middle:])
            return left + right, a + b

    removed = processed = 0
    for start in range(0, len(ids), 100):
        try:
            completed, count = await remove(ids[start:start + 100])
        except Exception:
            logger.warning("Private chat cleanup interrupted", exc_info=True)
            break
        removed += count
        processed += len(completed)
        async with async_session() as db:
            await db.execute(delete(Receipt).where(*scope, Receipt.message_id.in_(completed)))
            await db.commit()
    return {"deleted": removed, "failed": len(ids) - processed, "waiting": waiting}
