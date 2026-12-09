"""
PyroTGFork MTProto client for Telegram interactions.
Handles both bot commands and file streaming via a client pool.
"""
from .patch import Client
from pyrogram.types import Message, BotCommand, BotCommandScopeAllGroupChats, BotCommandScopeAllPrivateChats, MenuButtonWebApp, WebAppInfo
from pyrogram.errors import MessageIdInvalid
from .config import get_settings
from pathlib import Path
import asyncio
import logging
import json
from urllib.request import Request, urlopen


settings = get_settings()

# Absolute path for session files
BASE_DIR = Path(__file__).resolve().parent.parent
SESSION_DIR = BASE_DIR / "session"


def get_session_name(index: int) -> str:
    return str(SESSION_DIR / f"bot_{index}")


# Created in build_clients() inside the running event loop (see start_telegram_client).
clients: list[Client] = []
tg_client: Client | None = None
_background_tasks: set[asyncio.Task] = set()
_send_index = 0
_managed_storage_messages: set[tuple[int, int]] = set()
_managed_storage_deletions: set[tuple[int, int]] = set()


def mark_managed_storage_message(chat_id: int, message_id: int) -> None:
    """Prevent the storage-channel monitor from re-indexing app uploads."""
    if len(_managed_storage_messages) >= 5000:
        _managed_storage_messages.pop()
    _managed_storage_messages.add((int(chat_id), int(message_id)))


def consume_managed_storage_message(chat_id: int, message_id: int) -> bool:
    key = (int(chat_id), int(message_id))
    if key not in _managed_storage_messages:
        return False
    _managed_storage_messages.discard(key)
    return True


def mark_managed_storage_deletions(chat_id: int, message_ids: list[int]) -> None:
    """Ignore delete updates caused by Komod's own database-first cleanup."""
    while len(_managed_storage_deletions) + len(message_ids) >= 5000 and _managed_storage_deletions:
        _managed_storage_deletions.pop()
    _managed_storage_deletions.update((int(chat_id), int(message_id)) for message_id in message_ids)


def consume_managed_storage_deletion(chat_id: int, message_id: int) -> bool:
    key = (int(chat_id), int(message_id))
    if key not in _managed_storage_deletions:
        return False
    _managed_storage_deletions.discard(key)
    return True


def build_clients() -> None:
    """Build client pool lazily so Pyrogram binds to uvicorn's event loop."""
    global tg_client
    if clients:
        return
    SESSION_DIR.mkdir(parents=True, exist_ok=True)
    for i, token in enumerate(settings.all_bot_tokens):
        client = Client(
            name=get_session_name(i),
            api_id=settings.telegram_api_id,
            api_hash=settings.telegram_api_hash,
            bot_token=token,
            ipv6=False,
            max_concurrent_transmissions=settings.telegram_client_concurrency,
            no_updates=(i > 0),          # only main client receives updates
        )
        client.pool_index = i            # custom attr for logging
        clients.append(client)
    tg_client = clients[0]


# ── lifecycle helpers ────────────────────────────────────────────────
logger = logging.getLogger(__name__)


def spawn_background(coro, *, name: str) -> asyncio.Task:
    """Run optional Telegram setup without delaying FastAPI readiness."""
    task = asyncio.create_task(coro, name=name)
    _background_tasks.add(task)

    def finished(done: asyncio.Task) -> None:
        _background_tasks.discard(done)
        if done.cancelled():
            return
        error = done.exception()
        if error is not None:
            logger.error("Background Telegram task %s failed: %s", name, error, exc_info=error)

    task.add_done_callback(finished)
    return task


