import asyncio
import gzip
from types import SimpleNamespace as NS

from starlette.testclient import TestClient
from starlette.applications import Starlette
from starlette.routing import Mount
from starlette.requests import Request
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base
from app.models import File, Folder, User
from app import streaming
from app.routers.files import library_bootstrap
from app.static_assets import ReleaseAssets


def test_assets(tmp_path):
    name = "index-A1234b_c.js"
    body = b"void 0;" * 500
    (tmp_path / name).write_bytes(body)
    (tmp_path / (name + ".gz")).write_bytes(gzip.compress(body))
    (tmp_path / "plain.js").write_bytes(body)
    app = Starlette(routes=[Mount("/", app=ReleaseAssets(directory=tmp_path))])
    with TestClient(app) as client:
        r = client.get("/" + name, headers={"Accept-Encoding": "br,gzip"})
        assert r.content == body
        assert r.headers["content-encoding"] == "gzip"
        assert "javascript" in r.headers["content-type"]
        assert "immutable" in r.headers["cache-control"]
        assert "Accept-Encoding" in r.headers["vary"]
        assert client.get("/" + name, headers={"If-None-Match": r.headers["etag"]}).status_code == 304
        raw = client.get("/" + name, headers={"Accept-Encoding":"gzip;q=0"})
        assert "content-encoding" not in raw.headers
        assert client.get("/" + name, headers={"Range":"bytes=1-5"}).content == body[1:6]
        assert "cache-control" not in client.get("/plain.js").headers
        assert client.get("/missing-A1234b_c.js").status_code == 404


def test_prefix_cache_and_inflight(monkeypatch):
    async def run():
        calls = []
        async def fetch(index):
            calls.append(index)
            await asyncio.sleep(.01)
            return b"abcdef"
        key = (10, 20, "a", 6)
        read = streaming._read_chunk
        monkeypatch.setattr(streaming.settings, "media_prefix_cache_mib", 1)
        monkeypatch.setattr(streaming, "_prefixes", streaming.OrderedDict())
        assert await asyncio.gather(*[read(key, 0, fetch) for _ in range(3)]) == [b"abcdef"]*3
        assert await read(key, 0, fetch) == b"abcdef"
        assert calls == [0]
        await read((11, 20, "a", 6), 0, fetch)
        assert key not in streaming._prefixes
        await read(None, 0, fetch)
        await read(None, 0, fetch)
        await asyncio.gather(read(key, 1, fetch), read(key, 1, fetch))
        assert calls == [0, 0, 0, 0, 1]
    asyncio.run(run())


def test_library_first_page():
    async def run():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as c:
            await c.run_sync(Base.metadata.create_all)
            await c.execute(insert(User), dict(id=1, telegram_id=123))
            await c.execute(insert(Folder), dict(id=2, user_id=1, name="Main", is_default=True))
            await c.execute(insert(File), [dict(id=i, user_id=1, folder_id=2, file_type="audio",
                file_name=str(i), channel_message_id=i, file_id=str(i), file_unique_id=str(i),
                file_size=2000, is_hidden=i == 3) for i in (3,4)])
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            req = Request({"type":"http","headers":[],"query_string":b""})
            data = await library_bootstrap(req, db=db, current_user=NS(id=1))
            assert data["folder_id"] == 2
            assert data["folders"][0].file_count == 1
            assert [f.id for f in data["page"].files] == [4]
        await engine.dispose()
    asyncio.run(run())
