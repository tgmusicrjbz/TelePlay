"""Background transfers from the Telegram-backed cabinet to Google Drive."""
from __future__ import annotations

import asyncio
from functools import partial
import json
import logging
import tempfile
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from sqlalchemy import select

from . import telegram
from .database import async_session
from .google_drive import access_token, upload_file
from .models import File, ProcessingJob, User
from .processing_jobs import create_job, delete_finished_jobs, delete_job, load_jobs, update_job
from .services import sanitize_filename, select_best_thumbnail

logger=logging.getLogger(__name__)


def _stored_media(message):
    media = next((getattr(message, kind, None) for kind in ("document", "video", "audio", "voice", "animation", "video_note") if getattr(message, kind, None)), None)
    if media is not None:
        return media
    photo = getattr(message, "photo", None)
    return (select_best_thumbnail(getattr(photo, "sizes", None)) or photo) if photo else None


def _verified_download_size(actual: int, recorded: int, remote: int, recorded_unique_id: str | None, remote_unique_id: str | None) -> int | None:
    """Use Telegram's current object size when an old cabinet row is stale."""
    if actual <= 0 or (recorded_unique_id and remote_unique_id and recorded_unique_id != remote_unique_id):
        return None
    if remote > 0:
        return actual if actual == remote else None
    return actual if recorded <= 0 or actual == recorded else None


def _notify_download_progress(loop, setter, job_id: str, current: int, total: int) -> None:
    percent=5+round(current/max(1,total)*35)
    loop.call_soon_threadsafe(partial(setter,job_id,state="downloading",message="در حال دریافت فایل از کمد",progress=min(40,percent)))


async def _download_exact_chunks(client, media, target: Path, size: int, progress, cancelled) -> None:
    """Fetch each Telegram MiB separately; a full-stream download can stop after its first chunk."""
    chunk_size=1024*1024
    file_id=getattr(media,"file_id",None)
    if not file_id or size<=0:
        raise ValueError("شناسه یا حجم فایل تلگرام موجود نیست.")
    with target.open("wb") as output:
        for index,start in enumerate(range(0,size,chunk_size)):
            if cancelled():raise InterruptedError("cancelled")
            expected=min(chunk_size,size-start)
            for attempt in range(3):
                part=bytearray()
                async for piece in client.stream_media(file_id,limit=1,offset=index):
                    part.extend(piece)
                if len(part)==expected:
                    output.write(part)
                    progress(start+expected,size)
                    break
                if attempt==2:
                    raise RuntimeError(f"قطعهٔ {index+1} فایل از تلگرام ناقص رسید ({len(part)} از {expected} بایت).")
                await asyncio.sleep(attempt+1)


