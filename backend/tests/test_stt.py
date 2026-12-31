"""Focused tests for speech-to-text queue ownership and key rotation."""
import os
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, patch
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

from pydantic import SecretStr

_temp = tempfile.TemporaryDirectory()
os.environ.setdefault("DATABASE_URL", f"sqlite+aiosqlite:///{(Path(_temp.name) / 'stt.sqlite').as_posix()}")
os.environ.setdefault("TELEGRAM_API_ID", "12345")
os.environ.setdefault("TELEGRAM_API_HASH", "test-hash")
os.environ.setdefault("TELEGRAM_BOT_TOKEN", "test-token")
os.environ.setdefault("TELEGRAM_STORAGE_CHANNEL_ID", "-1001234567890")
os.environ.setdefault("JWT_SECRET", "test-secret")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.database import Base, async_session, engine
from app.models import File, ProcessingJob, User
from app.processing_jobs import create_job, delete_finished_jobs, delete_job, job_status, list_job_statuses, load_jobs
from app.stt import GeminiSTTProvider, IncompleteTranscriptError, STTJob, STTQueue, extract_candidate_text, extract_interaction_text, format_segment_time, normalize_transcript, prompt_requests_timestamps, split_long_media
from app.stt_pipeline import Transcription
from app.tts import GeminiRequestError


