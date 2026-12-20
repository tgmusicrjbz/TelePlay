import asyncio
import hashlib
import hmac
import io
import json
import logging
import tempfile
import time
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base
from app.instagram_inbox import (
    INSTAGRAM_TOKEN_KEY,
    _instagram_graph_health_sync,
    ensure_instagram_token_fresh,
    extract_shared_posts,
    extract_text_messages,
    get_active_instagram_access_token,
    get_instagram_token_status,
    normalize_instagram_post_url,
    send_instagram_notice,
    settings,
    verify_meta_signature,
)
from app.models import AppSetting, InstagramInboxSender
from app.routers.instagram import daily_usage_start, quota_limit_reason


def test_normalize_instagram_post_url_accepts_posts_and_drops_tracking():
    assert normalize_instagram_post_url("https://instagram.com/reel/ABC123/?igsh=secret") == "https://www.instagram.com/reel/ABC123/"
    assert normalize_instagram_post_url("see https://www.instagram.com/p/Post42 now") == "https://www.instagram.com/p/Post42/"


def test_normalize_instagram_post_url_rejects_profiles_and_lookalike_hosts():
    assert normalize_instagram_post_url("https://instagram.com/example") is None
    assert normalize_instagram_post_url("https://instagram.com.evil.test/p/ABC") is None


def test_extract_shared_posts_handles_meta_share_attachment_and_deduplicates_urls():
    payload = {
        "object": "instagram",
        "entry": [{
            "messaging": [{
                "sender": {"id": "ig-scoped-user"},
                "message": {
                    "mid": "message-1",
                    "text": "https://www.instagram.com/p/ABC/?utm_source=test",
                    "attachments": [{"type": "share", "payload": {"url": "https://instagram.com/p/ABC/"}}],
                },
            }],
        }],
    }
    assert extract_shared_posts(payload) == [{
        "sender_id": "ig-scoped-user",
        "event_id": "message-1:0",
        "message_id": "message-1",
        "url": "https://www.instagram.com/p/ABC/",
    }]


def test_extract_shared_posts_handles_nested_reel_payloads():
    payload = {
        "object": "instagram",
        "entry": [{"messaging": [{
            "sender": {"id": "sender"},
            "message": {
                "mid": "nested-1",
                "attachments": [{
                    "type": "share",
                    "payload": {"reel": {"permalink": "https://instagram.com/reel/NESTED42/?igsh=x"}},
                }],
            },
        }]}],
    }
    assert extract_shared_posts(payload) == [{
        "sender_id": "sender",
        "event_id": "nested-1:0",
        "message_id": "nested-1",
        "url": "https://www.instagram.com/reel/NESTED42/",
    }]


def test_extract_text_messages_keeps_commands_and_ignores_shared_post_text():
    payload = {
        "object": "instagram",
        "entry": [{"messaging": [
            {"sender": {"id": "sender"}, "message": {"mid": "command-1", "text": "مقصد ۲"}},
            {"sender": {"id": "sender"}, "message": {"mid": "post-1", "text": "https://instagram.com/p/ABC/"}},
        ]}],
    }
    assert extract_text_messages(payload) == [{
        "sender_id": "sender", "event_id": "command-1", "text": "مقصد ۲",
    }]


def test_webhook_signature_formula_matches_meta_sha256_header():
    raw = b'{"object":"instagram"}'
    secret = "app-secret"
    expected = "sha256=" + hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    signature = "sha256=f9f60d2fd6f1498ad1636cf26d6916018f8c80c0a4ac67169c9499d510ee1762"
    assert hmac.compare_digest(expected, signature)
    assert verify_meta_signature(raw, signature, secret)
    assert not verify_meta_signature(raw + b" ", signature, secret)


def test_instagram_health_checks_token_account_and_message_subscription():
    class Response:
        def __init__(self, payload):
            self.payload = payload
        def __enter__(self):
            return self
        def __exit__(self, *_):
            return False
        def read(self):
            return json.dumps(self.payload).encode()

    responses = [
        Response({"id": "123", "username": "komod"}),
        Response({"data": [{"subscribed_fields": ["messages", "messaging_postbacks"]}]}),
    ]
    with (
        patch.object(settings, "instagram_access_token", "token"),
        patch.object(settings, "instagram_account_id", "123"),
        patch("app.instagram_inbox.urlopen", side_effect=responses),
    ):
        health = _instagram_graph_health_sync()
    assert health["token_ok"] is True
    assert health["account_matches"] is True
    assert health["messages_subscribed"] is True
    assert health["error"] is None


def test_daily_usage_reset_only_moves_the_current_day_boundary_forward():
    now = datetime(2026, 10, 27, 18, 30)
    sender = InstagramInboxSender(instagram_user_id="sender", pairing_code="ABCDEFGH")
    assert daily_usage_start(sender, now) == datetime(2026, 10, 27)
    sender.daily_quota_reset_at = now - timedelta(hours=2)
    assert daily_usage_start(sender, now) == datetime(2026, 10, 27, 16, 30)
    sender.daily_quota_reset_at = now - timedelta(days=1)
    assert daily_usage_start(sender, now) == datetime(2026, 10, 27)


