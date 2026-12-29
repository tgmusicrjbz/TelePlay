"""On-demand searches. Results here are drafts; only the owner may save one."""
from difflib import SequenceMatcher
from itertools import islice
import re

from sqlalchemy import select

from .database import async_session
from .finglish import alternate_script, is_persian_track, roman_key
from .lyrics_sources import find_kashoob_lyrics, plain_key, provider_text, search_budget, search_rows
from .models import File
from .persian_lyrics import music_tag, songday
from .track_identity import Track, caption_pair, clean, filename_artist, normalized, track_title, useful, version


def similarity(a, b):
    if not a or not b:
        return 0.
    left, right = roman_key(a[:140]), roman_key(b[:140])
    if not left or not right:
        return 0.
    return SequenceMatcher(None, left, right).ratio()


def variants(track: Track, file, audio, tags) -> list[Track]:
    options = []

    def add(artist, title):
        if useful(title) and normalized(artist) != normalized(title):
            candidate = Track(artist, title, track.album)
            if candidate not in options:
                options.append(candidate)

    add(track.artist, track.title)
    for name in (file.file_name, getattr(audio, "file_name", None)):
        if name:
            performer = filename_artist(name) or track.artist
            title = track_title(name, performer)
            add(performer, title)
            if performer:
                add(title, performer)
    add(*caption_pair(file.description))
    for artist, title in ((getattr(tags, "artist", None), getattr(tags, "title", None)),
                          (getattr(audio, "performer", None), getattr(audio, "title", None))):
        if artist and title:
            add(clean(artist), track_title(title, clean(artist)))
    return options[:8]


def queries(options):
    if not options:
        return
    track = options[0]
    if track.artist:
        yield {"track_name": track.title, "artist_name": track.artist}
    combined = normalized(track.artist + " " + track.title)
    if re.search("[آ-ی]", combined):
        yield {"q": alternate_script(track.artist + " " + track.title)}
    yield {"q": combined}
    if not re.search("[آ-ی]", combined) and is_persian_track(track):
        yield {"q": alternate_script(combined)}
    for other in options[1:]:
        if other.artist and normalized(other.artist) != normalized(track.title):
            yield {"track_name": other.title, "artist_name": other.artist}
    lead = re.split(r"\s+(?:ft\.?|feat\.?|x|&|و|با)\s+|[,،]", track.artist, flags=re.I)[0]
    if lead and lead != track.artist:
        yield {"q": normalized(lead + " " + track.title)}
    yield {"track_name": track.title}


def confidence(proposed: Track, candidate: Track, duration: int, seconds: float) -> int:
    if not candidate.title or not candidate.artist or not 0 < seconds < 86400:
        return 0
    if version(proposed.title) != version(candidate.title):
        return 0
    gap = abs(seconds - duration)
    if duration and gap > max(10, min(24, duration * .05)):
        return 0
    title = similarity(proposed.title, candidate.title)
    artist = similarity(proposed.artist, candidate.artist)
    # Handles unknown word boundaries and artist/title order in a single slug.
    if proposed.artist and len(normalized(candidate.title)) > 2:
        words = sorted(normalized(proposed.artist + " " + proposed.title).split())
        if words == sorted(normalized(candidate.artist + " " + candidate.title).split()):
            title = artist = 1.
    if title < .64 or (proposed.artist and artist < .56):
        return 0
    timing = max(0., 1 - gap / 20) if duration else 0.
    album = similarity(proposed.album, candidate.album) if proposed.album and candidate.album else .5
    return round(35 * title + 30 * artist + 20 * timing + 15 * album)


def suggestion(track, score, source, text, url=None):
    return dict(artist=track.artist, title=track.title, score=score, source=source, lyrics=text, url=url)


def discover(options: list[Track], duration: int, kashoob=False, *, allow_kashoob=False):
    with search_budget() as budget:
        return _discover(options, duration, kashoob, allow_kashoob, budget)


def _discover(options, duration, kashoob, allow_kashoob, budget):
    found = {}
    errors = 0
    if not options:
        return [], False
    first = options[0]
    devotional = normalized(first.title).startswith(("نماهنگ ", "مداحی ", "نوحه ", "سرود "))
    if kashoob or (allow_kashoob and devotional and first.artist):
        if first.artist:
            try:
                item = find_kashoob_lyrics([], first.title, first.artist)
                if item and item.text:
                    return [suggestion(first, 90, "kashoob", item.text, item.url)], False
            except (OSError, ValueError):
                errors += 1
        if kashoob:
            return [], bool(errors)
    persian = (not devotional and useful(first.artist) and
               is_persian_track(first) and not version(first.title))
    for query in islice(queries(options), 2 if persian else 4):
        # Leave room for a Persian index and its detail page on a miss.
        if persian and not found and budget.remaining <= 2:
            break
        try:
            rows = search_rows(**query)
        except (OSError, ValueError):
            errors += 1
            if errors >= 2:
                break
            continue
        for row in rows:
            if not isinstance(row, dict) or row.get("instrumental") is not False:
                continue
            artist, title, seconds, key = (row.get(k) for k in ("artistName", "trackName", "duration", "id"))
            if not isinstance(artist, str) or not isinstance(title, str) or type(seconds) not in (int, float) or type(key) is not int or key < 1:
                continue
            title, artist = clean(title), clean(artist)
            candidate = Track(artist, title, clean(row.get("albumName")) if isinstance(row.get("albumName"), str) else "")
            score = max(confidence(t, candidate, duration, seconds) for t in options)
            if score < (60 if options[0].artist else 52):
                continue
            text = provider_text(row)
            if not text:
                continue
            plain = plain_key(text)
            existing = found.get(plain)
            if plain and (not existing or existing["score"] < score):
                found[plain] = suggestion(candidate, score, "lrclib", text, f"https://lrclib.net/api/get/{key}")
        if any(item["score"] >= 91 for item in found.values()):
            break
    if persian and not found:
        for source, lookup in (("musictag", music_tag), ("songday", songday)):
            if not budget.remaining:
                break
            try:
                item = lookup(first)
            except (OSError, ValueError):
                errors += 1
                continue
            if item and item.text:
                return [suggestion(first, 80, source, item.text, item.url)], bool(errors)
    return sorted(found.values(), key=lambda item: -item["score"])[:3], bool(errors)


async def library_matches(file, options, duration):
    if not duration or not options:
        return []
    async with async_session() as db:
        rows = (await db.execute(
            select(File.file_name, File.artist, File.duration, File.custom_lyrics)
            .where(File.user_id == file.user_id, File.id != file.id, File.is_hidden.is_(False),
                   File.file_type == "audio", File.pending_review.is_(False), File.custom_lyrics.is_not(None),
                   File.duration.between(duration - 3, duration + 3))
            .order_by(File.updated_at.desc()).limit(12)
        )).all()
    matches = {}
    for row in rows:
        artist = row.artist or filename_artist(row.file_name)
        if not artist:
            continue
        track = Track(artist, track_title(row.file_name, artist))
        score = max(confidence(t, track, duration, row.duration) for t in options)
        if score >= 78 and row.custom_lyrics:
            matches[plain_key(row.custom_lyrics)] = suggestion(track, score, "library", row.custom_lyrics)
    return sorted(matches.values(), key=lambda item: -item["score"])[:3]
