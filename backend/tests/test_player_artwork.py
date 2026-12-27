import asyncio
import shutil
import subprocess
from base64 import b64encode
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException, Request, Response
from mutagen import File
from mutagen.flac import Picture
from mutagen.id3 import ID3, APIC, TPE1, USLT
from PIL import Image

from app import media_metadata
from app.media_metadata import AudioMetadata, read_stream_metadata
from app.routers import streaming


def picture(size, **options):
    data = BytesIO()
    Image.new("RGB", (size, size), "blue").save(data, format="PNG", **options)
    return data.getvalue()


def test_player_prefers_embedded_front_cover_to_cached_thumbnail(monkeypatch):
    tags = ID3()
    front = picture(1200)
    tags.add(TPE1(encoding=3, text=["هنرمند اول", "هنرمند دوم"]))
    tags.add(USLT(encoding=3, lang="fas", text="خط اول\r\nخط دوم"))
    tags.add(APIC(mime="image/png", type=4, desc="back", data=picture(1400)))
    tags.add(APIC(mime="image/png", type=3, desc="preview", data=picture(160, compress_level=0)))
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
        request = Request({"type":"http", "headers":[]})
        response, info = await asyncio.gather(get(b"artwork=1"),
            streaming.get_audio_info(file.id, request, Response(), None, None))
        assert info == {"artist": "هنرمند اول، هنرمند دوم", "lyrics": "خط اول\nخط دوم"}
        assert response.body == front
        assert response.media_type == "image/png"
        assert (await get(b"artwork=1")).body == front
        assert ranges == [(0, 1024 * 1024 - 1)]
        file.thumbnail_file_id = None
        assert (await get(b"artwork=1")).body == front
        streaming.accessible_media_file.return_value = None
        with pytest.raises(HTTPException) as denied:
            await streaming.get_audio_info(file.id, request, Response(), None, None)
        assert denied.value.status_code == 404

    asyncio.run(scenario())


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg is needed to generate silent audio")
@pytest.mark.parametrize("extension", ["flac", "opus", "ogg"])
def test_vorbis_comments_preserve_cover_artist_and_lyrics(tmp_path, extension):
    path = tmp_path / f"silent.{extension}"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                    "anullsrc=r=44100:cl=mono", "-t", "0.3", str(path)], check=True, timeout=15)
    audio = File(path)
    front = Picture()
    front.type, front.mime, front.data = 3, "image/png", picture(1200)
    if extension == "flac":
        audio.add_picture(front)
    else:
        audio["metadata_block_picture"] = [b64encode(front.write()).decode("ascii")]
    audio["artist"] = ["خواننده"]
    audio["lyrics"] = ["خط اول\r\nخط دوم"]
    audio.save()
    source = path.read_bytes()
    read = AsyncMock(side_effect=lambda start, end: source[start:end + 1])
    assert asyncio.run(read_stream_metadata(len(source), read)) == AudioMetadata(
        front.data, "خواننده", "خط اول\nخط دوم")


def test_bad_text_tags_do_not_hide_a_valid_cover(monkeypatch):
    tags = ID3()
    front = picture(800)
    tags.add(APIC(mime="image/png", type=3, data=front))
    source = BytesIO()
    tags.save(source)
    monkeypatch.setattr(media_metadata, "_text_tags", Mock(side_effect=ValueError))
    source.seek(0)
    assert media_metadata.extract_audio_metadata(source) == AudioMetadata(cover=front)


def test_large_id3_cover_reads_only_tag_chunks():
    front = picture(1100, compress_level=0)
    tags = ID3()
    tags.add(APIC(mime="image/png", type=3, data=front))
    data = BytesIO()
    tags.save(data)
    source = data.getvalue()
    assert len(source) > 3 * 1024 * 1024
    read = AsyncMock(side_effect=lambda start, end: source[start:end + 1])
    assert asyncio.run(read_stream_metadata(10**9, read)).cover == front
    assert read.await_count == 4


def test_m4a_can_seek_to_cover_after_audio_without_downloading_middle():
    def atom(name, content):
        return (len(content) + 8).to_bytes(4, "big") + name + content

    front = picture(1024)
    cover = atom(b"covr", atom(b"data", b"\0\0\0\x0e" + bytes(4) + front))
    artist = atom(b"\xa9ART", atom(b"data", b"\0\0\0\1" + bytes(4) + b"Test artist"))
    lyrics = atom(b"\xa9lyr", atom(b"data", b"\0\0\0\1" + bytes(4) + b"Line 1\nLine 2"))
    meta = atom(b"meta", bytes(4) + atom(b"ilst", cover + artist + lyrics))
    tail = atom(b"moov", atom(b"udta", meta))
    offset = 64 * 1024 * 1024
    ftyp = atom(b"ftyp", b"M4A " + bytes(4))
    head = ftyp + (offset - len(ftyp)).to_bytes(4, "big") + b"mdat"
    ranges = []

    async def read(start, end):
        ranges.append((start, end))
        return tail if start == offset else head.ljust(end + 1 - start, b"\0")

    assert asyncio.run(read_stream_metadata(offset + len(tail), read)) == AudioMetadata(front, "Test artist", "Line 1\nLine 2")
    assert ranges == [(0, 1024 * 1024 - 1), (offset, offset + len(tail) - 1)]


