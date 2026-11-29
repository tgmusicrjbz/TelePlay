import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from app.drive_exporter import GoogleDriveExporter
from app.google_drive import FULL_SCOPE, PICKER_SCOPE


def test_google_scopes_allow_uploading():
    assert FULL_SCOPE.endswith("/auth/drive")
    assert PICKER_SCOPE.endswith("/auth/drive.file")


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

