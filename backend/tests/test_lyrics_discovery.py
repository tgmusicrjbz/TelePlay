import asyncio
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock, Mock

from fastapi import HTTPException, Request, Response
import pytest

from app import audio_identity, lyrics_discovery as discovery, lyrics_sources as sources
from app.track_identity import Track, identify, usable_lyrics, normalized


def file(name, **kwargs):
    return Obj(file_name=name, artist=None, description=kwargs.get("caption"), duration=150,
               user_id=7, id=1, file_unique_id="track", file_size=8_000_000)


def result(**fields):
    return dict(dict(id=123, artistName="Ali Montazeri", trackName="Havaye Eshgh", duration=150,
                     instrumental=False, plainLyrics="sample"), **fields)


@pytest.mark.parametrize("name", [
    "01. Ali_Montazeri_Havaye_Eshgh_320.mp3",
    "Ali Montazeri - Havaye Eshgh [MusicDel.ir] (320).mp3",
    "Ali-Montazeri-Havaye-Eshgh-128.mp3",
    "Ali Montazeri Havaye Eshgh.mp3",
])
def test_filename_cleanup(name):
    track = identify(file(name))
    assert normalized(track.artist) == "ali montazeri"
    assert normalized(track.title) == "havaye eshgh"


def test_unknown_name_prefers_tags_telegram_and_only_explicit_caption_fields():
    song = file("123456.mp3", caption="private text")
    assert identify(song) == Track("", "")
    assert identify(song, Obj(file_name="Ali-Montazeri-Havaye-Eshgh-128.mp3")) == Track("Ali Montazeri", "havaye eshgh")
    song.description = "🎤 خواننده: خواننده\nآهنگ: نمونه\nprivate text"
    assert identify(song) == Track("خواننده", "نمونه")
    artist = "Ali Montazeri @RozMusic.com"
    assert identify(song, Obj(title="Track 01"), Obj(title="Example", artist=artist, album="Album")) == Track("Ali Montazeri", "Example", "Album")
    assert not usable_lyrics("www.example.ir\n@MusicSite")
    assert usable_lyrics("کوتاه") == "کوتاه"


def test_reverse_slug_only_repaired_for_inferred_artists(monkeypatch):
    query = Mock(side_effect=[[], [result()]])
    monkeypatch.setattr(sources, "search_rows", query)
    found = sources.lookup_lyrics("Ali Montazeri", "Havaye Eshgh", 150, inferred=True)
    assert found.artist == "Ali Montazeri" and query.call_count == 2
    query.side_effect = [[], [result()]]
    assert sources.lookup_lyrics("Ali Montazeri", "Havaye Eshgh", 150) is None
    assert sources.match_full_name([result(), result(id=567, plainLyrics="different")],
                                   "Ali Montazeri", "Havaye Eshgh", 150) is None


def test_synced_preferred_without_losing_ambiguous_version_guard():
    timed = "[00:00.50]sample"
    assert sources.match_lrclib([result(), result(id=2, syncedLyrics=timed)],
                                "Havaye Eshgh", "Ali Montazeri", 150).text == timed
    assert sources.match_lrclib([result(plainLyrics="@MusicSite")], "Havaye Eshgh", "Ali Montazeri", 150) is None


def test_persian_aliases_duration_and_versions_are_only_suggestions(monkeypatch):
    candidate = Track("علی منتظری", "هوای عشق")
    assert discovery.alternate_script("ali montazeri havaye eshgh") == "علی منتظری هوای عشق"
    assert discovery.alternate_script("علی منتظری هوای عشق") == "ali montazeri havaye eshgh"
    query = Mock(side_effect=[[], [result(duration=156), result(trackName="Havaye Eshgh Remix")]])
    monkeypatch.setattr(discovery, "search_rows", query)
    found, partial = discovery.discover([candidate], 150)
    assert not partial and len(found) == 1
    assert found[0]["lyrics"] == "sample" and query.call_count == 2
    assert query.call_args.kwargs == {"q": "ali montazeri havaye eshgh"}
    assert not sources.match_lrclib([result(duration=156)], "Havaye Eshgh", "Ali Montazeri", 150)


def test_advertised_album_and_failed_sources(monkeypatch):
    track = Track("A", "B", "album")
    assert discovery.confidence(track, track, 150, 150) == 100
    assert discovery.confidence(track, Track("A", "B Remix"), 150, 150) == 0
    query = Mock(side_effect=TimeoutError)
    monkeypatch.setattr(discovery, "search_rows", query)
    assert discovery.discover([track], 150) == ([], True)
    assert query.call_count == 2


