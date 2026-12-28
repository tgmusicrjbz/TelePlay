import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException, Request, Response

from app.lyrics_sources import KashoobText, kashoob_url, match_lrclib, track_title


def test_kashoob_preserves_stanzas_and_skips_page_copy():
    parser = KashoobText()
    parser.feed(
        '<div class="body-content"><p>دانلود اثر نمونه</p>'
        '<p>سطر اول<br>سطر دوم</p><p>بند بعدی</p></div>'
        '<div class="warning-text">راهنمای صفحه</div>'
    )
    assert parser.lyrics() == "سطر اول\nسطر دوم\n\nبند بعدی"


@pytest.mark.parametrize("url", [
    "https://kashoob.com.example.org/audio/Ab12",
    "https://kashoob.com@other.example/audio/Ab12",
    "https://kashoob.com/audios/type/madahi",
    "https://kashoob.com/audio/Ab12/../other",
])
def test_kashoob_only_accepts_track_pages(url):
    with pytest.raises(ValueError):
        kashoob_url(url)


def test_lookup_rejects_ambiguous_versions_and_close_titles():
    track = {
        "id": 42, "trackName": "قطعه آزمایشی", "artistName": "خواننده",
        "instrumental": False, "duration": 182.0, "plainLyrics": "بند نمونه",
    }
    name = track_title("خواننده - قطعه آزمایشی.mp3", "خواننده")
    assert match_lrclib([track], name, "خواننده", 181).text == "بند نمونه"
    assert match_lrclib([track], name, "خواننده", 179) is None
    assert match_lrclib([track], name + " زنده", "خواننده", 181) is None
    assert match_lrclib([track], name, "خواننده دیگر", 181) is None
    assert match_lrclib([track, {**track, "id": 43, "plainLyrics": "متن دیگر"}], name, "خواننده", 181) is None


def test_kashoob_mutation_checks_signed_in_user_before_fetch(monkeypatch):
    from app.routers import files

    request = Request({"type": "http", "headers": []})
    owner = SimpleNamespace(id=7, telegram_id=100)
    request.state.signed_in_user = SimpleNamespace(id=8, telegram_id=200)
    db = AsyncMock()
    fetch = Mock()
    monkeypatch.setattr(files, "fetch_kashoob_lyrics", fetch)
    monkeypatch.setattr(files, "settings", SimpleNamespace(can_attach_kashoob_lyrics=lambda actor: actor == 100))
    with pytest.raises(HTTPException) as error:
        asyncio.run(files.attach_kashoob_lyrics.__wrapped__(
            1, files.KashoobLyricsRequest(url="https://kashoob.com/audio/Ab12"), request, db, owner,
        ))
    assert error.value.status_code == 403
    db.scalar.assert_not_awaited()
    fetch.assert_not_called()


def test_existing_audio_access_controls_apply_to_lyrics_source(monkeypatch):
    from app.routers import streaming

    request = Request({"type": "http", "headers": []})
    source = "https://kashoob.com/audio/Ab12"
    file = SimpleNamespace(
        id=1, file_type="audio", is_hidden=False, artist="مداح",
        custom_lyrics="متن آزمایشی", lyrics_source_url=source,
    )
    access = AsyncMock(side_effect=[None, file])
    monkeypatch.setattr(streaming, "accessible_media_file", access)
    monkeypatch.setattr(streaming, "storage_message", AsyncMock())
    viewer = SimpleNamespace(id=8, telegram_id=200)

    async def check():
        with pytest.raises(HTTPException) as denied:
            await streaming.get_audio_info(file.id, request, Response(), None, viewer)
        assert denied.value.status_code == 404
        assert (await streaming.get_audio_info(file.id, request, Response(), None, viewer))["source_url"] == source

    asyncio.run(check())
    streaming.storage_message.assert_not_awaited()


def test_kashoob_upload_checks_the_actor_in_shared_workspace(monkeypatch):
    from app.routers import files

    request = Request({"type": "http", "headers": []})
    owner = SimpleNamespace(id=7, telegram_id=100)
    request.state.signed_in_user = SimpleNamespace(id=8, telegram_id=200)
    db = AsyncMock()
    upload = SimpleNamespace(filename="example.mp3", content_type="audio/mpeg", read=AsyncMock())
    load = AsyncMock()
    monkeypatch.setattr(files, "load_kashoob_lyrics", load)
    monkeypatch.setattr(files, "settings", SimpleNamespace(can_attach_kashoob_lyrics=lambda actor: actor == 100))
    with pytest.raises(HTTPException) as error:
        asyncio.run(files.upload_file(
            upload, None, None, db, owner, request, False, "https://kashoob.com/audio/Ab12",
        ))
    assert error.value.status_code == 403
    upload.read.assert_not_awaited()
    load.assert_not_awaited()