def _enable_guest_queries(bot_token: str) -> None:
    """Enable Telegram Guest Mode without changing the bot's other settings."""
    request = Request(
        f"https://api.telegram.org/bot{bot_token}/setMySettings",
        data=json.dumps({"supports_guest_queries": True}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=8) as response:
        result = json.load(response)
    if not result.get("ok"):
        raise RuntimeError(result.get("description") or "Guest Mode setup failed")


async def configure_main_client(c) -> None:
    """Update commands and profile text; failures must never block the web app."""
    try:
        private_commands = [
            BotCommand("start", "باز کردن منوی اصلی"),
            BotCommand("myfiles", "دیدن فایل‌های ذخیره‌شده"),
            BotCommand("folders", "مرور کشوهای کمد"),
            BotCommand("tts", "ساخت صدا از متن"),
            BotCommand("stt", "استخراج متن از صدا"),
            BotCommand("link", "لینک پخش و دانلود فایل ریپلای‌شده"),
            BotCommand("save", "ذخیرهٔ پیام ریپلای‌شده در کمد خودم"),
            BotCommand("search", "جست‌وجو در فایل‌ها و کشوها"),
            BotCommand("login", "ورود به نسخهٔ وب یا دستگاه دیگر"),
            BotCommand("help", "نمایش راهنمای استفاده"),
        ]
        group_commands = [
            BotCommand("komod", "باز کردن منوی گروه"),
            BotCommand("tts", "تبدیل متن ریپلای‌شده به صدا"),
            BotCommand("stt", "تبدیل صوت یا ویدیوی ریپلای‌شده به متن"),
            BotCommand("link", "لینک فایل ریپلای‌شده"),
            BotCommand("save", "ذخیرهٔ پیام ریپلای‌شده در کمد خودم"),
            BotCommand("gplaylist", "مدیریت پلی‌لیست‌های گروه"),
            BotCommand("group_storage", "تنظیم کانال ذخیره‌سازی گروه"),
            BotCommand("sendto", "ارسال خصوصی فایل برای یک عضو"),
            BotCommand("privatelink", "ارسال خصوصی لینک برای یک عضو"),
            BotCommand("group_usage", "نمایش مصرف امروز گروه"),
            BotCommand("group_settings", "مدیریت ابزارها و سهمیه‌های گروه"),
            BotCommand("connect_here", "درخواست اتصال این گروه"),
        ]
        try:
            await asyncio.to_thread(_enable_guest_queries, settings.telegram_bot_token)
        except Exception as error:
            logger.warning("Could not enable Telegram Guest Mode: %s", type(error).__name__)
        await asyncio.wait_for(c.set_bot_commands(private_commands, scope=BotCommandScopeAllPrivateChats()), timeout=20)
        await asyncio.wait_for(c.set_bot_commands(group_commands, scope=BotCommandScopeAllGroupChats()), timeout=20)
        web_url = settings.web_base_url.rstrip("/")
        if web_url.startswith("https://"):
            try:
                await asyncio.wait_for(c.set_chat_menu_button(
                    menu_button=MenuButtonWebApp(
                        text="🗄️ باز کردن کمد",
                        web_app=WebAppInfo(url=web_url),
                    )
                ), timeout=20)
            except Exception as error:
                logger.warning("Could not update Telegram menu button: %s", error)
        else:
            logger.warning("Telegram menu button requires an HTTPS WEB_BASE_URL; skipped %s", web_url)
        if hasattr(c, "set_bot_name"):
            await asyncio.wait_for(c.set_bot_name("🗂 کمد | درایو ابری تلگرام"), timeout=20)
            await asyncio.wait_for(c.set_bot_info_short_description(
                "فایلات رو کشوبندی کن، فیلم و موزیکاتو بدون نیاز به دانلود استریم کن و همه‌چیز رو منظم نگه دار! 📦✨"
            ), timeout=20)
            await asyncio.wait_for(c.set_bot_info_description(
                "به کُمُد 🗄 خوش اومدی!\n"
                "کمد، درایو ابری و پخش‌کننده شخصی شما روی تلگرامه تا فایل‌هاتون هیچ‌وقت گم نشن.\n\n"
                "توی کمد چه کارهایی می‌تونی بکنی؟\n"
                "🗃 کِشوبندی و نظم: ساخت کشوها و زیرکشوها برای هر نوع فایل\n"
                "🎬 استریم اختصاصی: تماشای مستقیم فیلم‌ها و پخش آهنگ‌ها بدون اتلاف حافظه\n"
                "🔍 جست‌وجوی تیزبین: پیدا کردن آنی فایل‌ها بر اساس نام یا نوع (فیلم، سند، عکس، صوت)\n"
                "🌐 نسخه وب: دسترسی سریع و راحت روی مرورگر و کامپیوتر\n"
                "👈 دکمه Start (شروع) رو بزن تا در کمدت باز بشه!"
            ), timeout=20)
    except Exception as error:
        logger.warning("Could not update Telegram bot commands/profile: %s", error)


async def start_one_client(i, c):
    try:
        await asyncio.wait_for(c.start(), timeout=45)
        me = await asyncio.wait_for(c.get_me(), timeout=15)
        label = "Main" if i == 0 else "Helper"
        logger.info("Client %d (%s) started → @%s", i, label, me.username)
        return True
    except Exception as e:
        logger.error("Client %d failed to start: %s", i, e)
        await stop_one_client(c)
        if i == 0:
            raise
        return False


async def start_all_clients():
    logger.info("Starting %d Telegram client(s)...", len(clients))
    await start_one_client(0, clients[0])
    spawn_background(configure_main_client(clients[0]), name="configure-main-bot")
    if len(clients) > 1:
        for i, client in enumerate(clients[1:], 1):
            spawn_background(start_one_client(i, client), name=f"start-helper-{i}")


async def stop_one_client(c):
    try:
        if c.is_connected:
            await c.stop()
    except Exception:
        pass


async def stop_all_clients():
    pending = list(_background_tasks)
    for task in pending:
        task.cancel()
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)
    await asyncio.gather(*(stop_one_client(c) for c in clients))


