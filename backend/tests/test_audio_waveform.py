from array import array
import asyncio
import json
from pathlib import Path
import shutil
from types import SimpleNamespace
import wave

import pytest
from fastapi import HTTPException

from app.audio_waveform import build_waveform, cache_path, summarize_pcm
from app.routers import streaming


def write_audio(path: Path, values: list[int]):
    with wave.open(str(path), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(8000)
        audio.writeframes(array("h", values).tobytes())


def test_waveform_represents_whole_file_including_silence_and_tail(tmp_path):
    source = tmp_path / "source.wav"
    write_audio(source, [1000] * 8000 + [3000] * 8000 + [0] * 8000 + [5000] * 8000)
    result = summarize_pcm(source, bins=4)
    assert result["duration"] == 4
    assert result["peaks"] == [0.2, 0.6, 0.0, 1.0]
    assert summarize_pcm(source, bins=4) == result


def test_very_short_audio_has_finite_normalized_bins(tmp_path):
    source = tmp_path / "short.wav"
    write_audio(source, [1000])
    peaks = summarize_pcm(source)["peaks"]
    assert len(peaks) == 192
    assert all(0 <= peak <= 1 for peak in peaks)
    assert max(peaks) == 1


def test_cache_identity_changes_when_the_media_changes():
    assert cache_path(1, "a", 100) != cache_path(1, "b", 100)
    assert cache_path(1, "a", 100) != cache_path(1, "a", 101)


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg unavailable")
def test_ffmpeg_build_writes_a_complete_reusable_summary(tmp_path):
    source, target = tmp_path / "source.wav", tmp_path / "summary.json"
    write_audio(source, [2000] * 8000 + [0] * 8000)
    result = asyncio.run(build_waveform(source, target))
    assert json.loads(target.read_text()) == result
    assert result["duration"] == 2
    assert len(result["peaks"]) == 192
    assert result["peaks"][-1] == 0


def test_cached_waveform_still_requires_media_access(tmp_path, monkeypatch):
    target = tmp_path / "summary.json"
    target.write_text('{"state":"ready","peaks":[1]}')
    async def inaccessible(*_):
        return None
    monkeypatch.setattr(streaming, "accessible_media_file", inaccessible)
    monkeypatch.setattr(streaming, "waveform_cache_path", lambda *_: target)
    with pytest.raises(HTTPException) as error:
        asyncio.run(streaming.get_audio_waveform(1, SimpleNamespace(), db=SimpleNamespace(), current_user=SimpleNamespace()))
    assert error.value.status_code == 404


def test_hidden_waveform_cache_requires_vault_access(tmp_path, monkeypatch):
    target = tmp_path / "summary.json"
    target.write_text('{"state":"ready","peaks":[1]}')
    async def hidden(*_):
        return SimpleNamespace(id=1, file_type="audio", is_hidden=True)
    def reject(*_):
        raise HTTPException(status_code=403)
    monkeypatch.setattr(streaming, "accessible_media_file", hidden)
    monkeypatch.setattr(streaming, "require_vault_access", reject)
    monkeypatch.setattr(streaming, "waveform_cache_path", lambda *_: target)
    with pytest.raises(HTTPException) as error:
        asyncio.run(streaming.get_audio_waveform(1, SimpleNamespace(), db=SimpleNamespace(), current_user=SimpleNamespace()))
    assert error.value.status_code == 403


def test_waveform_request_builds_once_then_reuses_the_cached_summary(tmp_path, monkeypatch):
    target = tmp_path / "summary.json"
    calls = []
    async def accessible(*_):
        return SimpleNamespace(id=907, file_type="audio", is_hidden=False, file_unique_id="sample", file_size=12, channel_message_id=7, storage_channel_id=9)
    async def message(*args):
        calls.append(args)
        return "message"
    async def download(_, path):
        path.write_bytes(b"audio")
        return path
    async def build(_, path):
        path.write_text('{"state":"ready","peaks":[0.2,1]}')
    monkeypatch.setattr(streaming, "accessible_media_file", accessible)
    monkeypatch.setattr(streaming, "waveform_cache_path", lambda *_: target)
    monkeypatch.setattr(streaming, "get_message_from_channel", message)
    monkeypatch.setattr(streaming, "download_playable_media", download)
    monkeypatch.setattr(streaming, "build_waveform", build)
    monkeypatch.setattr(streaming.shutil, "which", lambda _: "ffmpeg")
    monkeypatch.setattr(streaming, "_waveform_tasks", {})
    monkeypatch.setattr(streaming, "_waveform_errors", {})
    async def scenario():
        args = dict(db=SimpleNamespace(), current_user=SimpleNamespace())
        first = await streaming.get_audio_waveform(907, SimpleNamespace(), **args)
        second = await streaming.get_audio_waveform(907, SimpleNamespace(), **args)
        assert first.status_code == second.status_code == 202
        assert len(streaming._waveform_tasks) == 1
        await asyncio.gather(*streaming._waveform_tasks.values())
        cached = await streaming.get_audio_waveform(907, SimpleNamespace(), **args)
        assert json.loads(cached.body) == {"state": "ready", "peaks": [0.2, 1]}
        assert calls == [(7, 9)]
        assert not streaming._waveform_tasks
    asyncio.run(scenario())
