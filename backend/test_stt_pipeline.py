"""Offline checks for the production transcription pipeline."""
import asyncio
import json
import os
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
from pydantic import SecretStr
import pytest
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("TELEGRAM_API_ID", "12345")
os.environ.setdefault("TELEGRAM_API_HASH", "test-hash")
os.environ.setdefault("TELEGRAM_BOT_TOKEN", "test-token")
os.environ.setdefault("TELEGRAM_STORAGE_CHANNEL_ID", "-1001234567890")
os.environ.setdefault("JWT_SECRET", "test-secret")

from app import stt_pipeline as pipeline, telegram, processing_jobs, stt
from app.database import Base
from app.models import User
from app.stt_diagnostics import format_report
from app.transcribe_worker import TranscribeConnectionError, TranscribeWorkerError


def setup_run(monkeypatch, keys=("gemini-key",), prompt=""):
    monkeypatch.setattr(stt.settings, "transcribe_api_key", SecretStr("worker-key"))
    queue = stt.STTQueue(stt.GeminiSTTProvider(list(keys)))
    job = stt.STTJob(1, 0, "private-title", None, prompt=prompt, id=uuid4().hex)
    queue.controls[job.id] = False
    return pipeline.Transcription(queue, job, {}, {"active": {}})


def test_segment_fallback_only_retries_failed_part_in_order(monkeypatch, tmp_path):
    run = setup_run(monkeypatch)
    parts = [tmp_path / f"{i}.ogg" for i in range(3)]

    async def background(path, *args, **kwargs):
        if path == parts[1]:
            raise RuntimeError("sensitive response")
        await asyncio.sleep(0)
        return path.stem

    with patch.object(pipeline, "transcribe_background", side_effect=background), patch.object(
        pipeline, "transcribe_file", side_effect=TranscribeWorkerError(503),
    ) as direct, patch.object(run.provider, "transcribe", return_value="middle") as gemini:
        result = asyncio.run(run.batch(parts, "audio/ogg", worker=True, background=True))
    assert result == "0\n\nmiddle\n\n2"
    assert direct.await_count == gemini.await_count == 1
    assert direct.await_args.args[0] == gemini.await_args.args[0] == parts[1]
    assert run.trace["completed"] == 3 and not run.trace["active"]
    assert run.trace["last_issue"]["part"] == 2
    assert "HTTP 503" in run.trace["last_issue"]["reason"]
    assert "sensitive response" not in json.dumps(run.trace)


def test_probe_failure_does_not_block_worker_only(monkeypatch, tmp_path):
    run = setup_run(monkeypatch, keys=())
    source = tmp_path / "input.ogg"
    source.write_bytes(b"sample")
    with patch.object(pipeline.shutil, "which", return_value="ffmpeg"), patch.object(
        pipeline, "supports_background_jobs", side_effect=TimeoutError,
    ), patch.object(pipeline, "split_worker_media", return_value=[source]), patch.object(
        pipeline, "transcribe_file", side_effect=[TranscribeConnectionError("error"), "ok"],
    ) as send, patch.object(pipeline.asyncio, "sleep", new_callable=AsyncMock):
        assert asyncio.run(run.transcribe(source, "audio/ogg", 150, False)) == "ok"
    assert send.await_count == 2


def test_custom_instruction_skips_plain_worker(monkeypatch, tmp_path):
    run = setup_run(monkeypatch, prompt="private-prompt")
    source = tmp_path / "input.ogg"
    source.write_bytes(b"sample")
    with patch.object(pipeline, "transcribe_file") as worker, patch.object(
        run.provider, "transcribe", return_value="content",
    ) as direct:
        assert asyncio.run(run.transcribe(source, "audio/ogg", 5, False)) == "content"
    worker.assert_not_awaited()
    assert direct.await_args.args[2] == "private-prompt"
    assert "private-prompt" not in json.dumps(run.trace)


