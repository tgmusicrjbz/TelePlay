"""Check the Worker upload contract and its retry policy without sending media."""

import asyncio
import io
from unittest.mock import AsyncMock, patch
from urllib.error import HTTPError

import pytest

from app import transcribe_worker as worker


def test_transcribe_upload_uses_multipart_and_retries_only_transient_errors(tmp_path):
    source = tmp_path / "voice.ogg"
    source.write_bytes(b"OggS sample")
    response = io.BytesIO(b'{"ok":true,"text":"API"}')
    response.status = 200
    errors = [HTTPError(worker.TRANSCRIBE_URL, status, "", {}, io.BytesIO()) for status in (429, 502, 503)]

    with patch.object(worker, "build_opener") as build, patch.object(worker.asyncio, "sleep", new_callable=AsyncMock) as sleep:
        send = build.return_value.open
        send.side_effect = [*errors, response]
        assert asyncio.run(worker.transcribe_file(source, "audio/ogg", "test-only")) == "API"

    assert [call.args[0] for call in sleep.await_args_list] == [5, 15, 30]
    request, = send.call_args.args
    assert request.full_url == worker.TRANSCRIBE_URL
    assert request.method == "POST"
    assert request.get_header("X-api-key") == "test-only"
    assert request.get_header("User-agent") == "TelePlay/1.0"
    assert send.call_args.kwargs["timeout"] == 600
    assert 'multipart/form-data; boundary=' in request.get_header("Content-type")
    assert b'name="file"; filename="voice.ogg"\r\nContent-Type: audio/ogg\r\n\r\nOggS sample' in request.data


@pytest.mark.parametrize("status", [400, 401, 413])
def test_transcribe_rejects_permanent_errors_without_retry(tmp_path, status):
    source = tmp_path / "voice.ogg"
    source.write_bytes(b"OggS sample")
    with patch.object(worker, "build_opener") as build:
        send = build.return_value.open
        send.side_effect = HTTPError(worker.TRANSCRIBE_URL, status, "", {}, io.BytesIO(b"test-only"))
        with pytest.raises(worker.TranscribeWorkerError) as error:
            asyncio.run(worker.transcribe_file(source, "audio/ogg", "test-only"))
    assert error.value.status == status
    assert "test-only" not in str(error.value)
    send.assert_called_once()


def test_transcribe_checks_size_before_upload(tmp_path, monkeypatch):
    source = tmp_path / "voice.ogg"
    source.write_bytes(b"OggS sample")
    monkeypatch.setattr(worker, "MAX_FILE_BYTES", 9)
    with patch.object(worker, "build_opener") as build, pytest.raises(worker.TranscribeWorkerError) as error:
        asyncio.run(worker.transcribe_file(source, "audio/ogg", "test-only"))
    assert error.value.status == 413
    build.assert_not_called()


def test_worker_background_recovers_accepted_upload_after_connection_loss(tmp_path):
    source = tmp_path / "voice.ogg"
    source.write_bytes(b"OggS sample")
    job_id = "a" * 32
    replies = [
        worker.TranscribeConnectionError("connection closed"),
        {"ok": True, "state": "pending"},
        worker.TranscribeWorkerError(503),
        {"ok": True, "state": "done", "text": "نتیجه آماده است"},
    ]
    with patch.object(worker, "_fetch_json", side_effect=replies) as fetch, patch.object(
        worker.asyncio, "sleep", new_callable=AsyncMock,
    ):
        text = asyncio.run(worker.transcribe_background(
            source, "audio/ogg", "test-only", job_id, resume=False, cancelled=lambda: False,
        ))

    assert text == "نتیجه آماده است"
    requests = [call.args[0] for call in fetch.call_args_list]
    assert [request.get_method() for request in requests] == ["PUT", "GET", "GET", "GET"]
    assert {request.full_url for request in requests} == {f"{worker.TRANSCRIBE_URL}/jobs/{job_id}"}


def test_worker_background_resumes_without_upload(tmp_path):
    with patch.object(worker, "_fetch_json", return_value={"ok": True, "state": "done", "text": "API"}) as fetch:
        text = asyncio.run(worker.transcribe_background(
            tmp_path / "missing.ogg", "audio/ogg", "test-only", "a" * 32,
            resume=True, cancelled=lambda: False,
        ))
    assert text == "API"
    assert fetch.call_args.args[0].get_method() == "GET"
    fetch.assert_called_once()
