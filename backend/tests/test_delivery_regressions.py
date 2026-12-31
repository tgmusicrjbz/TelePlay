"""Regression coverage with isolated fake providers and no external requests."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from app import gemini_catalog as catalog
from app import monitoring
from app.tts import TEXT_MODEL_OPTIONS, model_options, normalize_tts_settings


def test_catalog_includes_text_only_models_without_advertising_audio(monkeypatch):
    groups = catalog.classify([
        {"name": "models/gemini-7-flash", "inputModalities": ["TEXT"],
         "supportedGenerationMethods": ["generateContent"]},
        {"name": "models/gemini-7-flash-image", "supportedGenerationMethods": ["generateContent"]},
    ])
    assert groups == {"text": ["gemini-7-flash"]}
    monkeypatch.setattr(catalog, "_available", groups)
    assert model_options(TEXT_MODEL_OPTIONS, [])[0]["value"] == "gemini-7-flash"
    assert normalize_tts_settings({"text_model": "gemini-7-flash"})["text_model"] == "gemini-7-flash"
    assert catalog.INTERVAL == 86400
    # A legacy fallback must not override an ID the provider now advertises.
    groups["text"].append("gemini-3.8-flash-lite")
    assert normalize_tts_settings({"text_model": "gemini-3.8-flash-lite"})["text_model"] == "gemini-3.8-flash-lite"


def test_retry_resumes_at_failed_destination_and_skips_reposted_clip():
    async def scenario():
        sent = AsyncMock(side_effect=[None, TimeoutError(), None])

        history = [102, 101]

        class Client:
            async def get_chat_history(self, source, limit):
                for mid in history:
                    yield SimpleNamespace(id=mid, chat=SimpleNamespace(id=-42), copy=sent,
                                          text=None, caption="sample", video=SimpleNamespace(file_unique_id="clip"))

        session = MagicMock()
        db = session.return_value.__aenter__.return_value
        result = MagicMock()
        result.scalars.return_value.all.return_value = [SimpleNamespace(chat_id=v) for v in (-2, -2, -3)]
        db.execute = AsyncMock(return_value=result)
        pool = SimpleNamespace(available=True, selected=AsyncMock(return_value=(Client(), asyncio.Lock())))
        monitor = SimpleNamespace(id=1, source_type="telegram")
        user = SimpleNamespace(id=1, telegram_id=41)
        config = {"include_existing": True, "destination_ids": [1, 2, 3]}
        cursors = {}

        async def run():
            return await monitoring.source_monitor_service._run_telegram(
                monitor, user, {}, config, "@channel", 100, list(cursors.get("_recent", [])), cursors
            )

        with patch.object(monitoring, "async_session", session), patch.object(monitoring, "telegram_monitor_pool", pool):
            with pytest.raises(TimeoutError):
                await run()
            # Original post removed by the channel, leaving only the repost.
            history.pop()
            assert await run() == (1, 102)
            assert await run() == (0, 102)
            assert [call.args[0] for call in sent.await_args_list] == [-2, -3, -3]

    asyncio.run(scenario())
