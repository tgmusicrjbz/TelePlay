import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from app.stt import GeminiSTTProvider


def test_hydrogen_uploads_audio_and_polls_interaction():
    class Response:
        def __init__(self, body=None, headers=None):
            self.body = json.dumps(body or {}).encode()
            self.headers = headers or {}

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def read(self):
            return self.body

    requests = []

    def respond(request, timeout=None):
        requests.append(request)
        if "/upload/v1beta/files" in request.full_url:
            return Response(headers={"X-Goog-Upload-URL": "https://upload.example/audio"})
        if request.full_url == "https://upload.example/audio":
            return Response({"file": {"name": "files/audio-1", "uri": "files/audio-1", "state": "ACTIVE"}})
        if request.get_method() == "DELETE":
            return Response()
        if request.full_url.split("?")[0].endswith("/interactions"):
            return Response({"id": "interactions/job-1", "status": "in_progress"})
        if request.full_url.split("?")[0].endswith("/interactions/job-1"):
            return Response({"status": "completed", "output_text": "متن کامل صوت"})
        raise AssertionError(request.full_url)

    with TemporaryDirectory() as directory:
        source = Path(directory) / "speech.mp3"
        source.write_bytes(b"audio")
        with patch("app.stt.urlopen", side_effect=respond), patch("app.stt.time.sleep"):
            stages = []
            result = GeminiSTTProvider(["key"], stt_model="gemini-4-hydrogen")._request(
                "key", source, "audio/mpeg", "", on_stage=stages.append,
            )
            assert any("بارگذاری صدا" in stage for stage in stages)
            assert any("پیگیری پردازش" in stage for stage in stages)
            assert not any("key" in stage or "audio-1" in stage for stage in stages)

    assert result == "متن کامل صوت"
    interaction = next(request for request in requests if request.full_url.split("?")[0].endswith("/interactions"))
    payload = json.loads(interaction.data)
    assert payload["model"] == "gemini-4-hydrogen"
    assert interaction.get_header("Api-revision") == "2026-05-20"
    assert payload["input"][1] == {"type": "audio", "uri": "files/audio-1", "mime_type": "audio/mpeg"}
