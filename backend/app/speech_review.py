"""Two independent save decisions for completed private Telegram speech jobs."""

import asyncio
import json
import logging
import time
from contextlib import suppress
from weakref import WeakValueDictionary

from pyrogram import enums
from sqlalchemy import select

from . import telegram
from .bot_ui import button, keyboard, short_name
from .database import async_session
from .models import File, Folder, ProcessingJob, User
from .services import sanitize_filename, select_best_thumbnail

logger = logging.getLogger(__name__)
TIMEOUT = 300
KIND = "speech_review"
_timers = {}
_locks = WeakValueDictionary()


def review_options(
    options, preferences, *, source=None, media=None, note=False, existing=False
):
    """Only private bot requests carry this descriptor through the queues."""
    return {
        "explicit": options.get("mode"),
        "auto": preferences.get("speech_timeout_save") is True,
        "source_id": getattr(source, "id", None),
        "source_unique": getattr(media, "file_unique_id", None),
        "source_name": getattr(media, "file_name", None),
        "note": note,
        "existing": existing,
        "requested": bool(options.get("save_source") and source),
    }


def _view(key, stage, info):
    result = "صدای ساخته‌شده" if info["kind"] == "tts" else "متن پیاده‌شده"
    source = "متن اصلی" if info["note"] else "فایل اصلی"
    if stage == "out":
        title = f"✨ {result} آماده‌ست!\nمی‌خوای توی کمد ذخیره‌اش کنم؟"
        if not (info["existing"] or info["requested"]):
            title += f"\nبعدش دربارهٔ {source} می‌پرسم."
    else:
        name = info.get("source_name") or ""
        title = f"{info['result']}\n\n📎 {source} رو توی کمد ذخیره کنم؟"
        if name:
            title += "\n" + short_name(name, 70)
    default = (
        "ذخیره‌اش می‌کنم."
        if stage == "out" and info["auto"]
        else "به کمد اضافه‌اش نمی‌کنم."
    )
    prefix = f"speech:{key}:{stage}:"
    return {
        "text": f"{title}\n\n⏳ اگه تا ۵ دقیقه جواب ندی، {default}",
        "parse_mode": enums.ParseMode.DISABLED,
        "reply_markup": keyboard(
            [
                button("🗄️ ذخیره کن", prefix + "yes", primary=True),
                button("💬 فقط توی چت", prefix + "no"),
            ]
        ),
    }


def _schedule(key, stage, deadline):
    old = _timers.pop(key, None)
    if old and old is not asyncio.current_task():
        old.cancel()
    task = asyncio.create_task(
        _expire(key, stage, deadline), name=f"speech-review-{key}"
    )
    _timers[key] = task


async def _expire(key, stage, deadline):
    try:
        await asyncio.sleep(max(0, deadline - time.time()))
        await decide(telegram.tg_client, key, stage)
    except Exception:
        logger.exception("Could not close speech review %s", key)
    finally:
        if _timers.get(key) is asyncio.current_task():
            _timers.pop(key, None)


async def recover():
    async with async_session() as db:
        rows = (
            await db.scalars(select(ProcessingJob).where(ProcessingJob.kind == KIND))
        ).all()
    for row in rows:
        _schedule(row.id, row.state, json.loads(row.payload_json)["deadline"])


async def cancel(client, uid):
    """Cancel the owner's outstanding private questions, including automatic saves."""
    async with async_session() as db:
        rows = (
            await db.scalars(
                select(ProcessingJob)
                .join(User)
                .where(ProcessingJob.kind == KIND, User.telegram_id == uid)
                .with_for_update()
            )
        ).all()
        panels = []
        for row in rows:
            info = json.loads(row.payload_json)
            if info["uid"] != uid:
                continue
            panels.append((row.id, info))
            await db.delete(row)
        await db.commit()
    for key, info in panels:
        timer = _timers.pop(key, None)
        if timer:
            timer.cancel()
        with suppress(Exception):
            await client.edit_message_text(
                uid,
                info["panel"],
                (info["result"] + "\n" if info.get("result") else "")
                + "✖️ پرسش ذخیره لغو شد.",
                reply_markup=None,
                parse_mode=enums.ParseMode.DISABLED,
            )


async def stop():
    tasks = list(_timers.values())
    _timers.clear()
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


async def _existing(db, user_id, unique, *, note=None):
    if not unique and not note:
        return None
    return await db.scalar(
        select(File)
        .where(
            File.user_id == user_id,
            File.file_unique_id == unique
            if unique
            else (File.file_type == "text") & (File.search_text == note),
            (File.is_hidden.is_(False) | File.pending_review.is_(True)),
        )
        .order_by(File.is_hidden, File.id)
        .limit(1)
    )


