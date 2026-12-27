import pytest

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