class STTQueueTests(unittest.IsolatedAsyncioTestCase):
    def test_interaction_text_supports_direct_and_nested_responses(self):
        self.assertEqual(extract_interaction_text({"output_text": "  سلام  "}), "سلام")
        self.assertEqual(extract_interaction_text({"steps": [{"type": "model_output", "content": [{"type": "text", "text": "متن"}]}]}), "متن")
        self.assertEqual(extract_interaction_text({"steps": [{"type": "model_output", "content": [{"type": "text", "text": "سلام"}, {"type": "text", "text": "سلام"}]}]}), "سلام\nسلام")

    def test_truncated_transcript_is_rejected(self):
        with self.assertRaisesRegex(IncompleteTranscriptError, "ممکن است ناقص باشد"):
            extract_candidate_text({"candidates": [{"finishReason": "MAX_TOKENS", "content": {"parts": [{"text": "متن ناقص"}]}}]})
        self.assertEqual(extract_candidate_text({"candidates": [{"content": {"parts": [{"text": "متن کامل"}]}}]}), "متن کامل")

    async def test_incomplete_response_tries_another_model(self):
        provider = GeminiSTTProvider(["test-key"], stt_model="gemini-3.8-flash")
        with patch.object(provider, "_request", side_effect=[IncompleteTranscriptError("incomplete"), "متن کامل"]) as request:
            result = await provider.transcribe(Path("speech.mp3"), "audio/mpeg", "")
        self.assertEqual(result, "متن کامل")
        self.assertEqual(request.call_args.args[-1], "gemini-2.5-flash")

    async def test_unavailable_model_reports_and_tries_fallback(self):
        provider = GeminiSTTProvider(["test-key"], stt_model="gemini-3.8-flash")
        notify = AsyncMock()
        with patch.object(provider, "_request", side_effect=[GeminiRequestError(404, "model unavailable"), "متن کامل"]) as request:
            result = await provider.transcribe(Path("speech.mp3"), "audio/mpeg", "", on_fallback=notify)
        self.assertEqual(result, "متن کامل")
        self.assertEqual(request.call_args.args[-1], "gemini-2.5-flash")
        self.assertIn("مدل جایگزین", notify.await_args.args[0])

    async def test_processing_error_tries_another_model(self):
        provider = GeminiSTTProvider(["test-key"], stt_model="gemini-3.8-flash")
        notify = AsyncMock()
        with patch.object(provider, "_request", side_effect=[RuntimeError("processing failed"), "متن کامل"]) as request:
            result = await provider.transcribe(Path("speech.mp3"), "audio/mpeg", "", on_fallback=notify)
        self.assertEqual(result, "متن کامل")
        self.assertEqual(request.call_args.args[-1], "gemini-2.5-flash")
        self.assertIn("مدل جایگزین", notify.await_args.args[0])

    def test_transcript_removes_unsolicited_timestamps_and_reflows_lines(self):
        result = normalize_transcript("[00:01] جمله اول.\n00:04 - جمله دوم.\n\nگوینده دوم\nادامه صحبت")
        self.assertNotIn("00:01", result)
        self.assertEqual(result, "جمله اول. جمله دوم.\n\nگوینده دوم ادامه صحبت")
        self.assertTrue(prompt_requests_timestamps("خروجی را با تایم‌استمپ بنویس"))

    def test_medium_media_is_split_into_ordered_two_minute_chunks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source.mp4"
            source.write_bytes(b"video")

            def fake_run(command, **_kwargs):
                self.assertIn("120", command)
                (root / "speech-001.mp3").write_bytes(b"second")
                (root / "speech-000.mp3").write_bytes(b"first")

            with patch("app.stt.shutil.which", return_value="/usr/bin/ffmpeg"), patch("app.stt.subprocess.run", side_effect=fake_run):
                chunks = split_long_media(source, root, 8 * 60)
            self.assertEqual([item.name for item in chunks], ["speech-000.mp3", "speech-001.mp3"])
            self.assertEqual(format_segment_time(3723), "01:02:03")

    async def asyncSetUp(self):
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.drop_all)
            await connection.run_sync(Base.metadata.create_all)

    async def test_provider_rotates_after_rate_limit(self):
        provider = GeminiSTTProvider(["first", "second"])
        calls = []

        def fake_request(key, _path, _mime_type, _prompt):
            calls.append(key)
            if key == "first":
                raise GeminiRequestError(429, "limited")
            return "# متن\n\nخروجی دقیق"

        provider._request = fake_request
        result = await provider.transcribe(Path(__file__), "audio/mpeg", "")
        self.assertEqual(result, "# متن\n\nخروجی دقیق")
        self.assertEqual(calls, ["first", "second"])

    async def test_all_rate_limited_keys_report_the_real_reason(self):
        provider = GeminiSTTProvider(["first", "second"])

        def fake_request(_key, _path, _mime_type, _prompt):
            raise GeminiRequestError(429, "limited")

        provider._request = fake_request
        with self.assertRaisesRegex(RuntimeError, "سهمیه یا محدودیت درخواست"):
            await provider.transcribe(Path(__file__), "audio/mpeg", "")

    async def test_statuses_are_private_and_finished_jobs_can_be_dismissed(self):
        provider = GeminiSTTProvider([])
        queue = STTQueue(provider)
        queue.statuses["job"] = {
            "id": "job", "user_id": 7, "state": "done", "title": "رونویسی",
            "source_file_id": 2, "created_at": "2026-01-01T00:00:00",
        }
        self.assertIsNotNone(queue.status("job", 7))
        self.assertIsNone(queue.status("job", 8))
        self.assertFalse(queue.dismiss("job", 8))
        self.assertTrue(queue.dismiss("job", 7))

    async def test_finished_history_is_retained_until_manual_deletion(self):
        async with async_session() as db:
            user = User(telegram_id=7007)
            db.add(user)
            await db.commit()
            await db.refresh(user)
            user_id = user.id
            old_time = datetime.utcnow() - timedelta(days=30)
            db.add(ProcessingJob(
                id="old-stt-history", user_id=user_id, kind="stt", state="done",
                title="رونویسی قدیمی", progress=100, message="آماده است",
                payload_json='{"id":"old-stt-history","user_id":1}',
                result_json='{"id":"old-stt-history","state":"done","title":"رونویسی قدیمی","created_at":"2026-01-01T00:00:00"}',
                created_at=old_time, finished_at=old_time,
            ))
            await db.commit()

        recovered = await load_jobs("stt")
        self.assertIn("old-stt-history", [status.get("id") for _, status in recovered])
        self.assertEqual([item["id"] for item in await list_job_statuses("stt", user_id)], ["old-stt-history"])
        self.assertEqual((await job_status("old-stt-history", user_id, "stt"))["state"], "done")
        self.assertTrue(await delete_job("old-stt-history", user_id))
        self.assertIsNone(await job_status("old-stt-history", user_id, "stt"))

    async def test_clear_history_only_deletes_finished_jobs_for_that_user_and_kind(self):
        async with async_session() as db:
            user = User(telegram_id=7008)
            db.add(user)
            await db.commit()
            await db.refresh(user)
            user_id = user.id
            for job_id, state, kind in (("done-stt", "done", "stt"), ("active-stt", "queued", "stt"), ("done-tts", "done", "tts")):
                db.add(ProcessingJob(
                    id=job_id, user_id=user_id, kind=kind, state=state, title=job_id,
                    progress=100 if state == "done" else 0, message="",
                    payload_json="{}", result_json="{}",
                ))
            await db.commit()

        self.assertEqual(await delete_finished_jobs("stt", user_id), 1)
        self.assertIsNone(await job_status("done-stt", user_id, "stt"))
        self.assertIsNotNone(await job_status("active-stt", user_id, "stt"))
        self.assertIsNotNone(await job_status("done-tts", user_id, "tts"))

    async def test_cancelled_queued_job_never_runs(self):
        class Provider:
            api_keys = ["test"]

        queue = STTQueue(Provider())
        job = STTJob(user_id=3, source_file_id=4, title="نمونه", folder_id=None, id="cancel-me")
        queue.statuses[job.id] = {
            "id": job.id, "user_id": 3, "source_file_id": 4, "title": job.title,
            "state": "queued", "message": "منتظر نوبت", "progress": 0,
            "created_at": "2026-01-01T00:00:00",
        }
        queue.controls[job.id] = False
        result = queue.cancel(job.id, 3)
        self.assertEqual(result["state"], "cancelled")
        self.assertTrue(queue.controls[job.id])

    async def test_direct_stt_uses_private_message_without_creating_library_files(self):
        from sqlalchemy import select
        async with async_session() as db:
            user = User(telegram_id=889900)
            db.add(user)
            await db.commit()
        message = SimpleNamespace(chat=SimpleNamespace(id=user.telegram_id), voice=SimpleNamespace(
            mime_type="audio/ogg", duration=12), video=None, video_note=None)

        async def download(original, file_name):
            self.assertIs(original, message)
            Path(file_name).write_bytes(b"OggS sample")
            return file_name

        client = SimpleNamespace(get_messages=AsyncMock(return_value=message), download_media=download,
                                 send_document=AsyncMock())
        queue = STTQueue(GeminiSTTProvider([]))
        job = STTJob(user.id, 0, "صدا", None, private_message_id=321, telegram_id=user.telegram_id,
                     output_mode="temporary", bot_review={"source_id": 321})
        with (
            patch("app.stt_pipeline.speech_review.offer", new_callable=AsyncMock) as offer,
            patch("app.stt.settings.transcribe_api_key", SecretStr("worker-test")),
            patch("app.stt.telegram.tg_client", client),
            patch("app.stt_pipeline.transcribe_file", new_callable=AsyncMock, return_value="متن کامل."),
        ):
            try:
                await queue.enqueue(job)
                await queue.queue.join()
            finally:
                await queue.stop()
        offer.assert_awaited_once_with(job, "stt", client.send_document.return_value)
        client.get_messages.assert_awaited_once_with(user.telegram_id, 321)
        self.assertEqual(client.send_document.await_args.args[0], user.telegram_id)
        self.assertEqual((await job_status(job.id, user.id, "stt"))["state"], "done")
        async with async_session() as db:
            self.assertIsNone(await db.scalar(select(File.id)))

    async def test_worker_segments_use_stable_ids_and_merge_in_source_order(self):
        parts = [Path(f"part-{index}.ogg") for index in range(4)]
        job_id = "1" * 32
        queue = STTQueue(GeminiSTTProvider([]))
        job = STTJob(3, 4, "صدا", None, id=job_id)
        queue.controls[job_id] = False
        status = {"worker_parts_started": 2}
        run = Transcription(queue, job, status, {"active": {}})
        with patch("app.stt_pipeline.transcribe_background", new_callable=AsyncMock) as transcribe:
            transcribe.side_effect = [part.stem for part in parts]
            text = await run.batch(parts, "audio/ogg", worker=True, background=True)
            first_calls = transcribe.await_args_list[:]
            transcribe.side_effect = [part.stem for part in parts]
            await run.batch(parts, "audio/ogg", worker=True, background=True)
            second_calls = transcribe.await_args_list[4:]

        self.assertEqual(text, "\n\n".join(part.stem for part in parts))
        self.assertEqual([call.kwargs["resume"] for call in first_calls], [True, True, False, False])
        self.assertEqual([call.args[3] for call in first_calls], [call.args[3] for call in second_calls])
        self.assertEqual(len({call.args[3] for call in first_calls}), 4)
        self.assertEqual(status["worker_parts_started"], 4)
        self.assertTrue(all(call.kwargs["resume"] for call in second_calls))

    async def test_worker_only_queue_uploads_long_voice_without_splitting(self):
        async with async_session() as db:
            user = User(telegram_id=778898)
            db.add(user)
            await db.flush()
            source = File(
                user_id=user.id, file_id="worker-source", file_unique_id="worker-source",
                channel_message_id=123, file_name="voice.ogg", file_size=11,
                mime_type="audio/ogg", file_type="audio", duration=960,
            )
            db.add(source)
            await db.flush()
            job = STTJob(user.id, source.id, "رونویسی", None, output_mode="temporary")
            await db.commit()

        async def download(_message, file_name, **kwargs):
            Path(file_name).write_bytes(b"OggS sample")
            return file_name

        telegram_client = SimpleNamespace(get_messages=AsyncMock(return_value=object()), download_media=download)
        queue = STTQueue(GeminiSTTProvider([]))
        with (
            patch("app.stt.settings.transcribe_api_key", SecretStr("worker-test")),
            patch("app.stt.telegram.tg_client", telegram_client),
            patch("app.stt_pipeline.supports_background_jobs", new_callable=AsyncMock, return_value=False),
            patch("app.stt_pipeline.split_long_media") as split,
            patch("app.stt_pipeline.transcribe_file", new_callable=AsyncMock, return_value="متن کامل.") as transcribe,
        ):
            try:
                await queue.enqueue(job)
                await queue.queue.join()
            finally:
                await queue.stop()

        split.assert_not_called()
        transcribe.assert_awaited_once()
        path, mime_type, key = transcribe.await_args.args
        self.assertEqual((path.suffix, mime_type, key), (".ogg", "audio/ogg", "worker-test"))
        result = await job_status(job.id, job.user_id, "stt")
        self.assertEqual((result["state"], result["content"]), ("done", "متن کامل."))

    async def test_pending_job_is_recovered_after_queue_restart(self):
        async with async_session() as db:
            user = User(telegram_id=778899)
            db.add(user)
            await db.commit()
            await db.refresh(user)
            user_id = user.id
        status = {
            "id": "recover-stt", "user_id": user_id, "source_file_id": 42,
            "title": "نمونه", "state": "transcribing", "message": "در حال تبدیل",
            "progress": 45, "created_at": "2026-10-15T10:00:00",
        }
        await create_job(
            job_id="recover-stt", user_id=user_id, kind="stt", title="نمونه",
            payload={"id": "recover-stt", "user_id": user_id, "source_file_id": 42,
                     "title": "نمونه", "folder_id": None, "prompt": "", "output_mode": "temporary",
                     "cleanup_source": True, "delete_telegram_source": False},
            status=status,
        )
        queue = STTQueue(GeminiSTTProvider([]))
        await queue._recover()
        recovered = queue.status("recover-stt", user_id)
        self.assertEqual(recovered["state"], "queued")
        self.assertEqual(recovered["output_mode"], "temporary")
        self.assertEqual(queue.queue.qsize(), 1)
        queued_job = await queue.queue.get()
        self.assertEqual((queued_job.id, queued_job.source_file_id), ("recover-stt", 42))
        self.assertEqual(queued_job.output_mode, "temporary")
        self.assertTrue(queued_job.cleanup_source)
        self.assertFalse(queued_job.delete_telegram_source)
        queue.queue.task_done()
        async with async_session() as db:
            persisted = await db.get(ProcessingJob, "recover-stt")
            self.assertEqual(persisted.state, "queued")


if __name__ == "__main__":
    unittest.main()
