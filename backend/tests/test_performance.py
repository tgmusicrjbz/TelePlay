"""Performance invariants for the library, previews and Telegram transport."""
import asyncio
from types import SimpleNamespace as NS
from io import BytesIO
from unittest.mock import AsyncMock

from fastapi import Request
from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import streaming
from app.database import Base
from app.models import User, File, Folder, Playlist, PlaylistItem
from app.routers import files, playlists, tv, streaming as routes
from app.tts import PreviewStore


def test_note_decoding():
    for encoding in ("utf-8-sig", "utf-16"):
        assert files.decode_searchable_text("متن سلام".encode(encoding)) == "متن سلام"
    assert files.decode_searchable_text(b"\xff") is None
    assert files.decode_searchable_text(b"a" * (1024 * 1024 + 1)) is None


def test_large_stream_is_bounded_and_ordered(monkeypatch):
    class Client:
        is_connected = True
        def __init__(self):
            self.offsets = []

        async def stream_media(self, message, limit, offset):
            self.offsets.append(offset)
            yield bytes([offset % 256])

    async def run():
        client = Client()
        monkeypatch.setattr(streaming, "clients", [client])
        for kind in ("video_note", "animation", "audio"):
            msg = NS(id=3, chat=NS(id=1), **{kind: True})
            client.offsets.clear()
            gen = streaming.parallel_stream_generator(msg, 0, 50000, client, chunk_size=1)
            assert await anext(gen) == b"\x00"
            await asyncio.sleep(0.02)
            assert len(client.offsets) <= 8
            assert await anext(gen) == b"\x01"
            await gen.aclose()
    asyncio.run(run())


def test_bounded_preview_store(tmp_path):
    async def run():
        store = PreviewStore(ttl=0.2, capacity=4)
        for name in ("one", "two"):
            path = tmp_path / name
            path.write_bytes(b"data")
            store.put(name, path)
        assert await store.read("one") is None
        assert await store.read("two") == b"data"
        await asyncio.sleep(.3)
        assert store.total == 0
        assert await store.read("two") is None
    asyncio.run(run())


def test_paged_library_and_media(monkeypatch):
    async def run():
        from app import telegram
        telegram.build_clients()
        from app.bot import _library_page
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as c:
            await c.run_sync(Base.metadata.create_all)
            await c.execute(insert(User), dict(id=1, telegram_id=9876))
            await c.execute(insert(Folder), [dict(id=i, user_id=1, name=str(i), parent_id=i-1 or None)
                                             for i in (1, 2, 3)])
            await c.execute(insert(File), [dict(
                id=i, user_id=1, folder_id=3, file_type="audio", file_name=f"Name {i%8}",
                channel_message_id=i, file_id=str(i), file_unique_id=str(i), thumbnail_file_id=str(i),
                file_size=2000, duration=10, is_hidden=i == 3, is_pinned=i == 21,
            ) for i in range(1, 42)])
            await c.execute(insert(Playlist), dict(id=1, user_id=1, name="Demo", cover_media_ids=[7, 1]))
            await c.execute(insert(PlaylistItem), [dict(playlist_id=1, file_id=i, position=k)
                                                   for k, i in enumerate([2, 2, 3, 4, 5, 6, 7])])
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            user = await db.get(User, 1)
            selected = await files.list_files(None, "audio,video", None, 1, 100, db, user,
                                              all_levels=True, selected_ids="1,3,41")
            assert {file.id for file in selected.files} == {1, 41}
            root = await files.list_files(None, "audio,video", None, 1, 100, db, user, root_only=True)
            assert root.total == 0
            from app.routers.folders import get_all_folder_counts
            assert (await get_all_folder_counts(db, 1, media_only=True))[1] == 40
            for order in ("name:asc", "created:desc", "name:desc,duration:asc"):
                async def fetch(page, limit):
                    data = await files.list_files(None, "audio,video", None, page, limit, db, user, order, all_levels=True)
                    return [item.id for item in data.files]
                assert await fetch(1, 100) == await fetch(1, 20) + await fetch(2, 20)
            buttons, total, _, folder_count = await _library_page(
                db, 9876, 0, select(File).where(File.is_hidden.is_(False)), select(Folder))
            assert total == 43 and folder_count == 3 and buttons
            result = await tv.tv_folder_detail(3, db, user, page=2, per_page=10)
            assert [item["id"] for item in result["parent_path"]] == [1, 2]
            assert len(result["files"]) == 10 and result["has_more"]
            summary = (await playlists.list_playlists(db, user))[0]
            detail = await playlists.get_playlist(1, db, user)
            assert summary.model_dump() == detail.model_dump(exclude={"items"})
            assert summary.item_count == 6 and summary.cover_media_ids == [7, 2, 4, 5]

            async def lookup(*args):
                assert not db.in_transaction()
                return NS(audio=NS(thumbs=[NS(file_id="small")]), video=None, document=None, photo=None)
            download = AsyncMock(return_value=BytesIO(b"tiny"))
            monkeypatch.setattr(routes, "get_message_from_channel", lookup)
            monkeypatch.setattr(routes.telegram, "tg_client", NS(download_media=download))
            monkeypatch.setattr(routes, "_playlist_cover_cache", routes.OrderedDict())
            request = Request({"type":"http","query_string":b"", "headers":[]})
            for _ in range(2):
                response = await routes.get_thumbnail(1, request, db, user)
                assert response.body == b"tiny"
            download.assert_awaited_once_with("small", in_memory=True)
        await engine.dispose()
    asyncio.run(run())

