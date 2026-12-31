"""Focused database tests for folder deletion and text preview."""
import os
import io
import sys
import asyncio
import hashlib
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, PropertyMock, patch

_temp = tempfile.TemporaryDirectory()
_library_url = f"sqlite+aiosqlite:///{(Path(_temp.name) / 'library.sqlite').as_posix()}"
os.environ.setdefault("DATABASE_URL", _library_url)
os.environ["TELEGRAM_API_ID"] = "12345"
os.environ["TELEGRAM_API_HASH"] = "test-hash"
os.environ["TELEGRAM_BOT_TOKEN"] = "test-token"
os.environ["TELEGRAM_STORAGE_CHANNEL_ID"] = "-1001234567890"
os.environ["JWT_SECRET"] = "test-secret"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException
from starlette.datastructures import Headers, UploadFile
from starlette.requests import Request
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.orm import selectinload
from sqlalchemy.pool import NullPool

from app.database import Base, async_session
from app.models import AuthSession, BotUserState, ErrorLog, File, Folder, Pack, PackItem, Playlist, PlaylistItem, ProcessingJob, SecurityEvent, SourceMonitor, TTSUsage, User, WatchProgress
from app.config import _session_values
from app.monitoring import TelegramMonitorClientPool, _matches, settings as monitor_settings, source_monitor_service, telegram_monitor_pool
from app.routers.auth import _require_telegram_two_factor, _session_for_device, password_login, password_register, update_credentials
from app.account_security import encrypt_secret, new_totp_secret, totp_code
from app.routers.accounts import admin_error_logs, admin_health, delete_tag_definition, delete_tag_definitions_batch, export_account_data, get_saved_filters, get_tag_settings, import_account_data, remove_authorized_user, report_client_error, resolve_admin_error, update_saved_filters, update_tag_settings
from app.stt import consume_stt_quota
from app.downloader import link_importer
from app.routers.files import (
    batch_update_files,
    delete_file,
    get_activity,
    get_offline_manifest,
    get_player_state,
    playback_history,
    playback_recommendations,
    save_player_state,
    save_offline_manifest,
    set_text_first_mode,
    share_file,
    list_public_shares,
    revoke_public_shares,
    PublicShareRevokeBatch,
    get_storage_stats,
    get_text_preview,
    image_neighbors,
    list_files,
    send_files_to_telegram,
    update_file,
    update_file_description,
    update_text_content,
    upload_file,
    SendToTelegramRequest,
    TextFirstUpdate,
    TextContentUpdate,
    OfflineManifestUpdate,
)
from app.routers.folders import delete_folder_contents, list_folders, update_folder
from app.routers.delivery import MonitorPayload, _require_monitor_access, _validate_monitor_payload
from app.routers.streaming import public_share_info, stored_message_response, unlock_public_share
from app.routers.playlists import add_playlist_items, create_playlist, reorder_playlist, shuffle_playlist, update_playlist
from app.routers.packs import create_pack, get_pack, remove_pack_item, reorder_pack
from app.schemas import BatchFileUpdate, CredentialsUpdate, FileDescriptionUpdate, FileUpdate, FolderUpdate, PackCreate, PackReorder, PasswordLoginRequest, PasswordRegisterRequest, PlayerStateUpdate, PlaylistAddItems, PlaylistCreate, PlaylistReorder, PlaylistUpdate, PublicShareCreate, PublicShareUnlock, SavedFilter, SavedFiltersUpdate, TagBatchDelete, TagDefinition, TagSettingsUpdate
from app.telegram import configure_main_client, start_one_client
from app import telegram


# Discovery can import app.database before this file. Keep schema resets on a
# private database, including sessions opened by imported routers and workers.
engine = create_async_engine(_library_url, poolclass=NullPool)
_session_binding = patch.dict(async_session.kw, bind=engine)


@event.listens_for(engine.sync_engine, "connect")
def _configure_temp_sqlite(connection, _record):
    # Only this disposable database can skip disk flushes during schema resets.
    cursor = connection.cursor()
    cursor.execute("PRAGMA synchronous = OFF")
    cursor.close()


def setUpModule():
    _session_binding.start()


def tearDownModule():
    _session_binding.stop()