async def offer(job, kind, delivered):
    """Delivery has already succeeded. Prompt failures must never retry synthesis."""
    if (
        not job.bot_review
        or not delivered
        or not job.telegram_id
        or job.telegram_id <= 0
    ):
        return
    try:
        key = "sr_" + job.id
        info = dict(
            job.bot_review,
            kind=kind,
            uid=job.telegram_id,
            out_id=delivered.id,
            folder_id=job.folder_id,
            metadata=job.output_metadata or {},
        )
        stage = "out"
        async with async_session() as db:
            if await db.get(ProcessingJob, key):
                return
            existing = await _existing(
                db,
                job.user_id,
                info["source_unique"],
                note=job.text if info["note"] else None,
            )
            if existing:
                info["existing"] = True
                info["pending"] = existing.pending_review
            if info["explicit"]:
                if info["existing"] or info["requested"]:
                    return
                stage = "src"
                info["result"] = (
                    "✅ خروجی در کمد ذخیره شد."
                    if info["explicit"] == "save"
                    else "💬 خروجی توی چت موند."
                )
            await db.commit()
            panel = await telegram.tg_client.send_message(
                job.telegram_id,
                reply_to_message_id=delivered.id,
                **_view(key, stage, info),
            )
            info.update(panel=panel.id, deadline=time.time() + TIMEOUT)
            db.add(
                ProcessingJob(
                    id=key,
                    user_id=job.user_id,
                    kind=KIND,
                    title=job.title,
                    state=stage,
                    payload_json=json.dumps(info, ensure_ascii=False),
                )
            )
            await db.commit()
        _schedule(key, stage, info["deadline"])
    except Exception:
        logger.exception(
            "Speech result delivered, but could not offer saving %s", job.id
        )


async def _save(db, client, user, row, info):
    from .routers.folders import resolve_incoming_folder

    output = row.state == "out"
    is_tts = info["kind"] == "tts"
    is_note = not output and info["note"]
    metadata = info["metadata"] if output else {}
    parent = await db.get(ProcessingJob, row.id[3:])
    content = None
    if parent and parent.user_id == user.id and parent.kind == info["kind"]:
        if is_tts and not output:
            content = json.loads(parent.payload_json).get("text")
        if not is_tts and output:
            content = json.loads(parent.result_json).get("content")
    media = None
    mime = ""
    if is_note:
        if not content:
            raise ValueError("Source text no longer available")
        file_type = "text"
        name = content.strip().splitlines()[0][:80]
        existing = await _existing(db, user.id, None, note=content)
        if existing:
            return (
                "📥 در صف بررسیه."
                if existing.pending_review
                else "🗄️ این متن از قبل توی کمد بود."
            )
    else:
        mid = info["out_id"] if output else info["source_id"]
        message = await client.get_messages(user.telegram_id, mid)
        if not message or message.id != mid or message.chat.id != user.telegram_id:
            raise ValueError("Message unavailable")
        media = next(
            (
                getattr(message, attr, None)
                for attr in ("voice", "audio", "video", "video_note", "document")
                if getattr(message, attr, None)
            ),
            None,
        )
        if not media or (
            not output
            and info["source_unique"]
            and media.file_unique_id != info["source_unique"]
        ):
            raise ValueError("Media changed")
        existing = await _existing(db, user.id, media.file_unique_id)
        if existing:
            return (
                "📥 در صف بررسیه."
                if existing.pending_review
                else "🗄️ از قبل توی کمد بود."
            )
        mime = getattr(media, "mime_type", None) or ""
        if output:
            file_type = "audio" if is_tts else "text"
            suffix = (
                (".ogg" if getattr(message, "voice", None) else ".wav")
                if is_tts
                else ".md"
            )
            name = row.title + suffix
        else:
            video = (
                getattr(message, "video", None)
                or getattr(message, "video_note", None)
                or mime.startswith("video/")
            )
            file_type = "text" if is_tts else "video" if video else "audio"
            name = getattr(media, "file_name", None) or (
                "ویدیو.mp4" if video else "صدای اصلی.ogg"
            )
    if info["folder_id"] is None:
        folder = await resolve_incoming_folder(db, user, file_type)
    else:
        folder = await db.get(Folder, info["folder_id"])
    if not folder or folder.user_id != user.id or folder.is_hidden:
        raise ValueError("Destination no longer available")
    channel = telegram.storage_channel(user.storage_channel_id)
    if is_note:
        stored = await client.send_message(
            channel,
            content,
            parse_mode=enums.ParseMode.DISABLED,
            disable_web_page_preview=True,
        )
    else:
        # Never copy a command, transcription instruction or source caption.
        stored = await telegram.forward_to_storage_channel(message, channel, caption="")
    telegram.mark_managed_storage_message(channel, stored.id)
    thumb = select_best_thumbnail(getattr(media, "thumbs", None))
    tags = metadata.get("tags") or (
        ["متن‌به‌صدا" if is_tts else "صدا‌به‌متن"] if output else []
    )
    file = File(
        activity_source=info["kind"] if output else "telegram",
        user_id=user.id,
        folder_id=folder.id,
        storage_channel_id=channel,
        channel_message_id=stored.id,
        file_id=media.file_id if media else f"text:{stored.id}",
        file_unique_id=media.file_unique_id if media else f"text:{stored.id}",
        file_type=file_type,
        file_name=sanitize_filename(name),
        file_size=(getattr(media, "file_size", 0) or len((content or "").encode())),
        mime_type="text/plain; charset=utf-8"
        if is_note
        else "text/markdown"
        if output and not is_tts
        else mime,
        duration=getattr(media, "duration", None),
        width=getattr(media, "width", None),
        height=getattr(media, "height", None),
        thumbnail_file_id=thumb.file_id if thumb else None,
        description=metadata.get("description"),
        tags_json=json.dumps(tags, ensure_ascii=False),
        search_text=content,
    )
    db.add(file)
    await db.flush()
    return f"✅ توی «{short_name(folder.name)}» ذخیره شد."