def test_seek_order_filters_and_missing_anchor():
    from datetime import datetime
    from sqlalchemy import event, delete
    from app.models import Pack, PackItem

    async def run():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        statements = []
        @event.listens_for(engine.sync_engine, "before_cursor_execute")
        def track(conn, cur, sql, params, context, many):
            statements.append((sql, params))

        async with engine.begin() as c:
            await c.run_sync(Base.metadata.create_all)
            await c.execute(insert(User), [dict(id=i, telegram_id=9870+i) for i in [1, 2]])
            await c.execute(insert(File), [dict(
                id=i, user_id=2 if i==50 else 1, file_type="audio" if i%3 else "video",
                file_name=("Track" if i%2 else "track")+str(i%5), is_pinned=i<10,
                channel_message_id=i, file_id=str(i), file_unique_id=str(i),
                file_size=i%7, duration=i if i%4 else None, created_at=datetime(2025, 2, 1+i%3),
                is_hidden=i==13, is_embedded=i==14,
            ) for i in range(1, 51)])
            await c.execute(insert(Pack), dict(id=1, user_id=1, name="Exclusive", hide_member_files=True))
            await c.execute(insert(PackItem), dict(pack_id=1, file_id=15, position=0))

        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            user = await db.get(User, 1)
            async def fetch(order, page=1, size=7, anchor=None, kind=None):
                statements.clear()
                data = await files.list_files(None, kind, None, page, size, db, user, order,
                                              all_levels=True, after_id=anchor)
                assert len(statements)==3
                return [item.id for item in data.files], data.total

            for order in (None, "chat:desc", "name:asc", "name:desc", "type:asc,size:desc,name:asc",
                          "duration:desc", "duration:asc", "duration:desc,name:asc",
                          "size:desc,duration:asc", "created:desc", "updated:asc", "unknown"):
                expected, total = await fetch(order, size=100)
                assert total==46 and set(expected).isdisjoint({13,14,15,50})
                statements.clear()
                selection = await files.list_file_ids(None, db, user, sort=order, all_levels=True, page=1)
                assert selection.ids == expected and not selection.has_more
                assert len(statements) == 1
                if order == "chat:desc":
                    assert expected == sorted(expected, key=lambda i: (i % 3, i), reverse=True)
                ids = []
                for page in range(1,8):
                    batch, count = await fetch(order, page, anchor=ids[-1] if ids else None)
                    assert total==count
                    ids.extend(batch)
                assert ids==expected
            request = Request({"type": "http"})
            request.state.workspace_scope = {"folder_ids": [], "file_ids": [1, 3, 13, 14, 15, 50]}
            scoped = await files.list_file_ids(request, db, user, file_type="audio", search="track", page=1)
            assert scoped.ids == [1]
            fuzzy = await files.list_file_ids(request, db, user, file_type="audio", search="Trak1", page=1)
            assert fuzzy.ids == [1]
            # Neither a different owner, a filtered record nor a deleted anchor
            # may supply sort keys. A direct page jump is still supported.
            for anchor in (13,14,15,50,999,2**70):
                assert await fetch("name:asc",2,anchor=anchor)==await fetch("name:asc",2)
            assert await fetch(None,2,anchor=12,kind="audio")==await fetch(None,2,kind="audio")
            await db.execute(delete(File).where(File.id==12))
            await db.commit()
            assert await fetch(None,2,anchor=12)==await fetch(None,2)
        await engine.dispose()
    asyncio.run(run())


