"""One bot message per completed link batch and durable report contents."""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

_temp = tempfile.TemporaryDirectory()
os.environ.setdefault("DATABASE_URL", f"sqlite+aiosqlite:///{(Path(_temp.name) / 'link-batch.sqlite').as_posix()}")
os.environ.setdefault("TELEGRAM_API_ID", "12345")
os.environ.setdefault("TELEGRAM_API_HASH", "test-hash")
os.environ.setdefault("TELEGRAM_BOT_TOKEN", "test-token")
os.environ.setdefault("TELEGRAM_STORAGE_CHANNEL_ID", "-1001234567890")
os.environ.setdefault("JWT_SECRET", "test-secret")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.database import Base, async_session, engine
from app.link_batch_reports import create_batch_report, finish_batch_if_ready, list_batch_reports
from app.models import File, TelegramGroupSettings, User
from app.processing_jobs import create_job, update_job
from app.routers.accounts import admin_analytics
from app.routers.delivery import list_approved_groups


class LinkBatchReportTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.drop_all)
            await connection.run_sync(Base.metadata.create_all)
        async with async_session() as db:
            user = User(telegram_id=123456)
            db.add(user)
            await db.commit()
            await db.refresh(user)
            self.user_id = user.id

    async def test_report_waits_for_all_jobs_and_links_saved_file_names(self):
        for job_id, url, title in (("one", "https://youtu.be/one", "آهنگ اول"), ("two", "https://youtu.be/two", "آهنگ دوم")):
            await create_job(job_id=job_id, user_id=self.user_id, kind="link", title=title,
                payload={"url": url}, status={"id": job_id, "user_id": self.user_id, "batch_id": "a" * 32, "url": url, "title": title, "state": "queued", "progress": 0})
        client = AsyncMock()
        with patch("app.link_batch_reports.telegram.tg_client", client):
            await create_batch_report("a" * 32, self.user_id, 123456, ["one", "two"], [])
            client.send_message.assert_not_awaited()
            await update_job("one", {"state": "done", "url": "https://youtu.be/one", "title": "آهنگ اول", "saved_items": [{"title": "آهنگ اول.mp3", "url": "https://youtu.be/one"}], "saved": 1})
            await finish_batch_if_ready("a" * 32)
            client.send_message.assert_not_awaited()
            await update_job("two", {"state": "error", "url": "https://youtu.be/two", "title": "آهنگ دوم", "message": "دریافت نشد", "saved": 0})
            await finish_batch_if_ready("a" * 32)
            client.send_message.assert_awaited_once()
            text = client.send_message.await_args.args[1]
            self.assertIn('<a href="https://youtu.be/one">آهنگ اول.mp3</a>', text)
            self.assertIn('<a href="https://youtu.be/two">آهنگ دوم</a>', text)
            await finish_batch_if_ready("a" * 32)
            client.send_message.assert_awaited_once()
        reports = await list_batch_reports(self.user_id)
        self.assertEqual(len(reports), 1)
        self.assertTrue(reports[0]["sent_to_bot"])
        self.assertEqual([item["state"] for item in reports[0]["items"]], ["done", "error"])

    async def test_analytics_and_approved_groups_are_scoped_to_expected_data(self):
        async with async_session() as db:
            db.add_all([TelegramGroupSettings(chat_id=-1001, title="مجاز", approved=True), TelegramGroupSettings(chat_id=-1002, title="غیرمجاز", approved=False)])
            db.add(File(user_id=self.user_id, file_id="file-1", file_unique_id="unique-1", channel_message_id=1, file_name="video.mp4", file_size=2048, file_type="video"))
            await db.commit()
            user = await db.get(User, self.user_id)
            groups = await list_approved_groups(db, user)
            self.assertEqual([item["chat_id"] for item in groups], [-1001])
            analytics = await admin_analytics(days=7, _=user, db=db)
            self.assertEqual(analytics["users"][0]["current_files"], 1)
            self.assertEqual(analytics["users"][0]["added_files"], 1)
            self.assertEqual(analytics["users"][0]["added_bytes"], 2048)
            self.assertEqual(analytics["users"][0]["features"], {})


if __name__ == "__main__":
    unittest.main()