def test_no_partial_success(monkeypatch, tmp_path):
    run = setup_run(monkeypatch)
    with patch.object(pipeline, "transcribe_file", side_effect=["done", TranscribeWorkerError(401)]), patch.object(
        run.provider, "transcribe", side_effect=RuntimeError("secret"),
    ), pytest.raises(RuntimeError, match="secret"):
        asyncio.run(run.batch([tmp_path / "a", tmp_path / "b"], "audio/ogg", worker=True))
    assert run.trace["completed"] == 1 and run.trace["last_issue"]["part"] == 2


def test_private_diagnostics_survive_restart(monkeypatch):
    async def scenario():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        for module in (pipeline, processing_jobs, stt):
            monkeypatch.setattr(module, "async_session", sessions)
        async with engine.begin() as db:
            await db.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            db.add(User(id=1, telegram_id=777))
            await db.commit()
        run = setup_run(monkeypatch)
        job = run.job
        job.private_message_id = 23
        job.output_mode = "temporary"
        queue = run.queue
        message = Obj(chat=Obj(id=777), voice=Obj(duration=11, mime_type="audio/ogg"), video=None, video_note=None)

        async def download(original, file_name):
            Path(file_name).write_bytes(b"sample")
            return file_name

        client = Obj(get_messages=AsyncMock(return_value=message), download_media=download)
        with patch.object(telegram, "tg_client", client), patch.object(
            pipeline, "transcribe_file", side_effect=TranscribeWorkerError(503),
        ), patch.object(stt.GeminiSTTProvider, "transcribe", return_value="private-content"):
            try:
                await queue.enqueue(job)
                await asyncio.wait_for(queue.queue.join(), 5)
            finally:
                await queue.stop()
        public = await processing_jobs.job_status(job.id, 1, "stt")
        assert public["state"] == "done" and public["content"] == "private-content"
        assert "diagnostics" not in public and "HTTP" not in json.dumps(public)
        restored = stt.STTQueue()
        await restored._recover()
        report, = await pipeline.SpeechProcessor(restored).recent()
        assert "HTTP 503" in format_report(report)
        assert report["audio"] == 11
        assert not any(token in json.dumps(report) for token in ("private-content", "private-title", "worker-key", "gemini-key"))
        await engine.dispose()

    asyncio.run(scenario())


def test_admin_route_and_bot_are_restricted(monkeypatch):
    from app import main
    from app.auth import get_current_user
    from app.routers.stt_diagnostics import router
    from fastapi import FastAPI
    telegram.build_clients()
    from app import bot

    assert main.stt_queue is bot.stt_queue is stt.stt_queue.processor.queue
    app = FastAPI()
    app.include_router(router)
    user = Obj(telegram_id=1)
    app.dependency_overrides[get_current_user] = lambda: user
    monkeypatch.setattr(stt.settings, "admin_users_str", "8")
    recent = AsyncMock(return_value=[])
    monkeypatch.setattr(stt.stt_queue.processor, "recent", recent)
    tts_recent = AsyncMock(return_value=[{"state": "synthesizing"}])
    monkeypatch.setattr(bot.tts_queue.processor, "recent", tts_recent)
    msg = Obj(from_user=Obj(id=1), chat=Obj(id=8), reply=AsyncMock())

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            assert (await client.get("/admin/stt/diagnostics")).status_code == 403
            assert (await client.get("/admin/tts/diagnostics")).status_code == 403
            tts_recent.assert_not_awaited()
            await bot.stt_status_command(None, msg)
            recent.assert_not_awaited()
            msg.reply.assert_not_awaited()
            user.telegram_id = msg.from_user.id = 8
            msg.chat.id = -10
            await bot.stt_status_command(None, msg)
            msg.reply.assert_not_awaited()
            msg.chat.id = 8
            response = await client.get("/admin/tts/diagnostics")
            assert response.json() == [{"state": "synthesizing"}]
            assert "no-store" in response.headers["cache-control"]
            recent.assert_not_awaited()
            response = await client.get("/admin/stt/diagnostics")
            assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
            await bot.stt_status_command(None, msg)
            msg.reply.assert_awaited_once()
            job = stt.STTJob(1, 0, "secret", None, telegram_id=8, id="private")
            sent = Obj(chat=Obj(id=-12), edit=AsyncMock())
            bot.watch_admin_stt(job, sent)
            assert not bot._stt_watchers
            sent.chat.id = 8
            status = dict(id=job.id, state="done", progress=100, created_at="2026-12-30T23:54:50",
                          finished_at="2026-12-30T23:54:51", content="secret")
            with patch.object(stt.stt_queue, "status", return_value=status):
                bot.watch_admin_stt(job, sent)
                await asyncio.gather(*bot._stt_watchers)
            sent.edit.assert_awaited_once()
            assert "secret" not in sent.edit.await_args.args[0]

    asyncio.run(scenario())