def test_sized_previews_use_smaller_sources_and_separate_cache(monkeypatch):
    from PIL import Image

    large = NS(width=1280, height=720, file_id="large")
    small = NS(width=320, height=180, file_id="small")
    msg = NS(video=None, audio=None, document=None, photo=NS(sizes=[large, small]))
    raw = BytesIO()
    Image.new("RGB", (1280, 720), "navy").save(raw, "JPEG", quality=95)
    content = raw.getvalue()
    file = NS(id=1, storage_channel_id=2, channel_message_id=3, file_unique_id="u",
              thumbnail_file_id="large", is_hidden=False, file_type="image")
    download = AsyncMock(return_value=BytesIO(content))
    monkeypatch.setattr(routes, "accessible_media_file", AsyncMock(return_value=file))
    monkeypatch.setattr(routes, "storage_message", AsyncMock(return_value=msg))
    monkeypatch.setattr(routes.telegram, "tg_client", NS(download_media=download))
    monkeypatch.setattr(routes, "_playlist_cover_cache", routes.OrderedDict())

    async def read(params):
        return await routes.get_thumbnail(1, Request({"type":"http", "headers":[], "query_string":params}), None, None)

    async def run():
        first, second = await asyncio.gather(read(b"preview=128"), read(b"preview=128"))
        assert first.body == second.body and len(first.body) < len(content)
        assert first.media_type == "image/webp"
        with Image.open(BytesIO(first.body)) as image:
            assert image.size == (128, 72)
        download.assert_awaited_once_with("small", in_memory=True)
        assert (await read(b"quality=best")).body == content
        download.assert_awaited_with("large", in_memory=True)
        assert (await read(b"preview=9999")).body == content
        assert download.await_count == 2
    asyncio.run(run())


def test_reorder_reads_catalog_in_constant_queries():
    from sqlalchemy import event

    async def run():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(insert(User), dict(id=1, telegram_id=1))
            await conn.execute(insert(File), dict(id=1, user_id=1, channel_message_id=1,
                file_id="a", file_unique_id="a", file_name="audio", file_type="audio", file_size=1))
            await conn.execute(insert(Playlist), [dict(id=i, user_id=1, name=str(i), position=i) for i in range(1,21)])
            await conn.execute(insert(PlaylistItem), [dict(playlist_id=i, file_id=1, position=0) for i in range(1,21)])
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            user = await db.get(User,1)
            reads = []
            @event.listens_for(engine.sync_engine, "before_cursor_execute")
            def track(conn, cur, sql, params, context, many):
                if sql.startswith("SELECT"):
                    reads.append(sql)
            ids = list(range(20,0,-1))
            result = await playlists.reorder_playlist_catalog(playlists.PlaylistCatalogReorder(playlist_ids=ids), db, user)
            assert [item.id for item in result] == ids
            assert all(item.item_count == 1 for item in result)
            assert len(reads) == 3
        await engine.dispose()
    asyncio.run(run())


def test_bulk_selection_pages_and_vault_access():
    from datetime import datetime

    import httpx
    from fastapi import FastAPI

    async def run():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(insert(User), dict(id=1, telegram_id=1))
            await conn.execute(insert(File), [dict(
                id=i, user_id=1, channel_message_id=i, file_id=str(i), file_unique_id=str(i),
                file_type="audio", file_name=f"{i:05}", file_size=5, is_hidden=i == 5002,
                created_at=datetime(2026, 1, 1), updated_at=datetime(2026, 1, 1),
            ) for i in range(1, 5003)])
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            user = await db.get(User, 1)
            app = FastAPI()
            app.include_router(files.router)
            app.dependency_overrides[files.get_db] = lambda: db
            app.dependency_overrides[files.get_current_user] = lambda: user
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                first = await client.get("/files/ids?sort=name:asc")
                assert first.json() == {"ids": list(range(1, 5001)), "has_more": True}
                last = await client.get("/files/ids?sort=name:asc&page=2")
                assert last.json() == {"ids": [5001], "has_more": False}
                assert (await client.get("/files/ids?page=0")).status_code == 422
                assert (await client.get("/files/ids?include_hidden=true")).status_code == 423
                assert (await client.get("/files/ids?hidden_only=true")).status_code == 423
        await engine.dispose()
    asyncio.run(run())