def test_oversized_tag_does_not_download_recording():
    read = AsyncMock(return_value=b"ID3\x04\x00\x00\x7f\x7f\x7f\x7f")
    assert asyncio.run(read_stream_metadata(10**9, read)) == AudioMetadata()
    assert read.await_count == 1


def test_failed_artwork_read_does_not_cache_telegram_preview(monkeypatch):
    file = SimpleNamespace(id=11, file_type="audio", file_size=100000, is_hidden=False,
                           storage_channel_id=1, channel_message_id=2, file_unique_id="retry", thumbnail_file_id="thumb")
    message = SimpleNamespace(video=None, document=None, audio=SimpleNamespace(thumbs=[SimpleNamespace(file_id="thumb")]))
    download = AsyncMock(return_value=BytesIO(b"preview"))
    front = picture(1024)
    read = AsyncMock(side_effect=[AudioMetadata(), AudioMetadata(cover=front)])
    monkeypatch.setattr(streaming, "_playlist_cover_cache", streaming.OrderedDict())
    monkeypatch.setattr(streaming, "accessible_media_file", AsyncMock(return_value=file))
    monkeypatch.setattr(streaming, "storage_message", AsyncMock(return_value=message))
    monkeypatch.setattr(streaming.telegram, "tg_client", SimpleNamespace(download_media=download))
    monkeypatch.setattr(streaming, "read_stream_metadata", read)
    request = Request({"type": "http", "headers": [], "query_string": b"artwork=1"})

    async def scenario():
        fallback = await streaming.get_thumbnail(file.id, request, None, None)
        assert fallback.body == b"preview"
        assert "no-store" in fallback.headers["cache-control"]
        assert (await streaming.get_thumbnail(file.id, request, None, None)).body == front
        assert download.await_count == 1

    asyncio.run(scenario())


def test_audio_info_retries_failed_telegram_reads_instead_of_caching_missing_tags(monkeypatch):
    file = SimpleNamespace(id=34, file_type="audio", is_hidden=False, file_size=10000,
                           storage_channel_id=1, channel_message_id=3, file_unique_id="retry-tags")
    tags = ID3()
    tags.add(TPE1(encoding=3, text=["خواننده"]))
    source = BytesIO()
    tags.save(source)
    reads = AsyncMock(side_effect=[TimeoutError(), b"", source.getvalue()])

    async def stream(*args):
        yield await reads()

    monkeypatch.setattr(streaming, "_audio_metadata_cache", streaming.OrderedDict())
    monkeypatch.setattr(streaming, "accessible_media_file", AsyncMock(return_value=file))
    monkeypatch.setattr(streaming, "storage_message", AsyncMock(return_value=SimpleNamespace(audio=None)))
    monkeypatch.setattr(streaming, "stream_file_generator", stream)
    request = Request({"type": "http", "headers": []})

    async def scenario():
        for _ in range(2):
            with pytest.raises(HTTPException) as error:
                await streaming.get_audio_info(file.id, request, Response(), None, None)
            assert error.value.status_code == 503
        info = await streaming.get_audio_info(file.id, request, Response(), None, None)
        assert info == {"artist": "خواننده", "lyrics": None}

    asyncio.run(scenario())


def test_audio_info_without_tags_uses_telegram_performer_and_checks_vault(monkeypatch):
    file = SimpleNamespace(id=33, file_type="audio", is_hidden=True, file_size=0,
                           storage_channel_id=1, channel_message_id=3, file_unique_id="audio")
    message = SimpleNamespace(audio=SimpleNamespace(performer="  هنرمند  "))
    monkeypatch.setattr(streaming, "accessible_media_file", AsyncMock(return_value=file))
    monkeypatch.setattr(streaming, "storage_message", AsyncMock(return_value=message))
    request = Request({"type":"http", "headers":[]})
    def reject(*args):
        raise HTTPException(status_code=403)
    monkeypatch.setattr(streaming, "require_vault_access", reject)
    with pytest.raises(HTTPException):
        asyncio.run(streaming.get_audio_info(file.id, request, Response(), None, None))
    streaming.storage_message.assert_not_awaited()
    file.is_hidden = False
    info = asyncio.run(streaming.get_audio_info(file.id, request, Response(), None, None))
    assert info == {"artist":"هنرمند", "lyrics":None}