def audio_source(**changes):
    return pipeline.File(**dict(dict(
        file_name="secret.ogg", file_id="saved-id", file_unique_id="expected",
        channel_message_id=96, duration=942, file_type="audio", file_size=6, mime_type="audio/ogg",
    ), **changes))


def message_with_audio(chat, unique="expected"):
    return Obj(chat=Obj(id=chat), audio=Obj(file_id="fresh-id", file_unique_id=unique, file_size=6))


async def download_sample(ref, file_name, progress):
    await progress(6, 6)
    Path(file_name).write_bytes(b"sample")
    return file_name


def test_empty_storage_message_recovers_by_saved_id(monkeypatch, tmp_path):
    run = setup_run(monkeypatch)
    client = Obj(get_messages=AsyncMock(return_value=Obj(empty=True)), download_media=AsyncMock(side_effect=download_sample))
    monkeypatch.setattr(telegram, "tg_client", client)
    path, mime, duration, video = asyncio.run(run.download(Obj(storage_channel_id=-3), audio_source(), tmp_path))
    assert (path.read_bytes(), mime, duration, video) == (b"sample", "audio/ogg", 942, False)
    assert client.download_media.await_args.args == ("saved-id",)
    assert "بدون رسانه" in run.trace["last_issue"]["reason"]
    assert run.trace["download"] == 100
    assert "saved-id" not in json.dumps(run.trace)


def test_changed_channel_requires_same_media(monkeypatch, tmp_path):
    run = setup_run(monkeypatch)
    default = stt.settings.telegram_storage_channel_id
    client = Obj(get_messages=AsyncMock(side_effect=[
        message_with_audio(-3, "different"), message_with_audio(default),
    ]), download_media=AsyncMock(side_effect=download_sample))
    monkeypatch.setattr(telegram, "tg_client", client)
    asyncio.run(run.download(Obj(storage_channel_id=-3), audio_source(file_id=None), tmp_path))
    assert [call.args for call in client.get_messages.await_args_list] == [(-3, 96), (default, 96)]
    client.download_media.assert_awaited_once()
    assert client.download_media.await_args.args == ("fresh-id",)
    assert "متفاوت" in run.trace["last_issue"]["reason"]


def test_broken_audio_variant_uses_original_video(monkeypatch, tmp_path):
    run = setup_run(monkeypatch)
    client = Obj(get_messages=AsyncMock(side_effect=[None, message_with_audio(-3)]),
                 download_media=AsyncMock(side_effect=download_sample))
    monkeypatch.setattr(telegram, "tg_client", client)
    source = audio_source(file_type="video", audio_variant_message_id=12, mime_type="video/mp4", file_name="x.mp4")
    path, mime, _, video = asyncio.run(run.download(Obj(storage_channel_id=-3), source, tmp_path))
    assert video and mime == "video/mp4" and path.suffix == ".mp4"
    assert client.download_media.await_args.args == ("fresh-id",)


