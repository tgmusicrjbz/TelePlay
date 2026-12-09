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
        self.assertEqual(castbox._ids("https://castbox.fm/channel/id5598686"), ("5598686", None))
        with self.assertRaises(ValueError):
            castbox._ids("https://evil.example/ep/950985541")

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
