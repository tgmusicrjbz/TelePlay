"""Background transfers from the Telegram-backed cabinet to Google Drive."""
from __future__ import annotations

import asyncio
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
from .services import sanitize_filename

logger=logging.getLogger(__name__)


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
                source_data={"name":source.file_name,"mime":source.mime_type,"size":source.file_size,"message_id":source.channel_message_id,"channel_id":source.storage_channel_id,"description":source.description}
            self._set(job_id,state="downloading",message="در حال آماده‌سازی فایل از کمد",progress=5)
            with tempfile.TemporaryDirectory(prefix="komod-drive-upload-") as temporary:
                name=sanitize_filename(source_data["name"] or f"file-{file_id}")[:500]
                target=Path(temporary)/name
                message=await telegram.get_message_from_channel(source_data["message_id"],source_data["channel_id"])
                if message is None:raise RuntimeError("نسخهٔ اصلی فایل در کانال ذخیره‌سازی پیدا نشد.")
                media=getattr(message,"media",None)
                if media:
                    loop=asyncio.get_running_loop()
                    def download_progress(current,total,*_):
                        percent=5+round(current/max(1,total)*35)
                        loop.call_soon_threadsafe(self._set,job_id,state="downloading",message="در حال دریافت فایل از کمد",progress=min(40,percent))
                    downloaded=await telegram.tg_client.download_media(message,file_name=str(target),progress=download_progress)
                    if not downloaded:raise RuntimeError("دریافت فایل از فضای ذخیره‌سازی انجام نشد.")
                    target=Path(downloaded)
                    if source_data["size"] and target.stat().st_size!=source_data["size"]:
                        raise RuntimeError("فایل دریافتی از کمد ناقص است؛ ارسال به درایو انجام نشد.")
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
