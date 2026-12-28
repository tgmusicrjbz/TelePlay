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


def test_kashoob_search_requires_one_matching_performer_and_title(monkeypatch):
    from app import lyrics_sources

    def card(track_id, artist):
        return (
            f'<div class="content-item"><a href="/audio/{track_id}/sample" title="نمونه"></a>'
            f'<div class="content-item-body"><div class="meta"><span>{artist} . مناسبت</span>'
            '</div></div></div>'
        )

    html = card("other", "مداح دیگر") + card("correct", "مداح")
    monkeypatch.setattr(lyrics_sources, "read_source", lambda url, *_: (html.encode(), url))
    fetch = Mock(return_value=lyrics_sources.SourceLyrics("متن نمونه", "https://kashoob.com/audio/correct/sample"))
    monkeypatch.setattr(lyrics_sources, "fetch_kashoob_lyrics", fetch)
    assert lyrics_sources.find_kashoob_lyrics([], "نمونه", "مداح") == fetch.return_value
    fetch.assert_called_once_with(fetch.return_value.url)
    fetch.reset_mock()
    html += card("ambiguous", "مداح")
    assert lyrics_sources.find_kashoob_lyrics([], "نمونه", "مداح") is None
    fetch.assert_not_called()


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


def test_foreground_lookup_prefers_saved_or_embedded_lyrics_and_skips_hidden(monkeypatch):
    from app import lyrics_worker
    from app.routers import streaming

    request = Request({"type": "http", "headers": []})
    user = SimpleNamespace(id=7, telegram_id=100)
    file = SimpleNamespace(id=1, user_id=7, file_unique_id="test", file_type="audio", duration=120,
                           artist="نمونه", custom_lyrics="دستی", is_hidden=False)
    monkeypatch.setattr(streaming, "accessible_media_file", AsyncMock(return_value=file))
    monkeypatch.setattr(streaming, "storage_message", AsyncMock(return_value=SimpleNamespace(audio=None)))
    monkeypatch.setattr(streaming, "require_vault_access", Mock())
    metadata = SimpleNamespace(artist=None, lyrics="داخلی")
    monkeypatch.setattr(streaming, "_audio_metadata", AsyncMock(return_value=metadata))
    match = AsyncMock()
    monkeypatch.setattr(lyrics_worker, "backfill_one", match)
    db = AsyncMock()
    db.in_transaction = Mock(return_value=False)
    db.execute.return_value = SimpleNamespace(first=lambda:SimpleNamespace(custom_lyrics="یافت شد", lyrics_source_url=None))

    async def read(lookup=True):
        return (await streaming.get_audio_info(file.id, request, Response(), db, user, lookup))["lyrics"]

    assert asyncio.run(read()) == "دستی"
    file.custom_lyrics = None
    assert asyncio.run(read()) == "داخلی"
    metadata.lyrics = None
    file.is_hidden = True
    assert asyncio.run(read()) is None
    file.is_hidden = False
    assert asyncio.run(read(False)) is None
    match.assert_not_called()
    assert asyncio.run(read()) == "یافت شد"
    match.assert_awaited_once_with(file, performer="نمونه", title=None)

def test_filename_and_free_text_fallback(monkeypatch):
    from app import lyrics_sources as sources
    import json
    name = "01 - خواننده_-_اثر نمونه (320 kbps).mp3"
    artist = sources.filename_artist(name)
    assert artist == "خواننده"
    assert sources.track_title(name, artist) == "اثر نمونه"
    assert sources.filename_artist("recording.mp3") is None
    candidate = dict(id=1, trackName="اثر نمونه", artistName=artist, duration=120,
                     instrumental=False, plainLyrics="متن آزمایشی")
    read = Mock(side_effect=[(b"[]", ""), (json.dumps([candidate]).encode(), "")])
    monkeypatch.setattr(sources, "read_source", read)
    assert sources.lookup_lyrics(name, artist, 120).text == "متن آزمایشی"
    assert read.call_count == 2

@pytest.mark.parametrize("suffix", ["", ".mp3"])
def test_bitrate_slug_lookup(monkeypatch, suffix):
    from app import lyrics_sources as sources
    import json
    name = "Ali-Montazeri-Havaye-Eshgh-128" + suffix
    artist = sources.filename_artist(name)
    assert artist == "Ali Montazeri"
    assert sources.track_title(name, artist) == "havaye eshgh"
    row = dict(id=1, artistName=artist, trackName="Havaye Eshgh", duration=150,
               instrumental=False, plainLyrics="sample")
    monkeypatch.setattr(sources, "read_source", lambda *_: (json.dumps([row]).encode(), ""))
    assert sources.lookup_lyrics(name, artist, 150).text == "sample"
    assert sources.lookup_lyrics(name, artist, 160) is None