async def start_telegram_client():
    """Called from app lifespan — starts the full pool."""
    build_clients()
    from . import bot  # noqa: F401 — register handlers after client exists
    await start_all_clients()


async def stop_telegram_client():
    """Called from app lifespan — stops the full pool."""
    await stop_all_clients()


# ── convenience helpers (always use tg_client) ───────────────────────

def storage_channel(channel_id: int | None = None) -> int:
    return channel_id or settings.telegram_storage_channel_id


async def get_message_from_channel(message_id: int, channel_id: int | None = None) -> Message | None:
    """Get a message from the storage channel by ID."""
    try:
        message = await tg_client.get_messages(storage_channel(channel_id), message_id)
    except MessageIdInvalid:
        return None
    return None if getattr(message, "empty", False) else message


async def forward_to_storage_channel(message: Message, channel_id: int | None = None) -> Message:
    """Forward a message to the storage channel."""
    return await message.copy(storage_channel(channel_id))


async def copy_message_balanced(
    *,
    chat_id: int,
    from_chat_id: int,
    message_id: int,
    caption: str | None = None,
    reply_to_message_id: int | None = None,
    protect_content: bool = False,
):
    """Use helper bots for outbound copies when they can access both chats.

    A helper may not have been started by a private user or added to a channel;
    those expected permission failures transparently fall back to the main bot.
    """
    global _send_index
    available = [client for client in clients if getattr(client, "is_connected", False)]
    if not available:
        raise RuntimeError("ربات تلگرام در دسترس نیست")
    ordered = available[_send_index % len(available):] + available[:_send_index % len(available)]
    _send_index = (_send_index + 1) % max(1, len(available))
    last_error = None
    for client in ordered:
        try:
            kwargs = dict(chat_id=chat_id, from_chat_id=from_chat_id, message_id=message_id)
            if caption is not None:
                kwargs["caption"] = caption
            if reply_to_message_id is not None:
                kwargs["reply_to_message_id"] = reply_to_message_id
            if protect_content:
                kwargs["protect_content"] = True
            return await client.copy_message(**kwargs)
        except Exception as error:
            last_error = error
            logger.debug("Telegram sender %s could not copy to %s", getattr(client, "pool_index", 0), chat_id, exc_info=True)
    raise last_error or RuntimeError("ارسال فایل به تلگرام انجام نشد")



async def delete_from_storage_channel(message_ids: int | list[int], channel_id: int | None = None) -> bool:
    """Delete channel messages idempotently, with per-message fallback for mixed batches."""
    ids = message_ids if isinstance(message_ids, list) else [message_ids]
    if not ids:
        return True
    target_channel = storage_channel(channel_id)
    mark_managed_storage_deletions(target_channel, ids)
    try:
        await tg_client.delete_messages(
            target_channel,
            ids if isinstance(message_ids, list) else ids[0],
        )
        return True
    except MessageIdInvalid:
        # One stale ID can reject a complete Telegram batch. Retry each message;
        # an already removed message is considered a successful delete.
        pass
    except Exception as error:
        for message_id in ids:
            consume_managed_storage_deletion(target_channel, message_id)
        logger.warning("Batch delete failed for %d storage message(s): %s", len(ids), error)

    failed = []
    for message_id in ids:
        mark_managed_storage_deletions(target_channel, [message_id])
        try:
            await tg_client.delete_messages(target_channel, message_id)
        except MessageIdInvalid:
            continue
        except Exception as error:
            consume_managed_storage_deletion(target_channel, message_id)
            logger.error("Could not delete storage message %s: %s", message_id, error)
            failed.append(message_id)
    return not failed
