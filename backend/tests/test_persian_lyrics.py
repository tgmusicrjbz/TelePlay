from contextlib import nullcontext
from unittest.mock import Mock
from urllib.error import HTTPError

import pytest

from app import lyrics_discovery as discovery, lyrics_sources as sources, persian_lyrics as providers
from app.finglish import alternate_script, persian_names, roman_key
from app.track_identity import Track


@pytest.mark.parametrize("persian,latin", [
    ("محسن یگانه ندارمت", "mohsen yeganeh nadaramet"),
    ("آرشين از سرم نمی‌ری", "arshin az saram nemiri"),
    ("بابک جهان‌بخش دنیای دیگه", "babak jahanbakhsh donyaye dige"),
    ("ناجی اگه رفتم", "naaji age raftam"),
    ("مسعود صادقلو بغل كردم", "masoud sadeghloo baghal kardam"),
    ("علیرضا قربانی گل‌های باران‌خورده", "alireza ghorbani golhaye barankhordeh"),
])
def test_bidirectional_spelling(persian, latin):
    assert alternate_script(persian) == latin
    assert roman_key(alternate_script(latin)) == roman_key(persian)


def test_mixed_and_collaborative_spellings():
    assert alternate_script("Mohsen یگانه ندارمت") == "mohsen yeganeh nadaramet"
    assert persian_names(Track("Babak Jahanbakhsh feat. Arshias", "Donyaye Digeh")) == (
        ["بابک جهانبخش", "عرشیاس"], "دنیای دیگه")
    assert roman_key("Masood Sadeghlou") == roman_key("مسعود صادقلو")
    assert alternate_script("naJi ageh raftam") == "ناجی اگه رفتم"


SAMPLE = [f"سطر آزمایشی شماره {i}" for i in range(6)]
TRACK = Track("Babak Jahanbakhsh & Arshiyas", "Donyaye Dige")
LABEL = "دانلود آهنگ عرشیاس و بابک جهانبخش دنیای دیگه"
LINK = "https://musictag.ir/details/123/"
INDEX = f'<a href="{LINK}"><strong>{LABEL}</strong></a>'
PAGE = (f"<article><h1>{LABEL}</h1><p>مقدمه</p><img><script>کد اضافی</script>"
        + "".join(f"<p>{line}</p>" for line in SAMPLE)
        + "<h2>پانوشت</h2></article><p>نظر کاربر</p></html>")


def test_one_exact_result_rechecked_against_destination(monkeypatch):
    read = Mock(side_effect=[((INDEX * 2).encode(), "https://musictag.ir/search/" +
                             providers.quote_plus("بابک جهانبخش دنیای دیگه")), (PAGE.encode(), LINK)])
    monkeypatch.setattr(providers, "read_source", read)
    result = providers.music_tag(TRACK)
    assert result.url == LINK and result.text.splitlines() == SAMPLE
    read.side_effect = [(INDEX.encode(), read.call_args_list[0].args[0]),
                        (PAGE.replace(LABEL, LABEL + " ریمیکس").encode(), LINK)]
    assert providers.music_tag(TRACK) is None


@pytest.mark.parametrize("html", [
    INDEX + INDEX.replace("123", "124"),
    INDEX.replace("musictag.ir", "musictag.ir.fake.example"),
    INDEX.replace("123", "../audio"),
    INDEX.replace("عرشیاس", "خواننده دیگر"),
    INDEX.replace("دیگه", "دیگه کاور"),
])
def test_no_detail_request_for_ambiguous_mismatched_or_foreign_links(monkeypatch, html):
    read = Mock(side_effect=lambda url, *_: (html.encode(), url))
    monkeypatch.setattr(providers, "read_source", read)
    assert providers.music_tag(TRACK) is None
    assert read.call_count == 1