def test_chat_texts_only_returns_exact_visible_notes():
    import hashlib
    from fastapi import HTTPException
    import pytest

    async def run():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        body = "یادداشت"
        digest = hashlib.sha256(body.encode()).hexdigest()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(insert(User), [dict(id=i, telegram_id=i) for i in (1, 2)])
            await conn.execute(insert(Folder), dict(id=1, user_id=1, name="Shared"))
            await conn.execute(insert(File), [dict(
                id=i, user_id=2 if i==2 else 1, folder_id=1 if i==1 else None,
                file_type="audio" if i==3 else "text", file_name=str(i),
                file_id="text-post:8" if i==8 else str(i), file_unique_id=str(i),
                channel_message_id=i, file_size=20000 if i==4 else len(body.encode()),
                is_hidden=i==5, is_embedded=i==6, search_text=body,
                content_hash=None if i==8 else "invalid" if i==7 else digest,
            ) for i in range(1,11)])
        async with async_sessionmaker(engine)() as db:
            user = await db.get(User,1)
            request = Request({"type":"http"})
            ids = ",".join(map(str,range(1,11)))
            assert await files.chat_texts(request, ids, db, user) == {1:body,8:body,9:body,10:body}
            request.state.workspace_scope = {"file_ids":[9],"folder_ids":[1]}
            request.state.workspace_allowed_folder_ids = {1}
            assert await files.chat_texts(request, ids, db, user) == {1:body,9:body}
            with pytest.raises(HTTPException) as error:
                await files.chat_texts(request, ",".join(["1"]*25), db, user)
            assert error.value.status_code==422
        await engine.dispose()
    asyncio.run(run())


def test_batched_backfill_and_job_snapshots(monkeypatch):
    import json
    from datetime import timedelta
    from sqlalchemy import event
    from app import database, main, processing_jobs as jobs
    from app.models import ProcessingJob

    async def run():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        session = async_sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(database, "async_session", session)
        monkeypatch.setattr(jobs, "async_session", session)
        async with engine.begin() as c:
            await c.run_sync(Base.metadata.create_all)
            await c.execute(insert(User), dict(id=1, telegram_id=123, tag_exclusions_json='["skip"]'))
            await c.execute(insert(File), [dict(
                id=i, user_id=1, file_type="audio", file_name=str(i), channel_message_id=i,
                file_id=str(i), file_unique_id=str(i), file_size=42, description="#good #skip",
                tags_json='["saved"]' if i == 1 else "[]",
            ) for i in range(1, 262)])

        statements = []
        @event.listens_for(engine.sync_engine, "before_cursor_execute")
        def track(conn, cursor, stmt, params, context, many):
            statements.append(stmt)
            if stmt.startswith("UPDATE files") and not any("concurrent" in s for s in statements):
                cursor.execute("UPDATE files SET description='concurrent' WHERE id=2")
                cursor.execute("""UPDATE files SET tags_json='["concurrent"]' WHERE id=3""")
                statements.append("concurrent")

        await main.backfill_caption_tags()
        batches = [s for s in statements if s.startswith("SELECT files")]
        assert len(batches) == 4 and all("LIMIT" in s and "file_name" not in s for s in batches)
        statements.clear()
        await main.backfill_caption_tags()
        assert len(statements) == 1
        async with session() as db:
            tags = (await db.scalars(select(File.tags_json).order_by(File.id))).all()
            assert tags[:3] == ['["saved"]', '[]', '["concurrent"]']
            assert len(tags) == 261 and all(json.loads(t) == ["good"] for t in tags[3:])

        await jobs.create_job(job_id="sample", user_id=1, kind="stt", title="test",
                              payload={"input": "text"}, status={"state":"working", "message":"wait"})
        statements.clear()
        await jobs.update_job("sample", {"progress": 45})
        assert len(statements) == 1 and statements[0].startswith("UPDATE processing_jobs")
        statements.clear()
        status = await jobs.job_status("sample", 1, "stt")
        assert (status["progress"], status["state"], status["message"]) == (45, "working", "wait")
        assert await jobs.list_job_statuses("stt", 1) == [status]
        assert all("payload_json" not in s for s in statements)
        for window in (None, timedelta(days=1)):
            assert await jobs.load_jobs("stt", window) == [({"input": "text"}, {"progress": 45})]
        await jobs.update_job("unknown", {"progress": 1})
        async with session() as db:
            assert await db.get(ProcessingJob, "unknown") is None
        await engine.dispose()
    asyncio.run(run())


