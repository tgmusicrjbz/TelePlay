"""Durable summaries for a group of link imports."""
from __future__ import annotations

import asyncio
from datetime import datetime
from html import escape
import json
import logging

from pyrogram.enums import ParseMode
from sqlalchemy import select

from . import telegram
from .database import async_session
from .models import ProcessingJob
from .processing_jobs import create_job, list_job_statuses, update_job

logger = logging.getLogger(__name__)
_locks: dict[str, asyncio.Lock] = {}
_terminal = {"done", "error", "cancelled"}


async def create_batch_report(batch_id: str, user_id: int, telegram_id: int, job_ids: list[str], rejected: list[dict]) -> None:
    status = {"id": batch_id, "state": "queued", "message": "در انتظار پایان دریافت‌ها", "created_at": datetime.utcnow().isoformat(), "items": [], "sent_to_bot": False}
    await create_job(job_id=batch_id, user_id=user_id, kind="link_batch", title="گزارش افزودن با لینک", payload={"job_ids": job_ids, "rejected": rejected, "telegram_id": telegram_id}, status=status)
    await finish_batch_if_ready(batch_id)


async def finish_batch_if_ready(batch_id: str) -> None:
    lock = _locks.setdefault(batch_id, asyncio.Lock())
    async with lock:
        async with async_session() as db:
            batch = await db.get(ProcessingJob, batch_id)
            if batch is None or batch.kind != "link_batch":
                return
            previous_status = json.loads(batch.result_json)
            if batch.state in _terminal and previous_status.get("sent_to_bot"):
                return
            payload = json.loads(batch.payload_json)
            job_ids = payload.get("job_ids", [])
            rows = (await db.execute(select(ProcessingJob).where(ProcessingJob.id.in_(job_ids)))).scalars().all() if job_ids else []
            if len(rows) != len(job_ids) or any(row.state not in _terminal for row in rows):
                return
            items = []
            for row in rows:
                result = json.loads(row.result_json)
                if row.state == "done" and result.get("saved_items"):
                    items.extend({"title": file.get("title") or result.get("title") or row.title, "url": file.get("url") or result.get("url") or "", "state": "done", "saved": 1, "message": ""} for file in result["saved_items"])
                else:
                    items.append({"title": result.get("title") or row.title, "url": result.get("url") or "", "state": row.state, "saved": result.get("saved", 0), "message": result.get("message", "")})
            for rejected in payload.get("rejected", []):
                items.append({"title": rejected.get("title") or rejected.get("url") or "لینک", "url": rejected.get("url") or "", "state": "error", "saved": 0, "message": rejected.get("message") or "ثبت لینک انجام نشد"})
            status = previous_status
            status.update(state="done", message="گزارش آماده شد", items=items, finished_at=datetime.utcnow().isoformat())
            telegram_id = int(payload["telegram_id"])

        success = sum(item["state"] == "done" for item in items)
        failure = len(items) - success
        header = f"📋 گزارش افزودن با لینک\n✅ فایل موفق: {success}  ·  ⚠️ لینک ناموفق: {failure}\n"
        lines = []
        for item in items:
            title = escape(str(item["title"])[:150])
            url = str(item["url"])
            linked = f'<a href="{escape(url, quote=True)}">{title}</a>' if url.startswith(("https://", "http://")) else title
            icon = "✅" if item["state"] == "done" else "⚠️"
            suffix = f' — {escape(str(item["message"])[:180])}' if item["state"] != "done" else f' — {item["saved"]} فایل'
            lines.append(f"{icon} {linked}{suffix}")
        chunks = []
        current = header
        for line in lines:
            if len(current) + len(line) > 3500:
                chunks.append(current)
                current = "📋 ادامهٔ گزارش\n"
            current += "\n" + line
        chunks.append(current)
        try:
            if telegram.tg_client is None:
                raise RuntimeError("ربات در دسترس نیست")
            for chunk in chunks:
                await telegram.tg_client.send_message(telegram_id, chunk, parse_mode=ParseMode.HTML, disable_web_page_preview=True)
            status["sent_to_bot"] = True
        except Exception:
            logger.exception("Could not send link batch report %s", batch_id)
            status["message"] = "گزارش ثبت شد؛ ارسال در ربات انجام نشد"
            retry_count = int(status.get("send_retry_count") or 0) + 1
            status["send_retry_count"] = retry_count
            if retry_count <= 5:
                async def retry_later() -> None:
                    await asyncio.sleep(min(300, 30 * 2 ** (retry_count - 1)))
                    await finish_batch_if_ready(batch_id)
                asyncio.create_task(retry_later(), name=f"link-batch-retry-{batch_id}")
        await update_job(batch_id, status)
        _locks.pop(batch_id, None)


async def list_batch_reports(user_id: int) -> list[dict]:
    return await list_job_statuses("link_batch", user_id, 100)


async def retry_pending_batch_reports() -> None:
    async with async_session() as db:
        rows = (await db.execute(select(ProcessingJob.id, ProcessingJob.result_json).where(ProcessingJob.kind == "link_batch", ProcessingJob.state == "done").order_by(ProcessingJob.created_at.desc()).limit(100))).all()
    for batch_id, result_json in rows:
        if not json.loads(result_json).get("sent_to_bot"):
            await finish_batch_if_ready(batch_id)
