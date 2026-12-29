import asyncio
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException, Request

from app.routers import streaming
from app.routers.streaming import playable_message_media


def test_video_note_is_a_playable_stream_source():
    note = SimpleNamespace(file_size=1200, mime_type="video/mp4")
    message = SimpleNamespace(video=None, video_note=note, audio=None, voice=None, document=None)
    assert playable_message_media(message) is note


def test_document_remains_a_playable_stream_source():
    document = SimpleNamespace(file_size=1200, mime_type="video/mp4")
    message = SimpleNamespace(video=None, video_note=None, audio=None, voice=None, document=document)
    assert playable_message_media(message) is document

def test_playlist_cover_revalidates_and_does_not_fetch_telegram_again(monkeypatch):
    file = SimpleNamespace(
        id=10, storage_channel_id=-1001, channel_message_id=20, file_unique_id="cover-v1",
        thumbnail_file_id="thumbnail", is_hidden=False,
    )
    resolve = AsyncMock(return_value=file)
    get_message = AsyncMock(return_value=SimpleNamespace(
        audio=None, video=None, document=None, photo=SimpleNamespace(sizes=[SimpleNamespace(file_id="thumbnail")]),
    ))
    download = AsyncMock(return_value=BytesIO(b"cover image"))
    monkeypatch.setattr(streaming, "_playlist_cover_cache", streaming.OrderedDict())
    monkeypatch.setattr(streaming, "accessible_media_file", resolve)
    monkeypatch.setattr(streaming, "get_message_from_channel", get_message)
    monkeypatch.setattr(streaming.telegram, "tg_client", SimpleNamespace(download_media=download))

    def request(etag=None):
        headers = [(b"if-none-match", etag.encode())] if etag else []
        return Request({"type": "http", "headers": headers, "query_string": b"playlist_cover=1"})

    async def scenario():
        first = await streaming.get_thumbnail(file.id, request(), None, None)
        assert first.status_code == 200
        assert first.headers["cache-control"] == "private, no-cache"
        etag = first.headers["etag"]
        warm = await streaming.get_thumbnail(file.id, request(etag), None, None)
        assert warm.status_code == 304
        assert get_message.await_count == download.await_count == 1
        assert resolve.await_count == 2

        # A warm entry is not usable after the caller loses access.
        resolve.return_value = None
        with pytest.raises(HTTPException) as error:
            await streaming.get_thumbnail(file.id, request(etag), None, None)
        assert error.value.status_code == 404

        resolve.return_value = file
        file.file_unique_id = "cover-v2"
        download.return_value = BytesIO(b"replacement cover image")
        changed = await streaming.get_thumbnail(file.id, request(etag), None, None)
        assert changed.status_code == 200
        assert changed.headers["etag"] != etag
        assert download.await_count == 2

    asyncio.run(scenario())


def test_only_explicit_completed_downloads_are_recorded(monkeypatch):
    file = SimpleNamespace(id=8, user_id=1, file_type="video", is_hidden=False, file_size=8,
                           storage_channel_id=None, file_name="sample.mp4", mime_type="video/mp4")
    message = SimpleNamespace(video=SimpleNamespace(file_size=8), photo=None)
    logged = AsyncMock()

    async def stream(_client, _message, start, end):
        yield b"x" * (end - start + 1)

    monkeypatch.setattr(streaming, "accessible_media_file", AsyncMock(return_value=file))
    monkeypatch.setattr(streaming, "release_read", AsyncMock())
    monkeypatch.setattr(streaming, "storage_message", AsyncMock(return_value=message))
    monkeypatch.setattr(streaming, "stream_file_generator", stream)
    monkeypatch.setattr(streaming.telegram, "clients", [SimpleNamespace(is_connected=True)])
    monkeypatch.setattr(streaming, "record_download", logged)

    async def scenario():
        for query, byte_range, expected in [
            (b"", b"bytes=0-7", 0), (b"offline=1", b"bytes=0-3", 0),
            (b"offline=1", b"bytes=4-7", 1), (b"download=1", b"bytes=0-7", 2),
        ]:
            request = Request({"type": "http", "headers": [(b"range", byte_range)], "query_string": query})
            request.state.signed_in_user = SimpleNamespace(id=2)
            response = await streaming.stream_file(8, request, None, SimpleNamespace(id=1), int(query==b"download=1"), 0)
            assert [chunk async for chunk in response.body_iterator]
            assert logged.await_count == expected
        assert [(c.args[0].user_id, c.args[0].source) for c in logged.await_args_list] == [(2, "offline"), (2, "device")]

    asyncio.run(scenario())


def test_inbox_thumbnail_requires_pending_owner_and_avoids_shared_cache(monkeypatch):
    owner = SimpleNamespace(id=7)
    file = SimpleNamespace(id=19, user_id=7, file_type="image", mime_type="image/jpeg",
                           is_hidden=True, pending_review=True, thumbnail_file_id=None,
                           storage_channel_id=-1, channel_message_id=20, file_unique_id="photo")
    message = SimpleNamespace(audio=None, video=None, document=None, photo=SimpleNamespace(sizes=[
        SimpleNamespace(width=1024, file_id="full"), SimpleNamespace(width=160, file_id="small"),
    ]))
    download = AsyncMock(return_value=BytesIO(b"thumbnail"))
    monkeypatch.setattr(streaming, "accessible_media_file", AsyncMock(return_value=file))
    monkeypatch.setattr(streaming, "storage_message", AsyncMock(return_value=message))
    monkeypatch.setattr(streaming.telegram, "tg_client", SimpleNamespace(download_media=download))
    request = Request({"type": "http", "headers": [], "query_string": b"inbox=1"})

    async def scenario():
        response = await streaming.get_thumbnail(file.id, request, None, owner)
        assert response.body == b"thumbnail"
        assert "no-store" in response.headers["cache-control"]
        download.assert_awaited_once_with("small", in_memory=True)
        for actor, pending, hidden in [(8, True, True), (7, False, True), (7, True, False)]:
            request.state.signed_in_user = SimpleNamespace(id=actor)
            file.pending_review, file.is_hidden = pending, hidden
            with pytest.raises(HTTPException) as error:
                await streaming.get_thumbnail(file.id, request, None, owner)
            assert error.value.status_code == 404
        assert download.await_count == 1

    asyncio.run(scenario())