class LibraryOperationsTests(unittest.IsolatedAsyncioTestCase):
    async def test_group_save_status_uses_button_capable_message(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import save_command_status

        request = SimpleNamespace(chat=SimpleNamespace(id=-10055), from_user=SimpleNamespace(id=123))
        private_panel = SimpleNamespace(chat=SimpleNamespace(id=123), id=7)
        group_panel = SimpleNamespace(chat=SimpleNamespace(id=-10055), id=8)
        client = SimpleNamespace(send_message=AsyncMock(return_value=private_panel))
        with patch("app.bot.reply_to_request", new_callable=AsyncMock, return_value=group_panel) as reply:
            panel, can_edit = await save_command_status(client, request, "در حال ذخیره")
            self.assertIs(panel, private_panel)
            self.assertTrue(can_edit)
            reply.assert_not_awaited()
            client.send_message.assert_awaited_once_with(123, "در حال ذخیره")
            client.send_message.side_effect = RuntimeError("user has not started the bot")
            panel, can_edit = await save_command_status(client, request, "در حال ذخیره")
            self.assertIs(panel, group_panel)
            self.assertFalse(can_edit)
            self.assertIn("ابتدا گفت‌وگوی خصوصی ربات", reply.await_args.args[1])

    async def test_incoming_type_routing_falls_back_to_general_folder(self):
        from app.routers.folders import resolve_incoming_folder

        general = SimpleNamespace(id=12)
        specific = SimpleNamespace(id=34)
        db = SimpleNamespace(execute=AsyncMock())
        db.execute.return_value = SimpleNamespace(scalar_one_or_none=Mock(side_effect=[general, specific]))
        user = SimpleNamespace(id=1, incoming_file_routing_json=json.dumps({
            "mode": "type", "folder_id": 12, "types": {"image": 34, "audio": None},
        }))
        self.assertIs(await resolve_incoming_folder(db, user, "audio"), general)
        self.assertIs(await resolve_incoming_folder(db, user, "image"), specific)
        calls = db.execute.await_args_list
        self.assertEqual(list(calls[0].args[0].compile().params.values())[:2], [12, 1])
        self.assertEqual(list(calls[1].args[0].compile().params.values())[:2], [34, 1])

    async def test_restricted_unknown_group_manager_deep_link_reaches_start_handler(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import check_auth, settings as bot_settings

        message = SimpleNamespace(
            command=["start", "group_n1006"],
            text="/start group_n1006",
            from_user=SimpleNamespace(id=222),
            video=None, audio=None, voice=None, document=None, photo=None,
            animation=None, video_note=None,
            reply=AsyncMock(), stop_propagation=Mock(),
        )
        with patch.object(bot_settings, "auth_users_str", "999"):
            await check_auth(SimpleNamespace(), message)

        message.reply.assert_not_awaited()
        message.stop_propagation.assert_not_called()

    async def test_group_panel_accepts_numeric_quotas_and_survives_voice_failure(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import group_quota_view, group_settings_view
        from app.group_tools import get_or_create_group_settings

        async with async_session() as db:
            group = await get_or_create_group_settings(db, -1006, "گروه آزمایش")
            group.approved = True
            await db.commit()

        with patch("app.bot.get_group_voice", side_effect=RuntimeError("voice store unavailable")):
            view = await group_settings_view(-1006, 10, "گروه آزمایش", back_to_group_menu=True)

        self.assertIn("مدیریت «گروه آزمایش»", view["text"])
        rows = view["reply_markup"].inline_keyboard
        self.assertEqual([len(row) for row in rows], [2, 1, 2, 1, 1, 1])
        self.assertEqual(rows[2][1].callback_data, "grpmanage:-1006:usage")
        self.assertEqual(rows[-2][0].callback_data, "gccfg:-1006:home")
        self.assertIsNone(rows[-2][0].web_app)
        self.assertTrue(all(
            len((button.callback_data or "").encode("utf-8")) <= 64
            for row in rows for button in row
        ))
        raw_markup = await view["reply_markup"].write(SimpleNamespace())
        self.assertEqual(len(raw_markup.rows), 6)
        quota_view = await group_quota_view(-1006, "tts")
        self.assertIn("کل گروه در روز: ۲۰", quota_view["text"])

    def test_monitor_session_env_values_accept_railway_copy_formats(self):
        self.assertEqual(_session_values('"session-one"', "TELEGRAM_MONITOR_SESSION=session-two"), ["session-one", "session-two"])

    async def test_configured_but_invalid_monitor_session_reports_connection_failure(self):
        pool = TelegramMonitorClientPool()
        with patch.object(monitor_settings, "telegram_monitor_session", "invalid-session"), patch(
            "app.monitoring.Client", side_effect=ValueError("bad session format")
        ):
            with self.assertRaisesRegex(RuntimeError, "سشن پایش تنظیم شده، اما اتصال"):
                await pool.start()
        self.assertEqual(pool.last_errors, {0: "bad session format"})

    async def test_monitoring_requires_explicit_access_and_keeps_saved_messages_admin_only(self):
        denied = SimpleNamespace(telegram_id=7654321, can_use_monitors=False)
        with self.assertRaises(HTTPException) as access_error:
            _require_monitor_access(denied)
        self.assertEqual(access_error.exception.status_code, 403)

        delegated = SimpleNamespace(telegram_id=7654321, can_use_monitors=True)
        _require_monitor_access(delegated)
        with self.assertRaises(HTTPException) as saved_error:
            _validate_monitor_payload(MonitorPayload(
                name="پیام‌های من", source_type="saved_messages", source_url="me",
                interval_minutes=60,
            ), delegated)
        self.assertEqual(saved_error.exception.status_code, 403)

        with self.assertRaises(HTTPException) as private_error:
            _validate_monitor_payload(MonitorPayload(
                name="کانال خصوصی", source_type="telegram",
                source_url="https://t.me/+private-invite", interval_minutes=60,
            ), delegated)
        self.assertEqual(private_error.exception.status_code, 422)

        with self.assertRaises(HTTPException) as foreign_url_error:
            _validate_monitor_payload(MonitorPayload(
                name="لینک نامعتبر", source_type="youtube",
                source_url="http://127.0.0.1/private", interval_minutes=60,
            ), delegated)
        self.assertEqual(foreign_url_error.exception.status_code, 422)

    async def test_youtube_and_instagram_monitor_entries_reach_import_queue(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            user.can_use_monitors = True
            monitors = []
            for source_type, source_url in (
                ("youtube", "https://www.youtube.com/@example/videos"),
                ("instagram", "https://www.instagram.com/example/"),
            ):
                monitor = SourceMonitor(
                    user_id=user.id, name=f"test-{source_type}", source_type=source_type,
                    source_url=source_url, enabled=True, interval_minutes=60,
                    filters_json="{}", actions_json='{"include_existing": true, "initial_count": 1}',
                )
                db.add(monitor)
                monitors.append(monitor)
            await db.commit()
            monitor_ids = [item.id for item in monitors]

        entries = [{"id": "post-1", "url": "https://example.test/post-1", "title": "نمونه", "description": "", "type": "video"}]
        for monitor_id in monitor_ids:
            enqueue = AsyncMock(return_value=1)
            with patch("app.monitoring._extract_entries", return_value=entries), patch("app.monitoring.link_importer.enqueue", enqueue):
                result = await source_monitor_service.run_one(monitor_id)
            self.assertEqual(result["queued"], 1)
            enqueue.assert_awaited_once()
            self.assertEqual(enqueue.await_args.args[0].url, entries[0]["url"])

    async def test_one_monitor_checks_multiple_sources_with_separate_cursors(self):
        first = "https://www.youtube.com/@first/videos"
        second = "https://www.youtube.com/@second/videos"
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            user.can_use_monitors = True
            monitor = SourceMonitor(user_id=user.id, name="چند منبع", source_type="youtube", source_url=first,
                                    enabled=True, interval_minutes=60, filters_json="{}",
                                    actions_json=json.dumps({"source_urls": [first, second], "include_existing": True}))
            db.add(monitor)
            await db.commit()
            monitor_id = monitor.id
        def entries(url):
            return [{"id": f"{url}-1", "url": f"{url}?v=1", "title": "تازه", "type": "video"}]
        enqueue = AsyncMock(return_value=1)
        with patch("app.monitoring._extract_entries", side_effect=entries), patch("app.monitoring.link_importer.enqueue", enqueue):
            first_run = await source_monitor_service.run_one(monitor_id)
            second_run = await source_monitor_service.run_one(monitor_id)
        self.assertEqual(first_run["queued"], 2)
        self.assertEqual(second_run["queued"], 0)
        self.assertEqual(enqueue.await_count, 2)

    async def test_concurrent_checks_and_duplicate_feed_entries_send_once(self):
        source = "https://www.youtube.com/@same/videos"
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            user.can_use_monitors = True
            monitor = SourceMonitor(user_id=user.id, name="هم‌زمان", source_type="youtube", source_url=source,
                                    enabled=True, interval_minutes=60, filters_json="{}",
                                    actions_json='{"include_existing": true}')
            db.add(monitor)
            await db.commit()
            monitor_id = monitor.id
        entry = {"id": "video-1", "url": "https://www.youtube.com/watch?v=video-1", "title": "تازه", "type": "video"}
        enqueue = AsyncMock(return_value=1)
        with patch("app.monitoring._extract_entries", return_value=[entry, entry]), patch("app.monitoring.link_importer.enqueue", enqueue):
            results = await asyncio.gather(source_monitor_service.run_one(monitor_id), source_monitor_service.run_one(monitor_id))
        self.assertEqual(sum(result["queued"] for result in results), 1)
        enqueue.assert_awaited_once()

    def test_monitor_keyword_groups_and_multiple_media_types(self):
        rules = {"keyword_groups": [["خلاصه"], ["لیورپول", "پرسپولیس"]], "media_types": ["video", "image"]}
        self.assertTrue(_matches({"title": "خلاصه لیورپول", "type": "video"}, rules))
        self.assertTrue(_matches({"title": "خلاصه پرسپولیس", "type": "image"}, rules))
        self.assertFalse(_matches({"title": "لیورپول", "type": "video"}, rules))
        self.assertFalse(_matches({"title": "خلاصه پرسپولیس", "type": "audio"}, rules))

    async def test_telegram_monitor_copies_new_channel_message(self):
        copied = AsyncMock()
        message = SimpleNamespace(
            id=42, text="پیام تازه کانال", caption=None, video=None, audio=None,
            voice=None, photo=None, copy=copied,
        )

        class FakeTelegramClient:
            async def get_chat_history(self, source, limit=50):
                self.source, self.limit = source, limit
                yield message

        client = FakeTelegramClient()
        monitor = SimpleNamespace(id=7, source_type="telegram", source_url="@example", last_cursor=None)
        user = SimpleNamespace(id=self.user_id, telegram_id=111)
        selected = AsyncMock(return_value=(client, asyncio.Lock()))
        with patch.object(TelegramMonitorClientPool, "available", new_callable=PropertyMock, return_value=True), patch.object(
            telegram_monitor_pool, "selected", selected
        ):
            sent, cursor = await source_monitor_service._run_telegram(monitor, user, {}, {"include_existing": True}, "@example", 0)
        self.assertEqual(sent, 1)
        self.assertEqual(cursor, 42)
        copied.assert_awaited_once_with(111)

    async def test_telegram_login_requires_totp_when_enabled(self):
        secret = new_totp_secret()
        user = SimpleNamespace(totp_secret_encrypted=encrypt_secret(secret))
        with self.assertRaises(HTTPException) as missing:
            _require_telegram_two_factor(user, None)
        self.assertEqual(missing.exception.status_code, 401)
        self.assertEqual(missing.exception.headers.get("X-Komod-OTP-Required"), "true")
        with self.assertRaises(HTTPException):
            _require_telegram_two_factor(user, "000000")
        _require_telegram_two_factor(user, totp_code(secret))

    async def test_visual_defaults_are_restricted_and_personal_tag_settings_win(self):
        from app.routers import accounts
        from app.visual_defaults import VisualDefaults, DisplayFields
        from pydantic import ValidationError

        payload = dict(
            appearance=dict(design="notionyar", palette="pulse", mode="system", scale=1,
                            colors={"global": "#2299ff"}, dock=["settings", "files"], dockStyle="morph",
                            chatPaper="night", chatColor="#223344", chatStyle="compact"),
            cards={**dict.fromkeys(DisplayFields.model_fields, True), "splitDrawerContents": False},
            view="list", mini="bar", root="folder", transfers="row", classicMode="dark",
            classicTheme="blue", showTags=True, tagLimit=4,
        )
        with self.assertRaises(ValidationError):
            VisualDefaults(**payload, wallpaper="private")
        with self.assertRaises(HTTPException) as denied:
            accounts.require_admin(SimpleNamespace(telegram_id=-123))
        self.assertEqual(denied.exception.status_code, 403)
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            self.assertIsNone(await accounts.get_visual_defaults(user, db))
            await accounts.publish_visual_defaults(VisualDefaults(**payload), user, db)
            self.assertEqual(await accounts.get_visual_defaults(user, db), payload)
            tags = await accounts.get_tag_settings(user, db)
            self.assertTrue(tags.show_file_tags)
            self.assertEqual(tags.display_limit, 4)
            await accounts.update_tag_settings(TagSettingsUpdate(tags=[], show_file_tags=False, display_limit=2), user, db)
            await accounts.publish_visual_defaults(VisualDefaults(**payload), user, db)
            tags = await accounts.get_tag_settings(user, db)
            self.assertFalse(tags.show_file_tags)
            self.assertEqual(tags.display_limit, 2)
            await accounts.reset_visual_defaults(user, db)
            self.assertIsNone(await accounts.get_visual_defaults(user, db))

    async def test_lyrics_use_bitrate_filename_and_telegram_duration_when_tags_are_incomplete(self):
        from fastapi import Response
        from app.routers import streaming
        async with async_session() as db:
            song = self.make_file(self.user_id, self.folder_id, 995)
            song.file_type = "audio"
            song.file_name = "Ali-Montazeri-Havaye-Eshgh-128.mp3"
            db.add(song)
            await db.commit()
            owner = await db.get(User, self.user_id)
            message = SimpleNamespace(audio=SimpleNamespace(performer=None, title="Track 01", duration=150))
            source = dict(id=1, artistName="Ali Montazeri", trackName="Havaye Eshgh", duration=150,
                          instrumental=False, plainLyrics="sample")
            responses = [(b"[]", ""), (json.dumps([source]).encode(), "")]
            with patch.object(streaming, "storage_message", AsyncMock(return_value=message)), \
                 patch.object(streaming, "_audio_metadata", AsyncMock(return_value=streaming.AudioMetadata())), \
                 patch("app.lyrics_sources.read_source", side_effect=responses) as fetch:
                result = await streaming.get_audio_info(song.id, Request({"type":"http","headers":[]}),
                                                        Response(), db, owner, lookup=True)
            self.assertIn("track_name=havaye+eshgh", fetch.call_args_list[0].args[0])
            self.assertIn("q=ali+montazeri+havaye+eshgh", fetch.call_args_list[1].args[0])
            self.assertEqual(result["lyrics"], "sample")
            await db.refresh(song, ["custom_lyrics", "artist"])
            self.assertEqual((song.custom_lyrics, song.artist), ("sample", "Ali Montazeri"))

    async def test_lyrics_foreground_recovers_from_stale_worker_claim_but_respects_opt_out(self):
        from app.lyrics_worker import backfill_one
        async with async_session() as db:
            song = self.make_file(self.user_id, self.folder_id, 996)
            song.file_type, song.duration, song.artist = "audio", 150, "Ali Montazeri"
            song.lyrics_lookup_after = datetime.utcnow() + timedelta(hours=4)
            db.add(song)
            await db.commit()
            with patch("app.lyrics_worker.lookup_lyrics", side_effect=TimeoutError) as lookup:
                with self.assertRaises(TimeoutError):
                    await backfill_one(song)
                await db.refresh(song, ["lyrics_lookup_after"])
                self.assertLessEqual(song.lyrics_lookup_after, datetime.utcnow() + timedelta(minutes=2))
                self.assertFalse(await backfill_one(song))
                song.lyrics_lookup_after = datetime.max
                await db.commit()
                self.assertFalse(await backfill_one(song))
                lookup.assert_called_once()

    async def test_lyrics_worker_uses_snapshot_after_session_closes(self):
        from app import lyrics_worker
        from app.lyrics_sources import SourceLyrics
        async with async_session() as db:
            song = self.make_file(self.user_id, self.folder_id, 997)
            song.file_type, song.duration = "audio", 150
            song.file_name = "Ali-Montazeri-Havaye-Eshgh-128.mp3"
            db.add(song)
            await db.commit()
            message = SimpleNamespace(audio=SimpleNamespace(performer="Ali Montazeri", title="Havaye Eshgh"))
            source = SourceLyrics("test", "https://lrclib.net/api/get/1")
            def expiring_session():
                return async_session(expire_on_commit=True)

            with patch.object(lyrics_worker, "async_session", expiring_session), \
                 patch.object(lyrics_worker, "storage_message", AsyncMock(return_value=message)), \
                 patch.object(lyrics_worker, "_audio_metadata", AsyncMock(return_value=SimpleNamespace(lyrics=None))), \
                 patch.object(lyrics_worker, "lookup_lyrics", return_value=source) as lookup:
                self.assertTrue(await lyrics_worker.backfill_one())
                lookup.assert_called_once_with("Havaye Eshgh", "Ali Montazeri", 150, alternate_title="havaye eshgh")
            await db.refresh(song, ["custom_lyrics", "artist"])
            self.assertEqual((song.custom_lyrics, song.artist), ("test", "Ali Montazeri"))

    async def test_lyrics_reuses_only_an_identical_visible_file_and_keeps_manual_edits(self):
        from app.lyrics_worker import backfill_one
        async with async_session() as db:
            original, copy, hidden = (self.make_file(self.user_id, self.folder_id, n) for n in (982, 983, 984))
            for song in (original, copy, hidden):
                song.file_type, song.duration, song.file_unique_id = "audio", 150, "same-audio"
            original.custom_lyrics = "confirmed"
            hidden.custom_lyrics, hidden.is_hidden = "private", True
            db.add_all([original, copy, hidden])
            await db.commit()
            with patch("app.lyrics_worker.lookup_lyrics") as remote:
                self.assertTrue(await backfill_one(copy, performer="artist", title="title"))
                await db.refresh(copy, ["custom_lyrics"])
                self.assertEqual(copy.custom_lyrics, "confirmed")
                self.assertFalse(await backfill_one(original, performer="artist", title="title"))
                remote.assert_not_called()

    async def test_kashoob_detection_requires_permission_and_a_matching_track(self):
        from app.lyrics_sources import SourceLyrics
        from app.lyrics_worker import backfill_one
        async with async_session() as db:
            denied, linked, devotional, ordinary = songs = [
                self.make_file(self.user_id, self.folder_id, n) for n in range(995, 999)
            ]
            for song in songs:
                song.file_type, song.duration, song.artist = "audio", 123, "نمونه"
            denied.description = linked.description = "https://kashoob.com/audio/ABC123"
            db.add_all(songs)
            await db.commit()
            found = SourceLyrics("متن آزمایشی", linked.description)
            with patch("app.lyrics_worker.lookup_lyrics", return_value=None), \
                 patch("app.lyrics_worker.find_kashoob_lyrics", return_value=found) as find:
                self.assertTrue(await backfill_one(denied, title="نوحه نمونه"))
                self.assertTrue(await backfill_one(ordinary, title="قطعه", allow_kashoob=True))
                find.assert_not_called()
                self.assertTrue(await backfill_one(linked, title="قطعه", allow_kashoob=True))
                self.assertEqual(find.call_args.args[0], [linked.description])
                self.assertTrue(await backfill_one(devotional, title="نوحه نمونه", allow_kashoob=True))
                self.assertEqual(find.call_count, 2)
                self.assertEqual(find.call_args.args[0], [])
            for song in songs:
                await db.refresh(song, ["custom_lyrics"])
            self.assertEqual([song.custom_lyrics for song in songs], [None, found.text, found.text, None])

    async def test_foreground_lyrics_only_updates_the_requested_track(self):
        from app.lyrics_sources import SourceLyrics
        from app.lyrics_worker import backfill_one
        async with async_session() as db:
            song = self.make_file(self.user_id, self.folder_id, 993)
            other = self.make_file(self.user_id, self.folder_id, 994)
            for item in (song, other):
                item.file_type, item.duration, item.artist = "audio", 123, "نمونه"
            db.add_all([song, other])
            await db.commit()
            found = SourceLyrics("متن آزمایشی", "https://lrclib.net/api/get/1")
            with patch("app.lyrics_worker.lookup_lyrics", return_value=found) as lookup:
                self.assertTrue(await backfill_one(song, title="قطعه"))
                self.assertFalse(await backfill_one(song, title="قطعه"))
                lookup.assert_called_once_with("قطعه", "نمونه", 123)
            await db.refresh(song, ["custom_lyrics", "lyrics_source_url"])
            await db.refresh(other, ["custom_lyrics"])
            self.assertEqual(song.custom_lyrics, found.text)
            self.assertEqual(song.lyrics_source_url, found.url)
            self.assertIsNone(other.custom_lyrics)

    async def test_caption_mode_batch_and_manual_lyrics_are_independent(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            song = self.make_file(user.id, self.folder_id, 991)
            song.file_type = "audio"
            song.description = "توضیح " * 100
            song.artist = "نام آزمایشی"
            photo = self.make_file(user.id, self.folder_id, 992)
            photo.file_type, photo.description = "image", None
            db.add_all([song, photo])
            await db.commit()
            self.assertFalse(song.prefer_text_view)
            await update_file(song.id, FileUpdate(lyrics="یک\nدو"), db, user)
            self.assertEqual(song.custom_lyrics, "یک\nدو")
            self.assertEqual(song.description, "توضیح " * 100)
            for enabled in (True, False):
                await batch_update_files(BatchFileUpdate(ids=[photo.id, song.id], prefer_text_view=enabled), db, user)
                self.assertEqual(song.prefer_text_view, enabled)
                self.assertFalse(photo.prefer_text_view)
            with self.assertRaises(HTTPException):
                await update_file(photo.id, FileUpdate(lyrics="متن"), db, user)
            await update_file(song.id, FileUpdate(lyrics=""), db, user)
            self.assertIsNone(song.custom_lyrics)

    async def test_text_first_mode_persists_on_the_original_media(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            image = self.make_file(user.id, self.folder_id, 990)
            image.file_type = "image"
            image.mime_type = "image/jpeg"
            image.file_name = "post.jpg"
            image.description = "این متن اصلی پست است."
            db.add(image)
            await db.commit()
            await db.refresh(image)
            result = await set_text_first_mode(image.id, TextFirstUpdate(enabled=True), db, user)
            self.assertTrue(result["enabled"])
            self.assertEqual(result["media_file"]["id"], image.id)
            self.assertTrue(result["media_file"]["prefer_text_view"])
            self.assertIsNone((await db.execute(select(File).where(File.file_id == f"text-post:{image.id}"))).scalar_one_or_none())
            disabled = await set_text_first_mode(image.id, TextFirstUpdate(enabled=False), db, user)
            self.assertFalse(disabled["enabled"])
            self.assertFalse(disabled["media_file"]["prefer_text_view"])

    async def test_text_first_mode_migrates_legacy_companion_caption(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            image = self.make_file(user.id, self.folder_id, 994)
            image.file_type, image.description = "image", None
            db.add(image); await db.flush()
            companion = self.make_file(user.id, self.folder_id, 995)
            companion.file_id = f"text-post:{image.id}"
            companion.file_type = "text"
            companion.description = "کپشن قدیمی که نباید حذف شود"
            expected_caption = companion.description
            db.add(companion); await db.commit()
            result = await set_text_first_mode(image.id, TextFirstUpdate(enabled=True), db, user)
            self.assertEqual(result["media_file"]["description"], expected_caption)
            self.assertIsNone(await db.get(File, companion.id))

    async def test_text_update_returns_a_complete_file_response(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            note = self.make_file(user.id, self.folder_id, 996)
            note.file_type = "text"
            note.mime_type = "text/markdown"
            note.file_name = "note.md"
            note.file_id = "text-post:996"
            db.add(note)
            await db.commit()
            await db.refresh(note)

            result = await update_text_content(
                note.id, TextContentUpdate(content="# عنوان تازه\n\nمتن ویرایش‌شده"), db, user, None
            )

            self.assertEqual(result["content"], "# عنوان تازه\n\nمتن ویرایش‌شده")
            self.assertEqual(result["file"]["id"], note.id)
            self.assertEqual(result["file"]["last_pos"], 0)
            stored = await db.get(File, note.id)
            self.assertEqual(stored.search_text, result["content"])

    async def test_unchanged_text_does_not_create_another_telegram_document(self):
        content = "# یادداشت\n\nمتن بدون تغییر"
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            note = self.make_file(user.id, self.folder_id, 997)
            note.file_type = "text"
            note.mime_type = "text/markdown"
            note.file_name = "note.md"
            note.search_text = content
            note.content_hash = hashlib.sha256(content.encode("utf-8")).hexdigest()
            db.add(note)
            await db.commit()
            with patch("app.routers.files.get_message_from_channel", new_callable=AsyncMock) as fetch:
                result = await update_text_content(note.id, TextContentUpdate(content=content), db, user, None)
            fetch.assert_not_awaited()
            self.assertEqual(result["content"], content)
            self.assertEqual(result["file"]["id"], note.id)

    async def test_text_document_edit_keeps_the_channel_message(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            note = self.make_file(user.id, self.folder_id, 998)
            note.file_type = "text"
            note.file_name = "note.md"
            db.add(note)
            await db.commit()
            original = SimpleNamespace(document=SimpleNamespace(file_id="old-document"), caption="old caption")
            edited = SimpleNamespace(id=998, document=SimpleNamespace(
                file_id="new-document", file_unique_id="new-unique", file_size=20, mime_type="text/markdown"
            ))
            client = SimpleNamespace(edit_message_media=AsyncMock(return_value=edited), send_document=AsyncMock())
            with patch("app.routers.files.get_message_from_channel", new_callable=AsyncMock, return_value=original), \
                 patch("app.routers.files.telegram.tg_client", client), \
                 patch("app.routers.files.delete_from_storage_channel", new_callable=AsyncMock) as remove:
                result = await update_text_content(note.id, TextContentUpdate(content="# متن تازه"), db, user, None)
            client.edit_message_media.assert_awaited_once()
            client.send_document.assert_not_awaited()
            remove.assert_not_awaited()
            self.assertEqual(result["file"]["file_id"], "new-document")
            self.assertEqual((await db.get(File, note.id)).channel_message_id, 998)

    async def test_text_document_edit_falls_back_when_telegram_rejects_media_edit(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            note = self.make_file(user.id, self.folder_id, 999)
            note.file_type = "text"
            note.file_name = "note.md"
            db.add(note)
            await db.commit()
            original = SimpleNamespace(document=SimpleNamespace(file_id="old-document"), caption="")
            replacement = SimpleNamespace(id=1000, document=SimpleNamespace(
                file_id="replacement-document", file_unique_id="replacement-unique", file_size=20, mime_type="text/markdown"
            ))
            client = SimpleNamespace(
                edit_message_media=AsyncMock(side_effect=RuntimeError("edit unavailable")),
                send_document=AsyncMock(return_value=replacement),
            )
            with patch("app.routers.files.get_message_from_channel", new_callable=AsyncMock, return_value=original), \
                 patch("app.routers.files.telegram.tg_client", client), \
                 patch("app.routers.files.delete_from_storage_channel", new_callable=AsyncMock, return_value=True) as remove:
                await update_text_content(note.id, TextContentUpdate(content="# متن تازه"), db, user, None)
            client.send_document.assert_awaited_once()
            remove.assert_awaited_once_with(999, None)
            self.assertEqual((await db.get(File, note.id)).channel_message_id, 1000)

    async def test_text_document_edit_preserves_a_shared_storage_message(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            note = self.make_file(user.id, self.folder_id, 1001)
            note.file_type = "text"
            note.file_name = "note.md"
            shortcut = self.make_file(user.id, self.folder_id, 1001)
            shortcut.file_type = "text"
            shortcut.file_name = "shortcut.md"
            shortcut.is_shortcut = True
            db.add_all([note, shortcut])
            await db.commit()
            note_id, shortcut_id = note.id, shortcut.id
            original = SimpleNamespace(document=SimpleNamespace(file_id="old-document"), caption="")
            replacement = SimpleNamespace(id=1002, document=SimpleNamespace(
                file_id="new-document", file_unique_id="new-unique", file_size=20, mime_type="text/markdown"
            ))
            client = SimpleNamespace(edit_message_media=AsyncMock(), send_document=AsyncMock(return_value=replacement))
            with patch("app.routers.files.get_message_from_channel", new_callable=AsyncMock, return_value=original), \
                 patch("app.routers.files.telegram.tg_client", client), \
                 patch("app.routers.files.delete_from_storage_channel", new_callable=AsyncMock) as remove:
                await update_text_content(note_id, TextContentUpdate(content="# متن تازه"), db, user, None)
            client.edit_message_media.assert_not_awaited()
            client.send_document.assert_awaited_once()
            remove.assert_not_awaited()
            self.assertEqual((await db.get(File, note_id)).channel_message_id, 1002)
            self.assertEqual((await db.get(File, shortcut_id)).channel_message_id, 1001)

    async def test_file_description_saves_long_markdown_and_can_be_cleared(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            item = self.make_file(user.id, self.folder_id, 991)
            db.add(item)
            await db.commit()
            await db.refresh(item)
            description = "# عنوان\n\n" + ("متن کامل و مهم پست. " * 260)
            updated = await update_file(item.id, FileUpdate(description=description), db, user, None)
            self.assertEqual(updated.description, description.strip())
            self.assertGreater(len(updated.description), 1024)
            cleared = await update_file(item.id, FileUpdate(description=""), db, user, None)
            self.assertIsNone(cleared.description)

    async def test_voice_upload_artist_and_pack_caption(self):
        from app.routers.files import detect_upload_type
        from app.routers.packs import update_pack_caption

        self.assertEqual(detect_upload_type("voice.webm", "audio/webm;codecs=opus"), "audio")
        self.assertEqual(detect_upload_type("movie.webm", "video/webm"), "video")
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            song = self.make_file(user.id, self.folder_id, 989)
            song.file_type = "audio"
            song.description = "توضیح فایل"
            db.add(song)
            await db.commit()
            await db.refresh(song)
            edited = await update_file(song.id, FileUpdate(artist="  خواننده  "), db, user, None)
            self.assertEqual(edited.artist, "خواننده")
            pack = await create_pack(PackCreate(name="صدا", parent_folder_id=self.folder_id, file_ids=[song.id]), db, user)
            changed = await update_pack_caption(pack.id, pack.items[0].id, FileDescriptionUpdate(description="محلی"), db, user)
            self.assertEqual(changed.items[0].caption, "محلی")
            self.assertEqual(changed.items[0].file.description, "توضیح فایل")
            self.assertEqual(changed.items[0].file.artist, "خواننده")
            cleared = await update_file(song.id, FileUpdate(artist=None), db, user, None)
            self.assertIsNone(cleared.artist)

    async def test_mixed_pack_is_created_inside_folder_and_reordered(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            image = self.make_file(user.id, self.folder_id, 901)
            image.file_type = "image"; image.mime_type = "image/jpeg"; image.file_name = "cover.jpg"
            text_file = self.make_file(user.id, self.folder_id, 902)
            text_file.file_type = "text"; text_file.mime_type = "text/markdown"; text_file.file_name = "note.md"
            db.add_all([image, text_file]); await db.commit(); await db.refresh(image); await db.refresh(text_file)
            created = await create_pack(PackCreate(name="موضوع سفر", parent_folder_id=self.folder_id, hide_member_files=True, file_ids=[image.id, text_file.id]), db, user)
            self.assertEqual(created.parent_folder_id, self.folder_id)
            self.assertTrue(created.hide_member_files)
            self.assertEqual(created.item_count, 2)
            self.assertEqual(created.type_counts, {"image": 1, "text": 1})
            reordered = await reorder_pack(created.id, PackReorder(item_ids=[created.items[1].id, created.items[0].id]), db, user)
            self.assertEqual([item.file.id for item in reordered.items], [text_file.id, image.id])
            reduced = await remove_pack_item(created.id, reordered.items[0].id, db, user)
            self.assertEqual([item.file.id for item in reduced.items], [image.id])
            self.assertEqual(reduced.item_count, 1)
            fetched = await get_pack(created.id, db, user)
            self.assertEqual([item.file.id for item in fetched.items], [image.id])
            duplicate_name = await create_pack(PackCreate(name="موضوع سفر", parent_folder_id=self.folder_id, file_ids=[]), db, user)
            self.assertNotEqual(duplicate_name.id, created.id)
            self.assertEqual(duplicate_name.name, created.name)
            folder_listing = await list_files(folder_id=self.folder_id, file_type=None, search=None, page=1, per_page=20, db=db, current_user=user)
            listed_ids = {item.id for item in folder_listing.files}
            self.assertNotIn(image.id, listed_ids)
            self.assertIn(text_file.id, listed_ids)
            root_listing = await list_files(folder_id=None, file_type="image", search=None, page=1, per_page=20, db=db, current_user=user)
            self.assertNotIn(image.id, {item.id for item in root_listing.files})
            search_listing = await list_files(folder_id=None, file_type=None, search="cover", page=1, per_page=20, db=db, current_user=user)
            self.assertNotIn(image.id, {item.id for item in search_listing.files})
            all_levels_listing = await list_files(folder_id=None, file_type=None, search=None, page=1, per_page=20, db=db, current_user=user, all_levels=True)
            self.assertIn(text_file.id, {item.id for item in all_levels_listing.files})

    async def test_caption_directives_are_parsed_and_removed_from_description(self):
        from app.caption_metadata import parse_file_caption

        metadata = parse_file_caption(
            "[کشو: موسیقی/اجرای زنده]\n"
            "[نام: شب تهران]\n"
            "[تگ‌ها: فارسی، زنده]\n"
            "[توضیح: اجرای کامل کنسرت]\n"
            "#محبوب"
        )

        self.assertEqual(metadata["folder"], "موسیقی/اجرای زنده")
        self.assertEqual(metadata["title"], "شب تهران")
        self.assertEqual(metadata["description"], "اجرای کامل کنسرت")
        self.assertEqual(metadata["tags"], ["فارسی", "زنده", "محبوب"])
        self.assertNotIn("[کشو:", str(metadata["description"]))

    async def test_caption_tag_exclusions_only_block_automatic_tags(self):
        from app.caption_metadata import parse_file_caption

        metadata = parse_file_caption(
            "[تگ‌ها: تبلیغ، دستی]\nاین توضیح #تبلیغ و #موسیقی دارد",
            excluded_tags=["تبلیغ", "موسیقی"],
        )

        self.assertEqual(metadata["tags"], ["تبلیغ", "دستی"])

    async def asyncSetUp(self):
        self.assertIs(async_session.kw["bind"], engine)
        self.assertEqual(engine.dialect.name, "sqlite")
        self.assertEqual(Path(engine.url.database).resolve(), (Path(_temp.name) / "library.sqlite").resolve())
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.drop_all)
            await connection.run_sync(Base.metadata.create_all)
        async with async_session() as db:
            user = User(telegram_id=111)
            db.add(user)
            await db.flush()
            parent = Folder(user_id=user.id, name="Parent")
            db.add(parent)
            await db.flush()
            folder = Folder(user_id=user.id, name="Target", parent_id=parent.id)
            db.add(folder)
            await db.flush()
            child = Folder(user_id=user.id, name="Child", parent_id=folder.id)
            db.add(child)
            await db.flush()
            direct = self.make_file(user.id, folder.id, 101)
            nested = self.make_file(user.id, child.id, 102)
            db.add_all([direct, nested])
            await db.flush()
            db.add(WatchProgress(user_id=user.id, file_id=nested.id, position=20))
            await db.commit()
            self.user_id, self.parent_id, self.folder_id, self.child_id = user.id, parent.id, folder.id, child.id
            self.direct_file_id = direct.id
            self.nested_file_id = nested.id

    @staticmethod
    def auth_request() -> Request:
        return Request({
            "type": "http", "method": "POST", "path": "/api/auth/password/login",
            "headers": [(b"user-agent", b"Komod Test"), (b"x-komod-device-id", b"test-device")],
            "client": ("127.0.0.1", 1234),
        })

    async def test_group_cabinet_playlist_management_and_member_stream_access(self):
        from app.models import GroupCabinet, GroupCabinetItem, GroupCabinetMember
        from app.routers.group_cabinets import (
            GroupPlaylistCreate, GroupPlaylistItemUpdate, GroupPlaylistItemsUpdate,
            add_group_playlist_items, create_group_playlist, get_group_cabinet,
            rename_group_playlist_item,
        )
        from app.routers.streaming import accessible_media_file

        async with async_session() as db:
            owner = await db.get(User, self.user_id)
            member = User(telegram_id=222)
            db.add(member)
            await db.flush()
            cabinet = GroupCabinet(
                chat_id=-10055, title="کمد آزمایش", created_by_user_id=owner.id,
            )
            db.add(cabinet)
            await db.flush()
            db.add_all([
                GroupCabinetMember(cabinet_id=cabinet.id, user_id=owner.id, role="owner"),
                GroupCabinetMember(cabinet_id=cabinet.id, user_id=member.id, role="viewer"),
                GroupCabinetItem(cabinet_id=cabinet.id, file_id=self.direct_file_id, added_by_user_id=owner.id),
            ])
            await db.commit()

            playlist = await create_group_playlist(
                -10055, GroupPlaylistCreate(name="موسیقی گروه"), db, owner,
            )
            result = await add_group_playlist_items(
                -10055, playlist["id"], GroupPlaylistItemsUpdate(file_ids=[self.direct_file_id]), db, owner,
            )
            self.assertEqual(result["added"], 1)
            renamed = await rename_group_playlist_item(
                -10055, playlist["id"], self.direct_file_id,
                GroupPlaylistItemUpdate(display_name="نام داخل پلی‌لیست"), db, owner,
            )
            self.assertEqual(renamed["display_name"], "نام داخل پلی‌لیست")
            cabinet_payload = await get_group_cabinet(-10055, "", db, owner)
            self.assertEqual(cabinet_payload["playlists"][0]["file_ids"], [self.direct_file_id])
            self.assertEqual(cabinet_payload["playlists"][0]["items"][0]["display_name"], "نام داخل پلی‌لیست")
            self.assertEqual(cabinet_payload["files"][0]["file_name"], cabinet_payload["files"][0]["name"])
            self.assertNotEqual(cabinet_payload["files"][0]["name"], "نام داخل پلی‌لیست")
            shared = await accessible_media_file(db, self.direct_file_id, member)
            self.assertIsNotNone(shared)
            self.assertEqual(shared.id, self.direct_file_id)

    async def test_group_cabinet_native_open_and_playlist_navigation_are_reliable(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import group_menu_keyboard, group_playlist_player_keyboard, render_group_cabinet

        message = SimpleNamespace(edit=AsyncMock(), from_user=SimpleNamespace(id=111))
        actor = SimpleNamespace(id=111, username="owner", first_name="مالک", last_name=None, is_bot=False)
        with patch("app.bot.is_group_manager", new_callable=AsyncMock, return_value=True):
            await render_group_cabinet(message, -10077, actor=actor)

        message.edit.assert_awaited_once()
        self.assertIn("کمد گروه", message.edit.await_args.args[0])
        cabinet_markup = message.edit.await_args.kwargs["reply_markup"]
        cabinet_buttons = [button for row in cabinet_markup.inline_keyboard for button in row]
        self.assertIn("grpmenu:cabinet_settings", [button.callback_data for button in cabinet_buttons])
        management_button = next(
            button
            for row in group_menu_keyboard(management_url="https://t.me/bot?start=fragile").inline_keyboard
            for button in row
            if button.text == "⚙️ مدیریت خصوصی"
        )
        self.assertEqual(management_button.callback_data, "grpmenu:settings")
        self.assertIsNone(management_button.url)
        keyboard = group_playlist_player_keyboard(12, 1, 3).inline_keyboard
        self.assertEqual(keyboard[0][0].callback_data, "gplplay:12:0")
        self.assertEqual(keyboard[0][2].callback_data, "gplplay:12:2")
        self.assertEqual(keyboard[1][1].callback_data, "gplclose")

    async def test_native_group_cabinet_settings_keep_title_and_accept_forwarded_channel(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import group_cabinet_settings_view, group_storage_identifier
        from app.models import GroupCabinet

        actor = SimpleNamespace(id=111, username="owner", first_name="مالک", last_name=None)
        first_view = await group_cabinet_settings_view(-10078, actor)
        callbacks = [
            button.callback_data
            for row in first_view["reply_markup"].inline_keyboard for button in row
            if button.callback_data
        ]
        self.assertIn("gccfg:-10078:channel", callbacks)
        self.assertIn("gcmembers:-10078:0", callbacks)
        async with async_session() as db:
            cabinet = (await db.execute(select(GroupCabinet).where(GroupCabinet.chat_id == -10078))).scalar_one()
            cabinet.title = "آرشیو اختصاصی گروه"
            await db.commit()

        reopened = await group_cabinet_settings_view(-10078, actor)
        self.assertIn("آرشیو اختصاصی گروه", reopened["text"])
        forwarded = SimpleNamespace(
            text=None, caption="این کپشن پست کانال است",
            forward_from_chat=SimpleNamespace(id=-1008899),
            forward_origin=None, sender_chat=None,
        )
        self.assertEqual(group_storage_identifier(forwarded), -1008899)

    async def test_native_group_cabinet_member_access_validates_group_membership(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import group_member_identifier, set_native_group_cabinet_member
        from app.models import GroupCabinet, GroupCabinetMember

        telegram_user = SimpleNamespace(id=444, username="member", first_name="عضو", last_name="گروه")
        client = SimpleNamespace(get_chat_member=AsyncMock(return_value=SimpleNamespace(
            status="member", user=telegram_user,
        )))
        display_name = await set_native_group_cabinet_member(client, -10079, "@member", "editor")
        self.assertIn("عضو", display_name)
        async with async_session() as db:
            cabinet = (await db.execute(select(GroupCabinet).where(GroupCabinet.chat_id == -10079))).scalar_one()
            member = (await db.execute(select(GroupCabinetMember).where(
                GroupCabinetMember.cabinet_id == cabinet.id,
            ))).scalar_one()
            self.assertEqual(member.role, "editor")
        forwarded = SimpleNamespace(
            text=None, caption=None, forward_from=None,
            forward_origin=SimpleNamespace(sender_user=telegram_user),
        )
        self.assertEqual(group_member_identifier(forwarded), 444)
        client.get_chat_member.return_value = SimpleNamespace(status="left", user=telegram_user)
        with self.assertRaisesRegex(ValueError, "عضو فعال"):
            await set_native_group_cabinet_member(client, -10079, 444, "viewer")

    async def test_group_cabinet_settings_button_sends_native_private_panel(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import handle_callback

        actor = SimpleNamespace(id=111, username="owner", first_name="مالک", last_name=None)
        callback = SimpleNamespace(
            data="grpmenu:cabinet_settings", from_user=actor,
            message=SimpleNamespace(chat=SimpleNamespace(id=-10080, title="گروه", type="supergroup")),
            answer=AsyncMock(),
        )
        client = SimpleNamespace(send_message=AsyncMock(return_value=SimpleNamespace(id=8)))
        view = {"text": "تنظیمات بومی کمد", "reply_markup": SimpleNamespace()}
        with patch("app.bot.is_connected_group", new_callable=AsyncMock, return_value=True), patch(
            "app.bot.is_group_manager", new_callable=AsyncMock, return_value=True,
        ), patch("app.bot.group_cabinet_settings_view", new_callable=AsyncMock, return_value=view):
            await handle_callback(client, callback)

        client.send_message.assert_awaited_once_with(111, **view)
        self.assertEqual(callback.answer.await_args.args[0], "در حال فرستادن تنظیمات کمد…")

    async def test_group_storage_command_requires_private_confirmation(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import group_storage_command, handle_callback
        from app.models import GroupCabinet

        message = SimpleNamespace(
            command=["group_storage", "@archive"], reply_to_message=None,
            from_user=SimpleNamespace(id=111, username="owner", first_name="مالک", last_name=None),
            chat=SimpleNamespace(id=-10081, title="گروه", type="supergroup"),
        )
        client = SimpleNamespace(send_message=AsyncMock())
        with patch("app.bot.require_connected_group", new_callable=AsyncMock, return_value=True), patch(
            "app.bot.is_group_manager", new_callable=AsyncMock, return_value=True,
        ), patch(
            "app.bot.resolve_group_storage_channel", new_callable=AsyncMock,
            return_value=(-1009911, "آرشیو گروه"),
        ), patch("app.bot.reply_to_request", new_callable=AsyncMock) as reply:
            with patch("app.bot.temporary_group_notice", AsyncMock()):
                await group_storage_command(client, message)
            async with async_session() as db:
                self.assertIsNone(await db.scalar(select(GroupCabinet).where(GroupCabinet.chat_id == -10081)))
            call = client.send_message.await_args
            self.assertEqual(call.args[0], 111)
            self.assertIn("آرشیو گروه", call.args[1])
            approval = call.kwargs["reply_markup"].inline_keyboard[0][0].callback_data
            panel = SimpleNamespace(chat=SimpleNamespace(id=111), id=91, edit=AsyncMock())
            with patch("app.bot.is_connected_group", AsyncMock(return_value=True)):
                await handle_callback(client, SimpleNamespace(data=approval, from_user=message.from_user, message=panel, answer=AsyncMock()))

        async with async_session() as db:
            cabinet = (await db.execute(select(GroupCabinet).where(GroupCabinet.chat_id == -10081))).scalar_one()
            self.assertEqual(cabinet.storage_channel_id, -1009911)
        panel.edit.assert_awaited_once()

    async def test_group_cabinet_member_roles_and_verified_storage_channel(self):
        from app import telegram
        from app.group_tools import ensure_group_cabinet_member
        from app.models import GroupCabinet, GroupCabinetMember
        from app.routers.group_cabinets import (
            GroupCabinetMemberUpdate, GroupCabinetSettingsUpdate,
            list_group_cabinet_members, remove_group_cabinet_member,
            update_group_cabinet, update_group_cabinet_member,
        )

        async with async_session() as db:
            owner = await db.get(User, self.user_id)
            cabinet = GroupCabinet(chat_id=-10056, title="کمد گروه", created_by_user_id=owner.id)
            db.add(cabinet)
            await db.flush()
            membership = await ensure_group_cabinet_member(db, cabinet.id, owner.id, "owner")
            # A later ordinary cabinet open must not demote the owner.
            membership = await ensure_group_cabinet_member(db, cabinet.id, owner.id, "viewer")
            self.assertEqual(membership.role, "owner")
            await db.commit()

            telegram_user = SimpleNamespace(id=333, username="group_member", first_name="عضو", last_name="گروه")
            group_client = SimpleNamespace(get_chat_member=AsyncMock(return_value=SimpleNamespace(status="member", user=telegram_user)))
            with patch.object(telegram, "tg_client", group_client):
                added = await update_group_cabinet_member(
                    -10056, GroupCabinetMemberUpdate(identifier="@group_member", role="editor"), db, owner,
                )
            self.assertEqual(added["telegram_id"], 333)
            self.assertEqual(added["role"], "editor")
            members = await list_group_cabinet_members(-10056, db, owner)
            self.assertEqual({item["role"] for item in members}, {"owner", "editor"})

            channel_client = SimpleNamespace(
                get_chat=AsyncMock(return_value=SimpleNamespace(id=-100777, type="channel", title="آرشیو گروه")),
                get_me=AsyncMock(return_value=SimpleNamespace(id=99)),
                get_chat_member=AsyncMock(return_value=SimpleNamespace(
                    status="administrator", privileges=SimpleNamespace(can_post_messages=True),
                )),
            )
            with patch.object(telegram, "tg_client", channel_client):
                settings_result = await update_group_cabinet(
                    -10056, GroupCabinetSettingsUpdate(title="آرشیو مشترک", storage_channel="@archive"), db, owner,
                )
            self.assertEqual(settings_result["storage_channel_id"], -100777)
            self.assertEqual(settings_result["storage_channel_title"], "آرشیو گروه")

            target = (await db.execute(select(GroupCabinetMember).where(
                GroupCabinetMember.cabinet_id == cabinet.id,
                GroupCabinetMember.user_id == added["user_id"],
            ))).scalar_one()
            self.assertEqual(target.role, "editor")
            self.assertTrue((await remove_group_cabinet_member(-10056, target.user_id, db, owner))["removed"])

    async def test_admin_health_reports_connected_bot_and_stuck_jobs(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            db.add(ProcessingJob(
                id="stuck-health-job", user_id=user.id, kind="stt", state="transcribing",
                title="نمونهٔ گیرکرده", progress=42, message="internal detail",
                payload_json='{"secret":"must-not-leak"}',
                updated_at=datetime.utcnow() - timedelta(minutes=20),
            ))
            await db.commit()
            worker = SimpleNamespace(done=lambda: False)
            with patch.object(telegram, "clients", [SimpleNamespace(is_connected=True)]), patch.object(
                type(link_importer), "available", new=property(lambda _: True)
            ), patch.object(link_importer, "clients", [SimpleNamespace()]), patch.object(link_importer, "tasks", [worker]):
                result = await admin_health(user, db)
        services = {item.key: item for item in result.services}
        self.assertEqual(result.overall, "warning")
        self.assertEqual(services["database"].status, "healthy")
        self.assertEqual(services["telegram"].active, 1)
        self.assertEqual(services["links"].status, "healthy")
        self.assertEqual([job.id for job in result.stuck_jobs], ["stuck-health-job"])
        self.assertFalse(hasattr(result.stuck_jobs[0], "payload_json"))

    async def test_admin_can_review_and_resolve_tracked_errors(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            db.add(ErrorLog(error_id="abc123def456", method="GET", path="/api/test", message="boom", traceback="private trace"))
            await db.commit()
            rows = await admin_error_logs(user, db)
            self.assertEqual(rows[0]["error_id"], "abc123def456")
            self.assertNotIn("traceback", rows[0])
            result = await resolve_admin_error("abc123def456", user, db)
            self.assertTrue(result["resolved"])

    async def test_client_crash_is_saved_with_the_visible_tracking_code(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            result = await report_client_error(
                self.auth_request(),
                {"error_id":"UI-ABC12345", "message":"render failed", "path":"/settings", "stack":"private component stack"},
                user,
                db,
            )
            self.assertEqual(result["error_id"], "UI-ABC12345")
            row = (await db.execute(select(ErrorLog).where(ErrorLog.error_id == "UI-ABC12345"))).scalar_one()
            self.assertEqual((row.method, row.message), ("CLIENT", "render failed"))
            self.assertIn("/settings", row.path)

    async def test_password_credentials_can_be_enabled_and_used(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            response = await update_credentials(
                self.auth_request(),
                CredentialsUpdate(username="mahdi.komod", new_password="Safe-Password-1405"),
                user, db,
            )
            self.assertEqual(response.user.login_username, "mahdi.komod")
            login = await password_login(
                self.auth_request(),
                PasswordLoginRequest(username="MAHDI.KOMOD", password="Safe-Password-1405"),
                db,
            )
            self.assertEqual(login.user.telegram_id, 111)
            sessions = (await db.execute(select(AuthSession).where(
                AuthSession.user_id == self.user_id, AuthSession.revoked_at.is_(None)
            ))).scalars().all()
            self.assertEqual(len(sessions), 1)
            login_events = (await db.execute(select(SecurityEvent).where(
                SecurityEvent.user_id == self.user_id, SecurityEvent.event_type == "login_success"
            ))).scalars().all()
            self.assertEqual(len(login_events), 1)

    async def test_password_login_returns_a_two_factor_challenge_then_accepts_otp(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            await update_credentials(
                self.auth_request(),
                CredentialsUpdate(username="mahdi.2fa", new_password="Safe-Password-1405!"),
                user, db,
            )
            secret = new_totp_secret()
            user.totp_secret_encrypted = encrypt_secret(secret)
            await db.commit()
            with self.assertRaises(HTTPException) as challenge:
                await password_login(
                    self.auth_request(),
                    PasswordLoginRequest(username="mahdi.2fa", password="Safe-Password-1405!"),
                    db,
                )
            self.assertEqual(challenge.exception.status_code, 401)
            self.assertEqual(challenge.exception.headers.get("X-Komod-OTP-Required"), "true")
            login = await password_login(
                self.auth_request(),
                PasswordLoginRequest(username="mahdi.2fa", password="Safe-Password-1405!", otp=totp_code(secret)),
                db,
            )
            self.assertEqual(login.user.telegram_id, user.telegram_id)

    async def test_standalone_account_can_register_without_telegram(self):
        async with async_session() as db:
            response = await password_register(
                self.auth_request(),
                PasswordRegisterRequest(
                    username="standalone.user",
                    password="Safe-Password-1405!",
                    display_name="کاربر مستقل",
                ),
                db,
            )
            self.assertEqual(response.status, "pending_approval")
            self.assertEqual(response.username, "standalone.user")
            user = (await db.execute(select(User).where(User.login_username == "standalone.user"))).scalar_one()
            self.assertLess(user.telegram_id, 0)
            self.assertFalse(user.is_active)
            folder = (await db.execute(select(Folder).where(Folder.user_id == user.id, Folder.is_default.is_(True)))).scalar_one()
            usage = await db.get(TTSUsage, user.id)
            self.assertEqual(folder.name, "فایل‌های من")
            self.assertEqual(usage.daily_limit, 5)
            self.assertEqual(usage.stt_daily_limit, 5)
            sessions = (await db.execute(select(AuthSession).where(AuthSession.user_id == user.id))).scalars().all()
            self.assertEqual(sessions, [])
            with self.assertRaises(HTTPException) as pending:
                await password_login(
                    self.auth_request(),
                    PasswordLoginRequest(username="standalone.user", password="Safe-Password-1405!"),
                    db,
                )
            self.assertEqual(pending.exception.status_code, 403)
            self.assertIn("منتظر تأیید مدیر", pending.exception.detail)

            user.is_active = True
            await db.commit()
            login = await password_login(
                self.auth_request(),
                PasswordLoginRequest(username="standalone.user", password="Safe-Password-1405!"),
                db,
            )
            self.assertEqual(login.user.id, user.id)

    async def test_admin_can_reject_pending_standalone_registration(self):
        async with async_session() as db:
            await password_register(
                self.auth_request(),
                PasswordRegisterRequest(
                    username="rejected.user",
                    password="Safe-Password-1405!",
                    display_name="درخواست آزمایشی",
                ),
                db,
            )
            pending_user = (
                await db.execute(select(User).where(User.login_username == "rejected.user"))
            ).scalar_one()
            pending_user_id = pending_user.id
            admin = await db.get(User, self.user_id)

            response = await remove_authorized_user(pending_user_id, admin, db)

            self.assertEqual(response.status_code, 204)
            self.assertIsNone(await db.get(User, pending_user_id))
            self.assertEqual(
                (await db.execute(select(Folder).where(Folder.user_id == pending_user_id))).scalars().all(),
                [],
            )
            self.assertIsNone(await db.get(TTSUsage, pending_user_id))

            retry = await password_register(
                self.auth_request(),
                PasswordRegisterRequest(
                    username="rejected.user",
                    password="Safe-Password-1405!",
                    display_name="ثبت‌نام دوباره",
                ),
                db,
            )
            self.assertEqual(retry.status, "pending_approval")

    async def test_tag_settings_counts_and_hash_search(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            direct = await db.get(File, self.direct_file_id)
            nested = await db.get(File, self.nested_file_id)
            direct.tags_json = json.dumps(["پروژه", "تگ مستقیم"], ensure_ascii=False)
            nested.description = "پروژه‌ای که فقط در توضیحات آمده"
            await db.commit()
            settings = await update_tag_settings(TagSettingsUpdate(
                tags=[TagDefinition(name="پروژه", color="#14b8a6", category="کار")],
                excluded_tags=["تبلیغ"], show_file_tags=True, display_limit=3,
            ), user, db)
            self.assertEqual(settings.tags[0].file_count, 1)
            self.assertEqual(settings.tags[0].category, "کار")
            self.assertEqual(settings.excluded_tags, ["تبلیغ"])
            result = await list_files(None, None, "#پروژه", 1, 20, db, user)
            self.assertEqual(result.total, 1)
            self.assertEqual(result.files[0].id, direct.id)
            refreshed = await get_tag_settings(user, db)
            self.assertTrue(refreshed.show_file_tags)
            nested.tags_json = json.dumps(["پروژه‌ها"], ensure_ascii=False)
            await db.commit()
            exact = await list_files(None, None, None, 1, 20, db, user, all_levels=True, exact_tag="پروژه")
            self.assertEqual(exact.total, 1)
            self.assertEqual(exact.files[0].id, direct.id)
            discovered = next(item for item in refreshed.tags if item.name == "تگ مستقیم")
            self.assertEqual(discovered.file_count, 1)
            self.assertFalse(discovered.manual)
            self.assertTrue(settings.tags[0].manual)
            saved = await update_tag_settings(TagSettingsUpdate(tags=refreshed.tags), user, db)
            self.assertFalse(next(item for item in saved.tags if item.name == "تگ مستقیم").manual)
            discovered.manual = True
            saved = await update_tag_settings(TagSettingsUpdate(tags=refreshed.tags), user, db)
            self.assertTrue(next(item for item in saved.tags if item.name == "تگ مستقیم").manual)
            self.assertRegex(discovered.color, r"^#[0-9a-f]{6}$")

    async def test_tag_tree_rename_and_cycle(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            direct = await db.get(File, self.direct_file_id)
            direct.tags_json = '["old"]'
            tags = [TagDefinition(name="root", color="#2563eb"),
                    TagDefinition(name="child", parent="root", hidden=True, color="#14b8a6")]
            result = await update_tag_settings(TagSettingsUpdate(
                tags=tags, rename={"previous": "old", "name": "root"}), user, db)
            self.assertEqual(json.loads(direct.tags_json), ["root"])
            self.assertEqual(result.tags[1].parent, "root")
            self.assertTrue(result.tags[1].hidden)
            tags[0].parent = "child"
            with self.assertRaises(HTTPException):
                await update_tag_settings(TagSettingsUpdate(tags=tags), user, db)
            result = await delete_tag_definition("root", user, db)
            self.assertEqual(result.tags[0].parent, "")

    async def test_caption_management_preserves_manual_tags_and_vault(self):
        from app.routers.accounts import caption_tags, remove_caption_tags
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            direct = await db.get(File, self.direct_file_id)
            direct.description = "  example.com/page#ad   text #Ad، #keep\nTags: ad keep"
            direct.tags_json = '["ad"]'
            hidden = self.make_file(user.id, self.folder_id, 931)
            hidden.is_hidden = True
            hidden.description = "#ad #secret"
            db.add(hidden)
            await db.commit()
            counts = {item["name"].lower(): item["count"] for item in await caption_tags(user, db)}
            self.assertEqual(counts["ad"], 1)
            self.assertNotIn("secret", counts)
            result = await remove_caption_tags(TagBatchDelete(names=["ad"]), user, db)
            self.assertEqual(result["updated"], 1)
            self.assertEqual(direct.description, "  example.com/page#ad   text ، #keep\nTags: keep")
            self.assertEqual(json.loads(direct.tags_json), ["ad"])
            self.assertEqual(hidden.description, "#ad #secret")

    async def test_deleting_tag_removes_it_from_definitions_and_files(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            direct = await db.get(File, self.direct_file_id)
            direct.tags_json = json.dumps(["پروژه", "نگه‌دار"], ensure_ascii=False)
            direct.description = "تگ‌ها: پروژه، نگه‌دار\nیادداشت #پروژه"
            await update_tag_settings(TagSettingsUpdate(
                tags=[TagDefinition(name="پروژه", color="#14b8a6"), TagDefinition(name="نگه‌دار", color="#2563eb")],
                show_file_tags=True, display_limit=3,
            ), user, db)
            result = await delete_tag_definition("#پروژه", user, db)
            await db.refresh(direct)
            self.assertNotIn("پروژه", [tag.name for tag in result.tags])
            self.assertEqual(json.loads(direct.tags_json), ["نگه‌دار"])
            self.assertEqual(direct.description, "تگ‌ها: نگه‌دار\nیادداشت")
            self.assertNotIn("پروژه", json.loads(user.tag_exclusions_json))

    async def test_deleting_multiple_tags_removes_them_in_one_pass(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            direct = self.make_file(user.id, self.folder_id, 930)
            direct.tags_json = json.dumps(["اول", "دوم", "باقی"], ensure_ascii=False)
            db.add(direct); await db.commit()
            await update_tag_settings(TagSettingsUpdate(
                tags=[TagDefinition(name="اول", color="#14b8a6"), TagDefinition(name="دوم", color="#2563eb"), TagDefinition(name="باقی", color="#a855f7")],
                show_file_tags=True, display_limit=3,
            ), user, db)
            result = await delete_tag_definitions_batch(TagBatchDelete(names=["اول", "#دوم"]), user, db)
            await db.refresh(direct)
            self.assertEqual([tag.name for tag in result.tags], ["باقی"])
            self.assertEqual(json.loads(direct.tags_json), ["باقی"])

    async def test_stt_duration_limit_rejects_long_input(self):
        async with async_session() as db:
            db.add(TTSUsage(user_id=self.user_id, stt_max_seconds=60))
            await db.commit()
            with self.assertRaisesRegex(ValueError, "مدت فایل"):
                await consume_stt_quota(db, self.user_id, 61)

    async def test_search_supports_comma_and_semicolon_expressions(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            direct = await db.get(File, self.direct_file_id)
            nested = await db.get(File, self.nested_file_id)
            direct.description = "آموزش پایتون"
            direct.tags_json = json.dumps(["مهم", "پروژه"], ensure_ascii=False)
            nested.description = "موسیقی آرام"
            nested.tags_json = json.dumps(["تفریح"], ensure_ascii=False)
            await db.commit()

            and_result = await list_files(None, None, "آموزش،پروژه", 1, 20, db, user)
            self.assertEqual(and_result.total, 1)
            self.assertEqual(and_result.files[0].id, direct.id)

            or_result = await list_files(None, None, "آموزش؛موسیقی", 1, 20, db, user)
            self.assertEqual(or_result.total, 2)

            tag_without_hash = await list_files(None, None, "مهم", 1, 20, db, user)
            self.assertEqual(tag_without_hash.total, 1)

    async def test_search_finds_full_note_content_without_exposing_it(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            note = self.make_file(user.id, self.folder_id, 777)
            note.file_type = "text"
            note.file_name = "یادداشت معمولی"
            db.add(note)
            await db.commit()

            legacy_message = SimpleNamespace(
                text="جلسه درباره معماری سامانه و برنامه انتشار نسخه بعدی",
                document=None,
            )
            with patch("app.routers.files.get_message_from_channel", new_callable=AsyncMock, return_value=legacy_message) as load_note:
                result = await list_files(None, None, "معماری سامانه", 1, 20, db, user)
                load_note.assert_awaited_once_with(note.channel_message_id, note.storage_channel_id)
            self.assertEqual(result.total, 1)
            self.assertEqual(result.files[0].id, note.id)
            self.assertFalse(hasattr(result.files[0], "search_text"))
            await db.refresh(note)
            self.assertIn("معماری سامانه", note.search_text)

            with patch("app.routers.files.get_message_from_channel", new_callable=AsyncMock) as load_note_again:
                tag_only = await list_files(None, None, "#معماری", 1, 20, db, user)
                load_note_again.assert_not_awaited()
            self.assertEqual(tag_only.total, 0)

    async def test_search_tolerates_typo_and_returns_suggestions(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            file = self.make_file(user.id, self.folder_id, 778)
            file.file_name = "گزارش معماری پروژه.md"
            file.search_text = "تصمیم‌های راهبردی جلسه تیم محصول"
            db.add(file)
            await db.commit()

            title_typo = await list_files(None, None, "مهماری", 1, 20, db, user)
            self.assertEqual(title_typo.search_mode, "fuzzy")
            self.assertEqual(title_typo.files[0].id, file.id)
            self.assertIn("گزارش معماری پروژه", title_typo.suggestions)

            content_typo = await list_files(None, None, "راهبرذی", 1, 20, db, user)
            self.assertEqual(content_typo.search_mode, "fuzzy")
            self.assertEqual(content_typo.files[0].id, file.id)

            unrelated = await list_files(None, None, "هواشناسی", 1, 20, db, user)
            self.assertEqual(unrelated.total, 0)
            self.assertEqual(unrelated.suggestions, [])

    async def test_batch_files_can_be_hidden(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            user.vault_password_hash = "configured"
            await batch_update_files(BatchFileUpdate(ids=[self.direct_file_id], is_hidden=True), db, user)
            self.assertTrue((await db.get(File, self.direct_file_id)).is_hidden)

    async def test_hidden_only_returns_hidden_files_without_visible_page_noise(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            direct = await db.get(File, self.direct_file_id)
            direct.is_hidden = True
            await db.commit()
            with patch("app.routers.files.require_vault_access"):
                result = await list_files(
                    folder_id=None, file_type=None, search=None, page=1, per_page=20,
                    db=db, current_user=user, hidden_only=True,
                )
            self.assertEqual(result.total, 1)
            self.assertEqual(result.files[0].id, direct.id)
            self.assertTrue(result.files[0].is_hidden)

    async def test_selected_files_are_copied_to_signed_in_telegram_chat_in_requested_order(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            request = self.auth_request()
            request.state.signed_in_user = user
            sender = AsyncMock()
            with patch("app.routers.files.telegram.copy_message_balanced", sender):
                result = await send_files_to_telegram(
                    SendToTelegramRequest(ids=[self.nested_file_id, self.direct_file_id]),
                    request, db, user,
                )
            self.assertEqual(result, {"sent": 2, "failed": []})
            self.assertEqual(
                [call.kwargs["message_id"] for call in sender.await_args_list],
                [102, 101],
            )

    async def test_shared_storage_stats_only_count_granted_scope(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            request = self.auth_request()
            request.state.workspace_scope = {"folder_ids": [], "file_ids": [self.direct_file_id]}
            request.state.workspace_allowed_folder_ids = set()
            result = await get_storage_stats(db, user, request)
            self.assertEqual(result["total_size"], 5)

    async def asyncTearDown(self):
        await engine.dispose()

    async def test_deleted_storage_message_purges_source_but_only_clears_variants(self):
        from app.storage_sync import purge_deleted_storage_messages

        channel_id = -100987654321
        async with async_session() as db:
            direct = await db.get(File, self.direct_file_id)
            nested = await db.get(File, self.nested_file_id)
            folder = await db.get(Folder, self.folder_id)
            direct.storage_channel_id = channel_id
            nested.audio_variant_storage_channel_id = channel_id
            nested.audio_variant_message_id = 900
            nested.audio_variant_file_id = "variant-file"
            nested.audio_variant_unique_id = "variant-unique"
            nested.audio_variant_size = 123
            folder.cover_file_id = direct.id
            await db.commit()

            removed = await purge_deleted_storage_messages(db, channel_id, [101, 900])

            self.assertEqual(removed, [self.direct_file_id])
            self.assertIsNone(await db.get(File, self.direct_file_id))
            surviving = await db.get(File, self.nested_file_id)
            self.assertIsNotNone(surviving)
            self.assertIsNone(surviving.audio_variant_message_id)
            self.assertIsNone(surviving.audio_variant_file_id)
            await db.refresh(folder)
            self.assertIsNone(folder.cover_file_id)

    @staticmethod
    def make_file(user_id: int, folder_id: int | None, message_id: int) -> File:
        return File(
            user_id=user_id, folder_id=folder_id, channel_message_id=message_id,
            file_id=f"test:{message_id}", file_unique_id=f"unique:{message_id}",
            file_name=f"file-{message_id}.txt", file_size=5,
            mime_type="text/plain", file_type="document",
        )

    async def test_image_neighbors_respect_order_visibility_and_workspace_scope(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            images = []
            for index in range(6):
                image = self.make_file(user.id, self.folder_id, 300 + index)
                image.file_type = "image"
                image.mime_type = "image/jpeg"
                image.file_name = f"photo-{index}.jpg"
                image.created_at = datetime(2026, 1, index + 1)
                images.append(image)
            images[5].is_hidden = True
            db.add_all(images)
            await db.flush()
            request = self.auth_request()
            result = await image_neighbors(images[2].id, request, db, user)
            self.assertEqual([item.id for item in result["items"]], [image.id for image in reversed(images[:5])])

            request.state.workspace_scope = {"folder_ids": [], "file_ids": [images[1].id, images[2].id, images[3].id]}
            request.state.workspace_allowed_folder_ids = set()
            result = await image_neighbors(images[2].id, request, db, user)
            self.assertEqual([item.id for item in result["items"]], [image.id for image in reversed(images[1:4])])
            with self.assertRaises(HTTPException) as error:
                await image_neighbors(images[0].id, request, db, user)
            self.assertEqual(error.exception.status_code, 404)

    async def test_keep_contents_moves_direct_files_and_children_up(self):
        async with async_session() as db:
            folder = await db.get(Folder, self.folder_id)
            await delete_folder_contents(db, folder, False)
            await db.commit()
        async with async_session() as db:
            self.assertIsNone(await db.get(Folder, self.folder_id))
            self.assertEqual((await db.get(Folder, self.child_id)).parent_id, self.parent_id)
            direct = (await db.execute(select(File).where(File.channel_message_id == 101))).scalar_one()
            nested = (await db.execute(select(File).where(File.channel_message_id == 102))).scalar_one()
            self.assertEqual(direct.folder_id, self.parent_id)
            self.assertEqual(nested.folder_id, self.child_id)

    async def test_delete_everything_removes_descendants_and_progress(self):
        async with async_session() as db:
            with patch("app.routers.folders.delete_from_storage_channel", new_callable=AsyncMock, return_value=True) as delete_remote:
                await delete_folder_contents(db, await db.get(Folder, self.folder_id), True)
                await db.commit()
                delete_remote.assert_awaited_once_with([101, 102])
        async with async_session() as db:
            self.assertIsNone(await db.get(Folder, self.folder_id))
            self.assertIsNone(await db.get(Folder, self.child_id))
            self.assertEqual((await db.execute(select(File))).scalars().all(), [])
            self.assertEqual((await db.execute(select(WatchProgress))).scalars().all(), [])

    async def test_folder_list_includes_only_active_share_status(self):
        from app.models import PublicCollectionShare

        async with async_session() as db:
            user = await db.get(User, self.user_id)

            async def active():
                result = await list_folders(parent_id=self.parent_id, db=db, current_user=user)
                return next(item.has_active_share for item in result if item.id == self.folder_id)

            self.assertFalse(await active())
            share = PublicCollectionShare(owner_user_id=user.id, resource_type="folder",
                                          resource_id=self.folder_id, public_hash="test-folder-share")
            db.add(share)
            await db.flush()
            self.assertTrue(await active())
            share.view_limit = share.view_count = 1
            await db.flush()
            self.assertFalse(await active())
            share.view_limit = None
            share.expires_at = datetime.utcnow() - timedelta(seconds=1)
            await db.flush()
            self.assertFalse(await active())

    async def test_root_folder_count_includes_nested_files(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            folders = await list_folders(parent_id=None, sort="name:asc", favorite_only=False, db=db, current_user=user)
        parent = next(folder for folder in folders if folder.id == self.parent_id)
        self.assertEqual(parent.file_count, 2)
        self.assertTrue(any(folder.is_default for folder in folders))

    async def test_remote_delete_failure_still_removes_stale_database_records(self):
        async with async_session() as db:
            with patch("app.routers.folders.delete_from_storage_channel", new_callable=AsyncMock, return_value=False):
                await delete_folder_contents(db, await db.get(Folder, self.folder_id), True)
                await db.commit()
        async with async_session() as db:
            self.assertIsNone(await db.get(Folder, self.folder_id))
            self.assertEqual((await db.execute(select(File))).scalars().all(), [])

    async def test_move_folder_into_child_is_rejected(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            with self.assertRaises(HTTPException) as raised:
                await update_folder(self.folder_id, FolderUpdate(parent_id=self.child_id), db, user)
            self.assertEqual(raised.exception.status_code, 400)

    async def test_folder_description_can_be_added_edited_and_removed(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            updated = await update_folder(
                self.folder_id, FolderUpdate(description="  توضیح پوشه  "), db, user
            )
            self.assertEqual(updated.description, "توضیح پوشه")
            cleared = await update_folder(
                self.folder_id, FolderUpdate(description=""), db, user
            )
            self.assertIsNone(cleared.description)

    async def test_file_description_can_be_added_edited_and_removed(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            updated = await update_file(
                self.direct_file_id, FileUpdate(description="  توضیح فایل  "), db, user
            )
            self.assertEqual(updated.description, "توضیح فایل")
            cleared = await update_file(
                self.direct_file_id, FileUpdate(description=""), db, user
            )
            self.assertIsNone(cleared.description)

    async def test_file_and_folder_blur_state_is_persisted_and_returned(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            blurred_file = await update_file(
                self.direct_file_id, FileUpdate(is_blurred=True), db, user, None
            )
            blurred_folder = await update_folder(
                self.folder_id, FolderUpdate(is_blurred=True), db, user, None
            )
            self.assertTrue(blurred_file.is_blurred)
            self.assertTrue(blurred_folder.is_blurred)

        async with async_session() as verification_db:
            self.assertTrue((await verification_db.get(File, self.direct_file_id)).is_blurred)
            self.assertTrue((await verification_db.get(Folder, self.folder_id)).is_blurred)

    async def test_dedicated_description_update_is_committed_and_can_be_cleared(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            updated = await update_file_description(
                self.direct_file_id, FileDescriptionUpdate(description="  متن ماندگار  "), db, user, None
            )
            self.assertEqual(updated.description, "متن ماندگار")
        async with async_session() as verification_db:
            saved = await verification_db.get(File, self.direct_file_id)
            self.assertEqual(saved.description, "متن ماندگار")
            user = await verification_db.get(User, self.user_id)
            cleared = await update_file_description(
                self.direct_file_id, FileDescriptionUpdate(description=""), verification_db, user, None
            )
            self.assertIsNone(cleared.description)
        async with async_session() as verification_db:
            saved = await verification_db.get(File, self.direct_file_id)
            self.assertIsNone(saved.description)

    async def test_folder_color_and_icon_can_be_customized(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            updated = await update_folder(
                self.folder_id, FolderUpdate(color="#12abef", icon="🎵"), db, user
            )
            self.assertEqual(updated.color, "#12ABEF")
            self.assertEqual(updated.icon, "🎵")
            cleared = await update_folder(
                self.folder_id, FolderUpdate(color="", icon=""), db, user
            )
            self.assertIsNone(cleared.color)
            self.assertIsNone(cleared.icon)

    async def test_activity_feeds_include_recent_and_in_progress_files(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            activity = await get_activity(limit=50, db=db, current_user=user)

            self.assertEqual({item.id for item in activity.recent}, {self.direct_file_id, self.nested_file_id})
            self.assertEqual(len(activity.continue_watching), 1)
            self.assertEqual(activity.continue_watching[0].last_pos, 20)

    async def test_playlist_add_and_manual_reorder(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            first = self.make_file(user.id, None, 301)
            first.file_type, first.file_name, first.duration = "audio", "first.mp3", 120
            second = self.make_file(user.id, None, 302)
            second.file_type, second.file_name, second.duration = "video", "second.mp4", 240
            db.add_all([first, second])
            await db.commit()
            playlist = await create_playlist(PlaylistCreate(name="رانندگی"), db, user)
            result = await add_playlist_items(playlist.id, PlaylistAddItems(file_ids=[first.id, second.id]), db, user)
            self.assertEqual([item.file.id for item in result.items], [first.id, second.id])
            reordered = await reorder_playlist(playlist.id, PlaylistReorder(file_ids=[second.id, first.id]), db, user)
            self.assertEqual([item.file.id for item in reordered.items], [second.id, first.id])
            self.assertEqual(reordered.total_duration, 360)

        from app.telegram import build_clients
        build_clients()
        from app.bot import render_playlist_detail
        panel = SimpleNamespace(edit=AsyncMock())
        await render_playlist_detail(panel, 111, playlist.id)
        markup = panel.edit.await_args.kwargs["reply_markup"]
        labels = [button.text for row in markup.inline_keyboard for button in row]
        play_from_start = markup.inline_keyboard[2][0]
        self.assertEqual(play_from_start.text, "پخش از ابتدا")
        self.assertEqual(play_from_start.callback_data, f"plplay:{playlist.id}:0")
        self.assertIn("⚙️ تنظیمات نام و توضیح", labels)
        self.assertIn("🗑️ حذف پلی‌لیست", labels)

    async def test_saved_filters_are_validated_and_persisted(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            payload = SavedFiltersUpdate(filters=[SavedFilter(
                id="music-notes",
                name="  صداهای نشان‌شده  ",
                query="#مهم",
                file_types=["audio", "audio"],
                favorite_only=True,
                sort="name:asc",
            )])
            saved = await update_saved_filters(payload, user, db)
            self.assertEqual(saved[0]["name"], "صداهای نشان‌شده")
            self.assertEqual(saved[0]["file_types"], ["audio"])

        async with async_session() as db:
            user = await db.get(User, self.user_id)
            restored = await get_saved_filters(user)
            self.assertEqual(restored[0]["query"], "#مهم")
            self.assertTrue(restored[0]["favorite_only"])

    async def test_playlist_item_reorder_is_returned_and_persisted(self):
        """The web client reorders playlist-item IDs, including duplicate files."""
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            first = self.make_file(user.id, None, 311)
            first.file_type, first.file_name = "audio", "repeat.mp3"
            second = self.make_file(user.id, None, 312)
            second.file_type, second.file_name = "video", "clip.mp4"
            db.add_all([first, second])
            await db.commit()
            playlist = await create_playlist(PlaylistCreate(name="ترتیب آیتم‌ها"), db, user)
            created = await add_playlist_items(
                playlist.id,
                PlaylistAddItems(file_ids=[first.id, second.id, first.id], allow_duplicates=True),
                db,
                user,
            )
            requested = [created.items[2].id, created.items[0].id, created.items[1].id]
            response = await reorder_playlist(playlist.id, PlaylistReorder(item_ids=requested), db, user)
            self.assertEqual([item.id for item in response.items], requested)

        async with async_session() as db:
            stored = (await db.execute(
                select(PlaylistItem).where(PlaylistItem.playlist_id == playlist.id).order_by(PlaylistItem.position)
            )).scalars().all()
            self.assertEqual([item.id for item in stored], requested)

    async def test_playlist_collage_has_four_distinct_stable_and_selectable_covers(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            files = []
            for message_id in range(321, 326):
                file = self.make_file(user.id, None, message_id)
                file.file_type = "audio"
                file.thumbnail_file_id = f"thumb-{message_id}"
                files.append(file)
            db.add_all(files)
            await db.commit()
            playlist = await create_playlist(PlaylistCreate(name="کاورهای انتخابی"), db, user)
            created = await add_playlist_items(playlist.id, PlaylistAddItems(file_ids=[file.id for file in files]), db, user)
            self.assertEqual(created.cover_media_ids, [file.id for file in files[:4]])
            self.assertEqual(len(set(created.cover_urls)), 4)

            reversed_ids = [file.id for file in reversed(files)]
            reordered = await reorder_playlist(playlist.id, PlaylistReorder(file_ids=reversed_ids), db, user)
            self.assertEqual(reordered.cover_media_ids, created.cover_media_ids)

            chosen = [files[4].id, files[2].id, files[0].id, files[1].id]
            updated = await update_playlist(playlist.id, PlaylistUpdate(cover_media_ids=chosen), db, user)
            self.assertEqual(updated.cover_media_ids, chosen)
            self.assertTrue(updated.cover_is_manual)
            self.assertEqual(len(set(updated.cover_urls)), 4)
            reordered_again = await reorder_playlist(playlist.id, PlaylistReorder(file_ids=[file.id for file in files]), db, user)
            self.assertEqual(reordered_again.cover_media_ids, chosen)

            with self.assertRaises(HTTPException):
                await update_playlist(playlist.id, PlaylistUpdate(cover_media_ids=[files[0].id, files[0].id]), db, user)

    async def test_playlist_rejects_non_media_file(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            playlist = await create_playlist(PlaylistCreate(name="فقط رسانه"), db, user)
            with self.assertRaises(HTTPException) as raised:
                await add_playlist_items(playlist.id, PlaylistAddItems(file_ids=[self.direct_file_id]), db, user)
            self.assertEqual(raised.exception.status_code, 400)

    async def test_playlist_shuffle_preserves_all_items(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            media = []
            for message_id in (401, 402, 403):
                file = self.make_file(user.id, None, message_id)
                file.file_type = "audio"
                media.append(file)
            db.add_all(media)
            await db.commit()
            playlist = await create_playlist(PlaylistCreate(name="شافل"), db, user)
            await add_playlist_items(playlist.id, PlaylistAddItems(file_ids=[item.id for item in media]), db, user)
            shuffled = await shuffle_playlist(playlist.id, db, user)
            self.assertEqual({item.file.id for item in shuffled.items}, {item.id for item in media})
            self.assertEqual([item.position for item in shuffled.items], [0, 1, 2])

    async def test_forwarded_kashoob_audio_strips_caption_before_copy_for_allowed_user(self):
        from sqlalchemy.orm import undefer
        from app.telegram import build_clients
        build_clients()
        from app import bot
        from app.lyrics_sources import SourceLyrics

        async with async_session() as db:
            user = await db.get(User, self.user_id)
        sender = SimpleNamespace(id=user.telegram_id, username=None, first_name=None, last_name=None)
        media = SimpleNamespace(file_id="audio", file_unique_id="forwarded-kashoob", file_size=8,
                                mime_type="audio/mpeg", file_name="track.mp3", duration=30)
        message = SimpleNamespace(
            id=10, from_user=sender, chat=SimpleNamespace(id=sender.id), audio=media,
            forward_origin=SimpleNamespace(chat=SimpleNamespace(username="Kashoob_Media")),
            caption="کپشن کانال #تبلیغ",
        )
        storage = AsyncMock(return_value=SimpleNamespace(id=903, audio=media))
        status = SimpleNamespace(edit=AsyncMock(), id=5, chat=message.chat)
        source = SourceLyrics("متن نمونه", "https://kashoob.com/audio/Ab12")

        with (
            patch("app.config.Settings.can_attach_kashoob_lyrics", side_effect=[True, False]),
            patch.object(bot, "get_or_create_user", AsyncMock(return_value=user)),
            patch.object(bot, "get_active_drawer_id", AsyncMock(return_value=None)),
            patch.object(bot, "forward_to_storage_channel", storage),
            patch.object(bot, "resolve_kashoob_forward", AsyncMock(return_value=(source, "مداح"))) as lookup,
            patch.object(bot, "delete_preview_later", AsyncMock()),
        ):
            saved = await bot._handle_file_impl(None, message, status, show_editor=False)
            ordinary = await bot._handle_file_impl(None, message, status, show_editor=False)

        lookup.assert_awaited_once_with(message, media)
        storage.assert_awaited_once_with(message, saved.storage_channel_id, caption="")
        async with async_session() as db:
            files = (await db.scalars(select(File).where(File.id.in_([saved.id, ordinary.id]))
                .options(undefer(File.custom_lyrics), undefer(File.lyrics_source_url))
                .order_by(File.id))).all()
        self.assertIsNone(files[0].description)
        self.assertEqual(files[0].tags_json, "[]")
        self.assertEqual(files[0].custom_lyrics, source.text)
        self.assertEqual(files[0].lyrics_source_url, source.url)
        self.assertIsNone(files[1].custom_lyrics)

    async def test_web_upload_sends_media_to_storage_and_creates_file(self):
        media = SimpleNamespace(
            file_id="telegram-file",
            file_unique_id="telegram-unique",
            file_size=4,
            mime_type="video/mp4",
            duration=10,
            width=640,
            height=360,
            thumbs=[],
        )
        sent = SimpleNamespace(id=901, video=media, audio=None, document=None)
        fake_client = SimpleNamespace(
            send_video=AsyncMock(return_value=sent),
            send_audio=AsyncMock(),
            send_document=AsyncMock(),
        )
        upload = UploadFile(
            file=io.BytesIO(b"test"),
            filename="my_video.mp4",
            headers=Headers({"content-type": "video/mp4"}),
        )

        with patch("app.routers.files.telegram.tg_client", fake_client):
            async with async_session() as db:
                user = await db.get(User, self.user_id)
                result = await upload_file(upload, None, "توضیح", db, user, embedded=False)

                self.assertEqual(result.file_name, "my_video.mp4")
                self.assertEqual(result.file_type, "video")
                fake_client.send_video.assert_awaited_once()
                saved = (
                    await db.execute(select(File).where(File.channel_message_id == 901))
                ).scalar_one()
                self.assertEqual(saved.description, "توضیح")
                self.assertEqual(saved.content_hash, "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08")

    async def test_kashoob_upload_saves_lyrics_and_source_for_audio_and_shortcut(self):
        from sqlalchemy.orm import undefer

        url = "https://kashoob.com/audio/example"
        media = SimpleNamespace(
            file_id="audio-file", file_unique_id="audio-unique", file_size=4,
            mime_type="audio/mpeg", duration=10, thumbs=[],
        )
        client = SimpleNamespace(send_audio=AsyncMock(return_value=SimpleNamespace(
            id=903, audio=media, video=None, document=None,
        )))
        source = SimpleNamespace(text="متن آزمایشی", url=url)
        with (
            patch("app.routers.files.telegram.tg_client", client),
            patch("app.routers.files.load_kashoob_lyrics", AsyncMock(return_value=source)),
            patch("app.config.Settings.can_attach_kashoob_lyrics", return_value=True),
        ):
            async with async_session() as db:
                user = await db.get(User, self.user_id)
                results = []
                for _ in range(2):
                    upload = UploadFile(
                        file=io.BytesIO(b"test"), filename="sample.mp3",
                        headers=Headers({"content-type": "audio/mpeg"}),
                    )
                    results.append(await upload_file(upload, None, None, db, user, embedded=False, kashoob_source_url=url))
                items = (await db.scalars(
                    select(File).where(File.id.in_([item.id for item in results]))
                    .options(undefer(File.custom_lyrics), undefer(File.lyrics_source_url))
                )).all()
                self.assertEqual(len(items), 2)
                for item in items:
                    self.assertEqual(item.custom_lyrics, source.text)
                    self.assertEqual(item.lyrics_source_url, source.url)
                self.assertTrue(results[1].is_shortcut)
                client.send_audio.assert_awaited_once()

    async def test_duplicate_web_upload_creates_shortcut_without_sending_again(self):
        async with async_session() as db:
            original = self.make_file(self.user_id, None, 902)
            original.content_hash = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
            db.add(original)
            await db.commit()
            user = await db.get(User, self.user_id)
            upload = UploadFile(
                file=io.BytesIO(b"test"), filename="duplicate.txt",
                headers=Headers({"content-type": "text/plain"}),
            )
            fake_client = SimpleNamespace(
                send_video=AsyncMock(), send_audio=AsyncMock(), send_document=AsyncMock(),
            )
            with patch("app.routers.files.telegram.tg_client", fake_client):
                result = await upload_file(upload, None, None, db, user, embedded=True)
            self.assertTrue(result.is_shortcut)
            self.assertEqual(result.file_name, "duplicate.txt")
            self.assertEqual(result.file_id, original.file_id)
            embedded_file=await db.get(File,result.id)
            self.assertTrue(embedded_file.is_embedded)
            listing=await list_files(folder_id=None,file_type=None,search=None,page=1,per_page=20,db=db,current_user=user)
            self.assertNotIn(result.id,{item.id for item in listing.files})
            fake_client.send_document.assert_not_awaited()

    async def test_player_state_round_trip_preserves_queue_order(self):
        async with async_session() as db:
            first = self.make_file(self.user_id, None, 910); first.file_type = "audio"
            second = self.make_file(self.user_id, None, 911); second.file_type = "video"
            db.add_all([first, second]); await db.commit()
            user = await db.get(User, self.user_id)
            saved = await save_player_state(PlayerStateUpdate(
                file_ids=[second.id, first.id], current_index=1, repeat_mode="all", position=42,
            ), db, user)
            self.assertEqual([item.id for item in saved.files], [second.id, first.id])
            restored = await get_player_state(db, user)
            self.assertEqual([item.id for item in restored.files], [second.id, first.id])
            self.assertEqual((restored.current_index, restored.repeat_mode, restored.position), (1, "all", 42))

    async def test_corrupted_persisted_player_and_offline_json_fall_back_safely(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            user.player_state_json = '{"file_ids":"invalid","current_index":"bad","position":{},"updated_at":[]}'
            user.offline_manifest_json = '[]'
            await db.commit()

            player = await get_player_state(db, user)
            offline = await get_offline_manifest(db, user)

            self.assertEqual(player.files, [])
            self.assertEqual((player.current_index, player.position, player.updated_at), (-1, 0, None))
            self.assertEqual((offline.file_ids, offline.updated_at), ([], None))

    async def test_public_share_security_settings_are_persisted_and_unlockable(self):
        async with async_session() as db:
            item = self.make_file(self.user_id, None, 919); item.file_type = "audio"
            db.add(item); await db.commit()
            user = await db.get(User, self.user_id)
            request = Request({"type":"http","method":"POST","path":f"/api/files/{item.id}/share","headers":[(b"user-agent",b"Komod Test")],"client":("127.0.0.1",1234)})
            response = await share_file(item.id, request, PublicShareCreate(
                expires_in_hours=24, password="secret12", allow_download=False, view_limit=3,
            ), db, user)
            self.assertTrue(response.public_hash)
            self.assertTrue(response.public_password_protected)
            self.assertFalse(response.public_allow_download)
            self.assertEqual(response.public_view_limit, 3)
            stored = await db.get(File, item.id)
            self.assertNotEqual(stored.public_password_hash, "secret12")
            info_request = Request({"type":"http","method":"GET","path":f"/api/stream/s/{stored.public_hash}/info","headers":[],"client":("127.0.0.1",1234)})
            info = await public_share_info(stored.public_hash, info_request, db)
            self.assertTrue(info["password_required"])
            self.assertFalse(info["allow_download"])
            unlocked = await unlock_public_share(stored.public_hash, PublicShareUnlock(password="secret12"), info_request, db)
            self.assertTrue(unlocked["access_token"])
            events = (await db.execute(select(SecurityEvent).where(SecurityEvent.user_id == user.id))).scalars().all()
            self.assertIn("public_link_created", {event.event_type for event in events})
            self.assertIn("public_link_unlocked", {event.event_type for event in events})

    async def test_public_share_center_lists_and_revokes_selected_links(self):
        async with async_session() as db:
            item = self.make_file(self.user_id, None, 920); item.file_type = "document"
            db.add(item); await db.commit()
            user = await db.get(User, self.user_id)
            request = Request({"type":"http","method":"POST","path":"/api/files/public-shares/revoke","headers":[(b"user-agent",b"Komod Test")],"client":("127.0.0.1",1234)})
            await share_file(item.id, request, PublicShareCreate(expires_in_hours=24, allow_download=True), db, user)
            request.state.signed_in_user = SimpleNamespace(id=user.id + 100)
            with self.assertRaises(HTTPException) as denied:
                await list_public_shares(request, db, user)
            self.assertEqual(denied.exception.status_code, 403)
            request.state.signed_in_user = user
            shares = await list_public_shares(request, db, user)
            listed = next(value for value in shares if value["file_id"] == item.id)
            self.assertEqual(listed["file_name"], item.file_name)
            self.assertFalse(listed["expired"])
            result = await revoke_public_shares(PublicShareRevokeBatch(file_ids=[item.id]), request, db, user)
            self.assertEqual(result["revoked"], 1)
            self.assertFalse(any(value["file_id"] == item.id for value in await list_public_shares(request, db, user)))
            events = (await db.execute(select(SecurityEvent).where(SecurityEvent.user_id == user.id))).scalars().all()
            self.assertIn("public_links_revoked", {event.event_type for event in events})

    async def test_account_export_excludes_secrets_and_keeps_library_metadata(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            user.password_hash = "must-not-leak"
            user.gemini_api_keys_encrypted = "also-secret"
            await db.commit()
            response = await export_account_data(user, db)
            payload = json.loads(response.body.decode("utf-8"))
            self.assertEqual(payload["format"], "komod-account-export")
            self.assertTrue(payload["folders"])
            self.assertTrue(payload["files"])
            serialized = response.body.decode("utf-8")
            self.assertNotIn("must-not-leak", serialized)
            self.assertNotIn("also-secret", serialized)

    async def test_account_backup_restore_merges_file_metadata_and_playlists(self):
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            media = await db.get(File, self.direct_file_id)
            media.file_type = "audio"
            media.file_name = "original.mp3"
            media.tags_json = '["آرشیو"]'
            playlist = Playlist(user_id=user.id, name="نسخه پشتیبان", position=0)
            db.add(playlist); await db.flush()
            db.add(PlaylistItem(playlist_id=playlist.id, file_id=media.id, position=0))
            await db.commit()
            backup = json.loads((await export_account_data(user, db)).body.decode("utf-8"))
            media.file_name = "changed.mp3"
            media.tags_json = "[]"
            await db.delete(playlist)
            await db.commit()
            request = Request({"type":"http","method":"POST","path":"/api/accounts/import","headers":[(b"user-agent",b"Komod Test")],"client":("127.0.0.1",1234)})
            result = await import_account_data(request, backup, user, db)
            await db.refresh(media)
            self.assertEqual(media.file_name, "original.mp3")
            self.assertEqual(json.loads(media.tags_json), ["آرشیو"])
            self.assertEqual(result["playlists_restored"], 1)
            restored = (await db.execute(select(Playlist).where(Playlist.user_id == user.id, Playlist.name == "نسخه پشتیبان").options(selectinload(Playlist.items)))).scalar_one()
            self.assertEqual([item.file_id for item in restored.items], [media.id])

    async def test_offline_manifest_keeps_owned_visible_files_in_selected_order(self):
        async with async_session() as db:
            first = self.make_file(self.user_id, None, 920)
            second = self.make_file(self.user_id, None, 921)
            hidden = self.make_file(self.user_id, None, 922); hidden.is_hidden = True
            db.add_all([first, second, hidden]); await db.commit()
            user = await db.get(User, self.user_id)
            saved = await save_offline_manifest(OfflineManifestUpdate(
                file_ids=[second.id, hidden.id, first.id, second.id],
            ), db, user)
            self.assertEqual(saved.file_ids, [second.id, first.id])
            restored = await get_offline_manifest(db, user)
            self.assertEqual(restored.file_ids, [second.id, first.id])

    async def test_history_and_recommendations_use_progress_folder_and_tags(self):
        async with async_session() as db:
            current = self.make_file(self.user_id, self.folder_id, 912); current.file_type = "audio"; current.tags_json = '["آرام"]'
            related = self.make_file(self.user_id, self.folder_id, 913); related.file_type = "audio"; related.tags_json = '["آرام"]'
            unrelated = self.make_file(self.user_id, None, 914); unrelated.file_type = "video"
            db.add_all([current, related, unrelated]); await db.flush()
            db.add(WatchProgress(user_id=self.user_id, file_id=current.id, position=12, duration=100))
            await db.commit()
            user = await db.get(User, self.user_id)
            history = await playback_history(1, 30, db, user)
            self.assertEqual(history.files[0].id, current.id)
            suggestions = await playback_recommendations(current.id, 10, db, user)
            self.assertEqual(suggestions[0].id, related.id)

    async def test_deleting_shortcut_keeps_shared_storage_message(self):
        async with async_session() as db:
            original = self.make_file(self.user_id, None, 903)
            shortcut = self.make_file(self.user_id, None, 903)
            shortcut.file_unique_id = original.file_unique_id
            shortcut.is_shortcut = True
            db.add_all([original, shortcut])
            await db.commit()
            user = await db.get(User, self.user_id)
            with patch("app.routers.files.delete_from_storage_channel", new_callable=AsyncMock) as remove:
                result = await delete_file(shortcut.id, db, user)
            self.assertFalse(result["storage_deleted"])
            remove.assert_not_awaited()
            self.assertIsNotNone(await db.get(File, original.id))

    async def test_storage_error_does_not_block_file_deletion(self):
        async with async_session() as db:
            item = self.make_file(self.user_id, None, 996)
            db.add(item); await db.commit()
            user = await db.get(User, self.user_id)
            user.delete_storage_files = True
            with patch("app.routers.files.delete_from_storage_channel", new_callable=AsyncMock, side_effect=RuntimeError("missing message")):
                result = await delete_file(item.id, db, user)
            self.assertTrue(result["storage_cleanup_failed"])
            self.assertIsNone(await db.get(File, item.id))

    async def test_multiple_file_types_can_be_filtered_together(self):
        async with async_session() as db:
            video = self.make_file(self.user_id, None, 120)
            video.file_type = "video"
            db.add(video)
            await db.commit()
            user = await db.get(User, self.user_id)
            result = await list_files(None, "video,text", None, 1, 20, db, user)
            self.assertEqual([item.file_type for item in result.files], ["video"])

    async def test_files_support_multi_level_sorting(self):
        async with async_session() as db:
            first = self.make_file(self.user_id, None, 121)
            first.file_name, first.file_type = "B", "video"
            second = self.make_file(self.user_id, None, 122)
            second.file_name, second.file_type = "A", "audio"
            third = self.make_file(self.user_id, None, 123)
            third.file_name, third.file_type = "A", "video"
            db.add_all([first, second, third])
            await db.commit()
            created_ids = {first.id, second.id, third.id}
            user = await db.get(User, self.user_id)
            result = await list_files(None, None, None, 1, 20, db, user, "name:asc,type:desc")
            created = [item.file_type for item in result.files if item.id in created_ids]
            self.assertEqual(created, ["video", "audio", "video"])

    async def test_batch_edit_preserves_extensions_and_updates_descriptions(self):
        async with async_session() as db:
            first = self.make_file(self.user_id, None, 124)
            first.file_name = "one.mp4"
            first.description = "old"
            second = self.make_file(self.user_id, None, 125)
            second.file_name = "two.mp3"
            db.add_all([first, second])
            await db.commit()
            user = await db.get(User, self.user_id)
            result = await batch_update_files(BatchFileUpdate(
                ids=[first.id, second.id], description_mode="append", description="new",
                rename_mode="prefix", rename_value="fav-",
            ), db, user)
            self.assertEqual(result["updated"], 2)
            self.assertEqual({item.id for item in result["files"]}, {first.id, second.id})
            self.assertEqual({item.file_name for item in result["files"]}, {"fav-one.mp4", "fav-two.mp3"})
            refreshed = (await db.execute(select(File).where(File.id.in_([first.id, second.id])).order_by(File.id))).scalars().all()
            self.assertEqual([item.file_name for item in refreshed], ["fav-one.mp4", "fav-two.mp3"])
            self.assertEqual([item.description for item in refreshed], ["old\nnew", "new"])

    async def test_batch_edit_cleans_links_mentions_and_hashtags(self):
        async with async_session() as db:
            item = self.make_file(self.user_id, None, 128)
            item.description = "دیدن [راهنما](https://example.com/x) @sample_user #تبلیغ\nمتن باقی می‌ماند"
            db.add(item); await db.commit(); await db.refresh(item)
            user = await db.get(User, self.user_id)
            await batch_update_files(BatchFileUpdate(
                ids=[item.id], cleanup_links=True, cleanup_mentions=True, cleanup_hashtags=True,
            ), db, user)
            await db.refresh(item)
            self.assertEqual(item.description, "دیدن راهنما\nمتن باقی می‌ماند")

    async def test_batch_edit_adds_removes_and_replaces_tags(self):
        async with async_session() as db:
            first = self.make_file(self.user_id, None, 126)
            first.tags_json = '["مهم", "قدیمی"]'
            second = self.make_file(self.user_id, None, 127)
            second.tags_json = '["موسیقی"]'
            db.add_all([first, second])
            await db.commit()
            user = await db.get(User, self.user_id)

            await batch_update_files(BatchFileUpdate(
                ids=[first.id, second.id], tags_add=["جدید", "مهم"], tags_remove=["قدیمی"],
            ), db, user)
            refreshed = (await db.execute(select(File).where(
                File.id.in_([first.id, second.id])
            ).order_by(File.id))).scalars().all()
            self.assertEqual(json.loads(refreshed[0].tags_json), ["مهم", "جدید"])
            self.assertEqual(json.loads(refreshed[1].tags_json), ["موسیقی", "جدید", "مهم"])

            await batch_update_files(BatchFileUpdate(
                ids=[first.id, second.id], tags_replace=["یکسان", "یکسان"],
            ), db, user)
            refreshed = (await db.execute(select(File).where(
                File.id.in_([first.id, second.id])
            ).order_by(File.id))).scalars().all()
            self.assertEqual([json.loads(item.tags_json) for item in refreshed], [["یکسان"], ["یکسان"]])

    async def test_folder_management_groups_edit_actions(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import handle_callback, settings
        callback = SimpleNamespace(
            data=f"folder_actions:{self.folder_id}",
            from_user=SimpleNamespace(id=111),
            message=SimpleNamespace(edit=AsyncMock(), chat=SimpleNamespace(id=111)),
            answer=AsyncMock(),
        )
        with patch.object(settings, "auth_users_str", ""):
            await handle_callback(None, callback)
        markup = callback.message.edit.await_args.kwargs["reply_markup"]
        callback_data = [button.callback_data for row in markup.inline_keyboard for button in row]
        self.assertIn(f"folder_edit:{self.folder_id}", callback_data)
        callback.data = f"folder_edit:{self.folder_id}"
        callback.message.edit.reset_mock()
        with patch.object(settings, "auth_users_str", ""):
            await handle_callback(None, callback)
        edit_markup = callback.message.edit.await_args.kwargs["reply_markup"]
        edit_callbacks = [button.callback_data for row in edit_markup.inline_keyboard for button in row]
        self.assertIn(f"folderdesc:{self.folder_id}", edit_callbacks)

    async def test_bot_ui_state_persists_across_memory_reset(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import (
            batch_return_targets, batch_selections, current_drawers,
            library_filters, load_user_ui_state, loaded_ui_state_users,
            persist_user_ui_state, search_filters, search_queries, sort_preferences,
        )
        telegram_id = 111
        current_drawers[telegram_id] = self.folder_id
        library_filters[telegram_id] = {"video", "audio"}
        search_filters[telegram_id] = {"folder"}
        search_queries[telegram_id] = "سفر"
        sort_preferences[telegram_id] = [("name", "asc"), ("type", "desc")]
        batch_return_targets[telegram_id] = "files:0"
        batch_selections[telegram_id] = {self.direct_file_id}
        await persist_user_ui_state(telegram_id)

        current_drawers.pop(telegram_id, None)
        library_filters.pop(telegram_id, None)
        search_filters.pop(telegram_id, None)
        search_queries.pop(telegram_id, None)
        sort_preferences.pop(telegram_id, None)
        batch_return_targets.pop(telegram_id, None)
        batch_selections.pop(telegram_id, None)
        loaded_ui_state_users.discard(telegram_id)
        await load_user_ui_state(telegram_id)

        self.assertEqual(current_drawers[telegram_id], self.folder_id)
        self.assertEqual(library_filters[telegram_id], {"video", "audio"})
        self.assertEqual(search_filters[telegram_id], {"folder"})
        self.assertEqual(search_queries[telegram_id], "سفر")
        self.assertEqual(sort_preferences[telegram_id], [("name", "asc"), ("type", "desc")])
        self.assertEqual(batch_selections[telegram_id], {self.direct_file_id})
        async with async_session() as db:
            self.assertIsNotNone(await db.get(BotUserState, self.user_id))

    async def test_mini_app_can_change_next_bot_upload_drawer(self):
        from app.routers.accounts import BotUploadDrawerUpdate, get_bot_upload_drawer, update_bot_upload_drawer
        from app.telegram import build_clients
        build_clients()
        from app.bot import get_active_drawer_id, save_editor_keyboard, upload_batch_keyboard
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            self.assertEqual((await get_bot_upload_drawer(user, db))["folder_id"], None)
            await update_bot_upload_drawer(BotUploadDrawerUpdate(folder_id=self.folder_id), user, db)
            self.assertEqual(await get_active_drawer_id(user.telegram_id), self.folder_id)
        editor_actions = {button.callback_data for row in save_editor_keyboard(self.direct_file_id).inline_keyboard for button in row}
        self.assertIn(f"saveedit:edit:{self.direct_file_id}", editor_actions)
        self.assertIn(f"saveedit:cancel:{self.direct_file_id}", editor_actions)
        self.assertEqual(len(editor_actions), 4)
        file = SimpleNamespace(pending_review=True, tags_json='["tag"]', description="note")
        editor_actions = {b.callback_data for row in save_editor_keyboard(self.direct_file_id, file, True).inline_keyboard for b in row}
        self.assertIn(f"saveedit:name:{self.direct_file_id}", editor_actions)
        self.assertIn(f"saveedit:cleartags:{self.direct_file_id}", editor_actions)
        self.assertIn(f"saveedit:cleardescription:{self.direct_file_id}", editor_actions)
        batch_actions = {button.callback_data for row in upload_batch_keyboard("sample", 2).inline_keyboard for button in row}
        self.assertIn("savebatch:done:sample", batch_actions)

    async def test_save_editor_renames_file_before_finishing(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import handle_save_editor_input, pending_save_edits

        message = SimpleNamespace(
            chat=SimpleNamespace(id=111), from_user=SimpleNamespace(id=111),
            text="نام تازه.mp3", id=41, reply_to_message=SimpleNamespace(id=40),
            stop_propagation=Mock(),
        )
        client = SimpleNamespace(edit_message_text=AsyncMock())
        pending_save_edits[(111, 111)] = (self.direct_file_id, "name", 40, 39, datetime.now(timezone.utc) + timedelta(minutes=5))
        try:
            with patch("app.bot.delete_preview_later", new_callable=AsyncMock):
                await handle_save_editor_input(client, message)
            async with async_session() as db:
                self.assertEqual((await db.get(File, self.direct_file_id)).file_name, "نام تازه.mp3")
            self.assertIn("نام تازه.mp3", client.edit_message_text.await_args.args[2])
            message.stop_propagation.assert_called_once()
        finally:
            pending_save_edits.pop((111, 111), None)

    async def test_cancel_save_removes_file_after_confirmation(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import handle_callback

        panel = SimpleNamespace(chat=SimpleNamespace(id=111), edit=AsyncMock())
        async with async_session() as db:
            file = await db.get(File, self.direct_file_id)
            file.pending_review = file.is_hidden = True
            await db.commit()
        callback = SimpleNamespace(data=f"saveedit:cancel:{self.direct_file_id}",
                                   from_user=SimpleNamespace(id=111), message=panel, answer=AsyncMock())
        await handle_callback(None, callback)
        async with async_session() as db:
            self.assertIsNotNone(await db.get(File, self.direct_file_id))
        self.assertIn("saveedit:confirmcancel", str(panel.edit.await_args.kwargs["reply_markup"]))

        callback.data = f"saveedit:confirmcancel:{self.direct_file_id}"
        with patch("app.bot.delete_from_storage_channel", new_callable=AsyncMock, return_value=True):
            await handle_callback(None, callback)
        async with async_session() as db:
            self.assertIsNone(await db.get(File, self.direct_file_id))
        self.assertIn("ذخیره لغو شد", panel.edit.await_args.args[0])

    async def test_save_confirmation_mentions_owner_only_in_group(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import save_editor_text
        async with async_session() as db:
            file = await db.get(File, self.direct_file_id)
            private_text = await save_editor_text(file, db)
            group_text = await save_editor_text(file, db, group_context=True)
        self.assertIn("در کمد ذخیره شد", private_text)
        self.assertNotIn("کمد خودت", private_text)
        self.assertIn("در کمد خودت ذخیره شد", group_text)

    async def test_app_only_review_overrides_automatic_saving_for_private_uploads(self):
        from app.routers.bot_inbox import inbox, ReviewPreference, set_preference
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            db.add(BotUserState(user_id=user.id, review_uploads=False))
            await db.commit()
            await set_preference(ReviewPreference(app_only=True), db, user)
            result = await inbox(db, user)
            self.assertTrue(result["app_only"] and result["review"])
            await set_preference(ReviewPreference(app_only=False), db, user)
            self.assertFalse((await inbox(db, user))["review"])

    async def test_bot_inbox_is_owner_only_and_requires_pending_marker(self):
        from app.routers.bot_inbox import inbox, review, ReviewChange, count_inbox
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            other = User(telegram_id=222)
            db.add(other)
            await db.flush()
            a, b, vault = [self.make_file(user.id, self.child_id, mid) for mid in (21, 22, 23)]
            foreign = self.make_file(other.id, None, 24)
            for file in (a, b, vault, foreign):
                file.is_hidden = True
                file.pending_review = file is not vault
            a.tags_json = '["keep"]'
            a.description = b.description = "old"
            db.add_all([a,b,vault,foreign,BotUserState(user_id=user.id, upload_drawer_id=self.folder_id)])
            await db.commit()
            result = await inbox(db, user)
            self.assertEqual(result["destination"], "Parent / Target")
            self.assertEqual([f["id"] for f in result["items"]], [b.id,a.id])
            self.assertEqual(await count_inbox(db,user), 2)
            for invalid in (foreign.id, vault.id, self.direct_file_id):
                with self.assertRaises(HTTPException):
                    await review(ReviewChange(ids=[a.id,invalid], action="approve"), db, user)
                self.assertTrue(a.pending_review)
            with self.assertRaises(HTTPException):
                await review(ReviewChange(ids=[a.id], action="edit", folder_id=99999), db, user)
            await review(ReviewChange(ids=[a.id], action="edit", file_name="new.txt"), db, user)
            self.assertEqual(a.file_name, "new.txt")
            self.assertEqual(a.description, "old")
            await review(ReviewChange(ids=[a.id,b.id], action="approve", description=None,
                         tags=["tag","KEEP"], tag_mode="add", folder_id=self.parent_id, is_pinned=True), db, user)
            self.assertEqual(json.loads(a.tags_json), ["keep","tag"])
            for file in (a, b):
                self.assertIsNone(file.description)
                self.assertFalse(file.is_hidden or file.pending_review)
                self.assertEqual(file.folder_id, self.parent_id)
                self.assertTrue(file.is_pinned)
            self.assertEqual(await count_inbox(db,user), 0)
            with self.assertRaises(HTTPException):
                await review(ReviewChange(ids=[a.id], action="delete"), db, user)

    async def test_inbox_delete_keeps_shared_storage_and_chat(self):
        from app.routers.bot_inbox import review, ReviewChange
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            user.delete_storage_files = True
            a, b = [self.make_file(user.id, self.child_id, mid) for mid in (101, 303)]
            for file in (a,b):
                file.is_hidden = file.pending_review = True
            db.add_all([a,b])
            await db.commit()
            with patch("app.telegram.delete_from_storage_channel", new_callable=AsyncMock, return_value=True) as remove:
                await review(ReviewChange(ids=[a.id,b.id],action="delete"),db,user)
                remove.assert_awaited_once_with([303],None)
            self.assertIsNotNone(await db.get(File, self.direct_file_id))
            self.assertIsNone(await db.get(File, b.id))

    async def test_clear_private_chat_never_guesses_message_ids(self):
        from app.bot_chat import remember_messages, clear_private_chat, remember_sent
        from pyrogram import raw
        client = SimpleNamespace(me=SimpleNamespace(id=9),delete_messages=AsyncMock(return_value=2))
        async with async_session() as db:
            db.add(ProcessingJob(id="transcribing",user_id=self.user_id,kind="stt",state="queued",
                                 payload_json='{"private_message_id":20}'))
            await db.commit()
            db.add(ProcessingJob(id="review",user_id=self.user_id,kind="speech_review",state="out",
                                 payload_json='{"source_id":14,"out_id":16,"panel":18}'))
            await db.commit()
        await remember_messages(client,111,[10,14,16,18,20,40])
        await remember_messages(client,222,[11])
        await remember_sent(client,SimpleNamespace(peer=raw.types.InputPeerUser(user_id=111,access_hash=1)),
                            raw.types.UpdateShortSentMessage(id=30, pts=1, pts_count=1, date=1))
        self.assertEqual(await clear_private_chat(client,111,through=30),dict(deleted=2,failed=0,waiting=4))
        client.delete_messages.assert_awaited_once_with(111,[10,30],revoke=True)
        await clear_private_chat(client,111)
        client.delete_messages.assert_awaited_with(111,[40],revoke=True)
        await clear_private_chat(client,222)
        client.delete_messages.assert_awaited_with(222,[11],revoke=True)

    async def test_caption_dispatch_reaches_commands_and_only_requested_uploads(self):
        from pyrogram import enums, types
        from pyrogram.dispatcher import Dispatcher
        from pyrogram.handlers import MessageHandler
        from app.telegram import build_clients
        build_clients()
        from app import bot

        # Exercise Pyrogram's real handler order, including continue/stop propagation.
        await asyncio.sleep(0)
        client = SimpleNamespace(me=SimpleNamespace(id=9, username="testbot"),
                                 loop=asyncio.get_running_loop(), executor=None)
        dispatcher = Dispatcher(client)
        dispatcher.groups = bot.tg_client.dispatcher.groups
        async def parse(message, users, chats):
            return message, MessageHandler
        dispatcher.update_parsers[types.Message] = parse
        for mid, caption in enumerate((
            "/stt@testbot", "[دستور: stt save]\n[ذخیره]\n[نام: تمرین]",
            "/tts", "/link", "[دستور: myfiles]", "/save\n[تگ: نمونه]", "ordinary",
        ), 1):
            message = types.Message(id=mid, chat=types.Chat(id=111, type=enums.ChatType.PRIVATE),
                                    from_user=types.User(id=111, first_name="Test"),
                                    document=SimpleNamespace(file_unique_id="file", mime_type="audio/ogg"),
                                    caption=caption)
            await dispatcher.updates_queue.put((message, {}, {}))
        await dispatcher.updates_queue.put(None)
        uploads = asyncio.Queue()
        with (
            patch.object(bot, "upload_message_queues", {111: uploads}),
            patch.object(bot, "upload_workers", {111: asyncio.current_task()}),
            patch.object(bot, "acknowledge_request", new_callable=AsyncMock),
            patch.object(bot, "reply_to_request", new_callable=AsyncMock),
            patch.object(bot, "_process_replied_file_link", new_callable=AsyncMock) as link,
            patch.object(bot, "render_recent_files", new_callable=AsyncMock) as recent,
            patch.object(bot, "read_direct_tts_document", new_callable=AsyncMock, return_value="hello"),
            patch.object(bot, "consume_stt_quota", new_callable=AsyncMock),
            patch.object(bot, "consume_tts_quota", new_callable=AsyncMock),
            patch.object(type(bot.stt_queue), "available", new_callable=PropertyMock, return_value=True),
            patch.object(type(bot.tts_queue), "available", new_callable=PropertyMock, return_value=True),
            patch.object(bot.stt_queue, "enqueue", new_callable=AsyncMock, return_value=1) as stt,
            patch.object(bot.tts_queue, "enqueue", new_callable=AsyncMock, return_value=1) as tts,
        ):
            await dispatcher.handler_worker(asyncio.Lock())
        self.assertEqual([call.args[0].output_mode for call in stt.await_args_list], ["temporary", "save"])
        tts.assert_awaited_once()
        link.assert_awaited_once()
        recent.assert_awaited_once()
        queued = [uploads.get_nowait()[1] for _ in range(uploads.qsize())]
        self.assertEqual([(item.id, item.caption) for item in queued],
                         [(2, "[نام: تمرین]"), (6, "[تگ: نمونه]"), (7, "ordinary")])

    async def test_caption_commands_do_not_store_media_by_default(self):
        from app.telegram import build_clients
        build_clients()
        from app import bot
        from app.caption_metadata import command_options
        opts = command_options("[دستور: stt save]\n[ذخیره]\n[کشو: Parent/Target]\n[تگ: یک، دو]\nخلاصه کن")
        self.assertTrue(opts["save_source"])
        self.assertEqual(opts["mode"], "save")
        self.assertEqual(opts["tags"], ["یک","دو"])
        self.assertEqual(opts["clean_caption"], "خلاصه کن")
        self.assertNotIn("خلاصه", opts["source_caption"])
        self.assertEqual(command_options("/tts\n#کلاس #درس")["clean_caption"], "")
        message = SimpleNamespace(id=41, chat=SimpleNamespace(id=111), text=None,
            from_user=SimpleNamespace(id=111,username="test",first_name="A",last_name=None),
            document=SimpleNamespace(file_name="doc.txt",mime_type="text/plain"), reply=AsyncMock(),
            reply_to_message=None, caption="/tts\n[نام: جلسه]\n[تگ: آموزش]")
        for command in ("/tts","/stt","/link","/drive","[دستور: myfiles]"):
            await bot.handle_file(None, SimpleNamespace(caption=command))
        client = SimpleNamespace(download_media=AsyncMock(return_value=io.BytesIO(b"voice content")))
        with patch.object(type(bot.tts_queue),"available",new_callable=PropertyMock,return_value=True), \
             patch.object(bot.tts_queue,"enqueue",new_callable=AsyncMock,return_value=1) as enqueue, \
             patch.object(bot,"acknowledge_request",new_callable=AsyncMock), \
             patch.object(bot,"consume_tts_quota",new_callable=AsyncMock):
            await bot.tts_command(client,message)
            job = enqueue.await_args.args[0]
            self.assertEqual(job.text,"voice content")
            self.assertEqual(job.bot_review["source_id"], 41)
            self.assertFalse(job.bot_review["note"])
            self.assertEqual(job.title,"جلسه")
            self.assertEqual(job.output_mode,"telegram")
            self.assertEqual(job.output_metadata["tags"],["آموزش"])
            message.caption="/tts save\n[کشو: Parent/Target]"
            await bot.tts_command(client,message)
            self.assertEqual(enqueue.await_args.args[0].folder_id,self.folder_id)
            self.assertEqual(enqueue.await_args.args[0].output_mode,"save")
        message.caption="/stt\n[نام: جلسه]\nخلاصه"
        message.document=None
        message.audio=SimpleNamespace(file_unique_id="input",mime_type="audio/ogg",file_id="a",duration=10)
        message.voice=message.video=message.video_note=None
        with patch.object(type(bot.stt_queue),"available",new_callable=PropertyMock,return_value=True), \
             patch.object(bot.stt_queue,"enqueue",new_callable=AsyncMock,return_value=1) as enqueue, \
             patch.object(bot,"forward_to_storage_channel",new_callable=AsyncMock) as forward, \
             patch.object(bot,"acknowledge_request",new_callable=AsyncMock), \
             patch.object(bot,"consume_stt_quota",new_callable=AsyncMock):
            bot.arm_stt(111, prompt="خلاصه کن")
            await bot.stt_command(client,message)
            self.assertNotIn(111, bot.pending_stt_modes)
            self.assertNotIn(111, bot.stt_deadlines)
            job=enqueue.await_args.args[0]
            forward.assert_not_awaited()
            self.assertEqual(job.private_message_id, message.id)
            self.assertEqual(job.prompt,"خلاصه")
            self.assertEqual(job.bot_review["source_unique"],"input")
            self.assertEqual(job.output_mode,"temporary")
            async with async_session() as db:
                self.assertIsNone(await db.get(File,job.source_file_id))

    async def test_app_only_upload_stays_pending_with_inbox_shortcut(self):
        from app.telegram import build_clients
        build_clients()
        from app import bot
        from app.routers.bot_inbox import ReviewPreference, set_preference
        async with async_session() as db:
            await set_preference(ReviewPreference(app_only=True), db, await db.get(User, self.user_id))
        media = SimpleNamespace(file_id="silent", file_unique_id="silent-unique", file_name="silent.mp4",
                                file_size=1024, mime_type="video/mp4", duration=30, width=640, height=360, thumbs=[])
        message = SimpleNamespace(
            from_user=SimpleNamespace(id=111, username="test", first_name="Mahdi", last_name=None),
            chat=SimpleNamespace(id=111), video=media, audio=None, document=None, photo=None,
            caption="", id=503, reply=AsyncMock(),
        )
        forwarded = SimpleNamespace(id=904, video=media, audio=None, document=None, photo=None)
        with patch.object(bot, "forward_to_storage_channel", AsyncMock(return_value=forwarded)), \
             patch.object(bot, "review_upload_modes", {111: False}), \
             patch.object(bot, "reply_to_request", AsyncMock()) as notice:
            await bot.handle_file(None, message)
            await bot.upload_message_queues[111].join()
            notice.assert_awaited_once()
            self.assertIn("بررسی در کمد", str(notice.await_args.kwargs["reply_markup"]))
            await bot.inbox_notice(None, message, False)
            notice.assert_awaited_once()
        async with async_session() as db:
            saved = await db.scalar(select(File).where(File.channel_message_id == 904))
            self.assertTrue(saved.is_hidden and saved.pending_review)

    async def test_telegram_upload_uses_selected_upload_drawer(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import handle_callback, handle_file, set_upload_drawer, upload_message_queues
        await set_upload_drawer(111, self.folder_id)
        media = SimpleNamespace(
            file_id="telegram-current", file_unique_id="telegram-current-unique",
            file_name="inside.mp4", file_size=1024, mime_type="video/mp4",
            duration=30, width=640, height=360, thumbs=[],
        )
        status = SimpleNamespace(edit=AsyncMock())
        message = SimpleNamespace(
            from_user=SimpleNamespace(id=111, username="test", first_name="Mahdi", last_name=None),
            chat=SimpleNamespace(id=111),
            video=media, audio=None, document=None, photo=None,
            caption="توضیح", id=501, reply=AsyncMock(return_value=status),
        )
        forwarded = SimpleNamespace(id=902, video=media, audio=None, document=None, photo=None)
        with patch("app.bot.forward_to_storage_channel", new_callable=AsyncMock, return_value=forwarded):
            await handle_file(None, message)
            await upload_message_queues[111].join()
        async with async_session() as db:
            saved = (await db.execute(select(File).where(File.channel_message_id == 902))).scalar_one()
            self.assertEqual(saved.folder_id, self.folder_id)
            self.assertTrue(saved.is_hidden)
            self.assertTrue(saved.pending_review)
            saved_id = saved.id
        self.assertIn("کشو: Parent / Target", status.edit.await_args.args[0])
        callback = SimpleNamespace(data=f"saveedit:done:{saved_id}", from_user=SimpleNamespace(id=111),
                                   message=SimpleNamespace(chat=SimpleNamespace(id=111), edit=AsyncMock()), answer=AsyncMock())
        await handle_callback(None, callback)
        async with async_session() as db:
            self.assertFalse((await db.get(File, saved_id)).is_hidden)

    async def test_manual_personal_channel_post_is_added_once(self):
        """A post written directly in a connected channel becomes a library item."""
        from app.telegram import build_clients
        build_clients()
        from app.bot import import_personal_channel_post

        channel_id = -1009876543210
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            user.storage_channel_id = -1001111111111
            user.storage_channels_json = json.dumps([-1001111111111, channel_id])
            await db.commit()

        message = SimpleNamespace(
            id=4455,
            chat=SimpleNamespace(id=channel_id),
            text="یادداشت مستقیم از کانال\nاین متن باید در جست‌وجو هم بماند.",
            video=None, audio=None, voice=None, animation=None,
            video_note=None, document=None, photo=None,
        )
        with patch("app.bot.asyncio.sleep", new=AsyncMock()):
            await import_personal_channel_post(message)
            await import_personal_channel_post(message)

        async with async_session() as db:
            records = (await db.execute(select(File).where(
                File.user_id == self.user_id,
                File.storage_channel_id == channel_id,
                File.channel_message_id == message.id,
            ))).scalars().all()
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0].file_type, "text")
            self.assertIn("این متن", records[0].search_text)

    async def test_device_login_reuses_one_session(self):
        request = SimpleNamespace(
            headers={
                "x-komod-device-id": "same-phone-installation",
                "user-agent": "Telegram Android",
                "x-forwarded-for": "192.0.2.10",
            },
            client=SimpleNamespace(host="192.0.2.10"),
        )
        async with async_session() as db:
            user = await db.get(User, self.user_id)
            first = await _session_for_device(db, request, user)
            db.add(first)
            await db.commit()
            second = await _session_for_device(db, request, user)
            db.add(second)
            await db.commit()
            sessions = (await db.execute(select(AuthSession).where(AuthSession.user_id == self.user_id))).scalars().all()
        self.assertEqual(first.id, second.id)
        self.assertTrue(first.id.startswith("device-"))
        self.assertEqual(len(sessions), 1)

    async def test_saved_text_message_can_be_previewed(self):
        async with async_session() as db:
            note = self.make_file(self.user_id, None, 103)
            note.file_type = "text"
            note.file_name = "Hello"
            db.add(note)
            await db.commit()
            await db.refresh(note)
            user = await db.get(User, self.user_id)
            with patch("app.routers.files.get_message_from_channel", new_callable=AsyncMock) as get_message:
                get_message.return_value = SimpleNamespace(text="Hello")
                result = await get_text_preview(note.id, db, user)
            self.assertEqual(result, {"content": "Hello"})

    async def test_photo_response_supports_range_requests(self):
        photo = self.make_file(self.user_id, None, 104)
        photo.file_type = "image"
        photo.mime_type = "image/jpeg"
        client = SimpleNamespace(download_media=AsyncMock(return_value=io.BytesIO(b"abcde")))
        with patch("app.routers.streaming.telegram.tg_client", client):
            response = await stored_message_response(photo, SimpleNamespace(photo=True), "bytes=1-3", 0)
        self.assertEqual(response.status_code, 206)
        self.assertEqual(response.body, b"bcd")
        self.assertEqual(response.headers["content-range"], "bytes 1-3/5")

    async def test_root_library_is_virtualized_and_paginated(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import library_filters, render_folder_page
        async with async_session() as db:
            db.add_all([Folder(user_id=self.user_id, name=f"Root {index}") for index in range(10)])
            await db.commit()
        library_filters.pop(111, None)
        message = SimpleNamespace(edit=AsyncMock())
        await render_folder_page(message, 111)
        markup = message.edit.await_args.kwargs["reply_markup"]
        callbacks = [button.callback_data for row in markup.inline_keyboard for button in row]
        self.assertNotIn("rootfiles:0", callbacks)
        self.assertTrue(any(callback and callback.startswith("folder:") for callback in callbacks))
        self.assertIn("folders:0:1", callbacks)

    async def test_utf8_text_document_can_be_previewed(self):
        async with async_session() as db:
            document = self.make_file(self.user_id, None, 105)
            db.add(document)
            await db.commit()
            await db.refresh(document)
            user = await db.get(User, self.user_id)
            client = SimpleNamespace(download_media=AsyncMock(return_value=io.BytesIO(b"hello")))
            with patch("app.routers.files.get_message_from_channel", new_callable=AsyncMock) as get_message, patch(
                "app.routers.files.telegram.tg_client", client
            ):
                get_message.return_value = SimpleNamespace(document=True)
                result = await get_text_preview(document.id, db, user)
            self.assertEqual(result, {"content": "hello"})

    async def test_utf16_text_document_can_be_previewed(self):
        async with async_session() as db:
            document = self.make_file(self.user_id, None, 106)
            db.add(document)
            await db.commit()
            await db.refresh(document)
            user = await db.get(User, self.user_id)
            client = SimpleNamespace(download_media=AsyncMock(return_value=io.BytesIO("سلام".encode("utf-16"))))
            with patch("app.routers.files.get_message_from_channel", new_callable=AsyncMock) as get_message, patch(
                "app.routers.files.telegram.tg_client", client
            ):
                get_message.return_value = SimpleNamespace(document=True)
                result = await get_text_preview(document.id, db, user)
            self.assertEqual(result, {"content": "سلام"})


class TelegramStartupTests(unittest.IsolatedAsyncioTestCase):
    async def test_pending_group_delivery_copies_private_media_with_protection(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import pending_private_deliveries, pending_private_delivery_upload

        from app.bot import handle_callback
        import time

        pending_private_deliveries[111] = (71, dict(recipient=222, label="@recipient", sender="@sender",
            group=-10081, title="گروه آزمایش", link=False), time.monotonic() + 300)
        message = SimpleNamespace(id=77, caption="", from_user=SimpleNamespace(id=111), chat=SimpleNamespace(id=111),
            document=SimpleNamespace(file_name="private.pdf"), stop_propagation=Mock(), continue_propagation=Mock())
        client = SimpleNamespace(send_message=AsyncMock())
        with patch("app.bot.telegram.copy_message_balanced", new_callable=AsyncMock) as copy_message, \
             patch("app.bot.is_connected_group", AsyncMock(return_value=True)), \
             patch("app.bot.resolve_group_private_recipient", AsyncMock(return_value=True)):
            await pending_private_delivery_upload(client, message)
            client.send_message.assert_not_awaited()
            message.continue_propagation.assert_called_once()
            message.reply_to_message_id = 71
            await pending_private_delivery_upload(client, message)
            copy_message.assert_not_awaited()
            button = client.send_message.await_args.kwargs["reply_markup"].inline_keyboard[0][0]
            callback = SimpleNamespace(message=SimpleNamespace(chat=message.chat, id=90, edit=AsyncMock()),
                from_user=message.from_user, data=button.callback_data, answer=AsyncMock())
            await handle_callback(client, callback)
            await handle_callback(client, callback)
        copy_message.assert_awaited_once_with(chat_id=222, from_chat_id=111, message_id=77,
            caption="ارسال خصوصی از @sender\nگروه • گروه آزمایش", protect_content=True)
        message.stop_propagation.assert_called_once()

    async def test_group_panel_is_sent_only_to_requesting_manager_private_chat(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import send_group_settings_panel

        message = SimpleNamespace(message_thread_id=77)
        client = SimpleNamespace(send_message=AsyncMock(return_value=SimpleNamespace(id=8)))
        view = {"text": "پنل گروه", "reply_markup": SimpleNamespace(), "parse_mode": None}
        with patch("app.bot.group_settings_view", new_callable=AsyncMock, return_value=view):
            result = await send_group_settings_panel(client, message, -10055, 111, "گروه")

        self.assertEqual(result.id, 8)
        client.send_message.assert_awaited_once_with(
            111,
            text="پنل گروه",
            reply_markup=view["reply_markup"],
            parse_mode=None,
        )

    async def test_group_deep_link_opens_settings_without_a_manual_start_command(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import start_command

        message = SimpleNamespace(
            command=["start", "group_n10055"],
            from_user=SimpleNamespace(id=111, username="admin", first_name="مدیر", last_name=None),
            reply=AsyncMock(),
        )
        with patch("app.bot.get_or_create_user", new_callable=AsyncMock), patch(
            "app.bot.load_user_ui_state", new_callable=AsyncMock
        ), patch("app.bot.set_current_drawer", new_callable=AsyncMock), patch(
            "app.bot.is_connected_group", new_callable=AsyncMock, return_value=True
        ), patch("app.bot.is_group_manager", new_callable=AsyncMock, return_value=True), patch(
            "app.bot.group_settings_view", new_callable=AsyncMock, return_value={"text": "پنل گروه"}
        ):
            await start_command(SimpleNamespace(), message)
        message.reply.assert_awaited_once_with(text="پنل گروه", quote=True)

    async def test_group_manager_check_is_cached_for_fast_settings_buttons(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import group_manager_cache, is_group_manager

        group_manager_cache.clear()
        client = SimpleNamespace(get_chat_member=AsyncMock(return_value=SimpleNamespace(status="administrator")))
        with patch("app.bot.is_global_admin", return_value=False):
            self.assertTrue(await is_group_manager(client, -10055, 111))
            self.assertTrue(await is_group_manager(client, -10055, 111))
        client.get_chat_member.assert_awaited_once_with(-10055, 111)

    async def test_group_button_accepts_the_members_next_text(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import handle_pending_group_action, pending_group_actions

        message = SimpleNamespace(
            chat=SimpleNamespace(id=-10055), from_user=SimpleNamespace(id=111),
            text="متنی که باید خوانده شود", caption=None,
            audio=None, voice=None, video=None, video_note=None, document=None,
            reply=AsyncMock(),
        )
        pending_group_actions[(-10055, 111)] = ("tts", datetime.now(timezone.utc) + timedelta(minutes=2))
        with patch("app.bot.group_tts_command", new_callable=AsyncMock) as queue_tts:
            await handle_pending_group_action(None, message)
        queue_tts.assert_awaited_once_with(None, message, message)
        self.assertNotIn((-10055, 111), pending_group_actions)

    async def test_group_playlist_accepts_playable_documents(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import group_playlist_media_type

        audio_document = SimpleNamespace(
            audio=None, voice=None, video=None, video_note=None,
            document=SimpleNamespace(mime_type="audio/mpeg"),
        )
        video_document = SimpleNamespace(
            audio=None, voice=None, video=None, video_note=None,
            document=SimpleNamespace(mime_type="video/mp4"),
        )
        regular_document = SimpleNamespace(
            audio=None, voice=None, video=None, video_note=None,
            document=SimpleNamespace(mime_type="application/pdf"),
        )

        self.assertEqual(group_playlist_media_type(audio_document), "audio")
        self.assertEqual(group_playlist_media_type(video_document), "video")
        self.assertIsNone(group_playlist_media_type(regular_document))

    async def test_group_playlist_add_reply_opens_playlist_picker_without_id(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import group_playlists_command

        replied = SimpleNamespace(
            id=807, audio=SimpleNamespace(), voice=None, video=None, video_note=None, document=None,
        )
        message = SimpleNamespace(
            command=["gplaylist", "add"],
            chat=SimpleNamespace(id=-10055),
            from_user=SimpleNamespace(id=111, username="member", first_name="عضو", last_name=None),
            reply_to_message=replied,
            reply=AsyncMock(),
        )
        with patch("app.bot.require_connected_group", new_callable=AsyncMock, return_value=True), patch(
            "app.bot.group_playlist_picker", new_callable=AsyncMock
        ) as picker:
            await group_playlists_command(SimpleNamespace(), message)

        picker.assert_awaited_once_with(message, -10055, 807)

    async def test_lifespan_serves_health_while_telegram_is_unavailable(self):
        from app import main
        from contextlib import ExitStack
        connecting = asyncio.Event()
        stopped = asyncio.Event()

        async def blocked_telegram():
            connecting.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.set()

        with ExitStack() as stack:
            stack.enter_context(patch.object(main.settings, "local_dev_mode", False))
            for name in ("verify_database_schema", "run_startup_maintenance", "stop_telegram_client"):
                stack.enter_context(patch.object(main, name, new_callable=AsyncMock))
            stack.enter_context(patch("app.secret_rotation.rotate_persisted_user_secrets", return_value=(0, 0)))
            stack.enter_context(patch.object(main, "start_telegram_client", side_effect=blocked_telegram))
            for service in (main.source_monitor_service, main.telegram_monitor_pool, main.drive_importer,
                            main.drive_exporter, main.media_studio, main.link_importer, main.tts_queue, main.stt_queue):
                stack.enter_context(patch.object(service, "stop", new_callable=AsyncMock))
            async with asyncio.timeout(2):
                async with main.lifespan(main.app):
                    await connecting.wait()
                    self.assertEqual(await main.health(), {"status": "healthy"})
            self.assertTrue(stopped.is_set())

    async def test_telegram_startup_retries_without_restarting_dependent_workers(self):
        from app import main
        with patch.object(main, "start_telegram_client", side_effect=[TimeoutError(), None]) as connect, \
                patch.object(main, "start_dependent_workers", new_callable=AsyncMock) as workers, \
                patch.object(main.asyncio, "sleep", new_callable=AsyncMock) as sleep:
            await main.start_external_workers()
        self.assertEqual(connect.await_count, 2)
        sleep.assert_awaited_once_with(2)
        workers.assert_awaited_once()

    async def test_optional_telegram_setup_does_not_block_web_startup(self):
        main_client = SimpleNamespace()
        helper_client = SimpleNamespace()
        helper_started = asyncio.Event()
        release_helper = asyncio.Event()

        async def fake_start(index, client):
            if index == 0:
                return True
            helper_started.set()
            await release_helper.wait()
            return True

        with patch.object(telegram, "clients", [main_client, helper_client]), patch.object(
            telegram, "start_one_client", side_effect=fake_start
        ), patch.object(telegram, "configure_main_client", new_callable=AsyncMock):
            await asyncio.wait_for(telegram.start_all_clients(), timeout=0.2)
            await asyncio.wait_for(helper_started.wait(), timeout=0.2)
            release_helper.set()
            await asyncio.gather(*list(telegram._background_tasks), return_exceptions=True)

    async def test_batch_storage_delete_falls_back_to_individual_messages(self):
        client = SimpleNamespace(delete_messages=AsyncMock(side_effect=[RuntimeError("batch failed"), None, None]))
        with patch.object(telegram, "tg_client", client):
            self.assertTrue(await telegram.delete_from_storage_channel([101, 102]))
        self.assertEqual(client.delete_messages.await_count, 3)

    async def test_home_callback_does_not_depend_on_a_folder(self):
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        from app.telegram import build_clients
        build_clients()
        from app.bot import handle_callback, settings
        callback = SimpleNamespace(
            data="home",
            from_user=SimpleNamespace(id=111),
            message=SimpleNamespace(edit=AsyncMock(), chat=SimpleNamespace(id=111)),
            answer=AsyncMock(),
        )
        with patch.object(settings, "auth_users_str", ""):
            await handle_callback(None, callback)
        callback.message.edit.assert_awaited_once()
        self.assertIn("کمد من", callback.message.edit.await_args.args[0])
        callback.data = "bot_quick_tools"
        callback.message.edit.reset_mock()
        with patch.object(settings, "auth_users_str", ""):
            await handle_callback(None, callback)
        quick_actions = [button.callback_data for row in callback.message.edit.await_args.kwargs["reply_markup"].inline_keyboard for button in row]
        self.assertEqual(quick_actions, ["recent", "files:0", "folders:0:0", "playlists:0", "help:link", "show_help", "home"])

    async def test_main_client_failure_aborts_startup(self):
        client = SimpleNamespace(start=AsyncMock(side_effect=RuntimeError("invalid credentials")), is_connected=False)
        with self.assertRaisesRegex(RuntimeError, "invalid credentials"):
            await start_one_client(0, client)

    async def test_local_web_button_has_no_rejected_url(self):
        from app.telegram import build_clients
        build_clients()
        from app.bot import get_web_app_button, settings
        with patch.object(settings, "web_base_url", "http://localhost:5173"):
            button = get_web_app_button(111)
            self.assertEqual(button.callback_data, "get_web_link")
            self.assertIsNone(button.url)
            self.assertIsNone(button.web_app)
        with patch.object(settings, "web_base_url", "https://example.com"):
            self.assertTrue(get_web_app_button(111).web_app.url.startswith("https://example.com/auth?token="))

    async def test_bot_commands_and_description_detail(self):
        client = SimpleNamespace(
            start=AsyncMock(), get_me=AsyncMock(return_value=SimpleNamespace(username="teleplay_test_bot")),
            set_bot_commands=AsyncMock(), set_bot_name=AsyncMock(),
            set_bot_info_short_description=AsyncMock(), set_bot_info_description=AsyncMock(), is_connected=True,
        )
        await start_one_client(0, client)
        with patch("app.telegram._enable_guest_queries"):
            await configure_main_client(client)
        command_sets = [call.args[0] for call in client.set_bot_commands.await_args_list]
        private_commands, group_commands = command_sets[-2:]
        self.assertEqual(
            [command.command for command in private_commands],
            ["start", "save", "search", "myfiles", "target", "tts", "stt", "link", "cancel", "help"],
        )
        self.assertEqual(
            [command.command for command in group_commands],
            ["komod", "gplaylist", "save", "tts", "stt", "link", "cancel"],
        )
        self.assertTrue(all(command.description for commands in command_sets for command in commands))
        client.set_bot_name.assert_awaited_once_with("🗂 کمد | درایو ابری تلگرام")
        client.set_bot_info_short_description.assert_awaited_once_with(
            "فایل، متن یا لینک بفرست. در کمد مرتب کن، جست‌وجو کن و پخش کن."
        )
        profile_description = client.set_bot_info_description.await_args.args[0]
        self.assertIn("باز کردن کمد", profile_description)
        self.assertIn("/search", profile_description)

        from app.telegram import build_clients
        build_clients()
        from app.bot import decode_group_start_payload, encode_group_start_payload, file_detail_keyboard, file_detail_text, file_more_keyboard, format_duration, format_jalali, format_size, group_menu_keyboard, group_tool_help, help_keyboard, main_menu_keyboard, pagination_row, search_type_keyboard, sort_keyboard, sort_drafts, truncate_description, type_filter_keyboard
        file = SimpleNamespace(
            file_type="video", file_name="clip.mp4", file_size=10,
            duration=5, description="توضیح همراه رسانه",
            created_at=datetime(2025, 3, 21, tzinfo=timezone.utc),
            updated_at=datetime(2025, 3, 21, tzinfo=timezone.utc),
            public_hash=None, id=99, user_id=1,
        )
        self.assertIn("توضیح همراه رسانه", file_detail_text(file))
        self.assertIn("۱۴۰۴/۰۱/۰۱", format_jalali(file.created_at))
        detail_callbacks = [button.callback_data for row in file_detail_keyboard(file, "search:2").inline_keyboard for button in row]
        self.assertIn("search:2", detail_callbacks)
        self.assertIn("filestt:99", detail_callbacks)
        self.assertIn("filemore:99", detail_callbacks)
        self.assertNotIn("delfile:99", detail_callbacks)
        more_callbacks = [button.callback_data for row in file_more_keyboard(file, 111, "search:2").inline_keyboard for button in row]
        self.assertIn("delfile:99", more_callbacks)
        self.assertIn("openfile:99", more_callbacks)
        self.assertNotIn("bot_cycle_link_delivery", more_callbacks)
        self.assertNotIn("bot_toggle_file_actions", more_callbacks)
        self.assertTrue(all(len(button.callback_data or "") <= 64 for button in pagination_row("folders:123", 1, 30)))
        search_callbacks = [button.callback_data for row in search_type_keyboard().inline_keyboard for button in row]
        self.assertIn("search_filter_toggle:folder", search_callbacks)
        self.assertIn("search_filter_toggle:video", search_callbacks)
        self.assertIn("search_filter_apply", search_callbacks)
        search_rows = search_type_keyboard().inline_keyboard
        self.assertEqual([len(row) for row in search_rows[:3]], [2, 2, 2])
        library_buttons = type_filter_keyboard({"video", "image"}, "library").inline_keyboard
        selected_buttons = [button for row in library_buttons for button in row if (button.callback_data or "").startswith("library_filter_toggle:")]
        self.assertEqual(sum("☑" in button.text for button in selected_buttons), 2)
        self.assertTrue(truncate_description("\n".join(["خط"] * 6)).endswith("…"))
        sort_drafts[111] = [("name", "asc"), ("type", "desc")]
        sort_buttons = [button for row in sort_keyboard(111).inline_keyboard for button in row]
        self.assertTrue(any("۱. ↑" in button.text for button in sort_buttons))
        self.assertTrue(all(len(button.callback_data or "") <= 64 for button in sort_buttons))
        menu_labels = [button.text for row in main_menu_keyboard(111).inline_keyboard for button in row]
        self.assertEqual(menu_labels, ["🗄️ باز کردن کمد", "🎙️ متن به صدا", "📝 صدا به متن", "🔎 جست‌وجو", "📍 مقصد فایل‌ها", "📂 فایل‌ها و ابزارها", "⚙️ تنظیمات"])
        self.assertEqual([len(row) for row in main_menu_keyboard(111).inline_keyboard], [1, 2, 2, 2])
        payload = encode_group_start_payload(-10055)
        self.assertEqual(payload, "group_n10055")
        self.assertEqual(decode_group_start_payload(payload), -10055)
        group_labels = [button.text for row in group_menu_keyboard().inline_keyboard for button in row]
        self.assertEqual(
            group_labels,
            ["🗄️ کمد گروه", "🎧 پلی‌لیست گروه", "🧰 ابزارهای گروه", "🔒 ارسال خصوصی", "💡 راهنمای گروه", "⚙️ مدیریت خصوصی"],
        )
        group_menu_with_chat = group_menu_keyboard(group_chat_id=-10055)
        self.assertTrue(all(button.web_app is None for row in group_menu_with_chat.inline_keyboard for button in row))
        self.assertIn("/tts", group_tool_help("guide"))
        self.assertIn("/stt", group_tool_help("guide"))
        self.assertIn("/sendto", group_tool_help("guide"))
        self.assertEqual(
            [button.text for row in help_keyboard(111).inline_keyboard for button in row],
            ["✨ ورود به نسخهٔ وب", "🚪 بازگشت به منوی اصلی"],
        )
        self.assertEqual([button.callback_data for button in pagination_row("files", 1, 25)], ["files:0", "files:2"])
        self.assertEqual(format_size(1024 * 1024), "۱.۰ مگابایت")
        self.assertEqual(format_duration(3660), "۱ ساعت و ۱ دقیقه")


if __name__ == "__main__":
    unittest.main()
