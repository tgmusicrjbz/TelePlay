"""Castbox extraction without depending on the Telegram application runtime."""
import importlib.util
import io
from pathlib import Path
import shutil
import unittest
from unittest.mock import patch

_spec = importlib.util.spec_from_file_location("castbox", Path(__file__).resolve().parents[1] / "app" / "castbox.py")
castbox = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(castbox)


class CastboxTests(unittest.TestCase):
    def test_episode_and_channel_url_shapes(self):
        self.assertEqual(castbox._ids("https://castbox.fm/episode/Example-id5598686-id950985541"), ("5598686", "950985541"))
        self.assertEqual(castbox._ids("https://castbox.fm/app/castbox/player/id5598686/id950985541"), ("5598686", "950985541"))
        self.assertEqual(castbox._ids("https://castbox.fm/channel/Example-id5598686"), ("5598686", None))
        self.assertEqual(castbox._ids("https://castbox.fm/va/5598686"), ("5598686", None))
        self.assertEqual(castbox._ids("https://castbox.fm/vi/1032517739"), (None, "1032517739"))
        self.assertEqual(castbox._ids("https://castbox.fm/channel/id5598686"), ("5598686", None))
        with self.assertRaises(ValueError):
            castbox._ids("https://evil.example/ep/950985541")

    def test_persian_episode_link_and_markdown_wrapper(self):
        url = ("https://castbox.fm/episode/Episode-02---My-share-of-You-"
               "(%D8%B3%D9%87%D9%85-%D9%85%D9%86-%D8%A7%D8%B2-%D8%AA%D9%88)"
               "-id6166984-id1000480453")
        self.assertEqual(castbox._ids(url), ("6166984", "1000480453"))
        self.assertEqual(castbox.normalize_url(url + "](" + url), url)
        self.assertEqual(castbox._ids(url + "](" + url), ("6166984", "1000480453"))
        self.assertEqual(castbox.normalize_url(url.replace("(", r"\(").replace(")", r"\)")), url)
        with patch.object(castbox, "_api", return_value={"title": "Episode 02", "url": "https://media.example/audio.mp3"}) as api:
            self.assertEqual(castbox.metadata(url)[0], "Episode 02")
        api.assert_called_once_with("episode/v4", eid="1000480453")

    def test_title_falls_back_to_persian_episode_slug_when_api_is_unavailable(self):
        url = ("https://castbox.fm/episode/Episode-02---My-share-of-You-"
               "(%D8%B3%D9%87%D9%85-%D9%85%D9%86-%D8%A7%D8%B2-%D8%AA%D9%88)"
               "-id6166984-id1000480453")
        with patch.object(castbox, "_api", side_effect=OSError("API unavailable")):
            title, author = castbox.metadata(url)
        self.assertEqual(title, "Episode 02 My share of You (سهم من از تو)")
        self.assertIsNone(author)

    def test_channel_resolves_title_and_episode_names(self):
        def fake_api(path, **params):
            if path == "channel/v3":
                return {"title": "My Podcast", "author": "Host"}
            self.assertEqual(params["cid"], "5598686")
            return {"episode_list": [{"eid": 10, "title": "First", "url": "https://media.example/first.mp3"}, {"eid": 11, "title": "Second", "url": "https://media.example/second.mp3"}]}
        with patch.object(castbox, "_api", side_effect=fake_api):
            title, items = castbox.collection("https://castbox.fm/channel/My-Podcast-id5598686")
        self.assertEqual(title, "My Podcast")
        self.assertEqual([item["title"] for item in items], ["First", "Second"])
        self.assertEqual(items[0]["author"], "Host")

    def test_download_preserves_episode_title_and_audio(self):
        source = {"title": "Named episode", "author": "Host", "media_url": "https://media.example/episode.mp3"}
        with patch.object(castbox, "_public_media_url"), patch.object(castbox, "build_opener") as opener:
            opener.return_value.open.return_value = io.BytesIO(b"audio bytes")
            result = castbox.download("https://castbox.fm/ep/10", source)[0]
        try:
            self.assertEqual(result["title"], "Named episode")
            self.assertEqual(result["type"], "audio")
            self.assertEqual(Path(result["local_path"]).read_bytes(), b"audio bytes")
        finally:
            shutil.rmtree(result["temp_dir"])

    def test_rejects_nonpublic_media_destination(self):
        with self.assertRaises(ValueError):
            castbox._public_media_url("http://127.0.0.1/private.mp3")


if __name__ == "__main__":
    unittest.main()
