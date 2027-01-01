"""HTTP contract tests with real JWT, personal keys and a temporary library."""
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("TELEGRAM_API_ID", "12345")
os.environ.setdefault("TELEGRAM_API_HASH", "test-hash")
os.environ.setdefault("TELEGRAM_BOT_TOKEN", "test-token")
os.environ.setdefault("TELEGRAM_STORAGE_CHANNEL_ID", "-1001234567890")
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("JWT_SECRET", "test-secret")

from app.auth import create_access_token
from app.config import get_settings
from app.database import Base, get_db
from app.models import File, RemoteApiKey, User
from app.routers import accounts, remote, remote_keys


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


class RemoteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.enterContext(patch.object(get_settings(), "admin_users_str", "101"))
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        self.addAsyncCleanup(engine.dispose)
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        self.session = async_sessionmaker(engine, expire_on_commit=False)
        async with self.session() as db:
            db.add_all([User(telegram_id=101, delete_storage_files=False), User(telegram_id=202)])
            await db.flush()
            for i, kind in enumerate(["text", "audio", "video", "audio", "text"], 1):
                db.add(File(user_id=2 if i == 3 else 1, file_name=f"item{i}", file_type=kind,
                            file_id=f"text-post:{i}" if i == 1 else str(i), channel_message_id=i,
                            file_unique_id=str(i), file_size=15, is_hidden=i == 4, search_text="سلام دنیا"))
            await db.commit()

        async def test_db():
            async with self.session() as db:
                yield db

        app = FastAPI()
        app.include_router(accounts.router, prefix="/api")
        app.include_router(remote_keys.router, prefix="/api")
        app.mount("/api/v1", remote.api)
        app.dependency_overrides[get_db] = test_db
        self.enterContext(patch.dict(remote.api.dependency_overrides, {get_db: test_db}))
        self.client = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://test.local"))
        self.jwt = bearer(create_access_token(101))
        self.key_url = "/api/automation/key"
        response = await self.client.put(self.key_url, headers=self.jwt)
        self.assertEqual(response.status_code, 200, response.text)
        self.token = response.json()["token"]
        self.headers = bearer(self.token)

    async def call(self, method, path, code=200, **kwargs):
        response = await self.client.request(method, "/api/v1" + path,
                                             headers=kwargs.pop("headers", self.headers), **kwargs)
        self.assertEqual(response.status_code, code, response.text)
        return response.json() if response.content else None

    async def test_isolation_rotation_logout_and_revocation(self):
        async with self.session() as db:
            self.assertNotEqual((await db.get(RemoteApiKey, 1)).token_hash, self.token)
        for headers in [{}, bearer("komod_link_wrong"), self.jwt]:
            await self.call("GET", "/files", 401, headers=headers)
        await self.call("GET", "/files?token=" + self.token, 401, headers={})
        await self.call("GET", "/files?workspace=2", 403)
        await self.call("GET", "/files/3", 404)
        await self.call("GET", "/stream/3", 404)
        await self.call("GET", "/files/4", 423)
        await self.call("GET", "/stream/4", 404)
        await self.call("GET", "/files", 403, headers={**self.headers, "X-Workspace-User": "2"})
        await self.call("GET", "/tts/personal-keys", 404)
        self.assertEqual((await self.client.put(self.key_url, headers=self.headers)).status_code, 401)
        self.assertEqual((await self.client.put(self.key_url, headers=bearer(create_access_token(202)))).status_code, 403)
        status = (await self.client.get(self.key_url, headers=self.jwt)).json()
        self.assertTrue(status["last_used_at"])
        self.assertNotIn("token", status)
        new = (await self.client.put(self.key_url, headers=self.jwt)).json()["token"]
        await self.call("GET", "/folders", 401)
        self.headers = bearer(new)
        await self.call("GET", "/folders")
        self.assertEqual((await self.client.delete(self.key_url, headers=self.jwt)).status_code, 204)
        await self.call("GET", "/folders", 401)
        self.headers = bearer((await self.client.put(self.key_url, headers=self.jwt)).json()["token"])
        async with self.session() as db:
            (await db.get(User, 1)).auth_version += 1
            await db.commit()
        await self.call("GET", "/folders", 401)

    async def test_admin_enrolment_through_first_quota_rejection(self):
        payload = {"telegram_id": 303, "display_name": "Test member"}
        denied = await self.client.post("/api/admin/users", headers=bearer(create_access_token(202)), json=payload)
        self.assertEqual(denied.status_code, 403)
        response = await self.client.post("/api/admin/users", headers=self.jwt, json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        added = response.json()
        self.assertTrue(added["is_active"])
        self.assertFalse(added["is_admin"])
        member = bearer(create_access_token(303))
        self.assertEqual((await self.client.put(self.key_url, headers=member)).status_code, 403)
        url = f"/api/automation/users/{added['id']}"
        grant = await self.client.put(url, headers=self.jwt, json={"limits": {"read": 1}})
        self.assertEqual(grant.status_code, 200, grant.text)
        key = await self.client.put(self.key_url, headers=member)
        self.assertEqual(key.status_code, 200, key.text)
        self.headers = bearer(key.json()["token"])
        await self.call("GET", "/accounts/preferences", 403)
        await self.call("GET", "/files")
        await self.call("GET", "/files", 429)
        usage = await self.client.get(url, headers=self.jwt)
        self.assertEqual(usage.json()["used"], {"read": 1})
        self.assertEqual((await self.client.delete(self.key_url, headers=member)).status_code, 204)
        await self.call("GET", "/files", 401)

    async def test_granted_scopes_usage_and_revocation(self):
        member = bearer(create_access_token(202))
        url = "/api/automation/users/2"

        async def configure(limits, status=200, headers=self.jwt):
            result = await self.client.put(url, headers=headers, json={"limits": limits})
            self.assertEqual(result.status_code, status, result.text)

        async def issue():
            response = await self.client.put(self.key_url, headers=member)
            self.assertEqual(response.status_code, 200, response.text)
            self.headers = bearer(response.json()["token"])

        await configure({"read": 1}, 403, member)
        await configure({"invalid": 0}, 422)
        await configure({"read": -1}, 422)
        await configure({"read": True}, 422)
        await configure({"read": 1, "tts": 1})
        await issue()
        await self.call("GET", "/stream/3", 403)
        await self.call("DELETE", "/files/3", 403)
        await self.call("GET", "/accounts/preferences", 403)
        await self.call("POST", "/tts/jobs", 403, json={"text":"hello"})
        with patch("app.processing_jobs.async_session", self.session):
            await self.call("GET", "/tts/jobs")
        async with self.session() as db:
            (await db.get(File, 3)).public_hash = "public-file"
            await db.commit()
        data = await self.call("GET", "/files/3")
        self.assertEqual(data["id"], 3)
        self.assertIsNone(data.get("public_hash"))
        self.assertIsNone(data.get("public_stream_url"))
        await self.call("GET", "/folders", 429)
        await issue()
        await self.call("GET", "/files", 429)
        status = (await self.client.get(self.key_url, headers=member)).json()
        self.assertEqual(status["used"], {"read":1})
        await configure({"edit": 0})
        await self.call("GET", "/files", 403)
        await self.call("POST", "/folders", 201, json={"name":"new"})
        await configure({"read": 2})
        await self.call("GET", "/files/1", 404)
        await self.call("GET", "/files", 429)
        await configure({})
        await configure({"read": 0})
        await self.call("GET", "/files", 401)

    async def test_daily_reset_and_separate_grants(self):
        from datetime import date
        from app.models import RemoteApiGrant

        url = "/api/automation/users/2"
        response = await self.client.put(url, headers=self.jwt, json={"limits":{"read":1, "links":1}})
        self.assertEqual(response.status_code, 200)
        token = (await self.client.put(self.key_url, headers=bearer(create_access_token(202)))).json()["token"]
        self.headers = bearer(token)
        await self.call("GET", "/files")
        await self.call("GET", "/files", 429)
        await self.call("POST", "/files/import-link", 403, json={
            "url": "https://youtu.be/abcdefghijk", "send_to_telegram": True,
        })
        await self.call("POST", "/files/import-link", 403, json={
            "url": "https://youtu.be/abcdefghijk", "new_folder_name": "new",
        })
        async with self.session() as db:
            self.assertEqual((await db.get(RemoteApiGrant, (2, "links"))).used_today, 0)
            (await db.get(RemoteApiGrant, (2, "read"))).usage_date = date(2000, 1, 1)
            await db.commit()
        await self.call("GET", "/files")
        await self.call("GET", "/files", 429)
        async with self.session() as db:
            (await db.get(User, 2)).is_active = False
            await db.commit()
        await self.call("GET", "/files", 403)

    def test_all_exposed_operations_have_a_permission(self):
        operations = {handler.__name__ for handler in remote.OPERATIONS}
        operations.update({"synthesize", "transcribe", "submit_link"})
        paths = remote.api.openapi()["paths"]
        for methods in paths.values():
            for operation in methods.values():
                self.assertTrue(any(operation["operationId"].startswith(name + "_") for name in operations),
                                operation["operationId"])
        self.assertFalse(set(remote.OPERATIONS.values()) - remote_keys.SCOPES.keys())

    async def test_library_crud(self):
        await self.call("PATCH", "/files/1/text", json={"content": "Updated text"})
        self.assertEqual((await self.call("GET", "/files/1/text"))["content"], "Updated text")
        folder = await self.call("POST", "/folders", 201, json={"name": "Test"})
        fid = folder["id"]
        await self.call("PATCH", f"/folders/{fid}", json={"name": "Updated"})
        self.assertEqual((await self.call("GET", f"/folders/{fid}"))["name"], "Updated")
        message = SimpleNamespace(id=71, video=None, audio=None, document=SimpleNamespace(
            file_id="telegram-id", file_unique_id="unique", file_size=5))
        with patch.object(remote.files.telegram, "tg_client", SimpleNamespace(send_document=AsyncMock(return_value=message))):
            item = await self.call("POST", "/files/upload", 201, data={"folder_id": fid},
                                   files={"upload": ("demo.txt", b"hello", "text/plain")})
        path = f"/files/{item['id']}"
        self.assertEqual(item["stream_url"], f"/api/v1/stream/{item['id']}")
        await self.call("PATCH", path, json={"file_name": "edited.txt", "tags": ["news"]})
        self.assertEqual((await self.call("GET", path))["file_name"], "edited.txt")
        self.assertEqual((await self.call("GET", f"/files?folder_id={fid}"))["total"], 1)
        pack = await self.call("POST", "/packs", 201, json={"name": "Box", "file_ids": [item["id"]]})
        box = f"/packs/{pack['id']}"
        await self.call("PATCH", box, json={"name": "Media"})
        self.assertEqual((await self.call("GET", box))["name"], "Media")
        await self.call("DELETE", box, 204)
        await self.call("DELETE", f"/folders/{fid}")
        self.assertIsNone((await self.call("GET", path))["folder_id"])
        await self.call("DELETE", path)
        await self.call("GET", path, 404)

    async def test_speech_sources(self):
        for body in [{}, {"text": " "}, {"file_id": 1, "end": 100}, {"text": "test", "file_id": 1}]:
            await self.call("POST", "/tts/jobs", 422, json=body)
        await self.call("POST", "/tts/jobs", 404, json={"file_id": 3})
        await self.call("POST", "/stt/jobs", 404, json={"file_id": 4})
        with patch.object(remote.tts, "tts_queue", available=True, enqueue=AsyncMock(return_value=1)) as queue:
            await self.call("POST", "/tts/jobs", 202, json={"file_id": 1, "start": 5})
            self.assertEqual(queue.enqueue.await_args.args[0].text, "دنیا")
            await self.call("POST", "/tts/jobs", 202, json={"text": "hello", "output_mode": "preview"})
            self.assertEqual(queue.enqueue.await_args.args[0].output_mode, "preview")
            with patch.object(remote.files, "get_message_from_channel", AsyncMock(return_value=SimpleNamespace(text="hello"))), \
                    patch.object(remote.files, "async_session", self.session):
                await self.call("POST", "/tts/jobs", 202, json={"file_id": 5, "end": 3})
                self.assertEqual(queue.enqueue.await_args.args[0].text, "hel")
        with patch.object(remote.stt, "stt_queue", available=True, enqueue=AsyncMock(return_value=1)) as queue:
            await self.call("POST", "/stt/jobs", 202, json={"file_id": 2, "output_mode": "temporary"})
            self.assertEqual(queue.enqueue.await_args.args[0].source_file_id, 2)
            await self.call("POST", "/stt/jobs", 404, json={"file_id": 1})

    async def test_destinations_links_and_preferences(self):
        path = "/delivery/destinations"
        with patch.object(remote.delivery, "_resolve_chat", AsyncMock(return_value=("channel", "News"))):
            dest = await self.call("POST", path, 201, json={"name": "Feed", "chat_id": -10050})
        did = dest["id"]
        await self.call("PATCH", f"{path}/{did}", json={"is_default": True})
        self.assertTrue((await self.call("GET", path))[0]["is_default"])
        with patch.object(remote.tts, "tts_queue", available=True, enqueue=AsyncMock(return_value=1)) as queue:
            await self.call("POST", "/tts/jobs", 202, json={"text": "hello", "destination_id": did, "output_mode": "telegram"})
            self.assertEqual(queue.enqueue.await_args.args[0].output_chat_id, -10050)
            queue.status.return_value = {"state": "done", "stream_url": "/api/stream/2?workspace=1"}
            self.assertEqual((await self.call("GET", "/tts/jobs/job"))["stream_url"], "/api/v1/stream/2")
        with patch.object(remote.stt, "stt_queue", available=True, enqueue=AsyncMock(return_value=1)) as queue:
            await self.call("POST", "/stt/jobs", 202, json={"file_id": 2, "destination_id": did})
            self.assertEqual(queue.enqueue.await_args.args[0].telegram_id, -10050)
        body = {"url": "https://youtu.be/abcdefghijk", "save_to_library": False}
        await self.call("POST", "/files/import-link", 422, json=body)
        with patch.object(remote.files, "link_importer", available=True, enqueue=AsyncMock(return_value=2)) as importer:
            await self.call("POST", "/files/import-link", 202, json={**body, "destination_ids": [did]})
            self.assertTrue(importer.enqueue.await_args.args[0].send_to_telegram)
        await self.call("DELETE", f"{path}/{did}", 204)
        await self.call("POST", "/tts/jobs", 404, json={"text": "hello", "destination_id": did})
        await self.call("POST", "/stt/jobs", 404, json={"file_id": 2, "destination_id": did})
        await self.call("POST", "/files/import-link", 404, json={**body, "destination_ids": [did]})
        await self.call("PUT", "/accounts/preferences", json={"incoming_routing_mode": "type"})
        self.assertEqual((await self.call("GET", "/accounts/preferences"))["incoming_routing_mode"], "type")
        spec = await self.call("GET", "/openapi.json", headers={})
        self.assertIn("/packs", spec["paths"])
        self.assertNotIn("/admin/stats", spec["paths"])
        for methods in spec["paths"].values():
            for operation in methods.values():
                self.assertTrue(operation["security"])

    async def test_settings_and_delivery(self):
        prefs = await self.call("GET", "/tts/settings")
        await self.call("PUT", "/tts/settings", json={"voice": prefs["voice"], "model": prefs["model"], "speed": 1.2})
        self.assertEqual((await self.call("GET", "/tts/settings"))["speed"], 1.2)
        with patch.object(remote.files.telegram, "copy_message_balanced", AsyncMock()) as send:
            await self.call("POST", "/files/send-to-telegram", 422, json={"ids": [2], "destination_id": 99})
            await self.call("POST", "/files/send-to-telegram", 404, json={"ids": [2], "destination_ids": [99]})
            send.assert_not_awaited()
            await self.call("POST", "/files/send-to-telegram", json={"ids": [2]})
            self.assertEqual(send.await_args.kwargs["chat_id"], 101)