def test_direct_message_cannot_use_another_chat(monkeypatch, tmp_path):
    run = setup_run(monkeypatch)
    run.job.private_message_id = 96
    client = Obj(get_messages=AsyncMock(return_value=message_with_audio(888)), download_media=AsyncMock())
    monkeypatch.setattr(telegram, "tg_client", client)
    with pytest.raises(RuntimeError, match="پیام صوتی اصلی"):
        asyncio.run(run.download(Obj(telegram_id=777), None, tmp_path))
    client.download_media.assert_not_awaited()


def test_large_audio_uses_parallel_worker_even_with_gemini(monkeypatch, tmp_path):
    run = setup_run(monkeypatch)
    source = tmp_path / "source.mp3"
    source.write_bytes(b"sample")
    monkeypatch.setattr(pipeline, "MAX_FILE_BYTES", 5)
    with patch.object(pipeline.shutil, "which", return_value="ffmpeg"), patch.object(
        pipeline, "supports_background_jobs", return_value=False,
    ), patch.object(pipeline, "split_worker_media", return_value=[source, source]), patch.object(
        pipeline, "transcribe_file", side_effect=["first", "second"],
    ) as worker, patch.object(run.provider, "transcribe") as gemini:
        assert asyncio.run(run.transcribe(source, "audio/mpeg", 942, False)) == "first\n\nsecond"
    assert worker.await_count == 2
    gemini.assert_not_awaited()


def test_old_error_report_never_discloses_telegram_message_id():
    report = pipeline.snapshot({
        "id": "1234567890", "state": "error", "progress": 10,
        "created_at": "2026-12-30T23:54:54", "finished_at": "2026-12-30T23:54:54.300",
        "message": "The message 987654 doesn't contain any downloadable media",
    }, {})
    rendered = format_report(report)
    assert rendered.count("پیام تلگرام رسانهٔ قابل دانلود ندارد") == 1
    assert "۰٫۳ ثانیه" in rendered
    assert "۱۰٪" not in rendered
    assert report["queue"] is None and report["elapsed"] == 0.3
    assert "987654" not in json.dumps(report)

def test_worker_only_recovers_timeout_by_shortening_audio(monkeypatch, tmp_path):
    run = setup_run(monkeypatch, keys=())
    run.trace["audio"] = 240
    source = tmp_path / "long.mp3"
    with patch.object(pipeline.shutil, "which", return_value="ffmpeg"), patch.object(
        pipeline, "split_long_media", return_value=[tmp_path / "1", tmp_path / "2"],
    ) as split, patch.object(pipeline, "transcribe_file", side_effect=[
        TimeoutError(), TimeoutError(), "a", "b",
    ]), patch.object(pipeline.asyncio, "sleep", new_callable=AsyncMock):
        assert asyncio.run(run.convert(source, "audio/mpeg", 0, True, False, False)) == "a\n\nb"
    assert split.call_args.args[-2:] == (45, True)


def test_gemini_stage_is_bound_to_the_correct_part(monkeypatch, tmp_path):
    run = setup_run(monkeypatch, prompt="secret")

    def respond(key, path, mime, prompt, *, on_stage, request_timeout):
        assert request_timeout == 90
        on_stage("بارگذاری صدا در Gemini")
        return "result"

    with patch.object(run.provider, "_request", side_effect=respond):
        assert asyncio.run(run.gemini(tmp_path / "x", "audio/ogg", 3)) == "result"
    assert run.trace["active"]["3"] == "بارگذاری صدا در Gemini"
    assert "secret" not in json.dumps(run.trace)