def test_bot_unicode_sort_pages(monkeypatch):
    from app import bot
    async def run():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        names = ["ß", "SS", "خ", "ب", "Z", "é", "É", "A", "s", "z", "a"]
        async with engine.begin() as c:
            await c.run_sync(Base.metadata.create_all)
            await c.execute(insert(User), dict(id=1, telegram_id=4321))
            await c.execute(insert(Folder), [dict(id=i, user_id=1, name=n) for i,n in enumerate(names, 1)])
        monkeypatch.setattr(bot, "PAGE_SIZE", 4)
        async with async_sessionmaker(engine)() as db:
            for direction in ("asc", "desc"):
                monkeypatch.setitem(bot.sort_preferences, 4321, [("name", direction)])
                ids = []
                for i in range(3):
                    page, total, pos, count = await bot._library_page(db, 4321, i, folders=select(Folder))
                    assert total == count == len(names) and pos == i
                    ids.extend(row.id for _, row in page)
                assert ids == sorted(range(1, 12), key=lambda i: names[i-1].casefold(), reverse=direction=="desc")
        await engine.dispose()
    asyncio.run(run())


def test_stream_range_validator_tracks_actual_media(monkeypatch):
    async def run():
        file = NS(id=8, user_id=2, file_type="audio", is_hidden=False, file_name="song.mp3",
                  file_size=400, mime_type="audio/mpeg")
        media = NS(file_unique_id="first", file_size=400)
        monkeypatch.setattr(routes, "accessible_media_file", AsyncMock(return_value=file))
        monkeypatch.setattr(routes, "storage_message", AsyncMock(return_value=NS(photo=None)))
        monkeypatch.setattr(routes, "playable_message_media", lambda _: media)
        monkeypatch.setattr(routes.telegram, "clients", [NS(is_connected=True)])
        monkeypatch.setattr(routes, "release_read", AsyncMock())

        async def get(offset):
            request = Request({"type": "http", "query_string": b"", "headers": [(b"range", f"bytes={offset}-{offset+99}".encode())]})
            response = await routes.stream_file(8, request, None, NS(id=2), 0, 0)
            assert response.status_code == 206
            return response.headers.get("etag")

        first = await get(0)
        assert first and first == await get(100)
        media.file_unique_id = "replacement"
        assert await get(100) != first
        media.file_unique_id = None
        assert await get(100) is None
    asyncio.run(run())


def test_preview_range_stream_survives_eviction(tmp_path, monkeypatch):
    from app.routers import tts as router

    async def run():
        store = PreviewStore()
        source = tmp_path / "audio.wav"
        source.write_bytes(bytes(range(256)) * 1024)
        store.put("sample", source)
        path = store.path_for("sample")
        monkeypatch.setattr(router, "tts_queue", NS(audio_outputs=store, status=lambda *_: {}))
        response = await router.get_tts_job_audio("sample", NS(id=1))
        messages = []

        async def send(message):
            messages.append(message)
            if message["type"] == "http.response.start":
                store.discard("sample")
                assert store.path_for("sample") is None and path.exists()

        scope = {"type": "http", "method": "GET", "headers": [(b"range", b"bytes=1-150000")]}
        await response(scope, AsyncMock(), send)
        assert messages[0]["status"] == 206
        bodies = [m["body"] for m in messages[1:]]
        assert max(map(len, bodies)) <= response.chunk_size
        assert b"".join(bodies) == (bytes(range(256)) * 1024)[1:150001]
        assert not path.exists() and not store.readers and not store.retired
    asyncio.run(run())