class GoogleDriveExporter:
    def __init__(self)->None:
        self.statuses:dict[str,dict]={}
        self.tasks:dict[str,asyncio.Task]={}
        self.cancelled:set[str]=set()
        self._semaphore=asyncio.Semaphore(2)
        self._recovered=False
        self._stopping=False

    async def start(self)->None:
        self._stopping=False
        if self._recovered:return
        self._recovered=True
        for payload,status in await load_jobs("drive-upload",recent_for=timedelta(seconds=45)):
            if not payload or not status:continue
            job_id=str(status.get("id") or payload.get("id") or "")
            if not job_id:continue
            self.statuses[job_id]=status
            if status.get("state") in {"done","error","cancelled"}:continue
            status.update(state="queued",message="ادامهٔ ارسال به گوگل درایو",progress=1)
            self.tasks[job_id]=asyncio.create_task(self._run(job_id,int(payload["file_id"]),int(payload["user_id"]),str(payload.get("drive_folder_id") or "root")))

    async def stop(self)->None:
        self._stopping=True
        active=list(self.tasks.values())
        for task in active:task.cancel()
        if active:await asyncio.gather(*active,return_exceptions=True)
        self.tasks.clear()

    async def enqueue(self,*,file_id:int,user_id:int,drive_folder_id:str="root",title:str|None=None)->str:
        await self.start()
        job_id=f"upload-{uuid.uuid4().hex}"
        status={"id":job_id,"source":"drive","url":f"cabinet://{file_id}","file_id":file_id,"user_id":user_id,"drive_folder_id":drive_folder_id,"title":title or "فایل کمد","state":"queued","message":"در صف ارسال به گوگل درایو","progress":1,"created_at":datetime.utcnow().isoformat()}
        self.statuses[job_id]=status
        await create_job(job_id=job_id,user_id=user_id,kind="drive-upload",title=title or "Google Drive",payload={"id":job_id,"file_id":file_id,"user_id":user_id,"drive_folder_id":drive_folder_id},status=status)
        self.tasks[job_id]=asyncio.create_task(self._run(job_id,file_id,user_id,drive_folder_id),name=f"drive-upload-{job_id[-8:]}")
        return job_id

    def list(self,user_id:int)->list[dict]:
        cutoff=datetime.utcnow()-timedelta(seconds=45)
        expired=[]
        for job_id,item in self.statuses.items():
            if item.get("user_id")!=user_id or item.get("state") not in {"done","error","cancelled"}:continue
            try:
                if datetime.fromisoformat(str(item.get("finished_at")))<cutoff:expired.append(job_id)
            except (TypeError,ValueError):expired.append(job_id)
        for job_id in expired:
            self.statuses.pop(job_id,None);self.cancelled.discard(job_id)
            try:asyncio.get_running_loop().create_task(delete_job(job_id,user_id))
            except RuntimeError:pass
        return [dict(item) for item in self.statuses.values() if item.get("user_id")==user_id]

    def status(self,job_id:str,user_id:int)->dict|None:
        item=self.statuses.get(job_id)
        return dict(item) if item and item.get("user_id")==user_id else None

    def cancel(self,job_id:str,user_id:int)->dict|None:
        item=self.statuses.get(job_id)
        if not item or item.get("user_id")!=user_id:return None
        self.cancelled.add(job_id)
        item.update(state="cancelled",message="ارسال به درایو لغو شد",progress=0,finished_at=datetime.utcnow().isoformat())
        return dict(item)

    async def cancel_all(self,user_id:int)->int:
        ids=[job_id for job_id,item in self.statuses.items() if item.get("user_id")==user_id and item.get("state") not in {"done","error","cancelled"}]
        for job_id in ids:
            status=self.cancel(job_id,user_id)
            if status:await update_job(job_id,status)
        return len(ids)

    async def clear_finished(self,user_id:int)->int:
        ids=[job_id for job_id,item in self.statuses.items() if item.get("user_id")==user_id and item.get("state") in {"done","error","cancelled"}]
        for job_id in ids:self.statuses.pop(job_id,None);self.cancelled.discard(job_id)
        await delete_finished_jobs("drive-upload",user_id)
        return len(ids)

    async def retry(self,job_id:str,user_id:int)->str|None:
        async with async_session() as db:
            record=await db.get(ProcessingJob,job_id)
            if record is None or record.user_id!=user_id or record.kind!="drive-upload" or record.state not in {"error","cancelled"}:return None
            try:payload=json.loads(record.payload_json or "{}")
            except (TypeError,ValueError,json.JSONDecodeError):return None
            source=await db.get(File,int(payload["file_id"]))
        return await self.enqueue(file_id=int(payload["file_id"]),user_id=user_id,drive_folder_id=str(payload.get("drive_folder_id") or "root"),title=source.file_name if source else None)

    def _set(self,job_id:str,**changes)->None:
        item=self.statuses.get(job_id)
        if item is not None:item.update(changes)

    async def _run(self,job_id:str,file_id:int,user_id:int,drive_folder_id:str)->None:
        async with self._semaphore:
            if job_id in self.cancelled:return
            await self._execute(job_id,file_id,user_id,drive_folder_id)

    async def _execute(self,job_id:str,file_id:int,user_id:int,drive_folder_id:str)->None:
        try:
            async with async_session() as db:
                source=(await db.execute(select(File).where(File.id==file_id,File.user_id==user_id))).scalar_one_or_none()
                user=await db.get(User,user_id)
                if source is None:raise RuntimeError("فایل دیگر در کمد موجود نیست.")
                if user is None:raise RuntimeError("حساب کاربر پیدا نشد.")
                token=await access_token(user,db)
                source_data={"name":source.file_name,"mime":source.mime_type,"size":source.file_size,"file_id":source.file_id,"unique_id":source.file_unique_id,"message_id":source.channel_message_id,"channel_id":source.storage_channel_id,"description":source.description}
            self._set(job_id,state="downloading",message="در حال آماده‌سازی فایل از کمد",progress=5)
            with tempfile.TemporaryDirectory(prefix="komod-drive-upload-") as temporary:
                name=sanitize_filename(source_data["name"] or f"file-{file_id}")[:500]
                target=Path(temporary)/name
                message=await telegram.get_message_from_channel(source_data["message_id"],source_data["channel_id"])
                if message is None:raise RuntimeError("نسخهٔ اصلی فایل در کانال ذخیره‌سازی پیدا نشد.")
                media=_stored_media(message)
                if media:
                    loop=asyncio.get_running_loop()
                    def download_progress(current,total,*_):
                        _notify_download_progress(loop,self._set,job_id,current,total)
                    remote_size=int(getattr(media,"file_size",0) or 0)
                    actual_size=0
                    if remote_size and getattr(media,"file_id",None):
                        if source_data["unique_id"] and getattr(media,"file_unique_id",None) and source_data["unique_id"]!=media.file_unique_id:
                            raise RuntimeError("شناسهٔ فایل کمد با فایل کانال ذخیره‌سازی یکسان نیست.")
                        await _download_exact_chunks(telegram.tg_client,media,target,remote_size,download_progress,lambda:job_id in self.cancelled)
                        actual_size=target.stat().st_size
                    else:
                        for attempt in range(3):
                            target.unlink(missing_ok=True)
                            try:
                                download_source=message if attempt==0 else (getattr(media,"file_id",None) or source_data["file_id"] or message)
                                downloaded=await telegram.tg_client.download_media(download_source,file_name=str(target),progress=download_progress)
                            except Exception:
                                if attempt==2:raise
                                logger.warning("Telegram download attempt %s failed for Drive upload %s",attempt+1,job_id,exc_info=True)
                                downloaded=None
                            if downloaded:
                                target=Path(downloaded)
                                actual_size=target.stat().st_size
                                if _verified_download_size(actual_size,source_data["size"],remote_size,source_data["unique_id"],getattr(media,"file_unique_id",None)) is not None:
                                    break
                            if attempt<2:
                                self._set(job_id,state="downloading",message="دریافت کامل نبود؛ تلاش دوباره از کمد",progress=10)
                                await asyncio.sleep(attempt+1)
                        else:
                            raise RuntimeError(f"دریافت فایل از کمد کامل نشد (دریافت: {actual_size} بایت، حجم تلگرام: {remote_size or 'نامشخص'} بایت، حجم ثبت‌شده: {source_data['size']} بایت).")
                    if _verified_download_size(actual_size,source_data["size"],remote_size,source_data["unique_id"],getattr(media,"file_unique_id",None)) is None:
                        raise RuntimeError(f"دریافت فایل از کمد کامل نشد (دریافت: {actual_size} بایت، حجم تلگرام: {remote_size or 'نامشخص'} بایت، حجم ثبت‌شده: {source_data['size']} بایت).")
                    if source_data["size"] != actual_size:
                        async with async_session() as db:
                            stored=await db.get(File,file_id)
                            if stored and stored.user_id==user_id:
                                stored.file_size=actual_size
                                await db.commit()
                else:
                    text=getattr(message,"text",None) or source_data["description"] or ""
                    if not target.suffix:target=target.with_suffix(".md")
                    target.write_text(text,encoding="utf-8")
                if job_id in self.cancelled:raise asyncio.CancelledError()
                self._set(job_id,state="saving",message="در حال ارسال به گوگل درایو",progress=42)
                def upload_progress(current,total):
                    self._set(job_id,state="saving",message="در حال ارسال به گوگل درایو",progress=min(98,42+round(current/max(1,total)*56)))
                result=await upload_file(token,str(target),target.name,drive_folder_id,source_data["mime"],upload_progress,lambda:job_id in self.cancelled)
                if job_id in self.cancelled:raise asyncio.CancelledError()
                self._set(job_id,state="done",message="در گوگل درایو ذخیره شد",progress=100,drive_file_id=result.get("id"),web_view_link=result.get("webViewLink"),finished_at=datetime.utcnow().isoformat())
        except (asyncio.CancelledError,InterruptedError):
            if not self._stopping:
                self._set(job_id,state="cancelled",message="ارسال به درایو لغو شد",progress=0,finished_at=datetime.utcnow().isoformat())
        except Exception as error:
            logger.exception("Google Drive upload %s failed",job_id)
            message=str(error).strip() or "ارسال فایل به گوگل درایو انجام نشد."
            self._set(job_id,state="error",message=message,progress=0,finished_at=datetime.utcnow().isoformat())
        finally:
            if job_id in self.statuses:await update_job(job_id,dict(self.statuses[job_id]))


drive_exporter=GoogleDriveExporter()
