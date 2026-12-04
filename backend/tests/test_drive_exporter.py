import asyncio
import io
import json
import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError
from unittest.mock import AsyncMock, patch

from app.drive_exporter import GoogleDriveExporter, _download_exact_chunks, _notify_download_progress, _verified_download_size
from app.google_drive import FULL_SCOPE, PICKER_SCOPE, _upload_resumable


def test_google_scopes_allow_uploading():
    assert FULL_SCOPE.endswith("/auth/drive")
    assert PICKER_SCOPE.endswith("/auth/drive.file")


def test_drive_export_accepts_current_telegram_size_when_cabinet_metadata_is_stale():
    assert _verified_download_size(4_000_000, 1_000_000, 4_000_000, "same", "same") == 4_000_000
    assert _verified_download_size(1_000_000, 4_000_000, 4_000_000, "same", "same") is None
    assert _verified_download_size(4_000_000, 4_000_000, 4_000_000, "original", "other") is None


def test_drive_export_fetches_all_telegram_chunks_after_one_megabyte():
    class Client:
        def stream_media(self,file_id,limit,offset):
            async def parts():
                assert file_id=="telegram-file"
                assert limit==1
                yield b"a"*(1024*1024) if offset==0 else b"b"*395_419
            return parts()

    async def run():
        with tempfile.TemporaryDirectory() as directory:
            target=Path(directory)/"audio.m4a"
            size=1024*1024+395_419
            await _download_exact_chunks(Client(),type("Media",(),{"file_id":"telegram-file"})(),target,size,lambda *_:None,lambda:False)
            assert target.stat().st_size==size
            assert target.read_bytes()[-1:]==b"b"

    asyncio.run(run())


def test_drive_export_progress_updates_without_callback_keyword_error():
    async def run():
        service=GoogleDriveExporter()
        service.statuses["upload-test"]={"state":"queued","progress":0}
        _notify_download_progress(asyncio.get_running_loop(),service._set,"upload-test",1,2)
        await asyncio.sleep(0)
        assert service.statuses["upload-test"]["state"]=="downloading"
        assert service.statuses["upload-test"]["progress"]==23

    asyncio.run(run())


def test_drive_upload_resumes_from_server_confirmed_byte():
    class Response:
        def __init__(self,body=b"",headers=None):
            self.body=body
            self.headers=headers or {}
        def __enter__(self):return self
        def __exit__(self,*_):return False
        def read(self):return self.body

    with tempfile.TemporaryDirectory() as directory:
        source=Path(directory)/"audio.bin"
        source.write_bytes(b"a"*(1024*1024))
        ranges=[]
        def respond(request,timeout=None):
            if request.get_method()=="POST":
                return Response(headers={"Location":"https://upload.example/session"})
            ranges.append(request.headers.get("Content-range"))
            if len(ranges)==1:
                raise HTTPError(request.full_url,308,"resume",{"Range":"bytes=0-524287"},io.BytesIO())
            return Response(json.dumps({"id":"drive-id","size":str(source.stat().st_size)}).encode())
        with patch("app.google_drive.urlopen",side_effect=respond):
            result=_upload_resumable("token",str(source),source.name)
        assert result["id"]=="drive-id"
        assert ranges==["bytes 0-1048575/1048576","bytes 524288-1048575/1048576"]


class DriveExportQueueTests(unittest.IsolatedAsyncioTestCase):
    async def test_unfinished_upload_is_restored_after_restart(self):
        service=GoogleDriveExporter()
        payload={"id":"upload-recover","file_id":12,"user_id":7,"drive_folder_id":"folder123"}
        status={"id":"upload-recover","user_id":7,"state":"saving","message":"در حال ارسال","progress":65,"created_at":"2026-11-28T10:00:00"}
        blocker=asyncio.Event()

        async def hold(*_args,**_kwargs):
            await blocker.wait()

        with patch("app.drive_exporter.load_jobs",AsyncMock(return_value=[(payload,status)])),patch("app.drive_exporter.update_job",AsyncMock()),patch.object(service,"_run",side_effect=hold) as runner:
            await service.start()
            restored=service.status("upload-recover",7)
            self.assertEqual(restored["state"],"queued")
            self.assertIn("گوگل درایو",restored["message"])
            runner.assert_called_once_with("upload-recover",12,7,"folder123")
            service.tasks["upload-recover"].cancel()
            await asyncio.gather(service.tasks["upload-recover"],return_exceptions=True)

    async def test_cancelled_upload_is_visible_to_its_owner_only(self):
        service=GoogleDriveExporter()
        service.statuses["upload-one"]={"id":"upload-one","user_id":3,"state":"saving","progress":50}
        result=service.cancel("upload-one",3)
        self.assertEqual(result["state"],"cancelled")
        self.assertIsNone(service.status("upload-one",4))

