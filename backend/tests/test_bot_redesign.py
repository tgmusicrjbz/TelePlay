"""Offline Telegram interaction regressions, with real ORM and fake transport."""

import asyncio
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock, Mock, patch

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

_tmp = tempfile.TemporaryDirectory()
os.environ.setdefault(
    "DATABASE_URL",
    f"sqlite+aiosqlite:///{(Path(_tmp.name) / 'redesign.sqlite').as_posix()}",
)
os.environ.setdefault("TELEGRAM_API_ID", "12345")
os.environ.setdefault("TELEGRAM_API_HASH", "test-hash")
os.environ.setdefault("TELEGRAM_BOT_TOKEN", "test-token")
os.environ.setdefault("TELEGRAM_STORAGE_CHANNEL_ID", "-1001234567890")
os.environ.setdefault("JWT_SECRET", "test-secret")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import speech_review, telegram
from app.bot_ui import Requests
from app.database import Base
from app.link_batch_reports import create_batch_report, list_batch_reports
from app.models import File, Folder, Playlist, PlaylistItem, ProcessingJob, User


def actions(markup):
    rows = markup.inline_keyboard
    assert all(0 < len(row) <= 2 for row in rows)
    values = [b.callback_data for row in rows for b in row if b.callback_data]
    assert all(len(value.encode()) <= 64 for value in values)
    return values


def panel(mid=1):
    return Obj(
        chat=Obj(id=111),
        id=mid,
        edit=AsyncMock(),
        edit_text=AsyncMock(),
        edit_reply_markup=AsyncMock(),
        reply=AsyncMock(),
        delete=AsyncMock(),
    )


class SpeechReportTests(unittest.IsolatedAsyncioTestCase):
    async def test_private_admin_history_is_explicit_and_never_collapses(self):
        telegram.build_clients()
        from app import bot
        from app.stt_diagnostics import snapshot
        from pyrogram.parser.html import HTML

        msg = panel()
        msg.from_user = Obj(id=111)
        msg.command = ["sttstatus", "#abcdef1234"]
        event = dict(at="2026-12-31T00:00:10", stage="Gemini <test>", part=1, reason="")
        item = snapshot(dict(id="abcdef1234", state="done", created_at="2026-12-31T00:00:00",
                             finished_at="2026-12-31T00:03:54.100"),
                        dict(events=[event], total=21, completed=21, audio=2498))
        with patch.object(bot.settings, "admin_users_str", "222"), patch.object(
            bot.stt_queue.processor, "recent", AsyncMock(return_value=[item]),
        ) as recent:
            await bot.stt_status_command(None, msg)
            msg.from_user.id = 222
            msg.chat.id = -100
            await bot.stt_status_command(None, msg)
            recent.assert_not_awaited()
            msg.reply.assert_not_awaited()
            msg.chat.id = 222
            await bot.stt_status_command(None, msg)
            text = msg.reply.await_args.args[0]
            self.assertNotIn("blockquote", text)
            parsed = await HTML(None).parse(text)
            self.assertIn("Gemini <test>", parsed["message"])
            self.assertIn("۳ دقیقه و ۵۴٫۱ ثانیه", parsed["message"])
            msg.command = ["sttstatus"]
            await bot.stt_status_command(None, msg)
            self.assertNotIn("Gemini", msg.reply.await_args.args[0])

    async def test_tts_admin_report_and_public_progress(self):
        telegram.build_clients()
        from app import bot
        from app.stt_diagnostics import public_speech_status, snapshot
        msg = panel()
        msg.from_user = Obj(id=111)
        status = dict(id="a123456789", state="synthesizing", progress=40,
                      created_at="2026-12-31T00:00:00")
        item = snapshot(status, dict(total=2, completed=1, audio=75, active={"2":"Gemini"}))
        with patch.object(bot.settings, "admin_users_str", "222"), patch.object(
            bot.tts_queue.processor, "recent", AsyncMock(return_value=[item]),
        ) as recent:
            await bot.tts_status_command(None, msg)
            msg.from_user.id = 222
            msg.chat.id = -10
            await bot.tts_status_command(None, msg)
            recent.assert_not_awaited()
            msg.chat.id = 222
            await bot.tts_status_command(None, msg)
            text = msg.reply.await_args.args[0]
            for label in ("زمان سپری‌شده:", "مدت صدا:", "شناسه:", "Gemini", "/ttsstatus a123456789"):
                self.assertIn(label, text)
        public = public_speech_status(status, tts=True)
        self.assertIn("۴۰٪", public)
        self.assertIn("▰▰▰▰▱", public)
        self.assertNotIn("شناسه", public)

    async def test_stt_progress_is_readable_in_telegram(self):
        from app.stt_diagnostics import format_report, public_speech_status, snapshot
        from pyrogram.parser.html import HTML

        status = dict(id="abc1234567", state="transcribing", progress=57,
                      created_at="2026-12-31T00:00:00")
        text = public_speech_status(status, tts=False)
        parsed = await HTML(None).parse(text)
        self.assertIn("📝 در حال تبدیل صدا به متن\nپیشرفت کل  ۵۷٪", parsed["message"])
        self.assertEqual(parsed["message"].count("▰"), 5)
        self.assertEqual(parsed["message"].count("▱"), 5)
        status["state"] = "downloading"
        report = format_report(snapshot(status, {"download": 80}))
        self.assertIn("دریافت فایل  <b>۸۰٪", report)
        self.assertNotIn("۵۷٪", report)
        for state in ("queued", "done", "cancelled", "error"):
            status["state"] = state
            self.assertNotIn("٪", public_speech_status(status, tts=False))
            self.assertNotIn("▰", format_report(snapshot(status, {})))

    async def test_live_status_groups_parallel_parts_and_hides_details_from_users(self):
        from app.stt_diagnostics import format_report, public_speech_status, snapshot

        status = dict(id="abc1234567", state="transcribing", progress=41, message="private-error",
                      created_at="2026-12-31T00:00:00")
        stage = "انتظار پاسخ مدل Gemini · gemini-4-hydrogen"
        info = snapshot(status, dict(total=21, completed=3, active={"4": stage, "5": stage}))
        text = format_report(info)
        self.assertEqual(text.count("gemini-4-hydrogen"), 1)
        self.assertIn("قطعه‌های ۴، ۵", text)
        self.assertNotIn("blockquote", text)
        for tts in (True, False):
            for state in ("error", "done", "transcribing", "synthesizing"):
                public = public_speech_status(dict(status, state=state), tts=tts)
                for value in ("private-error", status["id"], "قطعه", "Gemini", "blockquote"):
                    self.assertNotIn(value, public)


class BotRedesignTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        telegram.build_clients()
        from app import bot

        self.bot = bot
        # Use a fresh connection for every test, independent of import order
        # and any configured development database.
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        self.addAsyncCleanup(engine.dispose)
        self.sessions = async_sessionmaker(engine, expire_on_commit=False)
        self.addCleanup(patch.stopall)
        self.addAsyncCleanup(speech_review.stop)
        for module in (
            "bot",
            "bot_messages",
            "link_batch_reports",
            "processing_jobs",
            "speech_review",
        ):
            patch(f"app.{module}.async_session", self.sessions).start()
        patch.object(bot.settings, "auth_users_str", "").start()
        patch.object(bot.settings, "web_base_url", "https://example.test").start()
        patch.object(bot, "acknowledge_request", AsyncMock()).start()
        self.client = Obj(send_message=AsyncMock(), delete_messages=AsyncMock())
        self.user = Obj(id=111, first_name="کاربر", last_name=None, username=None)
        self.msg = panel()
        self.cb = Obj(message=self.msg, from_user=self.user, answer=AsyncMock())
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with self.sessions() as db:
            db.add(User(id=1, telegram_id=111))
            await db.flush()
            db.add(Folder(id=1, user_id=1, name="درس", is_default=True))
            db.add(Playlist(id=1, user_id=1, name="ترتیب"))
            await db.flush()
            for fid in (1, 2):
                db.add(
                    File(
                        user_id=1,
                        id=fid,
                        folder_id=1,
                        file_id=str(fid),
                        file_unique_id=str(fid),
                        file_name=f"جلسه {fid}.mp3",
                        file_size=345,
                        file_type="audio",
                        channel_message_id=fid,
                        description="متن" * 250,
                    )
                )
            await db.flush()
            db.add_all(
                [PlaylistItem(playlist_id=1, file_id=i, position=i) for i in (1, 2)]
            )
            await db.commit()
        self.bot.cancel_request(111, 111)
        self.bot.panel_history.clear()
        await self.bot.load_user_ui_state(111, force=True)

    async def press(self, data):
        self.cb.data = data
        await self.bot.handle_callback(self.client, self.cb)

    async def test_admin_can_allow_a_telegram_id(self):
        msg = Obj(from_user=self.user, command=["adduser", "۲۲۲"])
        with patch.object(self.bot.settings, "admin_users_str", "333"), \
                patch.object(self.bot, "reply_to_request", AsyncMock()), patch.object(telegram, "tg_client", None):
            await self.bot.add_user_command(self.client, msg)
            async with self.sessions() as db:
                self.assertIsNone(await db.scalar(select(User).where(User.telegram_id == 222)))
            msg.from_user = Obj(id=333)
            await self.bot.add_user_command(self.client, msg)
            async with self.sessions() as db:
                user = await db.scalar(select(User).where(User.telegram_id == 222))
                self.assertTrue(user.is_active)
                user.is_active = False
                user.display_name = "alias"
                await db.commit()
            await self.bot.add_user_command(self.client, msg)
            async with self.sessions() as db:
                user = await db.scalar(select(User).where(User.telegram_id == 222))
                self.assertTrue(user.is_active)
                self.assertEqual(user.display_name, "alias")
            update = Obj(from_user=Obj(id=222), command=["start"], stop_propagation=Mock())
            await self.bot.check_auth(self.client, update)
            update.stop_propagation.assert_not_called()

    async def test_minimal_home_tools_settings_and_inbox(self):
        await self.press("home")
        markup = self.msg.edit.await_args.kwargs["reply_markup"]
        self.assertEqual(sum(map(len, markup.inline_keyboard)), 7)
        self.assertTrue(
            {"tts_menu:home", "stt_start", "search_choose"}.issubset(actions(markup))
        )
        self.assertIn("bot_quick_tools", actions(markup))
        self.assertEqual(
            self.bot.inbox_button(111).web_app.url, "https://example.test/?bot_inbox=1"
        )
        self.assertEqual(
            markup.inline_keyboard[0][0].web_app.url, "https://example.test/"
        )
        for action in (
            "bot_quick_tools",
            "browse",
            "recent",
            "bot_settings",
            "prefs:save",
            "review:app",
            "review:auto",
            "prefs:link",
            "prefs:account",
            "prefs:voice",
            "show_help",
            "help:caption",
        ):
            await self.press(action)
            actions(self.msg.edit.await_args.kwargs["reply_markup"])
        await self.press("tts_menu:home")
        self.assertEqual(
            len(actions(self.msg.edit_text.await_args.kwargs["reply_markup"])), 4
        )
        self.assertFalse(await self.bot.app_review_only_for(111))

    async def test_stt_cancel_and_expiry_do_not_consume_upload(self):
        for cancel in (True, False):
            await self.press("stt_mode:temporary")
            if cancel:
                await self.press("home")
            else:
                self.bot.stt_deadlines[111] = 0
            media = Obj(from_user=self.user, caption="", stop_propagation=Mock())
            with patch.object(self.bot, "stt_command", AsyncMock()) as stt:
                await self.bot.handle_pending_stt_media(self.client, media)
                stt.assert_not_awaited()
            media.stop_propagation.assert_not_called()

    async def test_filter_draft_and_message_local_search(self):
        self.bot.search_queries[111] = "جلسه"
        await self.bot.render_search_results(self.msg, 111)
        await self.press("search_refine")
        await self.press("search_filter_toggle:audio")
        self.assertFalse(self.bot.search_filters[111])
        await self.press("search_filter_apply")
        self.assertEqual(self.bot.search_filters[111], {"audio"})
        await self.press("openfile:1")
        self.assertIn(
            "fulltext:1:0", actions(self.msg.edit.await_args.kwargs["reply_markup"])
        )
        self.bot.search_queries[111] = "جدید"
        await self.bot.render_search_results(panel(2), 111)
        await self.press("search:0")
        self.assertIn("جلسه", self.msg.edit.await_args.args[0])

    async def test_snapshot_and_double_click(self):
        self.bot.batch_selections[111] = {1}
        await self.press("batch_delete")
        token = actions(self.msg.edit.await_args.kwargs["reply_markup"])[0]
        self.bot.batch_selections[111] = {2}
        await self.press(token)
        self.bot.batch_selections[111] = {1}
        await self.press(token)
        async with self.sessions() as db:
            self.assertEqual(len((await db.scalars(select(File))).all()), 2)
        await self.press("batch_edit_apply:desc_clear")
        confirm = actions(self.msg.edit.await_args.kwargs["reply_markup"])[0]
        await self.press(confirm)
        async with self.sessions() as db:
            self.assertIsNone((await db.get(File, 1)).description)
            self.assertIsNotNone((await db.get(File, 2)).description)

    async def test_shuffle_preserves_positions_and_default_folder_is_protected(self):
        with patch.object(self.bot, "send_playlist_media", AsyncMock()) as send:
            await self.press("plshuffle:1")
            send.assert_awaited_once()
        await self.press("confirmdelfolder:1:delete")
        async with self.sessions() as db:
            self.assertIsNotNone(await db.get(Folder, 1))
            self.assertEqual(
                list(
                    await db.scalars(
                        select(PlaylistItem.position).order_by(PlaylistItem.file_id)
                    )
                ),
                [1, 2],
            )

    async def test_group_quality_and_private_claims(self):
        self.bot.pending_link_quality["test"] = dict(
            telegram_id=222,
            requester_id=111,
            chat_id=-456,
            created_at=datetime.now(timezone.utc),
        )
        self.msg.chat.id = -456
        self.user.id = 222
        await self.press("link_quality:test:720")
        self.assertIn("test", self.bot.pending_link_quality)
        self.user.id = 111
        await self.press("link_quality:test:cancel")
        self.assertNotIn("test", self.bot.pending_link_quality)
        requests = Requests()
        key = requests.add(111, 111, "send", 17, panel=31)
        self.assertIsNone(requests.claim(key, 222, 111, "send", 31))
        self.assertIsNone(requests.claim(key, 111, 111, "send", 33))
        self.assertEqual(requests.claim(key, 111, 111, "send", 31), 17)
        self.assertIsNone(requests.claim(key, 111, 111, "send", 31))

    async def test_muted_reports_remain_in_app(self):
        with patch.object(telegram, "tg_client", self.client):
            await create_batch_report(
                "m" * 32, 1, 111, [], [{"title": "Test"}], notify=False
            )
        self.client.send_message.assert_not_awaited()
        self.assertTrue((await list_batch_reports(1))[0]["muted"])

    async def test_group_prompt_is_bound_to_sender_and_reply(self):
        msg = Obj(
            chat=Obj(id=-42), from_user=Obj(id=111), text="نام", stop_propagation=Mock()
        )
        waiter = asyncio.create_task(
            self.bot.wait_for_input(self.client, -42, 111, panel(88), timeout=1)
        )
        await asyncio.sleep(0)
        await self.bot.collect_input(self.client, msg)
        msg.reply_to_message_id = 88
        msg.from_user.id = 112
        await self.bot.collect_input(self.client, msg)
        msg.stop_propagation.assert_not_called()
        msg.from_user.id = 111
        await self.bot.collect_input(self.client, msg)
        self.assertEqual(await waiter, (msg, None))

    async def test_private_links_require_separate_publish_and_revoke(self):
        source = Obj(audio=Obj(file_unique_id="1"))
        message = Obj(
            reply_to_message=source,
            from_user=self.user,
            command=["link"],
            chat=Obj(id=111, type=self.bot.enums.ChatType.PRIVATE),
        )
        with (
            patch.object(
                self.bot, "reply_to_request", AsyncMock(return_value=panel())
            ) as reply,
            patch.object(self.bot, "consume_file_link_quota", AsyncMock()),
        ):
            await self.bot._process_replied_file_link(self.client, message)
        self.assertIn("sharefile:1", actions(reply.await_args.kwargs["reply_markup"]))
        await self.press("sharefile:1")
        publish = actions(self.msg.edit.await_args.kwargs["reply_markup"])[0]
        async with self.sessions() as db:
            self.assertIsNone((await db.get(File, 1)).public_hash)
        await self.press(publish)
        await self.press("unsharefile:1")
        revoke = actions(self.msg.edit.await_args.kwargs["reply_markup"])[0]
        async with self.sessions() as db:
            self.assertTrue((await db.get(File, 1)).public_hash)
        await self.press(revoke)
        await self.press(publish)
        async with self.sessions() as db:
            self.assertIsNone((await db.get(File, 1)).public_hash)

    async def test_cancel_respects_channel_preference(self):
        async with self.sessions() as db:
            (await db.get(User, 1)).delete_storage_files = False
            file = await db.get(File, 1)
            file.pending_review = file.is_hidden = True
            await db.commit()
        with patch.object(
            self.bot, "delete_from_storage_channel", AsyncMock()
        ) as purge:
            await self.press("saveedit:cancel:1")
            await self.press("saveedit:confirmcancel:1")
            purge.assert_not_awaited()
        async with self.sessions() as db:
            self.assertIsNone(await db.get(File, 1))

    async def test_tts_requires_a_current_reply(self):
        message = Obj(
            from_user=self.user, reply_to_message_id=1, stop_propagation=Mock()
        )
        with patch.object(self.bot, "tts_command", AsyncMock()) as speak:
            await self.press("tts_menu:home")
            await self.press("home")
            await self.bot.tts_reply(self.client, message)
            speak.assert_not_awaited()
            await self.press("tts_menu:home")
            await self.bot.tts_reply(self.client, message)
            await self.bot.tts_reply(self.client, message)
            speak.assert_awaited_once()

    async def test_batch_confirm_only_acts_on_pending_files(self):
        from datetime import timedelta

        self.bot.upload_batches["burst"] = (
            111,
            [1, 2],
            datetime.now(timezone.utc) + timedelta(hours=1),
        )
        async with self.sessions() as db:
            file = await db.get(File, 1)
            file.pending_review = file.is_hidden = True
            await db.commit()
        await self.press("savebatch:list:burst")
        self.assertIn(
            "review_one:1", actions(self.msg.edit.await_args.kwargs["reply_markup"])
        )
        await self.press("savebatch:done:burst")
        self.assertIn("۱ فایل", self.msg.edit.await_args.args[0])
        async with self.sessions() as db:
            self.assertFalse((await db.get(File, 1)).is_hidden)
        self.assertNotIn("burst", self.bot.upload_batches)

    async def test_folder_confirmation_checks_the_current_contents(self):
        async with self.sessions() as db:
            db.add(Folder(id=2, user_id=1, name="دوم"))
            await db.commit()
        await self.press("delfolder:2")
        delete = actions(self.msg.edit.await_args.kwargs["reply_markup"])[1]
        async with self.sessions() as db:
            (await db.get(File, 1)).folder_id = 2
            await db.commit()
        await self.press(delete)
        async with self.sessions() as db:
            self.assertIsNotNone(await db.get(Folder, 2))
        await self.press("delfolder:2")
        keep = actions(self.msg.edit.await_args.kwargs["reply_markup"])[0]
        await self.press(keep)
        async with self.sessions() as db:
            self.assertIsNone(await db.get(Folder, 2))
            self.assertIsNone((await db.get(File, 1)).folder_id)

    async def test_group_remove_is_reversible_and_keeps_the_original(self):
        from app.models import GroupCabinet, GroupCabinetItem

        async with self.sessions() as db:
            db.add(GroupCabinet(id=1, chat_id=-55))
            await db.flush()
            db.add(GroupCabinetItem(cabinet_id=1, file_id=1, added_by_user_id=1))
            await db.commit()
        with (
            patch.object(self.bot, "is_group_manager", AsyncMock(return_value=True)),
            patch.object(self.bot, "is_connected_group", AsyncMock(return_value=True)),
        ):
            self.msg.chat = Obj(id=-55, title="گروه")
            await self.press("gcremove:1:0")
            self.msg.chat = Obj(id=111)
            remove = actions(
                self.client.send_message.await_args.kwargs["reply_markup"]
            )[0]
            await self.press(remove)
            async with self.sessions() as db:
                self.assertIsNone(await db.scalar(select(GroupCabinetItem)))
                self.assertIsNotNone(await db.get(File, 1))
            restore = actions(self.msg.edit.await_args.kwargs["reply_markup"])[0]
            await self.press(restore)
            async with self.sessions() as db:
                self.assertEqual((await db.scalar(select(GroupCabinetItem))).file_id, 1)

    async def test_group_tool_requires_direct_reply(self):
        self.msg.chat = Obj(id=-55)
        self.msg.reply.return_value = panel(42)
        with (
            patch.object(self.bot, "is_connected_group", AsyncMock(return_value=True)),
            patch.object(self.bot, "group_tts_command", AsyncMock()) as speak,
        ):
            await self.press("grpmenu:tts")
            answer = Obj(text="سلام", chat=self.msg.chat, from_user=self.user)
            await self.bot.handle_pending_group_action(self.client, answer)
            speak.assert_not_awaited()
            answer.reply_to_message_id = 42
            await self.bot.handle_pending_group_action(self.client, answer)
            speak.assert_awaited_once()

    async def test_drawer_search_distinguishes_destinations(self):
        async with self.sessions() as db:
            db.add_all(
                [
                    Folder(user_id=1, id=i, name=f"گروه {i}", parent_id=1)
                    for i in range(2, 20)
                ]
            )
            await db.commit()
        await self.press("storage_target:0")
        self.assertIn(
            "drawer_find:0", actions(self.msg.edit.await_args.kwargs["reply_markup"])
        )
        query = Obj(text="گروه 12", delete=AsyncMock())
        with patch.object(
            self.bot, "wait_for_input", AsyncMock(return_value=(query, None))
        ):
            for fid, expected in ((0, "storage_set:12"), (1, "saveedit:to:1:12")):
                await self.press(f"drawer_find:{fid}")
                self.assertIn(
                    expected, actions(self.msg.edit.await_args.kwargs["reply_markup"])
                )

    async def test_five_queued_files_collapse_in_all_three_modes(self):
        for mode in ("app", "review", "auto"):
            queue = asyncio.Queue()
            self.bot.upload_message_queues[111] = queue
            statuses = [panel(i + 30) for i in range(5)]
            for i, status in enumerate(statuses):
                message = Obj(id=i + 1, chat=Obj(id=111), from_user=self.user)
                await queue.put(
                    (self.client, message, None if mode == "app" else status)
                )
            files = [Obj(id=i + 1, pending_review=mode != "auto") for i in range(5)]
            self.client.delete_messages.reset_mock()
            self.client.send_message.reset_mock()
            with (
                patch.object(
                    self.bot, "_handle_file_impl", AsyncMock(side_effect=files)
                ),
                patch.object(self.bot, "reply_to_request", AsyncMock()) as reply,
                patch.object(self.bot, "show_upload_batch", AsyncMock()) as show,
            ):
                worker = asyncio.create_task(self.bot._process_upload_queue(111))
                try:
                    await asyncio.wait_for(queue.join(), timeout=4)
                    if mode == "app":
                        reply.assert_awaited_once()
                        self.assertIn("۵ ورودی", reply.await_args.args[1])
                        self.client.delete_messages.assert_not_awaited()
                    else:
                        await asyncio.sleep(1.4)
                        self.client.delete_messages.assert_awaited_once()
                        if mode == "auto":
                            self.assertIn(
                                "۵ فایل", statuses[-1].edit.await_args.args[0]
                            )
                            self.assertEqual(
                                self.client.delete_messages.await_args.args[1],
                                [30, 31, 32, 33],
                            )
                        else:
                            show.assert_awaited_once()
                            batch = self.bot.upload_batches.pop(show.await_args.args[1])
                            self.assertEqual(batch[1], [1, 2, 3, 4, 5])
                finally:
                    worker.cancel()
                    await asyncio.gather(worker, return_exceptions=True)

    async def test_unknown_drawer_keeps_warning_and_actual_path(self):
        async with self.sessions() as db:
            file = await db.get(File, 1)
            await self.bot.render_media_receipt(
                self.msg, file, db, 111, False, False, "", "ناشناخته", ""
            )
            self.assertIn("درس", self.msg.edit.await_args.args[0])
            self.assertIn("پیدا نشد", self.msg.edit.await_args.args[0])
            self.assertTrue(file._keep_bot_receipt)

    async def test_retry_preserves_other_failed_items_and_current_notification_mode(
        self,
    ):
        import json

        from app.models import BotUserState, ProcessingJob

        payload = dict(
            url="https://youtu.be/abcdefghijk",
            user_id=1,
            telegram_id=111,
            requester_telegram_id=111,
        )
        async with self.sessions() as db:
            db.add(
                ProcessingJob(
                    id="failed",
                    kind="link",
                    state="error",
                    user_id=1,
                    payload_json=json.dumps(payload),
                )
            )
            (await db.get(BotUserState, 1)).link_notify_enabled = False
            await db.commit()
        self.bot.claimed_link_retries.discard("failed")
        self.msg.reply_markup = self.bot.keyboard(
            [self.bot.button("اول", "link_retry:failed")],
            [self.bot.button("دوم", "link_retry:other")],
        )
        with (
            patch.object(self.bot.link_importer, "enqueue", AsyncMock()) as enqueue,
            patch("app.link_batch_reports.create_batch_report", AsyncMock()) as report,
        ):
            await self.press("link_retry:failed")
            await self.press("link_retry:failed")
            enqueue.assert_awaited_once()
            self.assertFalse(report.await_args.kwargs["notify"])
            markup = self.msg.edit_reply_markup.await_args.args[0]
            self.assertEqual(actions(markup), ["link_retry:other"])

    async def offer_speech(
        self, kind="stt", *, auto=False, note=False, explicit=None, existing=False
    ):
        self.client.edit_message_text = AsyncMock()
        self.client.send_message.return_value = self.msg
        patch.object(telegram, "tg_client", self.client).start()
        src = Obj(
            file_unique_id="1" if existing else "input",
            file_name="درس.txt" if kind == "tts" else "درس.ogg",
            file_id="input",
            mime_type="text/plain" if kind == "tts" else "audio/ogg",
            file_size=10,
        )
        out = Obj(
            file_unique_id="output",
            file_id="output",
            mime_type="audio/ogg" if kind == "tts" else "text/markdown",
            file_size=32,
        )
        original = Obj(
            chat=self.msg.chat, id=90, copy=AsyncMock(return_value=Obj(id=590))
        )
        delivered = Obj(
            chat=self.msg.chat, id=91, copy=AsyncMock(return_value=Obj(id=591))
        )
        setattr(original, "document" if kind == "tts" else "voice", src)
        setattr(delivered, "voice" if kind == "tts" else "document", out)
        self.client.get_messages = AsyncMock(
            side_effect=lambda uid, mid: {90: original, 91: delivered}[mid]
        )
        descriptor = speech_review.review_options(
            {"mode": explicit},
            {"speech_timeout_save": auto},
            source=None if note else original,
            media=None if note else src,
            note=note,
        )
        job = Obj(
            id="a" * 32,
            user_id=1,
            telegram_id=111,
            bot_review=descriptor,
            text="متن اولیه",
            folder_id=1,
            output_metadata={"tags": ["نمونه"]},
            title="آزمون",
        )
        async with self.sessions() as db:
            db.add(
                ProcessingJob(
                    id=job.id,
                    kind=kind,
                    state="done",
                    user_id=1,
                    payload_json=json.dumps({"text": "متن اولیه"}),
                    result_json=json.dumps({"content": "رونویسی"}),
                )
            )
            await db.commit()
        self.review_key = "sr_" + job.id
        await speech_review.offer(job, kind, delivered)
        return actions(self.client.send_message.await_args.kwargs["reply_markup"])

    async def test_stt_inbox_owner_can_decline_text_then_save_audio(self):
        from app.routers.bot_inbox import decide_speech, SpeechDecision, speech_items
        from fastapi import HTTPException
        yes, _ = await self.offer_speech()
        user = Obj(id=1, telegram_id=111)
        skip = SpeechDecision(stage="out", choice="no")
        async with self.sessions() as db:
            entries = await speech_items(db, user)
            self.assertEqual([e["stage"] for e in entries], ["out"])
            self.assertNotIn("uid", entries[0])
            self.assertTrue(entries[0]["ask_source"])
        with self.assertRaises(HTTPException):
            await decide_speech(self.review_key, skip, Obj(id=2, telegram_id=333))
        await decide_speech(self.review_key, skip, user)
        await self.press(yes)
        with self.assertRaises(HTTPException):
            await decide_speech(self.review_key, skip, user)
        async with self.sessions() as db:
            self.assertEqual((await speech_items(db, user))[0]["stage"], "src")
        result = await decide_speech(self.review_key, SpeechDecision(stage="src", choice="yes"), user)
        self.assertFalse(result["failed"])
        async with self.sessions() as db:
            self.assertFalse(await speech_items(db, user))
            self.assertIsNotNone(await db.scalar(select(File).where(File.file_unique_id=="input")))
            self.assertIsNone(await db.scalar(select(File).where(File.file_unique_id=="output")))
        self.client.get_messages.assert_awaited_once_with(111, 90)

    async def test_stt_inbox_can_save_markdown_then_skip_in_bot(self):
        from app.routers.bot_inbox import decide_speech, SpeechDecision
        await self.offer_speech()
        result = await decide_speech(self.review_key, SpeechDecision(stage="out", choice="yes"),
                                     Obj(id=1, telegram_id=111))
        self.assertFalse(result["failed"])
        _, skip = actions(self.client.edit_message_text.await_args.kwargs["reply_markup"])
        await self.press(skip)
        async with self.sessions() as db:
            file = await db.scalar(select(File).where(File.file_unique_id=="output"))
            self.assertTrue(file.file_name.endswith(".md"))
            self.assertIsNone(await db.scalar(select(File).where(File.file_unique_id=="input")))

    async def test_stt_output_then_input_in_same_panel(self):
        yes, _no = await self.offer_speech()
        self.assertIn(":out:", yes)
        self.assertIn("۵ دقیقه", self.client.send_message.await_args.kwargs["text"])
        self.assertEqual(
            self.client.send_message.await_args.kwargs["reply_to_message_id"], 91
        )
        self.user.id = 999
        await self.press(yes)
        self.user.id = 111
        self.msg.id = 2
        await self.press(yes)
        self.msg.id = 1
        self.client.get_messages.assert_not_awaited()
        await self.press(yes)
        await self.press(yes)
        edit = self.client.edit_message_text.await_args
        self.assertEqual(edit.args[:2], (111, 1))
        approve, skip = actions(edit.kwargs["reply_markup"])
        self.assertIn(":src:", approve)
        await self.press(skip)
        async with self.sessions() as db:
            saved = await db.scalar(select(File).where(File.file_unique_id == "output"))
            self.assertEqual(
                (saved.file_type, saved.folder_id, saved.search_text),
                ("text", 1, "رونویسی"),
            )
            self.assertEqual(json.loads(saved.tags_json), ["نمونه"])
            self.assertIsNone(await db.get(ProcessingJob, self.review_key))
        self.client.get_messages.assert_awaited_once_with(111, 91)

    async def test_tts_decline_output_and_save_document(self):
        _yes, no = await self.offer_speech("tts")
        await self.press(no)
        approve, _skip = actions(
            self.client.edit_message_text.await_args.kwargs["reply_markup"]
        )
        await self.press(approve)
        await self.press(approve)
        self.client.get_messages.assert_awaited_once_with(111, 90)
        async with self.sessions() as db:
            saved = await db.scalar(select(File).where(File.file_unique_id == "input"))
            self.assertEqual(
                (saved.file_name, saved.search_text), ("درس.txt", "متن اولیه")
            )
            self.assertEqual(len((await db.scalars(select(File))).all()), 3)

    async def test_tts_text_source_saved_without_command(self):
        await self.offer_speech("tts", note=True, explicit="temporary")
        approve, _skip = actions(
            self.client.send_message.await_args.kwargs["reply_markup"]
        )
        self.assertIn(":src:", approve)
        self.client.send_message.return_value = Obj(id=152)
        await self.press(approve)
        self.assertEqual(self.client.send_message.await_args.args[1], "متن اولیه")
        async with self.sessions() as db:
            file = await db.scalar(select(File).where(File.file_id == "text:152"))
            self.assertEqual(file.search_text, "متن اولیه")

    async def test_two_unanswered_questions_close_automatically(self):
        with patch.object(speech_review, "TIMEOUT", 0):
            await self.offer_speech()
            for _ in range(2):
                timer = speech_review._timers.get(self.review_key)
                if timer:
                    await asyncio.wait_for(timer, timeout=5)
        self.assertNotIn(self.review_key, speech_review._timers)
        self.assertEqual(self.client.edit_message_text.await_count, 2)
        final = self.client.edit_message_text.await_args.kwargs
        self.assertIsNone(final["reply_markup"])
        self.assertEqual(final["text"].count("مهلت تموم شد"), 2)
        self.client.get_messages.assert_not_awaited()

    async def test_missing_result_does_not_skip_original_question(self):
        yes, _ = await self.offer_speech()
        self.client.get_messages.side_effect = None
        self.client.get_messages.return_value = None
        with self.assertLogs("app.speech_review", level="ERROR"):
            await self.press(yes)
        view = self.client.edit_message_text.await_args.kwargs
        self.assertIn("ذخیره نشد", view["text"])
        self.assertIn("فایل اصلی", view["text"])
        _, no = actions(view["reply_markup"])
        await self.press(no)
        self.assertIsNone(
            self.client.edit_message_text.await_args.kwargs["reply_markup"]
        )

    async def test_explicit_tts_mode_survives_reply_and_voice_controls(self):
        self.bot.arm_tts_prompt(111, self.msg, "temporary")
        await self.press("tts_menu:speed")
        await self.press("tts_speed:1")
        message = Obj(
            from_user=self.user,
            reply_to_message_id=1,
            stop_propagation=Mock(),
            document=Obj(),
            caption="[ذخیره]",
        )
        with patch.object(self.bot, "tts_command", AsyncMock()) as speak:
            await self.bot.tts_reply(self.client, message)
            speak.assert_awaited_once_with(
                self.client, message, output_mode="temporary"
            )
            message.stop_propagation.assert_not_called()

    async def test_timeout_after_restart_saves_only_opted_in_output(self):
        await self.offer_speech("tts", auto=True)
        await speech_review.stop()
        await speech_review.recover()
        self.assertIn(self.review_key, speech_review._timers)
        with patch.object(speech_review, "time", Obj(time=lambda: 10000000000)):
            await speech_review.decide(self.client, self.review_key, "out")
        self.assertIn(self.review_key, speech_review._timers)
        with patch.object(speech_review, "time", Obj(time=lambda: 10000000400)):
            await speech_review.decide(self.client, self.review_key, "src")
        self.client.get_messages.assert_awaited_once_with(111, 91)
        async with self.sessions() as db:
            self.assertIsNone(await db.get(ProcessingJob, self.review_key))
            self.assertIsNotNone(
                await db.scalar(select(File).where(File.file_unique_id == "output"))
            )

    async def test_default_timeout_does_not_save_late_taps(self):
        yes, _no = await self.offer_speech()
        with patch.object(speech_review, "time", Obj(time=lambda: 10000000000)):
            await self.press(yes)
        self.assertIn("مهلت", self.client.edit_message_text.await_args.kwargs["text"])
        await speech_review.cancel(self.client, 111)
        self.client.get_messages.assert_not_awaited()
        self.assertIsNone(
            self.client.edit_message_text.await_args.kwargs["reply_markup"]
        )
        async with self.sessions() as db:
            self.assertIsNone(await db.get(ProcessingJob, self.review_key))

    async def test_pending_text_note_is_not_offered_again(self):
        async with self.sessions() as db:
            note = await db.get(File, 1)
            note.file_type = "text"
            note.search_text = "متن اولیه"
            note.is_hidden = note.pending_review = True
            await db.commit()
        _, no = await self.offer_speech("tts", note=True)
        await self.press(no)
        view = self.client.edit_message_text.await_args.kwargs
        self.assertIn("صف بررسی", view["text"])
        self.assertIsNone(view["reply_markup"])

    async def test_existing_source_has_no_second_question(self):
        _yes, no = await self.offer_speech(existing=True)
        await self.press(no)
        self.assertIsNone(
            self.client.edit_message_text.await_args.kwargs["reply_markup"]
        )
        self.assertIn("از قبل", self.client.edit_message_text.await_args.kwargs["text"])

    async def test_speech_shortcuts_and_timeout_preference(self):
        await self.press("stt_start")
        self.assertEqual(self.bot.pending_stt_modes[111], "ask")
        await self.press("stt_task:summary")
        self.assertEqual(self.bot.pending_stt_inline_prompts[111], "خلاصه کن")
        await self.press("prefs:voice")
        self.assertNotIn(111, self.bot.pending_stt_modes)
        await self.press("tts_output:save")
        async with self.sessions() as db:
            self.assertTrue(
                self.bot.load_tts_settings(await db.get(User, 1))["speech_timeout_save"]
            )
