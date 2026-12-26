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