def test_first_party_timings_are_bounded_and_expire(monkeypatch):
    from app import performance as perf
    from collections import deque
    monkeypatch.setattr(perf, "_samples", {name: deque(maxlen=512) for name in perf._samples})
    request = Request(dict(type="http", method="GET", path="/api/files",
                           headers=[(b"x-komod-timing", b"play=440,private=10,buffer=60001,library=-1")]))
    perf.record_timings(request, 10)
    assert len(perf.timing_summary()) == 1
    request.state.signed_in_user = object()
    for i in range(550):
        perf.record_timings(request, i)
    server, player = perf.timing_summary()
    assert server["count"] == 512 and server["p95"] == 524
    assert player["count"] == 512 and player["p50"] == 440
    monkeypatch.setattr(perf, "monotonic", lambda: float("inf"))
    assert perf.timing_summary() == []


def test_compress_only_large_json_lists():
    import httpx
    from starlette.responses import JSONResponse
    from app.performance import ListCompression

    async def run():
        async def endpoint(scope, receive, send):
            await JSONResponse({"files": ["file-1"] * 500})(scope, receive, send)
        app = ListCompression(endpoint)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local") as client:
            response = await client.get("/api/files", headers={"accept-encoding": "gzip"})
            assert response.headers["content-encoding"] == "gzip"
            assert int(response.headers["content-length"]) < len(response.content)
            assert len(response.json()["files"]) == 500
            for path, headers in [("/api/files", {"range":"bytes=0-1"}), ("/api/files", {"accept-encoding":"gzip;q=0"}),
                                  ("/api/stream/1", {}), ("/api/files/1/ask", {})]:
                assert "content-encoding" not in (await client.get(path, headers=headers)).headers
    asyncio.run(run())


def test_file_question_stream_requires_completion_and_releases_connection(monkeypatch):
    import json
    import httpx
    from datetime import datetime
    from app import stt

    async def run():
        client = httpx.AsyncClient
        calls = []
        def respond(request):
            calls.append(request.headers["x-goog-api-key"])
            if len(calls) == 1:
                return httpx.Response(429)
            first = {"content":{"parts":[{"text":"secret","thought":True},{"text":"one "}]}}
            last = {"content":{"parts":[{"text":"two"}]}, "finishReason":"STOP"}
            parts = [first] if len(calls)==2 else [first,last]
            return httpx.Response(200,text="".join("data: "+json.dumps({"candidates":[part]})+"\n\n" for part in parts))
        monkeypatch.setattr(stt.httpx,"AsyncClient",lambda **kw: client(transport=httpx.MockTransport(respond),**kw))
        monkeypatch.setattr(files,"decrypt_user_keys",lambda keys:["key1","key2"])
        monkeypatch.setattr(files,"load_tts_settings",lambda user:{})
        monkeypatch.setattr(files,"route_ai_model",lambda *args:"test")
        monkeypatch.setattr(files,"_file_question_cache",{})
        source = NS(id=1,updated_at=datetime.utcnow(),file_type="text",file_name="a",is_hidden=False,
                    search_text="text",description="",tags_json="[]")
        user = NS(id=41,gemini_api_keys_encrypted=None)
        db = NS(execute=AsyncMock(return_value=NS(scalar_one_or_none=lambda:source)),commit=AsyncMock())
        request = Request(dict(type="http",method="POST",path="/api/files/1/ask",query_string=b"stream=1",headers=[]))
        async def ask():
            return await files.ask_file_question.__wrapped__(1,files.FileQuestionRequest(question="test"),request,db,user)
        response = await ask()
        db.commit.assert_awaited_once()
        frames = [json.loads(line) async for line in response.body_iterator]
        assert frames[0] == {"delta":"one "} and "error" in frames[-1]
        assert not files._file_question_cache and calls==["key1","key2"]
        response = await ask()
        frames = [json.loads(line) async for line in response.body_iterator]
        assert frames == [{"delta":"one "},{"delta":"two"},{"answer":"one two"}]
        assert await ask() == {"answer":"one two"} and len(calls)==3
    asyncio.run(run())