async def decide(client, key, stage, callback=None, choice=None, *, owner=None):
    """Serialize a timeout and simultaneous taps. A previous stage can never answer the next."""
    lock = _locks.setdefault(key, asyncio.Lock())
    async with lock, async_session() as db:
        row = await db.scalar(
            select(ProcessingJob)
            .where(ProcessingJob.kind == KIND, ProcessingJob.id == key)
            .with_for_update()
        )
        info = json.loads(row.payload_json) if row else {}
        if (
            not row
            or row.state != stage
            or (owner is not None and (
                row.user_id != owner.id or owner.telegram_id != info["uid"]
                or info["kind"] != "stt" or choice not in ("yes", "no")
            ))
            or (
                callback
                and (
                    callback.from_user.id != info["uid"]
                    or callback.message.chat.id != info["uid"]
                    or callback.message.id != info["panel"]
                    or choice not in ("yes", "no")
                )
            )
        ):
            if callback:
                await callback.answer(
                    "این سؤال دیگه فعال نیست یا برای تو نیست.", show_alert=True
                )
            return
        user = await db.get(User, row.user_id)
        expired = time.time() >= info["deadline"]
        if not callback and owner is None and not expired:
            _schedule(key, stage, info["deadline"])
            return
        if callback:
            with suppress(Exception):
                await callback.answer(
                    "⏳ مهلت این سؤال تموم شده." if expired else "انتخابت رو گرفتم."
                )
        save = (stage == "out" and info["auto"]) if expired else choice == "yes"
        if not user or not user.is_active or user.telegram_id != info["uid"]:
            await db.delete(row)
            await db.commit()
            return
        answer = "💬 توی چت موند."
        failed = False
        if save:
            try:
                async with db.begin_nested():
                    answer = await _save(db, client, user, row, info)
            except Exception:
                failed = True
                logger.exception("Could not store speech item %s %s", key, stage)
                answer = "⚠️ ذخیره نشد. برای تلاش دوباره روی پیام /save بفرست."
        if expired:
            answer = "⏳ مهلت تموم شد. " + answer
        if stage == "out":
            info["result"] = "خروجی • " + answer
        else:
            info["result"] += "\nاصل • " + answer
        if stage == "out" and not info["existing"] and not info["requested"]:
            existing = await _existing(db, user.id, info["source_unique"])
            if existing:
                info.update(existing=True, pending=existing.pending_review)
        if stage == "out" and not info["existing"] and not info["requested"]:
            row.state = "src"
            info["deadline"] = time.time() + TIMEOUT
            row.payload_json = json.dumps(info, ensure_ascii=False)
            view = _view(key, "src", info)
            await db.commit()
            _schedule(key, "src", info["deadline"])
        else:
            if info["existing"]:
                info["result"] += (
                    "\n📥 اصل در صف بررسیه."
                    if info.get("pending")
                    else "\n🗄️ اصل از قبل توی کمد بود."
                )
            await db.delete(row)
            await db.commit()
            timer = _timers.pop(key, None)
            if timer and timer is not asyncio.current_task():
                timer.cancel()
            view = {
                "text": info["result"],
                "reply_markup": None,
                "parse_mode": enums.ParseMode.DISABLED,
            }
        try:
            await client.edit_message_text(info["uid"], info["panel"], **view)
        except Exception:
            logger.warning("Cannot update speech review panel %s", key, exc_info=True)
            if view["reply_markup"]:
                try:
                    replacement = await client.send_message(
                        info["uid"], reply_to_message_id=info["out_id"], **view
                    )
                    info["panel"] = replacement.id
                    row.payload_json = json.dumps(info, ensure_ascii=False)
                    await db.commit()
                except Exception:
                    logger.warning("Could not replace speech review panel %s", key)
        return {"message": answer, "failed": failed, "expired": expired}
