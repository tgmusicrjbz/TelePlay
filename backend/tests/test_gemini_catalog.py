from io import BytesIO
import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app import gemini_catalog as catalog
from app.tts import TTS_MODEL_OPTIONS, model_options, normalize_tts_settings, route_ai_model


def test_paged_discovery_routes_supported_models_without_overriding_manual(monkeypatch):
    pages = [
        {"models": [{"name": "models/gemini-3.8-flash-tts"},
                    {"name": "models/gemini-3.9-flash-lite-tts"},
                    {"name": "models/gemini-3.9-flash-tts"},
                    {"name": "models/gemini-4-flash-tts-preview"}], "nextPageToken": "page 2"},
        {"models": [{"name": "models/gemini-4.1-transcribe"},
                    {"name": "models/gemini-4-flash-lite", "inputModalities": ["AUDIO"],
                     "supportedGenerationMethods": ["generateContent"]},
                    {"name": "models/gemini-7-flash", "inputModalities": ["TEXT"],
                     "supportedGenerationMethods": ["generateContent"]},
                    {"name": "models/gemini-8-flash-image"},
                    {"name": "models/gemini-4-transcribe/invalid"}]},
    ]
    requests = []

    def respond(request, timeout):
        requests.append(request)
        return BytesIO(json.dumps(pages.pop(0)).encode())

    monkeypatch.setattr(catalog, "urlopen", respond)
    found = catalog.fetch_models("example-secret")
    assert "pageToken=page+2" in requests[1].full_url
    assert all("example-secret" not in request.full_url for request in requests)
    assert found["stt"] == ["gemini-4.1-transcribe", "gemini-4-flash-lite"]
    monkeypatch.setattr(catalog, "_available", found)
    assert route_ai_model({}, "tts", 40) == "gemini-3.9-flash-lite-tts"
    assert route_ai_model({}, "tts", 900) == "gemini-3.9-flash-tts"
    assert route_ai_model({}, "stt", 40) == "gemini-4-flash-lite"
    assert route_ai_model({}, "stt", 900) == "gemini-4.1-transcribe"
    manual = normalize_tts_settings({"model": "gemini-3.8-flash-tts", "ai_routing_mode": "manual"})
    assert route_ai_model(manual, "tts", 900) == "gemini-3.8-flash-tts"
    assert catalog.uses_audio_interactions("gemini-3.9-flash-tts")
    assert catalog.is_transcriber("gemini-4.1-transcribe")
    assert not catalog.uses_audio_interactions("gemini-2.5-flash-preview-tts")
    choices = model_options(TTS_MODEL_OPTIONS, ["my-model"], {"gemini-3.9-flash-tts": 8})
    assert next(item["cost"] for item in choices if item["value"] == "gemini-3.9-flash-tts") == 8
    assert choices[-1]["value"] == "my-model"


def test_failed_refresh_retains_last_good_catalog_and_waits_six_hours(monkeypatch):
    db = AsyncMock()
    db.get.return_value = SimpleNamespace(value=json.dumps({"tts": ["gemini-3.9-flash-tts"]}))
    session = MagicMock()
    session.return_value.__aenter__.return_value = db
    monkeypatch.setattr(catalog, "async_session", session)
    monkeypatch.setattr(catalog, "_available", {})
    monkeypatch.setattr(catalog, "get_settings", lambda: SimpleNamespace(gemini_api_keys=["server"]))
    monkeypatch.setattr(catalog, "fetch_models", MagicMock(side_effect=TimeoutError))
    pause = AsyncMock(side_effect=asyncio.CancelledError)
    monkeypatch.setattr(catalog.asyncio, "sleep", pause)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(catalog.monitor_models())
    pause.assert_awaited_once_with(21600)
    db.merge.assert_not_called()
    assert route_ai_model({}, "tts", 1500) == "gemini-3.9-flash-tts"


def test_refresh_rotates_server_keys_and_persists_only_models(monkeypatch):
    db = AsyncMock()
    db.get.return_value = SimpleNamespace(value=json.dumps({"stt": ["gemini-4-hydrogen"]}))
    session = MagicMock()
    session.return_value.__aenter__.return_value = db
    monkeypatch.setattr(catalog, "async_session", session)
    monkeypatch.setattr(catalog, "_available", {})
    monkeypatch.setattr(catalog, "get_settings", lambda: SimpleNamespace(gemini_api_keys=["first", "second"]))
    fetch = MagicMock(side_effect=[TimeoutError, {"tts": ["gemini-3.9-flash-tts"]}])
    monkeypatch.setattr(catalog, "fetch_models", fetch)
    monkeypatch.setattr(catalog.asyncio, "sleep", AsyncMock(side_effect=asyncio.CancelledError))
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(catalog.monitor_models())
    assert [call.args for call in fetch.call_args_list] == [("first",), ("second",)]
    saved = db.merge.await_args.args[0]
    assert saved.key == catalog.CACHE_KEY
    assert json.loads(saved.value) == {"tts": ["gemini-3.9-flash-tts"], "stt": ["gemini-4-hydrogen"]}
    db.commit.assert_awaited_once()
