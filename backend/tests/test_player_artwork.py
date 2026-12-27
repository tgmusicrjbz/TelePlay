import asyncio
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import Request
from mutagen.id3 import ID3, APIC

from app.routers import streaming


def test_player_prefers_embedded_front_cover_to_cached_thumbnail(monkeypatch):
    tags = ID3()
    front = b"\x89PNG\r\n\x1a\nfront"
    tags.add(APIC(mime="image/png", type=4, desc="back", data=front + b" cover"))
    tags.add(APIC(mime="image/png", type=3, desc="front", data=front))
    head = BytesIO()
    tags.save(head)
    file = SimpleNamespace(id=10, file_type="audio", file_size=10**9, is_hidden=False,
                           storage_channel_id=1, channel_message_id=2, file_unique_id="song", thumbnail_file_id="thumb")
    message = SimpleNamespace(video=None, document=None, audio=SimpleNamespace(thumbs=[SimpleNamespace(file_id="thumb")]))
    download = AsyncMock(return_value=BytesIO(b"small"))
    ranges = []

    async def stream(client, source, start, end):
        ranges.append((start, end))
        yield head.getvalue()

    monkeypatch.setattr(streaming, "_playlist_cover_cache", streaming.OrderedDict())
    monkeypatch.setattr(streaming, "accessible_media_file", AsyncMock(return_value=file))
    monkeypatch.setattr(streaming, "get_message_from_channel", AsyncMock(return_value=message))
    monkeypatch.setattr(streaming.telegram, "tg_client", SimpleNamespace(download_media=download))
    monkeypatch.setattr(streaming, "stream_file_generator", stream)

    async def get(query):
        request = Request({"type": "http", "headers": [], "query_string": query})
        return await streaming.get_thumbnail(file.id, request, None, None)

    async def scenario():
        assert (await get(b"")).body == b"small"
        assert ranges == []
        response = await get(b"artwork=1")
        assert response.body == front
        assert response.media_type == "image/png"
        assert (await get(b"artwork=1")).body == front
        assert ranges == [(0, 3 * 1024 * 1024 - 1)]
        file.thumbnail_file_id = None
        assert (await get(b"artwork=1")).body == front

    asyncio.run(scenario())