def test_songday_only_uses_lyrics_box_and_checks_title(monkeypatch):
    html = ('<title>دانلود آهنگ مسعود صادقلو – بغل کردم | ترانه روز</title>'
            '<div class="lyrics-box">متن آهنگ نمونه<br>' + "<br>".join(SAMPLE) + "</div>تبلیغ")
    read = Mock(side_effect=lambda url, *_: (html.encode(), url))
    monkeypatch.setattr(providers, "read_source", read)
    track = Track("مسعود صادقلو", "بغل کردم")
    assert providers.songday(track).text.splitlines() == SAMPLE
    assert read.call_args.args[0] == "https://songday.ir/fa/song/masoud-sadeghloo-baghal-kardam/"
    assert providers.songday(Track("ناجی", "بغل کردم")) is None


def test_search_budget_shared_and_cached(monkeypatch):
    calls = []

    def request(req, timeout):
        calls.append(req.full_url)
        assert 0 < timeout <= 5
        raw = b"[]" if "lrclib.net" in req.full_url else (
            PAGE if "/details/" in req.full_url else INDEX + "</html>").encode()
        response = Mock(url=req.full_url)
        response.read.return_value = raw
        response.headers.get_content_type.return_value = req.get_header("Accept")
        return nullcontext(response)

    monkeypatch.setattr(sources, "_search_cache", sources.OrderedDict())
    monkeypatch.setattr(sources, "build_opener", lambda *_: Mock(open=request))
    for _ in range(2):
        matches, partial = discovery.discover([TRACK], 223)
        assert not partial and matches[0]["source"] == "musictag"
    assert len(calls) == 4
    with sources.search_budget() as budget:
        budget.remaining = 0
        with pytest.raises(TimeoutError):
            sources.search_rows(q="uncached")
        assert sources.search_rows(track_name=TRACK.title, artist_name=TRACK.artist) == []
    assert len(calls) == 4


def test_provider_404_is_cached_but_transient_failures_are_not(monkeypatch):
    url = "https://songday.ir/fa/song/test/"
    opener = Mock()
    opener.open.side_effect = [TimeoutError(), HTTPError(url, 404, "Not Found", {}, None)]
    monkeypatch.setattr(sources, "_search_cache", sources.OrderedDict())
    monkeypatch.setattr(sources, "build_opener", lambda *_: opener)
    with sources.search_budget():
        with pytest.raises(TimeoutError):
            sources.read_source(url, "text/html", 256_000)
        for _ in range(2):
            assert sources.read_source(url, "text/html", 256_000) == (b"", url)
    assert opener.open.call_count == 2


def test_kashoob_in_normal_search_only_with_permission(monkeypatch):
    monkeypatch.setattr(discovery, "search_rows", Mock(return_value=[]))
    source = Mock(return_value=sources.SourceLyrics("نمونه", "https://kashoob.com/audio/test"))
    monkeypatch.setattr(discovery, "find_kashoob_lyrics", source)
    for title, artist in [("نماهنگ فقط علی", "مجتبی رمضانی"), ("نماهنگ مادرانه", "مهرداد ملکی")]:
        track = Track(artist, title)
        assert discovery.discover([track], 170) == ([], False)
        source.assert_not_called()
        matches, partial = discovery.discover([track], 170, allow_kashoob=True)
        assert not partial and matches[0]["source"] == "kashoob"
        source.assert_called_once_with([], title, artist)
        source.reset_mock()


def test_no_new_sources_on_direct_hit_non_persian_or_remix(monkeypatch):
    lookup = Mock()
    monkeypatch.setattr(discovery, "music_tag", lookup)
    monkeypatch.setattr(discovery, "songday", lookup)
    query = Mock(return_value=[dict(id=1, trackName=TRACK.title, artistName=TRACK.artist,
                                    duration=223, instrumental=False, plainLyrics="نمونه")])
    monkeypatch.setattr(discovery, "search_rows", query)
    assert discovery.discover([TRACK], 223)[0][0]["source"] == "lrclib"
    query.return_value = []
    for track in [Track("English Artist", "Example"), Track("آرشین", "از سرم نمیری ریمیکس")]:
        assert discovery.discover([track], 223) == ([], False)
    lookup.assert_not_called()