def test_private_incomplete_file_retries_with_verified_media(monkeypatch, tmp_path):
    run = setup_run(monkeypatch)
    run.job.private_message_id = 96
    original = message_with_audio(777)

    async def download(ref, file_name, progress):
        if ref == "fresh-id":
            Path(file_name).write_bytes(b"x")
            return file_name
        assert ref is original.audio
        return await download_sample(ref, file_name, progress)

    client = Obj(get_messages=AsyncMock(return_value=original), download_media=download)
    monkeypatch.setattr(telegram, "tg_client", client)
    path, *_ = asyncio.run(run.download(Obj(telegram_id=777), None, tmp_path))
    assert path.read_bytes() == b"sample"
    assert "اندازه" in run.trace["last_issue"]["reason"]

def test_hydrogen_long_audio_uses_two_minute_parts(monkeypatch, tmp_path):
    run = setup_run(monkeypatch, prompt="custom")
    run.provider.stt_model = "gemini-4-hydrogen"
    source = tmp_path / "long.ogg"
    source.write_bytes(b"audio")
    with patch.object(pipeline, "split_long_media", return_value=[source]) as split, patch.object(
        run, "batch", return_value="text",
    ):
        assert asyncio.run(run.transcribe(source, "audio/ogg", 2498, False)) == "text"
    assert split.call_args.args[-1] == 120


def test_timeout_switches_remaining_parts_to_working_model(monkeypatch, tmp_path):
    run = setup_run(monkeypatch)
    run.provider.stt_model = "gemini-4-hydrogen"
    with patch.object(run.provider, "_request", side_effect=[TimeoutError(), "first", "second"]) as req:
        result = asyncio.run(run.batch([tmp_path / "a", tmp_path / "b"], "audio/mpeg", worker=False))
    assert result == "first\n\nsecond"
    assert [call.args[-1] for call in req.call_args_list[1:]] == ["gemini-3.5-flash-lite"] * 2


def test_failed_segment_cancels_waiting_sibling(monkeypatch, tmp_path):
    run = setup_run(monkeypatch, keys=("a", "b"))
    cancelled = asyncio.Event()

    async def convert(path, mime, part, *args):
        run.note("Gemini", part=part)
        if part == 2:
            raise RuntimeError("failed")
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    async def scenario():
        with patch.object(run, "convert", side_effect=convert), pytest.raises(RuntimeError, match="failed"):
            await asyncio.wait_for(run.batch([tmp_path / "a", tmp_path / "b"], "audio/mpeg", worker=False), 1)
        assert cancelled.is_set() and run.trace["last_issue"]["part"] == 2
        assert not run.trace["active"]

    asyncio.run(scenario())

def test_admin_edit_outage_keeps_watching_and_reports_final_error(monkeypatch):
    telegram.build_clients()
    from app import bot
    monkeypatch.setattr(stt.settings, "admin_users_str", "8")
    job = stt.STTJob(1, 0, "not-for-report", None, telegram_id=8, id="watch-test")
    sent = Obj(chat=Obj(id=8), edit=AsyncMock(side_effect=TimeoutError()))
    status = dict(id=job.id, state="transcribing", progress=40, created_at="2026-12-30T23:54:50")
    terminal = dict(status, state="error", finished_at="2026-12-30T23:55:32")
    trace = {}
    pipeline.record(trace, "Gemini <test>", reason="پایان مهلت پاسخ", part=2)
    monkeypatch.setitem(stt.stt_queue.processor.traces, job.id, trace)

    async def scenario():
        with patch.object(stt.stt_queue, "status", side_effect=[status]*3 + [terminal]), patch.object(
            bot.asyncio, "sleep", new_callable=AsyncMock,
        ), patch.object(bot.tg_client, "send_message", new_callable=AsyncMock) as send:
            bot.watch_admin_stt(job, sent)
            await asyncio.gather(*bot._stt_watchers)
            assert sent.edit.await_count == 4
            send.assert_awaited_once()
            chat, message = send.await_args.args
            assert chat == 8 and "قطعهٔ ۲" in message and "Gemini &lt;test&gt;" in message
            assert message.count("پایان مهلت پاسخ") == 1 and job.title not in message

    asyncio.run(scenario())
