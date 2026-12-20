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

from fastapi import BackgroundTasks, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.requests import Request

from app.database import Base
from app.models import InstagramInboxEvent, InstagramInboxSender, LinkAutomationKey, User
from app.routers.link_automation import (
    AutomationInstagramInboxRequest,
    AutomationLinkRequest,
    key_status,
    revoke_key,
    rotate_key,
    submit_instagram_inbox_message,
    submit_link,
)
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

    async def test_telegram_delivery_and_library_flags_are_forwarded(self):
        async with self.session() as db:
            first = await db.get(User, 1)
            key_request = Request({"type": "http", "method": "PUT", "path": "/api/automation/links/key", "headers": []})
            key_request.state.signed_in_user = first
            key = (await rotate_key(key_request, db, first))["token"]
            post = Request({"type": "http", "method": "POST", "path": "/api/automation/links", "headers": [], "client": ("127.0.0.1", 1234)})

            with patch("app.routers.link_automation.import_link", new_callable=AsyncMock) as importer:
                importer.return_value = {"job_id": "tg-only", "queue_position": 1}

                # Telegram-only delivery (do not keep in Komod library)
                result = await submit_link(
                    post,
                    AutomationLinkRequest(
                        url="https://www.instagram.com/reel/example/",
                        send_to_telegram=True,
                        save_to_library=False,
                    ),
                    f"Bearer {key}",
                    db,
                )
                forwarded = importer.await_args.args[0]
                self.assertTrue(forwarded.send_to_telegram)
                self.assertFalse(forwarded.save_to_library)
                self.assertEqual(forwarded.destination_ids, [])
                self.assertTrue(result["send_to_telegram"])
                self.assertFalse(result["save_to_library"])

                # Passing destination_ids implicitly enables send_to_telegram and forwards quality
                result = await submit_link(
                    post,
                    AutomationLinkRequest(
                        url="https://youtu.be/example",
                        quality="audio",
                        destination_ids=[7],
                    ),
                    f"Bearer {key}",
                    db,
                )
                forwarded = importer.await_args.args[0]
                self.assertTrue(forwarded.send_to_telegram)
                self.assertTrue(forwarded.save_to_library)
                self.assertEqual(forwarded.destination_ids, [7])
                self.assertEqual(forwarded.quality, "audio")
                self.assertTrue(result["send_to_telegram"])

                # Disabling both library storage and Telegram delivery is rejected
                importer.reset_mock()
                with self.assertRaises(HTTPException) as invalid:
                    await submit_link(
                        post,
                        AutomationLinkRequest(
                            url="https://youtu.be/example",
                            save_to_library=False,
                            send_to_telegram=False,
                        ),
                        f"Bearer {key}",
                        db,
                    )
                self.assertEqual(invalid.exception.status_code, 400)
                importer.assert_not_awaited()

    async def test_instagram_inbox_bridge_pairing_dispatch_commands_and_blocking(self):
        async with self.session() as db:
            admin = await db.get(User, 1)
            recipient = await db.get(User, 2)
            key_request = Request({"type": "http", "method": "PUT", "path": "/api/automation/links/key", "headers": []})
            key_request.state.signed_in_user = admin
            key = (await rotate_key(key_request, db, admin))["token"]
            post = Request({"type": "http", "method": "POST", "path": "/api/automation/links/instagram-inbox", "headers": [], "client": ("127.0.0.1", 1234)})

            # 1) New sender identified only by username receives pairing code and saves pending event
            bg1 = BackgroundTasks()
            res1 = await submit_instagram_inbox_message(
                post,
                AutomationInstagramInboxRequest(
                    sender_username="@Ali_Dev",
                    sender_name="علی",
                    url="https://www.instagram.com/reel/ABC123/?igsh=xyz",
                    message_id="m-1",
                ),
                bg1,
                f"Bearer {key}",
                db,
            )
            self.assertEqual(res1["status"], "pairing_required")
            self.assertTrue(res1["pairing_command"].startswith("/instagram "))
            self.assertIn(res1["pairing_code"], res1["reply_text"])
            self.assertEqual(len(bg1.tasks), 0)

            sender = (await db.execute(select(InstagramInboxSender).where(InstagramInboxSender.username == "ali_dev"))).scalar_one()
            self.assertEqual(sender.display_name, "علی")

            # Duplicate message_id is ignored
            bg_dup = BackgroundTasks()
            dup = await submit_instagram_inbox_message(
                post,
                AutomationInstagramInboxRequest(
                    sender_username="ali_dev",
                    url="https://www.instagram.com/reel/ABC123/",
                    message_id="m-1",
                ),
                bg_dup,
                f"Bearer {key}",
                db,
            )
            self.assertEqual(dup["status"], "duplicate")

            # 2) Linked sender waiting for admin approval gets pending_approval
            sender.telegram_user_id = recipient.id
            sender.last_message_at = None
            await db.commit()
            bg2 = BackgroundTasks()
            res2 = await submit_instagram_inbox_message(
                post,
                AutomationInstagramInboxRequest(
                    sender_username="ali_dev",
                    text="این ویدیو رو بفرست https://youtu.be/dQw4w9WgXcQ",
                    message_id="m-2",
                ),
                bg2,
                f"Bearer {key}",
                db,
            )
            self.assertEqual(res2["status"], "pending_approval")
            self.assertEqual(len(bg2.tasks), 0)

            # 3) Approved sender hits default hourly limit (2/hr) on 3rd link, then queues once limit is raised
            sender.approved = True
            sender.last_message_at = None
            await db.commit()
            bg_limit = BackgroundTasks()
            res_limit = await submit_instagram_inbox_message(
                post,
                AutomationInstagramInboxRequest(
                    sender_username="ali_dev",
                    url="https://www.instagram.com/p/LIMIT1/",
                    message_id="m-3",
                ),
                bg_limit,
                f"Bearer {key}",
                db,
            )
            self.assertEqual(res_limit["status"], "limited")
            self.assertEqual(res_limit["reason"], "hourly")
            self.assertEqual(len(bg_limit.tasks), 0)

            sender.hourly_limit = 5
            sender.last_message_at = None
            await db.commit()
            bg3 = BackgroundTasks()
            res3 = await submit_instagram_inbox_message(
                post,
                AutomationInstagramInboxRequest(
                    sender_username="ali_dev",
                    url="https://www.instagram.com/p/XYZ789/",
                    message_id="m-4",
                ),
                bg3,
                f"Bearer {key}",
                db,
            )
            self.assertEqual(res3["status"], "queued")
            self.assertTrue(res3["approved"])
            self.assertEqual(len(bg3.tasks), 1)
            events = (await db.execute(select(InstagramInboxEvent).where(InstagramInboxEvent.sender_id == sender.id))).scalars().all()
            self.assertEqual(len(events), 4)

            # 4) Destination text command returns reply_text without requiring a URL
            bg4 = BackgroundTasks()
            res4 = await submit_instagram_inbox_message(
                post,
                AutomationInstagramInboxRequest(sender_username="ali_dev", text="مقصد"),
                bg4,
                f"Bearer {key}",
                db,
            )
            self.assertEqual(res4["status"], "command_handled")
            self.assertIn("گفت‌وگوی خصوصی تلگرام", res4["reply_text"])

            # 5) Blocked sender gets blocked status and no reply/dispatch
            sender.blocked = True
            await db.commit()
            bg5 = BackgroundTasks()
            res5 = await submit_instagram_inbox_message(
                post,
                AutomationInstagramInboxRequest(sender_username="ali_dev", url="https://www.instagram.com/reel/BLOCKED1/"),
                bg5,
                f"Bearer {key}",
                db,
            )
            self.assertEqual(res5["status"], "blocked")
            self.assertIsNone(res5["reply_text"])
            self.assertEqual(len(bg5.tasks), 0)
