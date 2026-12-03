"""Account binding and limited permissions of link automation keys."""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

os.environ.setdefault("TELEGRAM_API_ID", "12345")
os.environ.setdefault("TELEGRAM_API_HASH", "test-hash")
os.environ.setdefault("TELEGRAM_BOT_TOKEN", "test-token")
os.environ.setdefault("TELEGRAM_STORAGE_CHANNEL_ID", "-1001234567890")
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///./link-automation-test.sqlite")
os.environ.setdefault("JWT_SECRET", "test-secret")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.requests import Request

from app.database import Base
from app.models import LinkAutomationKey, User
from app.routers.link_automation import AutomationLinkRequest, key_status, revoke_key, rotate_key, submit_link
from app.routers.link_automation import settings as automation_settings


class LinkAutomationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.admin_patch = patch.object(automation_settings, "admin_users_str", "101,202")
        self.admin_patch.start()
        self.temp = tempfile.TemporaryDirectory()
        self.engine = create_async_engine(f"sqlite+aiosqlite:///{(Path(self.temp.name) / 'keys.sqlite').as_posix()}")
        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        self.session = async_sessionmaker(self.engine, expire_on_commit=False)
        async with self.session() as db:
            db.add_all([User(telegram_id=101), User(telegram_id=202)])
            await db.commit()

    async def asyncTearDown(self):
        self.admin_patch.stop()
        await self.engine.dispose()
        self.temp.cleanup()

    async def test_key_chooses_account_and_rotation_revokes_previous_key(self):
        async with self.session() as db:
            first = await db.get(User, 1)
            second = await db.get(User, 2)
            first_request = Request({"type": "http", "method": "PUT", "path": "/api/automation/links/key", "headers": []})
            first_request.state.signed_in_user = first
            old_key = (await rotate_key(first_request, db, first))["token"]
            self.assertNotIn(old_key, (await db.get(LinkAutomationKey, first.id)).token_hash)
            new_key = (await rotate_key(first_request, db, first))["token"]
            second_request = Request({"type": "http", "method": "PUT", "path": "/api/automation/links/key", "headers": []})
            second_request.state.signed_in_user = second
            second_key = (await rotate_key(second_request, db, second))["token"]
            with patch("app.routers.link_automation.import_link", new_callable=AsyncMock) as importer:
                importer.return_value = {"job_id": "queued", "queue_position": 1}
                post = Request({"type": "http", "method": "POST", "path": "/api/automation/links", "headers": [], "client": ("127.0.0.1", 1234)})
                with self.assertRaises(HTTPException) as expired:
                    await submit_link(post, AutomationLinkRequest(url="https://youtu.be/example"), f"Bearer {old_key}", db)
                self.assertEqual(expired.exception.status_code, 401)
                result = await submit_link(post, AutomationLinkRequest(url="https://youtu.be/example"), f"Bearer {new_key}", db)
                self.assertEqual(result["telegram_id"], first.telegram_id)
                self.assertEqual(importer.await_args.args[3].id, first.id)
                result = await submit_link(post, AutomationLinkRequest(url="https://www.instagram.com/reel/example/"), f"Bearer {second_key}", db)
                self.assertEqual(result["telegram_id"], second.telegram_id)
                with self.assertRaises(HTTPException) as rejected:
                    await submit_link(post, AutomationLinkRequest(url="https://www.pinterest.com/pin/123"), f"Bearer {new_key}", db)
                self.assertEqual(rejected.exception.status_code, 400)
            self.assertTrue((await key_status(first_request, db, first))["enabled"])
            await revoke_key(first_request, db, first)
            self.assertFalse((await key_status(first_request, db, first))["enabled"])

    async def test_non_admin_cannot_manage_or_use_existing_key(self):
        async with self.session() as db:
            second = await db.get(User, 2)
            request = Request({"type": "http", "method": "PUT", "path": "/api/automation/links/key", "headers": []})
            request.state.signed_in_user = second
            with patch.object(automation_settings, "admin_users_str", "101,202"):
                key = (await rotate_key(request, db, second))["token"]
            with patch.object(automation_settings, "admin_users_str", "101"):
                for operation in (key_status, rotate_key, revoke_key):
                    with self.assertRaises(HTTPException) as denied:
                        await operation(request, db, second)
                    self.assertEqual(denied.exception.status_code, 403)
                post = Request({"type": "http", "method": "POST", "path": "/api/automation/links", "headers": [], "client": ("127.0.0.1", 1234)})
                with patch("app.routers.link_automation.import_link", new_callable=AsyncMock) as importer:
                    with self.assertRaises(HTTPException) as denied:
                        await submit_link(post, AutomationLinkRequest(url="https://youtu.be/example"), f"Bearer {key}", db)
                    self.assertEqual(denied.exception.status_code, 403)
                    importer.assert_not_awaited()