def test_cache_stores_only_bounded_valid_provider_responses(monkeypatch):
    response = Mock(url="https://lrclib.net/api/search?q=unit")
    response.headers.get_content_type.return_value = "application/json"
    response.read.return_value = b"[]"
    from contextlib import nullcontext
    opener = Mock()
    opener.open.return_value = nullcontext(response)
    monkeypatch.setattr(sources, "build_opener", lambda *args: opener)
    monkeypatch.setattr(sources, "_search_cache", sources.OrderedDict())
    for _ in range(2):
        assert sources.search_rows(q="unit") == []
    assert opener.open.call_count == 1


def test_readonly_and_unavailable_files_never_start_external_search(monkeypatch):
    from app.routers import lyrics
    req = Request({"type": "http", "headers": []})
    user = Obj(id=1, telegram_id=12)
    req.state.signed_in_user = Obj(id=2)
    db = AsyncMock()
    lookup = AsyncMock()
    monkeypatch.setattr(lyrics, "_search", lookup)
    async def check():
        with pytest.raises(HTTPException) as exc:
            await lyrics.search.__wrapped__(1, lyrics.LyricsQuery(), req, Response(), db, user)
        assert exc.value.status_code == 403
        db.execute.assert_not_called()
        req.state.signed_in_user = user
        db.execute.return_value = Obj(first=lambda: None)
        with pytest.raises(HTTPException) as exc:
            await lyrics.search.__wrapped__(1, lyrics.LyricsQuery(), req, Response(), db, user)
        assert exc.value.status_code == 404
        lookup.assert_not_called()
    asyncio.run(check())


def test_manual_search_does_not_read_audio_or_use_recognition(monkeypatch):
    from app.routers import lyrics
    storage, recognize = AsyncMock(), AsyncMock()
    monkeypatch.setattr(lyrics, "storage_message", storage)
    monkeypatch.setattr(audio_identity, "recognize", recognize)
    monkeypatch.setattr(lyrics, "library_matches", AsyncMock(return_value=[{"score":95,"lyrics":"local"}]))
    external = Mock()
    monkeypatch.setattr(lyrics, "discover", external)
    data = asyncio.run(lyrics._search(file("unknown.mp3"), lyrics.LyricsQuery(artist="a", title="b"), False))
    assert data["matches"][0]["lyrics"] == "local"
    storage.assert_not_called()
    recognize.assert_not_called()
    external.assert_not_called()


def test_corrected_artist_can_be_used_without_retyping_the_title(monkeypatch):
    from app.routers import lyrics
    monkeypatch.setattr(lyrics, "storage_message", AsyncMock(return_value=None))
    monkeypatch.setattr(lyrics, "library_matches", AsyncMock(return_value=[]))
    find = Mock(return_value=([], False))
    monkeypatch.setattr(lyrics, "discover", find)
    query = lyrics.LyricsQuery(artist="Arshin")
    asyncio.run(lyrics._search(file("arshin-az-saram-nemiri-musicdel.ir-128.mp3"), query, False))
    find.assert_called_once_with([Track("Arshin", "az saram nemiri")], 150, False, allow_kashoob=False)


def test_recognition_uses_bounded_sample_and_same_account_cache(monkeypatch):
    from app.routers import streaming
    called = []
    async def stream(client, message, start, end):
        called.append((start, end))
        yield b"sample"
    monkeypatch.setattr(streaming, "stream_file_generator", stream)
    monkeypatch.setattr(audio_identity.shutil, "which", lambda _: True)
    monkeypatch.setattr(audio_identity, "fingerprint", lambda _: "signature")
    monkeypatch.setattr(audio_identity, "_recent", audio_identity.OrderedDict())
    lookup = Mock(return_value=[Track("a","b")])
    monkeypatch.setattr(audio_identity, "lookup_recording", lookup)
    async def check():
        song = file("unknown.mp3")
        for _ in range(2):
            assert await audio_identity.recognize(song, Obj(), 150, "client", "key") == [Track("a","b")]
        lookup.assert_called_once_with("signature", 150, "client", "key")
        assert called == [(0, 4*1024*1024-1)]
        song.user_id = 2
        await audio_identity.recognize(song, Obj(), 150, "client", "key")
        assert len(called) == 2
    asyncio.run(check())


def test_stt_keeps_timed_lines_separate():
    from app.stt import normalize_transcript
    text = "[00:01.00]line one\n[00:03.40]line two"
    assert normalize_transcript(text, keep_timestamps=True).splitlines()[-1] == "[00:03.40]line two"


def test_id3_timing_groups_words_and_keeps_mpeg_times_untimed():
    from app.media_metadata import _synced_text
    frame = Obj(format=2, text=[("line ", 1234), ("one", 1920), ("\nline two", 61020)])
    assert _synced_text(frame) == "[00:01.234]line one\n[01:01.020]line two"
    frame.format = 1
    assert _synced_text(frame) == "line one\nline two"