def test_instagram_quota_checks_hourly_before_daily_and_zero_is_unlimited():
    sender = InstagramInboxSender(
        instagram_user_id="sender", pairing_code="ABCDEFGH",
        hourly_limit=2, daily_limit=5, monthly_limit=20,
    )
    assert quota_limit_reason(sender, 1, 4, 19) is None
    assert quota_limit_reason(sender, 2, 5, 20) == "hourly"
    sender.hourly_limit = 0
    assert quota_limit_reason(sender, 99, 5, 20) == "daily"
    sender.daily_limit = 0
    assert quota_limit_reason(sender, 99, 99, 20) == "monthly"
    sender.monthly_limit = 0
    assert quota_limit_reason(sender, 99, 99, 99) is None


class _FakeHTTPResponse:
    def __init__(self, payload: dict):
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self):
        return json.dumps(self.payload).encode("utf-8")


async def _make_temp_session():
    temp = tempfile.TemporaryDirectory()
    engine = create_async_engine(f"sqlite+aiosqlite:///{(Path(temp.name) / 'ig-token.sqlite').as_posix()}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    return temp, engine, session_factory


def test_instagram_token_refresh_success_encryption_threshold_and_db_usage(caplog):
    async def scenario():
        temp, engine, session_factory = await _make_temp_session()
        try:
            initial_token = "IGAA_initial_secret_token_111111"
            refreshed_token = "IGAA_refreshed_secret_token_222222"
            second_token = "IGAA_second_secret_token_333333"
            seen_requests = []

            def fake_urlopen(req, timeout=20):
                seen_requests.append((req.full_url, dict(req.header_items()), req.get_method()))
                if "refresh_access_token" in req.full_url:
                    if initial_token in req.full_url:
                        return _FakeHTTPResponse({"access_token": refreshed_token, "expires_in": 60 * 86400})
                    return _FakeHTTPResponse({"access_token": second_token, "expires_in": 60 * 86400})
                return _FakeHTTPResponse({"message_id": "mid.1"})

            base_now = datetime(2026, 12, 20, 12, 0, 0)
            with (
                patch("app.instagram_inbox.async_session", session_factory),
                patch.object(settings, "instagram_access_token", initial_token),
                patch.object(settings, "instagram_account_id", "999001"),
                patch.object(settings, "data_encryption_key", "k" * 48),
                patch("app.instagram_inbox.urlopen", side_effect=fake_urlopen),
                caplog.at_level(logging.INFO, logger="app.instagram_inbox"),
            ):
                # Fallback to env token before first refresh
                assert await get_active_instagram_access_token() == initial_token

                # First startup refresh fetches exact expires_in and stores encrypted state atomically
                first = await ensure_instagram_token_fresh(now=base_now)
                assert first["refreshed"] is True
                assert first["token_status"]["source"] == "database"
                assert first["token_status"]["days_remaining"] == 60
                assert first["token_status"]["last_error"] is None
                assert "grant_type=ig_refresh_token" in seen_requests[0][0]
                assert seen_requests[0][2] == "GET"

                # Raw DB value must be encrypted (never plaintext)
                async with session_factory() as db:
                    raw_setting = await db.get(AppSetting, INSTAGRAM_TOKEN_KEY)
                    assert raw_setting is not None
                    assert raw_setting.value.startswith("komod:v2:")
                    assert initial_token not in raw_setting.value
                    assert refreshed_token not in raw_setting.value

                # Subsequent Instagram API calls use DB token rather than env token
                assert await get_active_instagram_access_token() == refreshed_token
                sent = await send_instagram_notice("ig-user-1", "سلام")
                assert sent is True
                assert seen_requests[-1][1]["Authorization"] == f"Bearer {refreshed_token}"

                # Daily check with 50 days remaining (>= 15) must skip refresh
                calls_before_skip = len(seen_requests)
                skipped = await ensure_instagram_token_fresh(now=base_now + timedelta(days=10))
                assert skipped["refreshed"] is False
                assert skipped["skipped"] == "not_due"
                assert len(seen_requests) == calls_before_skip

                # Daily check with 14 days remaining (< 15) must refresh again
                second = await ensure_instagram_token_fresh(now=base_now + timedelta(days=46))
                assert second["refreshed"] is True
                assert await get_active_instagram_access_token() == second_token

                # Tokens must never appear in logs
                all_logs = "\n".join(record.getMessage() for record in caplog.records)
                for secret in (initial_token, refreshed_token, second_token):
                    assert secret not in all_logs
        finally:
            await engine.dispose()
            temp.cleanup()

    asyncio.run(scenario())


def test_instagram_token_refresh_lock_prevents_concurrent_refreshes():
    async def scenario():
        temp, engine, session_factory = await _make_temp_session()
        try:
            initial_token = "IGAA_lock_initial_token_111111"
            refreshed_token = "IGAA_lock_refreshed_token_222222"
            refresh_calls = 0

            def slow_urlopen(req, timeout=20):
                nonlocal refresh_calls
                refresh_calls += 1
                time.sleep(0.08)
                return _FakeHTTPResponse({"access_token": refreshed_token, "expires_in": 60 * 86400})

            now = datetime(2026, 12, 20, 12, 0, 0)
            with (
                patch("app.instagram_inbox.async_session", session_factory),
                patch.object(settings, "instagram_access_token", initial_token),
                patch.object(settings, "data_encryption_key", "k" * 48),
                patch("app.instagram_inbox.urlopen", side_effect=slow_urlopen),
            ):
                r1, r2 = await asyncio.gather(
                    ensure_instagram_token_fresh(now=now),
                    ensure_instagram_token_fresh(now=now),
                )
                assert refresh_calls == 1
                assert sorted([r1["refreshed"], r2["refreshed"]]) == [False, True]
                assert await get_active_instagram_access_token() == refreshed_token
        finally:
            await engine.dispose()
            temp.cleanup()

    asyncio.run(scenario())


def test_instagram_token_refresh_network_error_preserves_previous_token_and_redacts_logs(caplog):
    async def scenario():
        temp, engine, session_factory = await _make_temp_session()
        try:
            initial_token = "IGAA_net_initial_token_111111"
            active_token = "IGAA_net_active_token_222222"
            base_now = datetime(2026, 12, 20, 12, 0, 0)

            with (
                patch("app.instagram_inbox.async_session", session_factory),
                patch.object(settings, "instagram_access_token", initial_token),
                patch.object(settings, "data_encryption_key", "k" * 48),
                caplog.at_level(logging.WARNING, logger="app.instagram_inbox"),
            ):
                # Seed a valid refreshed token in DB first
                with patch("app.instagram_inbox.urlopen", return_value=_FakeHTTPResponse({"access_token": active_token, "expires_in": 20 * 86400})):
                    seeded = await ensure_instagram_token_fresh(now=base_now)
                    assert seeded["refreshed"] is True

                # Trigger refresh inside 15-day window with a network error containing the token
                net_error = URLError(f"timed out requesting ?grant_type=ig_refresh_token&access_token={active_token}")
                with patch("app.instagram_inbox.urlopen", side_effect=net_error):
                    failed = await ensure_instagram_token_fresh(now=base_now + timedelta(days=10))

                assert failed["refreshed"] is False
                assert "خطای شبکه" in failed["error"]
                assert active_token not in failed["error"]
                assert active_token not in (failed["token_status"]["last_error"] or "")

                # Previous token and expiry remain active until expiry
                assert await get_active_instagram_access_token() == active_token
                status = await get_instagram_token_status()
                assert status["expires_at"] == (base_now + timedelta(days=20)).isoformat()
                assert status["last_refreshed_at"] == base_now.isoformat()
                assert status["last_error"] == failed["error"]
                assert status["last_error_at"] is not None

                all_logs = "\n".join(record.getMessage() for record in caplog.records)
                assert active_token not in all_logs
                assert initial_token not in all_logs
        finally:
            await engine.dispose()
            temp.cleanup()

    asyncio.run(scenario())


def test_instagram_token_refresh_expired_token_error_records_sanitized_message(caplog):
    async def scenario():
        temp, engine, session_factory = await _make_temp_session()
        try:
            expired_token = "IGAA_expired_secret_token_999999"
            meta_error_body = json.dumps({
                "error": {
                    "code": 190,
                    "error_subcode": 463,
                    "message": f"Error validating access token: Session has expired for {expired_token}",
                }
            }).encode("utf-8")
            http_error = HTTPError(
                url=f"https://graph.instagram.com/refresh_access_token?access_token={expired_token}",
                code=400,
                msg="Bad Request",
                hdrs=None,
                fp=io.BytesIO(meta_error_body),
            )
            now = datetime(2026, 12, 20, 12, 0, 0)
            with (
                patch("app.instagram_inbox.async_session", session_factory),
                patch.object(settings, "instagram_access_token", expired_token),
                patch.object(settings, "data_encryption_key", "k" * 48),
                patch("app.instagram_inbox.urlopen", side_effect=http_error),
                caplog.at_level(logging.WARNING, logger="app.instagram_inbox"),
            ):
                failed = await ensure_instagram_token_fresh(now=now)
                assert failed["refreshed"] is False
                assert "منقضی" in failed["error"]
                assert "190" in failed["error"]
                assert expired_token not in failed["error"]

                status = await get_instagram_token_status()
                assert status["last_error"] == failed["error"]
                assert status["last_error_at"] == now.isoformat()
                assert await get_active_instagram_access_token() == expired_token

                all_logs = "\n".join(record.getMessage() for record in caplog.records)
                assert expired_token not in all_logs
        finally:
            await engine.dispose()
            temp.cleanup()

    asyncio.run(scenario())
