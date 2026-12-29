"""
Telegram Bot handlers using PyroTGFork MTProto.
Handles commands, file uploads, and inline callbacks.
"""

import secrets
import string
import re
import asyncio
import contextlib
import logging
import random
import json
import time
import uuid
from urllib.parse import quote
from pathlib import Path
from datetime import datetime, timedelta, timezone
from pyrogram import filters, enums
from pyrogram.errors import MessageNotModified
from pyrogram.types import Message, CallbackQuery, InlineKeyboardMarkup, InlineKeyboardButton, WebAppInfo, InlineQueryResultArticle, InputTextMessageContent
from sqlalchemy import update, delete, func, select, or_, literal, union_all
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from .telegram import tg_client, forward_to_storage_channel, delete_from_storage_channel
from . import telegram
from .routers.folders import ensure_default_folder, resolve_incoming_folder
from .database import async_session
from .models import User, File, Folder, LoginCode, Playlist, PlaylistItem, BotUserState, TelegramDestination, TelegramGroupSettings, GroupCabinet, GroupCabinetItem, GroupCabinetMember, AppSetting, ProcessingJob
from .config import get_settings
from .auth import create_recipient_delivery_token, create_short_link_token, create_telegram_login_token, verify_recipient_delivery_token
from .services import escape_like, select_best_thumbnail, telegram_text_with_links, unreferenced_audio_variant_messages, unreferenced_storage_messages
from .storage_sync import purge_deleted_storage_messages
from .caption_metadata import command_options, normalize_command_caption, extract_tags_from_caption, parse_file_caption
from .lyrics_sources import SourceLyrics, find_kashoob_lyrics, track_title
from .castbox import normalize_url as normalize_castbox_url, title_from_url as castbox_title_from_url
from .downloader import ImportJob, classify_import_url, link_importer, resolve_link_metadata
from .tts import TTSJob, VOICE_OPTIONS, consume_tts_quota, load_tts_settings, route_ai_model, tts_queue
from .stt import STTJob, consume_stt_quota, stt_queue
from .drive_exporter import drive_exporter
from .google_drive import active_credentials
from .gemini_keys import decrypt_user_keys
from .link_captions import render_link_caption
from .group_tools import consume_file_link_quota, consume_group_quota, ensure_group_cabinet_member, get_group_usage, get_group_usage_breakdown, get_or_create_group_settings, get_or_create_group_cabinet, get_group_voice, set_group_voice, is_global_admin, resolve_group_storage_channel
from .bot_messages import bot_message
from .bot_chat import remember_messages, clear_private_chat
from .bot_link_feedback import acknowledge_link_request, acknowledge_request, react_to_request, reply_to_request
from .instagram_inbox import pair_sender_with_telegram

settings = get_settings()
logger = logging.getLogger(__name__)
pending_input_chats: set[int] = set()
search_queries: dict[int, str] = {}
library_filters: dict[int, set[str]] = {}
search_filters: dict[int, set[str]] = {}
filter_return_targets: dict[int, str] = {}
filter_previous: dict[tuple[int, str], set[str]] = {}
search_filter_returns: dict[int, str] = {}
input_action_queues: dict[int, asyncio.Queue[str]] = {}
upload_message_queues: dict[int, asyncio.Queue[tuple[object, Message, Message | None]]] = {}
upload_workers: dict[int, asyncio.Task] = {}
detail_back_targets: dict[int, str] = {}
sort_preferences: dict[int, list[tuple[str, str]]] = {}
sort_drafts: dict[int, list[tuple[str, str]]] = {}
sort_return_targets: dict[int, str] = {}
batch_selections: dict[int, set[int]] = {}
batch_return_targets: dict[int, str] = {}
current_drawers: dict[int, int | None] = {}
upload_drawers: dict[int, int | None] = {}
show_file_actions: dict[int, bool] = {}
review_upload_modes: dict[int, bool] = {}
link_delivery_modes: dict[int, str] = {}
stt_ask_prompt_modes: dict[int, bool] = {}
link_notify_modes: dict[int, bool] = {}
pending_stt_modes: dict[int, str] = {}
pending_stt_inline_prompts: dict[int, str] = {}
pending_private_stt_prompts: dict[int, tuple[int, str, datetime, dict]] = {}
pending_group_actions: dict[tuple[int, int], tuple[str, datetime] | tuple[str, datetime, int]] = {}
pending_private_deliveries: dict[int, tuple[str, int, str, str, str, datetime]] = {}
pending_link_quality: dict[str, dict] = {}
pending_save_edits: dict[tuple[int, int], tuple[int, str, int, int, datetime]] = {}
save_editor_group_context: dict[int, bool] = {}
upload_batches: dict[str, tuple[int, list[int], list[int], datetime]] = {}
pending_batch_description: dict[int, tuple[str, int, int, datetime]] = {}
claimed_link_retries: set[str] = set()
loaded_ui_state_users: set[int] = set()
group_manager_cache: dict[tuple[int, int], tuple[bool, float]] = {}
PAGE_SIZE = 8
PREVIEW_TTL_SECONDS = 300
TEHRAN_TZ = timezone(timedelta(hours=3, minutes=30))
MAX_DIRECT_TTS_TEXT_CHARS = 200_000
DIRECT_TTS_TEXT_EXTENSIONS = {".txt", ".md", ".markdown", ".text"}
FILE_ICONS = {"video": "🎬", "audio": "🎵", "document": "📄", "image": "🖼", "text": "📝"}
TYPE_LABELS = {"all": "همه", "video": "فیلم", "audio": "آهنگ", "image": "عکس", "text": "متن", "document": "سند", "folder": "کشو"}
SORT_LABELS = {"name": "نام", "type": "نوع", "size": "حجم", "duration": "مدت", "created": "تاریخ آپلود", "updated": "تاریخ ویرایش"}
YOUTUBE_QUALITY_OPTIONS = (
    ("🎵 فقط صدا", "audio"),
    ("📱 ۳۶۰p", "360"),
    ("📺 ۴۸۰p", "480"),
    ("🎬 ۷۲۰p", "720"),
    ("✨ ۱۰۸۰p", "1080"),
)


def web_login_url(code: str) -> str:
    """Return the public login page for a one-time Telegram login code."""
    base_url = settings.web_base_url.strip().rstrip("/")
    if not base_url.startswith(("http://", "https://")):
        base_url = f"https://{base_url}"
    return f"{base_url}/login?code={quote(code)}"


def youtube_quality_keyboard(token: str) -> InlineKeyboardMarkup:
    """Keep the YouTube quality choice compact and usable in PV and groups."""
    buttons = [
        InlineKeyboardButton(label, callback_data=f"link_quality:{token}:{quality}")
        for label, quality in YOUTUBE_QUALITY_OPTIONS
    ]
    return InlineKeyboardMarkup([buttons[:2], buttons[2:4], buttons[4:]])


async def castbox_bot_metadata(url: str) -> tuple[str | None, str | None]:
    if classify_import_url(url) != "castbox":
        return None, None
    try:
        return await asyncio.wait_for(asyncio.to_thread(resolve_link_metadata, url), timeout=12)
    except Exception:
        logger.debug("Castbox title lookup failed for %s", url, exc_info=True)
        return castbox_title_from_url(url), None


async def read_direct_tts_document(client, message: Message) -> str:
    """Read a small text document for TTS without indexing or storing it."""
    document = getattr(message, "document", None)
    if document is None:
        return ""
    file_name = str(getattr(document, "file_name", "") or "").lower()
    mime_type = str(getattr(document, "mime_type", "") or "").lower()
    if Path(file_name).suffix not in DIRECT_TTS_TEXT_EXTENSIONS and not mime_type.startswith("text/"):
        return ""
    downloaded = await client.download_media(message, in_memory=True)
    if downloaded is None:
        return ""
    raw = downloaded.getvalue() if hasattr(downloaded, "getvalue") else bytes(downloaded)
    if len(raw) > MAX_DIRECT_TTS_TEXT_CHARS * 4:
        raise ValueError("فایل متنی برای تبدیل خیلی بزرگ است؛ حجم متن را کمتر از ۲۰۰ هزار نویسه نگه دار.")
    for encoding in ("utf-8-sig", "utf-16", "cp1256"):
        try:
            return raw.decode(encoding).replace("\x00", "").strip()[:MAX_DIRECT_TTS_TEXT_CHARS]
        except UnicodeDecodeError:
            continue
    raise ValueError("فایل متنی با کدگذاری قابل خواندن دریافت نشد؛ فایل را با UTF-8 ذخیره کن.")


async def resolve_caption_folder(user_id: int, path: str | None) -> Folder | None:
    """Resolve an exact folder path such as ``موسیقی/جدید`` for caption routing."""
    parts = [part.strip() for part in re.split(r"[/\\>]", path or "") if part.strip()]
    if not parts:
        return None
    parent_id: int | None = None
    async with async_session() as db:
        current: Folder | None = None
        for part in parts:
            candidates = (await db.execute(select(Folder).where(
                Folder.user_id == user_id, Folder.is_hidden.is_(False),
                Folder.parent_id.is_(None) if parent_id is None else Folder.parent_id == parent_id,
            ).order_by(Folder.id.asc()))).scalars().all()
            current = next((folder for folder in candidates if folder.name.casefold() == part.casefold()), None)
            if current is None:
                return None
            parent_id = current.id
        return current


def _sort_value(kind: str, item, field: str):
    if kind == "root":
        return None
    if field == "name":
        return (item.file_name if kind == "file" else item.name).casefold()
    if field == "type":
        return item.file_type if kind == "file" else "folder"
    if field == "size":
        return item.file_size if kind == "file" else None
    if field == "duration":
        return item.duration if kind == "file" else None
    if field == "created":
        return item.created_at
    if field == "updated":
        return item.updated_at
    return None


def sort_library_items(items: list[tuple[str, object]], telegram_id: int) -> list[tuple[str, object]]:
    """Stable multi-level sorting with missing values kept at the end."""
    ordered = list(items)
    criteria = sort_preferences.get(telegram_id, [("created", "desc")])
    for field, direction in reversed(criteria):
        present = [entry for entry in ordered if _sort_value(entry[0], entry[1], field) is not None]
        missing = [entry for entry in ordered if _sort_value(entry[0], entry[1], field) is None]
        present.sort(key=lambda entry: _sort_value(entry[0], entry[1], field), reverse=direction == "desc")
        ordered = present + missing
    return ordered


def sort_keyboard(telegram_id: int) -> InlineKeyboardMarkup:
    draft = sort_drafts.get(telegram_id, [])
    buttons = []
    fields = list(SORT_LABELS)
    for start in range(0, len(fields), 2):
        row = []
        for field in fields[start:start + 2]:
            current = next(((index, direction) for index, (name, direction) in enumerate(draft) if name == field), None)
            prefix = f"{to_persian_digits(str(current[0] + 1))}. {'↑' if current[1] == 'asc' else '↓'} " if current else ""
            row.append(InlineKeyboardButton(f"{prefix}{SORT_LABELS[field]}", callback_data=f"sort_toggle:{field}"))
        buttons.append(row)
    buttons.extend([
        [InlineKeyboardButton("💾 اعمال مرتب‌سازی", callback_data="sort_apply"), InlineKeyboardButton("↩️ حالت پیش‌فرض", callback_data="sort_default")],
        [InlineKeyboardButton("✖️ انصراف", callback_data="sort_cancel")],
    ])
    return InlineKeyboardMarkup(buttons)


def escape_markdown(value: str) -> str:
    """Keep user supplied names and descriptions from breaking Telegram formatting."""
    return re.sub(r"([\\*_`\[\]])", r"\\\1", value)


def owned_file(file_id: int, telegram_id: int):
    return select(File).join(User, File.user_id == User.id).where(
        File.id == file_id, User.telegram_id == telegram_id
    )


def owned_folder(folder_id: int, telegram_id: int):
    return select(Folder).join(User, Folder.user_id == User.id).where(
        Folder.id == folder_id, User.telegram_id == telegram_id
    )


def owned_playlist(playlist_id: int, telegram_id: int):
    return (
        select(Playlist)
        .join(User, Playlist.user_id == User.id)
        .where(Playlist.id == playlist_id, User.telegram_id == telegram_id, Playlist.group_chat_id.is_(None))
        .options(selectinload(Playlist.items).selectinload(PlaylistItem.file))
        .execution_options(populate_existing=True)
    )


def format_size(size_bytes: int) -> str:
    """Format bytes with Persian digits and localized units."""
    for unit in ["بایت", "کیلوبایت", "مگابایت", "گیگابایت"]:
        if size_bytes < 1024:
            return to_persian_digits(f"{size_bytes:.1f}") + f" {unit}"
        size_bytes /= 1024
    return to_persian_digits(f"{size_bytes:.1f}") + " ترابایت"


def format_duration(seconds: int) -> str:
    """Format seconds as friendly Persian text."""
    if not seconds:
        return ""
    hours, remainder = divmod(seconds, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours:
        parts = [f"{to_persian_digits(str(hours))} ساعت"]
        if minutes:
            parts.append(f"{to_persian_digits(str(minutes))} دقیقه")
        return " و ".join(parts)
    if minutes:
        parts = [f"{to_persian_digits(str(minutes))} دقیقه"]
        if secs:
            parts.append(f"{to_persian_digits(str(secs))} ثانیه")
        return " و ".join(parts)
    return f"{to_persian_digits(str(secs))} ثانیه"


def to_persian_digits(value: object) -> str:
    """Format strings and numeric counters without requiring callers to cast."""
    return str(value).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))


def display_filename(value: str, *, limit: int | None = None) -> str:
    """Keep mixed Persian/Latin file names visually stable in RTL messages."""
    shown = value[:limit] if limit else value
    return f"\u200e{escape_markdown(shown)}\u200e"


def gregorian_to_jalali(gy: int, gm: int, gd: int) -> tuple[int, int, int]:
    month_days = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
    if gy > 1600:
        jy, gy = 979, gy - 1600
    else:
        jy, gy = 0, gy - 621
    gy2 = gy + 1 if gm > 2 else gy
    days = 365 * gy + (gy2 + 3) // 4 - (gy2 + 99) // 100 + (gy2 + 399) // 400 - 80 + gd + month_days[gm - 1]
    jy += 33 * (days // 12053)
    days %= 12053
    jy += 4 * (days // 1461)
    days %= 1461
    if days > 365:
        jy += (days - 1) // 365
        days = (days - 1) % 365
    if days < 186:
        jm, jd = 1 + days // 31, 1 + days % 31
    else:
        jm, jd = 7 + (days - 186) // 30, 1 + (days - 186) % 30
    return jy, jm, jd


def format_jalali(value: datetime | None) -> str:
    if value is None:
        return "—"
    aware = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value
    local = aware.astimezone(TEHRAN_TZ)
    jy, jm, jd = gregorian_to_jalali(local.year, local.month, local.day)
    return to_persian_digits(f"{jy:04}/{jm:02}/{jd:02}، {local.hour:02}:{local.minute:02}")


def sanitize_filename(name: str) -> str:
    """
    Sanitize filename to prevent path traversal and XSS attacks.
    Removes dangerous characters and limits length.
    """
    import re
    if not name:
        return "unnamed_file"
    
    # Remove null bytes and path separators
    name = name.replace("\x00", "").replace("/", "_").replace("\\", "_")
    
    # Remove other dangerous characters that could cause issues
    name = re.sub(r'[<>:"|?*\x00-\x1f]', '_', name)
    
    # Remove leading/trailing dots and spaces (Windows issues)
    name = name.strip(". ")
    
    # Limit length to prevent issues
    if len(name) > 255:
        # Keep extension if present
        if "." in name:
            ext = name.rsplit(".", 1)[-1][:10]  # Max 10 char extension
            name = name[:255 - len(ext) - 1] + "." + ext
        else:
            name = name[:255]
    
    return name if name else "unnamed_file"


async def get_or_create_user(telegram_id: int, username: str = None,
                             first_name: str = None, last_name: str = None) -> User:
    """Get or create a user in the database."""
    async with async_session() as db:
        result = await db.execute(select(User).where(User.telegram_id == telegram_id))
        user = result.scalar_one_or_none()
        
        if not user:
            user = User(
                telegram_id=telegram_id,
                username=username,
                first_name=first_name,
                last_name=last_name,
            )
            db.add(user)
            await db.commit()
            await db.refresh(user)
        
        return user


async def is_group_manager(client, chat_id: int, telegram_user_id: int) -> bool:
    """Global admins and Telegram group owners/admins may edit group settings."""
    if is_global_admin(telegram_user_id):
        return True
    key = (chat_id, telegram_user_id)
    cached = group_manager_cache.get(key)
    if cached and cached[1] > time.monotonic():
        return cached[0]
    try:
        member = await client.get_chat_member(chat_id, telegram_user_id)
        status = str(getattr(member, "status", "")).lower()
        allowed = any(value in status for value in ("owner", "administrator"))
        group_manager_cache[key] = (allowed, time.monotonic() + 90)
        return allowed
    except Exception:
        group_manager_cache[key] = (False, time.monotonic() + 10)
        return False


async def is_connected_group(chat_id: int) -> bool:
    async with async_session() as db:
        group = await db.get(TelegramGroupSettings, chat_id)
        if group is None or not group.approved:
            return False
        destination_id = (await db.execute(select(TelegramDestination.id).where(
            TelegramDestination.chat_id == chat_id,
            TelegramDestination.enabled.is_(True),
        ))).scalars().first()
    return destination_id is not None


async def require_connected_group(message: Message) -> bool:
    if await is_connected_group(message.chat.id):
        return True
    await reply_to_request(message, await bot_message("group_not_connected"))
    return False


def _quota_text(used: int, limit: int) -> str:
    return f"{to_persian_digits(used)} از {to_persian_digits(limit)}" if limit else f"{to_persian_digits(used)} از نامحدود"


def group_mini_app_button(chat_id: int) -> InlineKeyboardButton | None:
    """Open the group cabinet with Telegram WebApp initData authentication."""
    base_url = settings.web_base_url.strip().rstrip('/')
    if base_url.startswith('http://') or not base_url.startswith(('http://', 'https://')):
        return None
    return InlineKeyboardButton("🌐 کمد گروه در مینی‌اپ", web_app=WebAppInfo(url=f"{base_url}/?group_cabinet={chat_id}"))


def group_menu_keyboard(management_url: str | None = None, group_chat_id: int | None = None) -> InlineKeyboardMarkup:
    # Keep this as a real callback. Direct t.me deep links are unreliable in
    # several Telegram clients and give no callback acknowledgement when they
    # fail to open. The callback sends a private native panel and only uses a
    # deep link as the final fallback for users who have never started the bot.
    management_button = InlineKeyboardButton("⚙️ مدیریت خصوصی", callback_data="grpmenu:settings")
    rows = [
        [InlineKeyboardButton("🎙 متن به صدا", callback_data="grpmenu:tts"),
         InlineKeyboardButton("📝 صوت به متن", callback_data="grpmenu:stt")],
        [InlineKeyboardButton("🔗 دریافت لینک", callback_data="grpmenu:link"),
         InlineKeyboardButton("📩 ارسال خصوصی", callback_data="grpmenu:private")],
        [InlineKeyboardButton("🗄️ کمد گروه", callback_data="grpmenu:cabinet"),
         InlineKeyboardButton("🎧 پلی‌لیست‌های گروه", callback_data="grpmenu:playlists")],
        [InlineKeyboardButton("💡 راهنما", callback_data="grpmenu:guide"), management_button],
    ]
    # Telegram rejects WebApp buttons in group messages (they are supported
    # for private chats). The native cabinet callback remains available in
    # the group menu; the authenticated mini-app can be opened from private
    # chat where Telegram supplies WebApp initData.
    return InlineKeyboardMarkup(rows)


def group_menu_text() -> str:
    return (
        "🗄️ **ابزارهای کمد**\n"
        "یک ابزار را انتخاب کن یا دستورش را مستقیم بفرست."
    )


def group_tool_help(action: str) -> str:
    return (
        "💡 راهنمای سریع کمد\n\n"
        "🎙 **ساخت صدا از متن**\n"
        "`/tts این متن خوانده شود`\n"
        "یا روی یک پیام متنی ریپلای کن و `/tts` را بفرست.\n\n"
        "📝 **استخراج متن از صدا**\n"
        "روی صدا، ویدیو یا فایل صوتی ریپلای کن و `/stt` را بفرست.\n\n"
        "🔗 **دریافت از لینک**\n"
        "لینک یوتیوب، اینستاگرام یا پینترست را مستقیم در گروه بفرست.\n\n"
        "🎧 **پلی‌لیست گروه**\n"
        "`/gplaylist` برای فهرست، `/gplaylist new نام` برای ساخت؛ از داخل فهرست با ریپلای فایل اضافه کن.\n\n"
        "🗄️ **کمد اختصاصی گروه**\n"
        "از منوی کمد گروه فایل‌ها را برای همهٔ اعضا ثبت کن؛ فایل‌های صوتی و ویدیویی را می‌توانی با ریپلای اضافه کنی.\n\n"
        "📩 **ارسال خصوصی**\n"
        "روی فایل ریپلای کن و `/sendto @username` یا `/privatelink @username` را بفرست."
    )


def encode_group_start_payload(chat_id: int) -> str:
    return f"group_{'n' if chat_id < 0 else 'p'}{abs(chat_id)}"


def decode_group_start_payload(payload: str) -> int | None:
    match = re.fullmatch(r"group_([np])(\d+)", payload.lower())
    if not match:
        return None
    value = int(match.group(2))
    return -value if match.group(1) == "n" else value


async def group_settings_start_url(client, chat_id: int) -> str:
    """Build a Telegram-owned deep link to the private group panel."""
    me = await client.get_me()
    username = str(getattr(me, "username", "") or "").strip().lstrip("@")
    if not username:
        raise RuntimeError("Telegram bot username is unavailable")
    return f"https://t.me/{username}?start={encode_group_start_payload(chat_id)}"


async def group_settings_view(
    chat_id: int,
    telegram_user_id: int,
    title: str | None = None,
    *,
    back_to_group_menu: bool = False,
) -> dict:
    async with async_session() as db:
        group = await get_or_create_group_settings(db, chat_id, title)
        await db.commit()
        group_usage, member_usage = await get_group_usage(db, chat_id, telegram_user_id)
        try:
            voice = await get_group_voice(db, chat_id)
        except Exception as error:
            # Voice is an optional preference. A damaged/missing global setting
            # must never make the whole group management panel unavailable.
            logger.warning("Could not load group voice chat=%s: %s", chat_id, error)
            voice = VOICE_OPTIONS[0]["value"]
    operations = (("tts", "🎙 متن به صدا"), ("stt", "📝 صوت به متن"), ("link", "🔗 دریافت لینک"))
    lines = [f"⚙️ مدیریت «{group.title}»", "", "ابزارها و مصرف امروز:"]
    toggle_buttons = []
    for operation, label in operations:
        enabled = bool(getattr(group, f"{operation}_enabled"))
        group_limit = int(getattr(group, f"{operation}_daily_limit"))
        member_limit = int(getattr(group, f"member_{operation}_daily_limit"))
        group_used = int(getattr(group_usage, f"{operation}_count", 0))
        member_used = int(getattr(member_usage, f"{operation}_count", 0))
        personal_usage = "نامحدود" if is_global_admin(telegram_user_id) else _quota_text(member_used, member_limit)
        lines.append(f"{'🟢' if enabled else '⚪'} {label} · گروه {_quota_text(group_used, group_limit)} · شما {personal_usage}")
        toggle_buttons.append(InlineKeyboardButton(
            f"{'🟢' if enabled else '⚪'} {label.split(' ', 1)[1]}", callback_data=f"grpq:{chat_id}:{operation}:toggle:0"
        ))
    voice_label=next((item["label"] for item in VOICE_OPTIONS if item["value"]==voice),voice)
    lines.extend(("", f"🎤 گوینده پیش‌فرض: {voice_label}"))
    rows = [toggle_buttons[:2], toggle_buttons[2:], [InlineKeyboardButton("🎚 تنظیم سهمیه‌ها", callback_data=f"grpquota:{chat_id}:menu")],
            [InlineKeyboardButton(f"🎤 {voice_label.split(' · ')[0]}",callback_data=f"grpvoice:{chat_id}:menu")],
            [InlineKeyboardButton("🗄️ کمد، اعضا و کانال", callback_data=f"gccfg:{chat_id}:home")]]
    if back_to_group_menu:
        rows.append([InlineKeyboardButton("↩️ بازگشت به منوی گروه", callback_data="grpmenu:home")])
    return {"text": "\n".join(lines), "reply_markup": InlineKeyboardMarkup(rows), "parse_mode": enums.ParseMode.DISABLED}


async def send_group_settings_panel(
    client,
    source_message: Message,
    chat_id: int,
    telegram_user_id: int,
    title: str | None = None,
) -> Message:
    """Send sensitive group controls only to the requesting manager's private chat."""
    view = await group_settings_view(
        chat_id,
        telegram_user_id,
        title,
        back_to_group_menu=False,
    )
    return await client.send_message(telegram_user_id, **view)


async def send_group_cabinet_settings_panel(
    client,
    chat_id: int,
    actor: object,
) -> Message:
    """Send the native cabinet controls to a verified manager's private chat."""
    return await client.send_message(
        actor.id,
        **(await group_cabinet_settings_view(chat_id, actor)),
    )


async def ensure_group_cabinet_owner(chat_id: int, actor: object, title: str = "کمد گروه") -> tuple[GroupCabinet, User]:
    """Create the native group cabinet settings scope for a verified manager."""
    user = await get_or_create_user(
        actor.id, getattr(actor, "username", None),
        getattr(actor, "first_name", None), getattr(actor, "last_name", None),
    )
    async with async_session() as db:
        cabinet = await get_or_create_group_cabinet(db, chat_id, user.id, title)
        await ensure_group_cabinet_member(db, cabinet.id, user.id, "owner")
        if cabinet.created_by_user_id is None:
            cabinet.created_by_user_id = user.id
        await db.commit()
        await db.refresh(cabinet)
    return cabinet, user


async def group_cabinet_settings_view(chat_id: int, actor: object, notice: str | None = None) -> dict:
    """Telegram-native cabinet settings; works without the Mini App."""
    cabinet, _ = await ensure_group_cabinet_owner(chat_id, actor)
    async with async_session() as db:
        role_counts = dict((await db.execute(
            select(GroupCabinetMember.role, func.count(GroupCabinetMember.id))
            .where(GroupCabinetMember.cabinet_id == cabinet.id)
            .group_by(GroupCabinetMember.role)
        )).all())
        item_count = (await db.execute(select(func.count(GroupCabinetItem.id)).where(
            GroupCabinetItem.cabinet_id == cabinet.id,
        ))).scalar_one()
    channel_text = f"`{cabinet.storage_channel_id}`" if cabinet.storage_channel_id else "تنظیم نشده"
    editor_count = int(role_counts.get("owner", 0)) + int(role_counts.get("editor", 0))
    viewer_count = int(role_counts.get("viewer", 0))
    lines = [
        f"🗄️ **{escape_markdown(cabinet.title)}**",
        "",
        f"📣 کانال ذخیره‌سازی: {channel_text}",
        f"📁 فایل‌های مشترک: {to_persian_digits(str(item_count))}",
        f"✏️ مدیر و ویرایشگر: {to_persian_digits(str(editor_count))}",
        f"👁 مشاهده‌گر: {to_persian_digits(str(viewer_count))}",
    ]
    if notice:
        lines.extend(("", notice))
    rows = [
        [InlineKeyboardButton("✏️ تغییر نام کمد", callback_data=f"gccfg:{chat_id}:title"),
         InlineKeyboardButton("📣 تنظیم کانال", callback_data=f"gccfg:{chat_id}:channel")],
        [InlineKeyboardButton("👥 اعضا و دسترسی‌ها", callback_data=f"gcmembers:{chat_id}:0")],
    ]
    if cabinet.storage_channel_id:
        rows.append([InlineKeyboardButton(
            "قطع اتصال کانال", callback_data=f"gccfg:{chat_id}:disconnect_confirm",
            style=enums.ButtonStyle.DANGER,
        )])
    if settings.web_base_url.strip().lower().startswith("https://"):
        rows.append([group_cabinet_web_button(actor.id, chat_id)])
    rows.append([InlineKeyboardButton("↩️ تنظیمات ابزارهای گروه", callback_data=f"grpmanage:{chat_id}")])
    return {"text": "\n".join(lines), "reply_markup": InlineKeyboardMarkup(rows)}


async def group_cabinet_members_view(chat_id: int, actor: object, page: int = 0) -> dict:
    cabinet, _ = await ensure_group_cabinet_owner(chat_id, actor)
    async with async_session() as db:
        rows = (await db.execute(
            select(GroupCabinetMember, User)
            .join(User, User.id == GroupCabinetMember.user_id)
            .where(GroupCabinetMember.cabinet_id == cabinet.id)
            .order_by(GroupCabinetMember.role.desc(), User.display_name, User.id)
        )).all()
    page = min(max(page, 0), max(0, (len(rows) - 1) // PAGE_SIZE))
    shown = rows[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
    role_icons = {"owner": "👑", "editor": "✏️", "viewer": "👁"}
    buttons = []
    for membership, user in shown:
        name = user.display_name or " ".join(part for part in (user.first_name, user.last_name) if part) or (f"@{user.username}" if user.username else str(user.telegram_id))
        buttons.append([InlineKeyboardButton(
            f"{role_icons.get(membership.role, '👤')} {name[:34]}",
            callback_data=f"gcmember:{chat_id}:open:{user.id}:{page}",
        )])
    if len(rows) > PAGE_SIZE:
        buttons.append(pagination_row(f"gcmembers:{chat_id}", page, len(rows)))
    buttons.extend([
        [InlineKeyboardButton("＋ افزودن ویرایشگر", callback_data=f"gcmember:{chat_id}:add:editor:{page}"),
         InlineKeyboardButton("＋ افزودن مشاهده‌گر", callback_data=f"gcmember:{chat_id}:add:viewer:{page}")],
        [InlineKeyboardButton("↩️ تنظیمات کمد گروه", callback_data=f"gccfg:{chat_id}:home")],
    ])
    return {
        "text": f"👥 **اعضای کمد گروه**\n{to_persian_digits(str(len(rows)))} عضو با دسترسی ثبت‌شده",
        "reply_markup": InlineKeyboardMarkup(buttons),
    }


async def group_cabinet_member_view(chat_id: int, actor: object, user_id: int, page: int = 0) -> dict:
    cabinet, _ = await ensure_group_cabinet_owner(chat_id, actor)
    async with async_session() as db:
        row = (await db.execute(
            select(GroupCabinetMember, User)
            .join(User, User.id == GroupCabinetMember.user_id)
            .where(GroupCabinetMember.cabinet_id == cabinet.id, GroupCabinetMember.user_id == user_id)
        )).first()
    if row is None:
        return await group_cabinet_members_view(chat_id, actor, page)
    membership, user = row
    name = user.display_name or " ".join(part for part in (user.first_name, user.last_name) if part) or (f"@{user.username}" if user.username else str(user.telegram_id))
    role_label = {"owner": "مالک", "editor": "ویرایشگر", "viewer": "مشاهده‌گر"}.get(membership.role, membership.role)
    buttons = []
    if membership.role != "owner":
        buttons.append([
            InlineKeyboardButton(
                f"{'✓ ' if membership.role == 'editor' else ''}ویرایشگر",
                callback_data=f"gcmember:{chat_id}:role_editor:{user_id}:{page}",
            ),
            InlineKeyboardButton(
                f"{'✓ ' if membership.role == 'viewer' else ''}مشاهده‌گر",
                callback_data=f"gcmember:{chat_id}:role_viewer:{user_id}:{page}",
            ),
        ])
        buttons.append([InlineKeyboardButton(
            "حذف دسترسی", callback_data=f"gcmember:{chat_id}:remove_confirm:{user_id}:{page}",
            style=enums.ButtonStyle.DANGER,
        )])
    buttons.append([InlineKeyboardButton("↩️ اعضای کمد", callback_data=f"gcmembers:{chat_id}:{page}")])
    return {
        "text": (
            f"👤 **{escape_markdown(name)}**\n"
            f"نقش: {role_label}\n"
            f"شناسه تلگرام: `{user.telegram_id}`"
        ),
        "reply_markup": InlineKeyboardMarkup(buttons),
    }


def group_storage_identifier(message: Message | object) -> str | int | None:
    """Read @username/id text or the source chat of a forwarded channel post."""
    # Forwarded channel posts often have their own text/caption. Prefer the
    # forwarding metadata, otherwise that content is mistaken for a username.
    forwarded_chat = getattr(message, "forward_from_chat", None)
    if forwarded_chat is not None and getattr(forwarded_chat, "id", None):
        return int(forwarded_chat.id)
    origin = getattr(message, "forward_origin", None)
    for candidate in (
        getattr(origin, "chat", None), getattr(origin, "sender_chat", None),
        getattr(message, "sender_chat", None),
    ):
        if candidate is not None and getattr(candidate, "id", None):
            return int(candidate.id)
    text_value = str(getattr(message, "text", None) or getattr(message, "caption", None) or "").strip()
    if text_value:
        return text_value
    return None


def group_member_identifier(message: Message | object) -> str | int | None:
    """Read a member username/id or the sender of a forwarded private message."""
    forwarded_user = getattr(message, "forward_from", None)
    if forwarded_user is not None and getattr(forwarded_user, "id", None):
        return int(forwarded_user.id)
    origin = getattr(message, "forward_origin", None)
    sender_user = getattr(origin, "sender_user", None)
    if sender_user is not None and getattr(sender_user, "id", None):
        return int(sender_user.id)
    text_value = str(getattr(message, "text", None) or getattr(message, "caption", None) or "").strip()
    return text_value or None


async def set_native_group_cabinet_member(client, chat_id: int, identifier: str | int, role: str) -> str:
    """Validate Telegram membership and save a viewer/editor role."""
    value: str | int = identifier.strip() if isinstance(identifier, str) else identifier
    if value in (None, ""):
        raise ValueError("نام کاربری یا شناسه تلگرام را وارد کن.")
    if str(value).lstrip("-").isdigit():
        value = int(value)
    elif not str(value).startswith("@"):
        value = f"@{value}"
    try:
        telegram_member = await client.get_chat_member(chat_id, value)
    except Exception as error:
        raise ValueError("این کاربر در گروه پیدا نشد؛ @username یا شناسه عددی را بررسی کن.") from error
    status = str(getattr(telegram_member, "status", "")).lower()
    if any(label in status for label in ("left", "banned", "kicked")):
        raise ValueError("این کاربر عضو فعال گروه نیست.")
    telegram_user = telegram_member.user
    member_user = await get_or_create_user(
        telegram_user.id, getattr(telegram_user, "username", None),
        getattr(telegram_user, "first_name", None), getattr(telegram_user, "last_name", None),
    )
    async with async_session() as db:
        cabinet = await get_or_create_group_cabinet(db, chat_id, title="کمد گروه")
        membership = await ensure_group_cabinet_member(db, cabinet.id, member_user.id, role)
        if membership.role != "owner":
            membership.role = role
        await db.commit()
    return member_user.display_name or " ".join(part for part in (member_user.first_name, member_user.last_name) if part) or (f"@{member_user.username}" if member_user.username else str(member_user.telegram_id))


async def send_group_settings_fallback(client, source_message: Message, chat_id: int) -> Message:
    """Offer a short-lived private deep link without exposing management details."""
    url = await group_settings_start_url(client, chat_id)
    kwargs = {
        "text": "🔐 مدیریت گروه فقط در گفت‌وگوی خصوصی باز می‌شود.",
        "reply_markup": InlineKeyboardMarkup([[
            InlineKeyboardButton("⚙️ باز کردن مدیریت گروه", url=url),
        ]]),
        "parse_mode": enums.ParseMode.DISABLED,
    }
    message_thread_id = getattr(source_message, "message_thread_id", None)
    if message_thread_id:
        kwargs["message_thread_id"] = message_thread_id
    return await client.send_message(chat_id, **kwargs)


async def resolve_group_private_recipient(client, chat_id: int, raw_recipient: str) -> User | None:
    """Resolve an existing bot user and ensure they still belong to the source group."""
    value = raw_recipient.strip().lstrip("@").casefold()
    if not value:
        return None
    async with async_session() as db:
        query = select(User).where(User.is_active.is_(True))
        if value.lstrip("-").isdigit():
            query = query.where(User.telegram_id == int(value))
        else:
            query = query.where(func.lower(User.username) == value)
        recipient = (await db.execute(query)).scalar_one_or_none()
    if recipient is None:
        return None
    try:
        member = await client.get_chat_member(chat_id, recipient.telegram_id)
        status = str(getattr(member, "status", "")).lower()
        if any(marker in status for marker in ("left", "kicked", "banned")):
            return None
    except Exception:
        return None
    return recipient


async def temporary_group_notice(client, message: Message, text: str, delay: int = 12) -> Message:
    notice = await reply_to_request(message, text)
    asyncio.create_task(delete_preview_later(client, notice.chat.id, notice.id, delay))
    return notice


def group_quota_menu_view(chat_id: int) -> dict:
    rows = [
        [InlineKeyboardButton("🎙 متن به صدا", callback_data=f"grpquota:{chat_id}:tts"),
         InlineKeyboardButton("📝 صوت به متن", callback_data=f"grpquota:{chat_id}:stt")],
        [InlineKeyboardButton("🔗 دریافت لینک", callback_data=f"grpquota:{chat_id}:link")],
        [InlineKeyboardButton("↩️ مدیریت گروه", callback_data=f"grpquota:{chat_id}:back")],
    ]
    return {"text": "🎚 سهمیهٔ کدام ابزار را تنظیم می‌کنی؟", "reply_markup": InlineKeyboardMarkup(rows), "parse_mode": enums.ParseMode.DISABLED}


async def group_quota_view(chat_id: int, operation: str) -> dict:
    labels = {"tts": "🎙 متن به صدا", "stt": "📝 صوت به متن", "link": "🔗 دریافت لینک"}
    if operation not in labels:
        return await group_settings_view(chat_id, 0)
    async with async_session() as db:
        group = await get_or_create_group_settings(db, chat_id)
        await db.commit()
    group_limit = int(getattr(group, f"{operation}_daily_limit") or 0)
    member_limit = int(getattr(group, f"member_{operation}_daily_limit") or 0)
    text = (
        f"🎚 سهمیه {labels[operation]}\n\n"
        f"کل گروه در روز: {to_persian_digits(group_limit) if group_limit else 'نامحدود'}\n"
        f"هر عضو در روز: {to_persian_digits(member_limit) if member_limit else 'نامحدود'}"
    )
    rows = [
        [InlineKeyboardButton("−۵", callback_data=f"grpq:{chat_id}:{operation}:group:-5"),
         InlineKeyboardButton("کل گروه", callback_data="noop"),
         InlineKeyboardButton("+۵", callback_data=f"grpq:{chat_id}:{operation}:group:5")],
        [InlineKeyboardButton("−۱", callback_data=f"grpq:{chat_id}:{operation}:member:-1"),
         InlineKeyboardButton("هر عضو", callback_data="noop"),
         InlineKeyboardButton("+۱", callback_data=f"grpq:{chat_id}:{operation}:member:1")],
        [InlineKeyboardButton("↩️ فهرست سهمیه‌ها", callback_data=f"grpquota:{chat_id}:menu")],
    ]
    return {"text": text, "reply_markup": InlineKeyboardMarkup(rows), "parse_mode": enums.ParseMode.DISABLED}


def _remaining_text(used: int, limit: int) -> str:
    if not limit:
        return "نامحدود"
    return to_persian_digits(str(max(0, limit - used)))


def _usage_bar(used: int, limit: int) -> str:
    ratio = min(1.0, used / limit) if limit else (1.0 if used else 0.0)
    filled = round(ratio * 8)
    return "▰" * filled + "▱" * (8 - filled)


async def group_usage_view(chat_id: int) -> dict:
    async with async_session() as db:
        group, total, members = await get_group_usage_breakdown(db, chat_id)
    if group is None:
        return {"text": "اطلاعات این گروه پیدا نشد.", "reply_markup": group_menu_keyboard(group_chat_id=chat_id)}
    operations = (("tts", "🎙 متن به صدا"), ("stt", "📝 صوت به متن"), ("link", "🔗 لینک"))
    lines = [f"📊 مصرف امروز {group.title}", ""]
    for operation, label in operations:
        used = int(getattr(total, f"{operation}_count", 0))
        limit = int(getattr(group, f"{operation}_daily_limit", 0))
        lines.append(f"{label}\n{_usage_bar(used, limit)}  {to_persian_digits(str(used))} مصرف · {_remaining_text(used, limit)} باقی‌مانده")
    lines.extend(("", "👥 مصرف اعضا:"))
    if members:
        for row, name in members[:30]:
            lines.append(
                f"• {name}: صدا {to_persian_digits(str(row.tts_count))} · متن {to_persian_digits(str(row.stt_count))} · لینک {to_persian_digits(str(row.link_count))}"
            )
        if len(members) > 30:
            lines.append(f"… و {to_persian_digits(str(len(members) - 30))} عضو دیگر")
    else:
        lines.append("امروز هنوز مصرفی ثبت نشده است.")
    return {
        "text": "\n".join(lines),
        "reply_markup": InlineKeyboardMarkup([[InlineKeyboardButton("⚙️ مدیریت همین گروه", callback_data=f"grpmanage:{chat_id}")]]),
        "parse_mode": enums.ParseMode.DISABLED,
    }


def _json_list(value: str | None, default: list) -> list:
    try:
        result = json.loads(value or "")
        return result if isinstance(result, list) else list(default)
    except (TypeError, ValueError):
        return list(default)


def user_tag_exclusions(user: User) -> list[str]:
    return [str(value) for value in _json_list(user.tag_exclusions_json, []) if str(value).strip()]


async def load_user_ui_state(telegram_id: int, *, force: bool = False) -> None:
    """Hydrate volatile bot dictionaries from the persistent DB state."""
    if telegram_id in loaded_ui_state_users and not force:
        return
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        if user is None:
            return
        state = await db.get(BotUserState, user.id)
        if state is None:
            state = BotUserState(user_id=user.id)
            db.add(state)
            await db.commit()
        current_drawers[telegram_id] = state.current_drawer_id
        upload_drawers[telegram_id] = state.upload_drawer_id
        show_file_actions[telegram_id] = bool(state.show_file_actions)
        review_upload_modes[telegram_id] = bool(state.review_uploads)
        link_delivery_modes[telegram_id] = state.link_delivery_mode if state.link_delivery_mode in {"both", "library", "telegram"} else "both"
        stt_ask_prompt_modes[telegram_id] = bool(state.stt_ask_prompt)
        link_notify_modes[telegram_id] = bool(state.link_notify_enabled)
        library_filters[telegram_id] = set(_json_list(state.library_filters_json, []))
        search_filters[telegram_id] = set(_json_list(state.search_filters_json, []))
        if state.search_query:
            search_queries[telegram_id] = state.search_query
        else:
            search_queries.pop(telegram_id, None)
        sort_items = _json_list(state.sort_preferences_json, [["created", "desc"]])
        sort_preferences[telegram_id] = [tuple(item) for item in sort_items if isinstance(item, list) and len(item) == 2]
        selected = {int(item) for item in _json_list(state.batch_selection_json, []) if str(item).isdigit()}
        if selected:
            valid_selected = (await db.execute(
                select(File.id).where(File.user_id == user.id, File.id.in_(selected))
            )).scalars().all()
            selected = set(valid_selected)
        if state.batch_target:
            batch_return_targets[telegram_id] = state.batch_target
            batch_selections[telegram_id] = selected
        else:
            batch_return_targets.pop(telegram_id, None)
            batch_selections.pop(telegram_id, None)
        loaded_ui_state_users.add(telegram_id)


async def persist_user_ui_state(telegram_id: int) -> None:
    """Persist filters, sorting, selection and current drawer across restarts."""
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        if user is None:
            return
        state = await db.get(BotUserState, user.id)
        if state is None:
            state = BotUserState(user_id=user.id)
            db.add(state)
        state.current_drawer_id = current_drawers.get(telegram_id)
        state.upload_drawer_id = upload_drawers.get(telegram_id)
        state.show_file_actions = show_file_actions.get(telegram_id, True)
        state.review_uploads = review_upload_modes.get(telegram_id, True)
        state.link_delivery_mode = link_delivery_modes.get(telegram_id, "both")
        state.stt_ask_prompt = stt_ask_prompt_modes.get(telegram_id, False)
        state.link_notify_enabled = link_notify_modes.get(telegram_id, True)
        state.library_filters_json = json.dumps(sorted(library_filters.get(telegram_id, set())))
        state.search_filters_json = json.dumps(sorted(search_filters.get(telegram_id, set())))
        state.search_query = search_queries.get(telegram_id)
        state.sort_preferences_json = json.dumps(sort_preferences.get(telegram_id, [("created", "desc")]))
        state.batch_selection_json = json.dumps(sorted(batch_selections.get(telegram_id, set())))
        state.batch_target = batch_return_targets.get(telegram_id)
        await db.commit()


async def set_current_drawer(telegram_id: int, folder_id: int | None) -> None:
    await load_user_ui_state(telegram_id)
    if current_drawers.get(telegram_id) == folder_id:
        return
    current_drawers[telegram_id] = folder_id
    await persist_user_ui_state(telegram_id)


async def get_active_drawer_id(telegram_id: int) -> int | None:
    await load_user_ui_state(telegram_id)
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        state = await db.get(BotUserState, user.id) if user else None
        folder_id = state.upload_drawer_id if state else None
    upload_drawers[telegram_id] = folder_id
    if folder_id is None:
        return None
    async with async_session() as db:
        folder = (await db.execute(owned_folder(folder_id, telegram_id))).scalar_one_or_none()
    if folder is None:
        upload_drawers[telegram_id] = None
        await persist_user_ui_state(telegram_id)
        return None
    return folder_id


async def set_upload_drawer(telegram_id: int, folder_id: int | None) -> None:
    await load_user_ui_state(telegram_id)
    upload_drawers[telegram_id] = folder_id
    await persist_user_ui_state(telegram_id)


def get_web_app_button(telegram_id: int, text: str = "🌐 Open Web") -> InlineKeyboardButton:
    """Open the authenticated web app directly from Telegram."""
    from urllib.parse import quote
    token = create_telegram_login_token(telegram_id)
    encoded_token = quote(token, safe='')
    base_url = settings.web_base_url.strip().rstrip('/')
    if base_url.startswith('http://'):
        return InlineKeyboardButton(text, callback_data="get_web_link")
    if not base_url.startswith(('http://', 'https://')):
        base_url = f"https://{base_url}"
    web_url = f"{base_url}/auth?token={encoded_token}"
    return InlineKeyboardButton(text, web_app=WebAppInfo(url=web_url))


def group_cabinet_web_button(telegram_id: int, chat_id: int) -> InlineKeyboardButton:
    """Open one group cabinet with a user-bound, one-time login token."""
    token = quote(create_telegram_login_token(telegram_id), safe="")
    target = quote(f"/?group_cabinet={chat_id}", safe="")
    base_url = settings.web_base_url.strip().rstrip("/")
    if not base_url.startswith(("http://", "https://")):
        base_url = f"https://{base_url}"
    return InlineKeyboardButton(
        "🗄️ مدیریت کمد مشترک",
        web_app=WebAppInfo(url=f"{base_url}/auth?token={token}&next={target}"),
    )


def local_web_instructions() -> str:
    base_url = settings.web_base_url.strip().rstrip('/')
    if not base_url.startswith(('http://', 'https://')):
        base_url = f"https://{base_url}"
    return f"🌐 **نسخهٔ وب کمد**\n\nاز این لینک وارد کمد شو:\n{base_url}"


async def safe_delete(message: Message | None, animate: bool = False) -> None:
    if not message:
        return
    try:
        await message.delete()
    except Exception:
        pass


async def safe_edit(message: Message, *args, **kwargs):
    """Treat an identical Telegram edit as a successful no-op."""
    try:
        return await message.edit(*args, **kwargs)
    except MessageNotModified:
        return message


async def safe_edit_reply_markup(message: Message, reply_markup):
    try:
        return await message.edit_reply_markup(reply_markup)
    except MessageNotModified:
        return message


async def delete_preview_later(client, chat_id: int, message_id: int, delay: int = PREVIEW_TTL_SECONDS) -> None:
    await asyncio.sleep(delay)
    with contextlib.suppress(Exception):
        await client.delete_messages(chat_id, message_id)


def input_keyboard(*, allow_clear: bool = False) -> InlineKeyboardMarkup:
    row = []
    if allow_clear:
        row.append(InlineKeyboardButton("🧹 پاک‌کردن", callback_data="input_action:clear"))
    row.append(InlineKeyboardButton("✖️ لغو", callback_data="input_action:cancel"))
    return InlineKeyboardMarkup([row])


async def wait_for_input(client, chat_id: int, timeout: int = 120) -> tuple[Message | None, str | None]:
    """Wait for either a user message or an inline action from the prompt."""
    queue: asyncio.Queue[str] = asyncio.Queue(maxsize=1)
    input_action_queues[chat_id] = queue
    message_task = asyncio.create_task(client.wait_for_message(chat_id=chat_id, timeout=timeout))
    action_task = asyncio.create_task(queue.get())
    try:
        done, _ = await asyncio.wait({message_task, action_task}, return_when=asyncio.FIRST_COMPLETED)
        if action_task in done:
            return None, action_task.result()
        return message_task.result(), None
    finally:
        input_action_queues.pop(chat_id, None)
        for task in (message_task, action_task):
            if not task.done():
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task


def truncate_description(value: str, max_chars: int = 360, max_lines: int = 4) -> str:
    lines = value.strip().splitlines()
    clipped = "\n".join(lines[:max_lines]).strip()
    truncated = len(lines) > max_lines or len(clipped) > max_chars
    if len(clipped) > max_chars:
        clipped = clipped[:max_chars].rstrip()
    return clipped + ("…" if truncated else "")


def pagination_row(prefix: str, page: int, total: int) -> list[InlineKeyboardButton]:
    pages = max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE)
    row = []
    if page > 0:
        row.append(InlineKeyboardButton("◀️ قبلی", callback_data=f"{prefix}:{page - 1}"))
    row.append(InlineKeyboardButton(f"صفحه {to_persian_digits(str(page + 1))} از {to_persian_digits(str(pages))}", callback_data="noop"))
    if page + 1 < pages:
        row.append(InlineKeyboardButton("▶️ بعدی", callback_data=f"{prefix}:{page + 1}"))
    return row


def file_list_button(file: File, telegram_id: int) -> InlineKeyboardButton:
    selected = file.id in batch_selections.get(telegram_id, set())
    label = f"{'✅ ' if selected else ''}{FILE_ICONS.get(file.file_type, '📎')} \u200e{file.file_name[:38]}\u200e"
    callback_data = f"batch_toggle:{file.id}" if telegram_id in batch_return_targets else f"openfile:{file.id}"
    return InlineKeyboardButton(label, callback_data=callback_data)


def list_action_rows(telegram_id: int, target: str) -> list[list[InlineKeyboardButton]]:
    if telegram_id in batch_return_targets:
        count = to_persian_digits(str(len(batch_selections.get(telegram_id, set()))))
        return [
            [InlineKeyboardButton(f"☑️ انتخاب‌شده‌ها: {count} مورد", callback_data="noop")],
            [InlineKeyboardButton("🗃️ انتقال به کشو", callback_data="batch_move:0"), InlineKeyboardButton("✏️ ویرایش نام/متن", callback_data="batch_edit")],
            [InlineKeyboardButton("🗑️ حذف گروهی", callback_data="batch_delete", style=enums.ButtonStyle.DANGER), InlineKeyboardButton("✖️ انصراف از انتخاب", callback_data="batch_cancel")],
        ]
    return [[InlineKeyboardButton("☑️ انتخاب گروهی", callback_data=f"batch_start:{target}"), InlineKeyboardButton("↕️ مرتب‌سازی", callback_data=f"sort_open:{target}")]]


async def folder_path(db, folder: Folder | None) -> str:
    if not folder:
        return "کشوهای کمد"
    names = [folder.name]
    if folder.parent_id:
        columns = (Folder.id, Folder.parent_id, Folder.name)
        path = select(*columns).where(Folder.id == folder.parent_id, Folder.user_id == folder.user_id).cte("path", recursive=True)
        path = path.union(select(*columns).join(path, Folder.id == path.c.parent_id).where(Folder.user_id == folder.user_id))
        parents = {row.id: row for row in await db.execute(select(path))}
        key = folder.parent_id
        while key in parents:
            parent = parents.pop(key)
            names.append(parent.name)
            key = parent.parent_id
    return " / ".join(reversed(names))


async def _library_page(db, telegram_id, page, files=None, folders=None):
    """Select button data only. Keep Python casefold for multilingual name sorts."""
    sources = []
    if folders is not None:
        sources.append(folders.order_by(None).with_only_columns(
            literal("folder").label("kind"), Folder.id, Folder.name, Folder.name.label("file_name"),
            literal("folder").label("file_type"), literal(None).label("file_size"),
            literal(None).label("duration"), Folder.created_at, Folder.updated_at,
        ))
    if files is not None:
        sources.append(files.order_by(None).with_only_columns(
            literal("file").label("kind"), File.id, File.file_name.label("name"), File.file_name,
            File.file_type, File.file_size, File.duration, File.created_at, File.updated_at,
        ))
    if not sources:
        return [], 0, 0, 0
    source = union_all(*sources).subquery() if len(sources)>1 else sources[0].subquery()
    counts = dict((await db.execute(select(source.c.kind, func.count()).group_by(source.c.kind))).all())
    total = sum(counts.values())
    page = min(max(page, 0), max(0, (total - 1) // PAGE_SIZE))
    start = page * PAGE_SIZE
    criteria = sort_preferences.get(telegram_id, [("created", "desc")])
    columns = {"type":source.c.file_type, "size":source.c.file_size, "duration":source.c.duration,
               "created":source.c.created_at, "updated":source.c.updated_at}
    if any(field == "name" for field, _ in criteria) and db.get_bind().dialect.driver == "aiosqlite":
        # SQLite lower() is ASCII-only. Run Python casefold in the connection's
        # worker and let LIMIT bound the number of rows returned to the bot.
        connection = await db.connection()
        if not connection.info.get("library_casefold"):
            raw = await connection.get_raw_connection()
            await raw.driver_connection.create_function("library_casefold", 1, str.casefold)
            connection.info["library_casefold"] = True
        columns["name"] = func.library_casefold(source.c.name)
    if any(field not in columns for field, _ in criteria):
        rows = await db.execute(select(source).order_by(source.c.kind.desc(), source.c.id))
        items = [(r.kind, r) for r in rows]
        ordered = await asyncio.to_thread(sort_library_items, items, telegram_id)
        shown = ordered[start:start+PAGE_SIZE]
    else:
        order = [(columns[field].desc() if direction == "desc" else columns[field].asc()).nulls_last()
                 for field, direction in criteria]
        rows = await db.execute(select(source).order_by(*order, source.c.kind.desc(), source.c.id)
                                .offset(start).limit(PAGE_SIZE))
        shown = [(r.kind, r) for r in rows]
    return shown, total, page, counts.get("folder", 0)


async def render_folder_page(message: Message, telegram_id: int, parent_id: int | None = None, page: int = 0) -> None:
    await load_user_ui_state(telegram_id)
    detail_back_targets[telegram_id] = f"folders:{parent_id or 0}:{page}"
    selected_types = library_filters.get(telegram_id, set())
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        if not user:
            await message.edit("برای شروع، دستور /start رو بفرست.")
            return
        if parent_id is None:
            await ensure_default_folder(db, user.id)
            await db.commit()
        parent = (await db.execute(owned_folder(parent_id, telegram_id))).scalar_one_or_none() if parent_id else None
        if parent_id and not parent:
            await message.edit("این کشو دیگه وجود نداره.", reply_markup=main_menu_keyboard(telegram_id))
            return
        folder_query = select(Folder).where(
            Folder.user_id == user.id, Folder.parent_id == parent_id, Folder.is_hidden.is_(False))
        file_query = select(File).where(File.user_id == user.id, File.folder_id == parent_id, File.is_hidden.is_(False))
        if selected_types:
            file_query = file_query.where(File.file_type.in_(selected_types))
        path = await folder_path(db, parent)
        if parent_id is None:
            root_file_count = await db.scalar(file_query.with_only_columns(func.count(File.id)))
            folders = (await db.scalars(folder_query.order_by(Folder.name))).all()
            folder_count = len(folders)
            items = ([("root", root_file_count)] if root_file_count else []) + sort_library_items(
                [("folder", item) for item in folders], telegram_id)
            total = len(items)
            page = min(max(page, 0), max(0, (total-1)//PAGE_SIZE))
            current_items = items[page*PAGE_SIZE:(page+1)*PAGE_SIZE]
        else:
            current_items, total, page, folder_count = await _library_page(db, telegram_id, page, file_query, folder_query)
    await set_current_drawer(telegram_id, parent_id)

    buttons = []
    root_items = [item for kind, item in current_items if kind == "root"]
    folder_items = [item for kind, item in current_items if kind == "folder"]
    file_items = [item for kind, item in current_items if kind == "file"]
    for item in root_items:
        buttons.append([InlineKeyboardButton(f"📦 فایل‌های بیرون از کشو ({to_persian_digits(str(item))})", callback_data="rootfiles:0")])
    for index in range(0, len(folder_items), 2):
        buttons.append([
            InlineKeyboardButton(f"🗃️ {folder.name[:22]}", callback_data=f"folder:{folder.id}:0")
            for folder in folder_items[index:index + 2]
        ])
    buttons.extend([[file_list_button(item, telegram_id)] for item in file_items])
    if total > PAGE_SIZE:
        buttons.append(pagination_row(f"folders:{parent_id or 0}", page, total))
    if telegram_id in batch_return_targets:
        buttons.extend(list_action_rows(telegram_id, f"folders:{parent_id or 0}:{page}"))
    elif parent:
        buttons.extend([
            [InlineKeyboardButton("☑️ انتخاب گروهی", callback_data=f"batch_start:folders:{parent.id}:{page}"),
             InlineKeyboardButton("⚙️ مدیریت این کشو", callback_data=f"folder_actions:{parent.id}")],
            [InlineKeyboardButton("↩️ کشوی قبلی", callback_data=f"folders:{parent.parent_id or 0}:0"),
             InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")],
        ])
    else:
        buttons.extend([
            [InlineKeyboardButton("↕️ مرتب‌سازی کشوها", callback_data=f"sort_open:folders:0:{page}"),
             InlineKeyboardButton("☑️ فیلتر نوع", callback_data="library_filter:folders:0")],
            [InlineKeyboardButton("➕ ساخت کشو", callback_data="create_folder"),
             InlineKeyboardButton("🔍 جست‌وجو", callback_data="search_choose")],
            [InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")],
        ])
    if parent:
        text = f"🗃️ **{escape_markdown(path)}**\n{to_persian_digits(str(folder_count))} کشو · {to_persian_digits(str(total - folder_count))} فایل"
    else:
        text = f"🗄️ **کشوهای کمد**\n{to_persian_digits(str(folder_count))} کشو · {to_persian_digits(str(root_file_count))} فایل بیرون از کشو"
    if selected_types:
        text += "\n☑️ نوع‌ها: " + "، ".join(TYPE_LABELS[item] for item in sorted(selected_types))
    if parent and parent.description:
        text += f"\n\n📝 توضیحات: {escape_markdown(parent.description[:700])}"
    if not total:
        text += "\n\nاین کشو هنوز خالیه! فایلی بفرست تا بذارمش سر جاش." if parent else "\n\nکمدت هنوز کشویی نداره؛ یکی بساز تا فایل‌هات مرتب‌تر بشن."
    await safe_edit(message, text, reply_markup=InlineKeyboardMarkup(buttons))


async def render_root_files(message: Message, telegram_id: int, page: int = 0) -> None:
    await set_current_drawer(telegram_id, None)
    detail_back_targets[telegram_id] = f"rootfiles:{page}"
    selected_types = library_filters.get(telegram_id, set())
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        if not user:
            await message.edit("برای شروع، دستور /start رو بفرست.")
            return
        query = select(File).where(File.user_id == user.id, File.folder_id.is_(None), File.is_hidden.is_(False))
        if selected_types:
            query = query.where(File.file_type.in_(selected_types))
        entries, total, page, _ = await _library_page(db, telegram_id, page, query)
    shown = [item for _, item in entries]
    buttons = [[file_list_button(file, telegram_id)] for file in shown]
    if total > PAGE_SIZE:
        buttons.append(pagination_row("rootfiles", page, total))
    buttons.extend(list_action_rows(telegram_id, f"rootfiles:{page}"))
    if telegram_id not in batch_return_targets:
        buttons.extend([
            [InlineKeyboardButton("☑️ فیلتر نوع", callback_data="library_filter:rootfiles")],
            [InlineKeyboardButton("↩️ کشوهای کمد", callback_data="folders:0:0"), InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")],
        ])
    text = f"📦 **فایل‌های بیرون از کشو**\n{to_persian_digits(str(total))} مورد"
    if selected_types:
        text += "\n☑️ نوع‌ها: " + "، ".join(TYPE_LABELS[item] for item in sorted(selected_types))
    if not total:
        text += "\n\nفایلی با این فیلتر پیدا نشد."
    await safe_edit(message, text, reply_markup=InlineKeyboardMarkup(buttons))


async def render_recent_files(message: Message, telegram_id: int, page: int = 0) -> None:
    await set_current_drawer(telegram_id, None)
    detail_back_targets[telegram_id] = f"files:{page}"
    selected_types = library_filters.get(telegram_id, set())
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        if not user:
            await message.edit("برای شروع، دستور /start رو بفرست.")
            return
        query = select(File).where(File.user_id == user.id, File.is_hidden.is_(False))
        if selected_types:
            query = query.where(File.file_type.in_(selected_types))
        entries, total, page, _ = await _library_page(db, telegram_id, page, query)
    shown = [item for _, item in entries]
    buttons = [[file_list_button(file, telegram_id)] for file in shown]
    if total > PAGE_SIZE:
        buttons.append(pagination_row("files", page, total))
    buttons.extend(list_action_rows(telegram_id, f"files:{page}"))
    if telegram_id not in batch_return_targets:
        buttons.extend([[InlineKeyboardButton("🔍 جست‌وجو", callback_data="search_choose"), InlineKeyboardButton("☑️ فیلتر نوع", callback_data="library_filter:files")], [InlineKeyboardButton("🗄️ کشوهای من", callback_data="folders:0:0"), InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")]])
    text = "📦 **همه‌ی فایل‌های کمد**"
    if selected_types:
        text += "\n☑️ نوع‌ها: " + "، ".join(TYPE_LABELS[item] for item in sorted(selected_types))
    if not total:
        text += "\n\nهنوز چیزی ذخیره نکردی؛ یه فایل، عکس یا متن برام بفرست."
    await message.edit(text, reply_markup=InlineKeyboardMarkup(buttons))


def type_filter_keyboard(selected: set[str], context: str, include_folder: bool = False) -> InlineKeyboardMarkup:
    types = ["video", "audio", "image", "text", "document"] + (["folder"] if include_folder else [])
    buttons = []
    for index in range(0, len(types), 3):
        row = []
        for item in types[index:index + 3]:
            icon = "🗃️" if item == "folder" else FILE_ICONS[item]
            mark = "✅ " if item in selected else ""
            row.append(InlineKeyboardButton(f"{mark}{icon} {TYPE_LABELS[item]}", callback_data=f"{context}_filter_toggle:{item}"))
        buttons.append(row)
    buttons.append([InlineKeyboardButton("🧹 پاک‌کردن انتخاب‌ها", callback_data=f"{context}_filter_clear"), InlineKeyboardButton("✅ همهٔ موارد", callback_data=f"{context}_filter_all")])
    apply_label = "➡️ ادامه" if context == "search" else "💾 اعمال فیلتر"
    buttons.append([InlineKeyboardButton("↩️ انصراف", callback_data=f"{context}_filter_cancel"), InlineKeyboardButton(apply_label, callback_data=f"{context}_filter_apply")])
    return InlineKeyboardMarkup(buttons)


def search_type_keyboard(telegram_id: int | None = None) -> InlineKeyboardMarkup:
    selected = search_filters.get(telegram_id, set()) if telegram_id is not None else set()
    return type_filter_keyboard(selected, "search", include_folder=True)


async def render_search_results(message: Message, telegram_id: int, page: int = 0) -> None:
    await set_current_drawer(telegram_id, None)
    query = search_queries.get(telegram_id, "").strip()
    selected_types = search_filters.get(telegram_id, set())
    file_types = selected_types.intersection(FILE_ICONS)
    include_files = not selected_types or bool(file_types)
    include_folders = not selected_types or "folder" in selected_types
    if not query:
        await message.edit("عبارت جست‌وجو در دسترس نیست؛ دوباره جست‌وجو کن.", reply_markup=main_menu_keyboard(telegram_id))
        return
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        pattern = f"%{escape_like(query)}%"
        file_conditions = [File.user_id == user.id, File.is_hidden.is_(False), or_(File.file_name.ilike(pattern, escape="\\"), File.description.ilike(pattern, escape="\\"))] if user else []
        if file_types:
            file_conditions.append(File.file_type.in_(file_types))
        file_stmt = select(File).where(*file_conditions) if user and include_files else None
        folder_stmt = select(Folder).where(
            Folder.user_id == user.id, Folder.is_hidden.is_(False),
            or_(Folder.name.ilike(pattern, escape="\\"), Folder.description.ilike(pattern, escape="\\")),
        ) if user and include_folders else None
        shown, total, page, _ = await _library_page(db, telegram_id, page, file_stmt, folder_stmt)
    detail_back_targets[telegram_id] = f"search:{page}"
    buttons = []
    for kind, item in shown:
        if kind == "folder":
            buttons.append([InlineKeyboardButton(f"🗃️ {item.name[:40]}", callback_data=f"folder:{item.id}:0")])
        else:
            buttons.append([file_list_button(item, telegram_id)])
    if total > PAGE_SIZE:
        buttons.append(pagination_row("search", page, total))
    buttons.extend(list_action_rows(telegram_id, f"search:{page}"))
    if telegram_id not in batch_return_targets:
        buttons.extend([
            [InlineKeyboardButton("🔍 عبارت تازه", callback_data="search_again"), InlineKeyboardButton("☑️ تغییر نوع‌ها", callback_data="search_refine")],
            [InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")],
        ])
    selected_label = "همهٔ موارد" if not selected_types else "، ".join(TYPE_LABELS[item] for item in sorted(selected_types))
    text = f"🔍 **نتایج «{escape_markdown(query)}»**\nنوع‌ها: {selected_label} · {to_persian_digits(str(total))} مورد"
    if not total:
        text += "\n\nکمد رو گشتم ولی چیزی پیدا نکردم! عبارتت یا دسته‌بندی رو تغییر بده 🌱"
    await message.edit(text, reply_markup=InlineKeyboardMarkup(buttons))


async def render_list_target(message: Message, telegram_id: int, target: str) -> None:
    if target.startswith("files:"):
        await render_recent_files(message, telegram_id, int(target.split(":")[1]))
    elif target.startswith("rootfiles:"):
        await render_root_files(message, telegram_id, int(target.split(":")[1]))
    elif target.startswith("folders:"):
        _, parent, page = target.split(":")
        await render_folder_page(message, telegram_id, int(parent) or None, int(page))
    elif target.startswith("search:"):
        await render_search_results(message, telegram_id, int(target.split(":")[1]))
    else:
        await render_recent_files(message, telegram_id)


def file_detail_text(file: File) -> str:
    text = f"{FILE_ICONS.get(file.file_type, '📎')} **{display_filename(file.file_name)}**\n📦 حجم: {format_size(file.file_size)}"
    if file.duration:
        text += f"\n⏱ مدت: {format_duration(file.duration)}"
    text += f"\n📅 آپلود: {format_jalali(file.created_at)}"
    text += f"\n🕰 آخرین تغییر: {format_jalali(file.updated_at)}"
    if file.description:
        text += f"\n\n📝 **توضیحات:**\n{escape_markdown(truncate_description(file.description))}"
    return text


def file_detail_keyboard(file: File, back_callback: str = "files:0") -> InlineKeyboardMarkup:
    preview_label = {
        "audio": "▶️ پخش",
        "video": "▶️ پخش",
        "image": "🖼 نمایش",
        "text": "📖 باز کردن",
    }.get(file.file_type, "👁 پیش‌نمایش")
    play_token = create_short_link_token("file", file.user_id, file.id, False)
    download_token = create_short_link_token("file", file.user_id, file.id, True)
    rows = [[InlineKeyboardButton(preview_label, callback_data=f"preview:{file.id}")], [
        InlineKeyboardButton("▶️ پخش", url=f"{settings.web_base_url}/p/{play_token}"),
        InlineKeyboardButton("⬇️ دانلود", url=f"{settings.web_base_url}/l/{download_token}"),
    ]]
    if file.file_type in ("audio", "video"):
        rows.append([
            InlineKeyboardButton("📝 استخراج متن", callback_data=f"filestt:{file.id}"),
            InlineKeyboardButton("🎧 پلی‌لیست", callback_data=f"fileplaylist:{file.id}:0"),
        ])
    rows.extend([
        [InlineKeyboardButton("••• کارهای بیشتر", callback_data=f"filemore:{file.id}")],
        [InlineKeyboardButton("↩️ نتایج جست‌وجو" if back_callback.startswith("search:") else "↩️ بازگشت", callback_data=back_callback)],
    ])
    return InlineKeyboardMarkup(rows)


def file_more_keyboard(file: File, telegram_id: int, back_callback: str = "files:0") -> InlineKeyboardMarkup:
    share_button = InlineKeyboardButton(
        "🔒 لغو لینک عمومی" if file.public_hash else "🔗 ساخت لینک عمومی",
        callback_data=f"unsharefile:{file.id}" if file.public_hash else f"sharefile:{file.id}",
    )
    description_row = [InlineKeyboardButton(
        "✏️ ویرایش توضیحات" if file.description else "📝 افزودن توضیحات",
        callback_data=f"filedesc:{file.id}",
    )]
    if file.description:
        description_row.append(InlineKeyboardButton("🧹 حذف توضیحات", callback_data=f"clearfiledesc:{file.id}"))
    mode = link_delivery_modes.get(telegram_id, "both")
    mode_label = {"both": "تلگرام و کمد", "library": "فقط کمد", "telegram": "فقط تلگرام"}.get(mode, "تلگرام و کمد")
    actions = show_file_actions.get(telegram_id, True)
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("✏️ تغییر نام", callback_data=f"renamefile:{file.id}"),
         InlineKeyboardButton("🗃️ انتقال", callback_data=f"move:{file.id}")],
        description_row,
        [share_button],
        [InlineKeyboardButton(f"🔗 خروجی لینک: {mode_label}", callback_data="bot_cycle_link_delivery")],
        [InlineKeyboardButton(f"🎛 دکمه‌های فایل: {'روشن' if actions else 'خاموش'}", callback_data="bot_toggle_file_actions")],
        [InlineKeyboardButton("🗑️ حذف فایل", callback_data=f"delfile:{file.id}")],
        [InlineKeyboardButton("↩️ کارهای اصلی", callback_data=f"openfile:{file.id}"),
         InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")],
    ])


def file_detail_keyboard_for_user(file: File, telegram_id: int) -> InlineKeyboardMarkup:
    return file_detail_keyboard(file, detail_back_targets.get(telegram_id, "files:0"))


def post_upload_keyboard(file: File, telegram_id: int) -> InlineKeyboardMarkup | None:
    return save_editor_keyboard(file.id)


def save_editor_keyboard(file_id: int) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("🗃️ انتخاب کشو", callback_data=f"saveedit:folder:{file_id}:0")],
        [InlineKeyboardButton("✏️ تغییر نام", callback_data=f"saveedit:name:{file_id}")],
        [InlineKeyboardButton("🏷️ تنظیم تگ‌ها", callback_data=f"saveedit:tags:{file_id}"),
         InlineKeyboardButton("📝 توضیحات", callback_data=f"saveedit:description:{file_id}")],
        [InlineKeyboardButton("🧹 حذف تگ‌ها", callback_data=f"saveedit:cleartags:{file_id}"),
         InlineKeyboardButton("🧹 حذف توضیحات", callback_data=f"saveedit:cleardescription:{file_id}")],
        [InlineKeyboardButton("✅ تمام", callback_data=f"saveedit:done:{file_id}"),
         InlineKeyboardButton("✖️ لغو ذخیره", callback_data=f"saveedit:cancel:{file_id}")],
    ])


def upload_batch_keyboard(token: str) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("📝 توضیح برای همه", callback_data=f"savebatch:description:{token}")],
        [InlineKeyboardButton("🧹 حذف توضیحات همه", callback_data=f"savebatch:cleardescription:{token}"),
         InlineKeyboardButton("🧹 حذف تگ‌های همه", callback_data=f"savebatch:cleartags:{token}")],
        [InlineKeyboardButton("✅ تمام برای همه", callback_data=f"savebatch:done:{token}")],
    ])


async def save_editor_text(file: File, db, *, group_context: bool = False) -> str:
    folder = await db.get(Folder, file.folder_id) if file.folder_id else None
    try:
        tags = json.loads(file.tags_json or "[]")
    except (ValueError, TypeError):
        tags = []
    tag_line = "، ".join(f"#{tag}" for tag in tags) if tags else "بدون تگ"
    state_line = "⏳ **آمادهٔ بررسی؛ برای نمایش در کمد «تمام» را بزن**" if file.is_hidden else ("✅ **در کمد خودت ذخیره شد**" if group_context else "✅ **در کمد ذخیره شد**")
    return (f"{state_line}\n{FILE_ICONS.get(file.file_type, '📎')} {display_filename(file.file_name)}"
            f"\n🗃️ کشو: {escape_markdown(folder.name) if folder else 'ریشهٔ کمد'}"
            f"\n🏷️ تگ‌ها: {escape_markdown(tag_line)}"
            f"\n📝 توضیحات: {escape_markdown(truncate_description(file.description)) if file.description else 'بدون توضیح'}"
            "\n\nاز دکمه‌ها برای تنظیم همین مورد استفاده کن.")


def main_menu_keyboard(telegram_id: int) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([
        [get_web_app_button(telegram_id, "🗄️ باز کردن کمد")],
        [InlineKeyboardButton("📥 محل ذخیرهٔ فایل بعدی", callback_data="storage_target:0")],
        [InlineKeyboardButton("🎙 ابزارهای فوری", callback_data="bot_quick_tools"),
         InlineKeyboardButton("⚙️ تنظیمات بات", callback_data="bot_settings")],
    ])


async def render_bot_quick_tools(message: Message) -> None:
    await safe_edit(
        message,
        "🎙 **ابزارهای فوری**\nساخت صدا و استخراج متن را همین‌جا انجام بده. برای فایل‌ها و مدیریت کمد، مینی‌اپ را باز کن.",
        reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton("🎙 ساخت صدا از متن", callback_data="tts_menu:home")],
            [InlineKeyboardButton("📝 استخراج متن از صدا", callback_data="stt_start")],
            [InlineKeyboardButton("↩️ منوی اصلی", callback_data="home")],
        ]),
    )


async def render_bot_settings(message: Message, telegram_id: int) -> None:
    await load_user_ui_state(telegram_id)
    actions = show_file_actions.get(telegram_id, True)
    review_uploads = review_upload_modes.get(telegram_id, True)
    mode = link_delivery_modes.get(telegram_id, "both")
    mode_label = {"both": "تلگرام و کمد", "library": "فقط کمد", "telegram": "فقط تلگرام"}[mode]
    ask_prompt = stt_ask_prompt_modes.get(telegram_id, False)
    link_notify = link_notify_modes.get(telegram_id, True)
    await safe_edit(
        message,
        "⚙️ **تنظیم فایل و لینک**\nرفتار فایل‌های ذخیره‌شده و لینک‌ها.",
        reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton(f"دکمه‌های فایل: {'روشن' if actions else 'خاموش'}", callback_data="bot_toggle_file_actions")],
            [InlineKeyboardButton(f"پس از دریافت فایل: {'بررسی و زدن تمام' if review_uploads else 'ذخیرهٔ خودکار'}", callback_data="bot_toggle_review_uploads")],
            [InlineKeyboardButton("📥 انتخاب محل ذخیره فایل‌ها", callback_data="storage_target:0")],
            [InlineKeyboardButton("هم کمد، هم تلگرام" + (" ✓" if mode == "both" else ""), callback_data="bot_link_delivery:both")],
            [InlineKeyboardButton("فقط کمد" + (" ✓" if mode == "library" else ""), callback_data="bot_link_delivery:library"),
             InlineKeyboardButton("فقط تلگرام" + (" ✓" if mode == "telegram" else ""), callback_data="bot_link_delivery:telegram")],
            [InlineKeyboardButton(f"📝 پرسیدن پرامپت صوت به متن: {'روشن' if ask_prompt else 'خاموش'}", callback_data="bot_toggle_stt_prompt")],
            [InlineKeyboardButton(f"🔔 پیام پایان دریافت لینک: {'روشن' if link_notify else 'خاموش'}", callback_data="bot_toggle_link_notify")],
            [InlineKeyboardButton("💡 راهنما", callback_data="show_help")],
            [InlineKeyboardButton("پاک‌سازی گفت‌وگو", callback_data="clear_chat:ask")],
            [InlineKeyboardButton("↩️ منوی اصلی", callback_data="home")],
        ]),
    )


async def render_storage_target(message: Message, telegram_id: int, parent_id: int | None = None, page: int = 0) -> None:
    """Choose the drawer used for subsequent Telegram uploads."""
    await load_user_ui_state(telegram_id)
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        if user is None:
            await safe_edit(message, "برای شروع، دستور /start رو بفرست.")
            return
        state = await db.get(BotUserState, user.id)
        current_id = state.upload_drawer_id if state else None
        upload_drawers[telegram_id] = current_id
        folders = (await db.execute(
            select(Folder).where(Folder.user_id == user.id, Folder.is_hidden.is_(False)).order_by(Folder.name, Folder.id)
        )).scalars().all()
        folder_map = {folder.id: folder for folder in folders}
        parent = folder_map.get(parent_id) if parent_id else None
        if parent_id and parent is None:
            parent_id = None
        children = [folder for folder in folders if folder.parent_id == parent_id]
        child_parent_ids = {folder.parent_id for folder in folders if folder.parent_id is not None}

        def path_for(folder: Folder | None) -> str:
            if folder is None:
                return "ریشهٔ کمد"
            names, visited = [folder.name], {folder.id}
            cursor = folder.parent_id
            while cursor and cursor in folder_map and cursor not in visited:
                visited.add(cursor)
                item = folder_map[cursor]
                names.append(item.name)
                cursor = item.parent_id
            return " / ".join(reversed(names))

    page = min(max(page, 0), max(0, (len(children) - 1) // PAGE_SIZE))
    shown = children[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
    buttons: list[list[InlineKeyboardButton]] = []
    if parent is not None:
        buttons.append([InlineKeyboardButton(
            f"{'✅ ' if parent.id == current_id else ''}انتخاب همین کشو",
            callback_data=f"storage_set:{parent.id}",
        )])
    for folder in shown:
        marker = "📂" if folder.id in child_parent_ids else "📁"
        suffix = " · پیش‌فرض" if folder.is_default else ""
        buttons.append([InlineKeyboardButton(
            f"{marker} {folder.name[:42]}{suffix}",
            callback_data=f"storage_target:{folder.id}:0",
        ), InlineKeyboardButton("✅ انتخاب", callback_data=f"storage_set:{folder.id}")])
    if len(children) > PAGE_SIZE:
        buttons.append(pagination_row(f"storage_target:{parent_id or 0}", page, len(children)))
    if parent is not None:
        buttons.append([InlineKeyboardButton("⬆️ یک سطح بالاتر", callback_data=f"storage_target:{parent.parent_id or 0}:0")])
    buttons.append([InlineKeyboardButton("➕ ساخت کشوی تازه", callback_data=f"create_storage_folder:{parent_id or 0}")])
    buttons.append([InlineKeyboardButton("↩️ منوی اصلی", callback_data="home")])
    current_name = path_for(folder_map.get(current_id)) if current_id else "کشوی پیش‌فرض"
    await safe_edit(
        message,
        f"📥 **محل ذخیرهٔ فایل‌های بعدی**\nالان: **{escape_markdown(current_name)}**\nمسیر باز: **{escape_markdown(path_for(parent))}**\n\nکشویی را باز کن و «انتخاب همین کشو» را بزن.",
        reply_markup=InlineKeyboardMarkup(buttons),
    )


def help_keyboard(telegram_id: int) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([
        [get_web_app_button(telegram_id, "✨ ورود به نسخهٔ وب")],
        [InlineKeyboardButton("🚪 بازگشت به منوی اصلی", callback_data="home")],
    ])


def recent_files_view(files: list[File], telegram_id: int) -> tuple[str, InlineKeyboardMarkup]:
    if not files:
        return "📭 کمد هنوز خالیه؛ یه فایل، عکس یا پیام متنی بفرست.", main_menu_keyboard(telegram_id)
    icons = {"video": "🎬", "audio": "🎵", "document": "📄", "image": "🖼", "text": "📝"}
    buttons = [
        [InlineKeyboardButton(f"{icons.get(file.file_type, '📎')} \u200e{file.file_name[:36]}\u200e", callback_data=f"openfile:{file.id}")]
        for file in files
    ]
    buttons.append([InlineKeyboardButton("🗄️ کشوها", callback_data="back_folders"),
                    get_web_app_button(telegram_id, "🌐 نسخهٔ وب")])
    return "📁 **موارد اخیر**\nبرای دیدن جزئیات و مدیریتش، روی هر مورد بزن.", InlineKeyboardMarkup(buttons)


async def render_playlists(message: Message, telegram_id: int, page: int = 0) -> None:
    await set_current_drawer(telegram_id, None)
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_id))).scalar_one_or_none()
        playlists = (await db.execute(
            select(Playlist)
            .where(Playlist.user_id == user.id, Playlist.group_chat_id.is_(None))
            .options(selectinload(Playlist.items))
            .order_by(Playlist.updated_at.desc(), Playlist.id.desc())
        )).scalars().unique().all() if user else []
    page = min(max(page, 0), max(0, (len(playlists) - 1) // PAGE_SIZE))
    shown = playlists[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
    buttons = [[InlineKeyboardButton(
        f"🎧 {playlist.name[:32]} · {to_persian_digits(str(len(playlist.items)))} مورد",
        callback_data=f"playlist:{playlist.id}:0",
    )] for playlist in shown]
    if len(playlists) > PAGE_SIZE:
        buttons.append(pagination_row("playlists", page, len(playlists)))
    buttons.extend([
        [InlineKeyboardButton("➕ پلی‌لیست تازه", callback_data="playlist_new")],
        [InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")],
    ])
    text = "🎧 **پلی‌لیست‌های کمد**\n\nآهنگ‌ها و ویدیوها رو با ترتیب دلخواهت کنار هم بچین و پشت‌سرهم پخش کن."
    if not playlists:
        text += "\n\nهنوز پلی‌لیستی نساختی؛ اولین پلی‌لیستت رو بساز ✨"
    await safe_edit(message, text, reply_markup=InlineKeyboardMarkup(buttons))


async def render_playlist_detail(message: Message, telegram_id: int, playlist_id: int, page: int = 0) -> None:
    async with async_session() as db:
        playlist = (await db.execute(owned_playlist(playlist_id, telegram_id))).scalar_one_or_none()
    if playlist is None:
        await message.edit("این پلی‌لیست پیدا نشد.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ پلی‌لیست‌ها", callback_data="playlists:0")]]))
        return
    items = sorted(playlist.items, key=lambda item: (item.position, item.id))
    page_size = PAGE_SIZE
    page = min(max(page, 0), max(0, (len(items) - 1) // page_size))
    shown = items[page * page_size:(page + 1) * page_size]
    buttons = [[InlineKeyboardButton(
        f"{FILE_ICONS.get(item.file.file_type, '🎵')} {to_persian_digits(str(page * page_size + index + 1))}. \u200e{item.file.file_name[:30]}\u200e",
        callback_data=f"plitem:{playlist.id}:{item.file.id}:{page}",
    )] for index, item in enumerate(shown)]
    if len(items) > page_size:
        buttons.append(pagination_row(f"playlist:{playlist.id}", page, len(items)))
    buttons.extend([
        [InlineKeyboardButton("▶️ پخش همه (از اول)", callback_data=f"plplay:{playlist.id}:0")],
        [InlineKeyboardButton("🔀 پخش شافل", callback_data=f"plshuffle:{playlist.id}"), InlineKeyboardButton("➕ افزودن فایل", callback_data=f"pladd:{playlist.id}:0")],
        [InlineKeyboardButton("⚙️ تنظیمات نام و توضیح", callback_data=f"plsettings:{playlist.id}"), InlineKeyboardButton("🗑️ حذف پلی‌لیست", callback_data=f"pldelete:{playlist.id}", style=enums.ButtonStyle.DANGER)],
        [InlineKeyboardButton("↩️ لیست پلی‌لیست‌ها", callback_data="playlists:0"), InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")],
    ])
    total_duration = sum(item.file.duration or 0 for item in items)
    text = f"🎼 **{escape_markdown(playlist.name)}**\n{to_persian_digits(str(len(items)))} مورد"
    if total_duration:
        text += f" · {format_duration(total_duration)}"
    if playlist.description:
        text += f"\n\n📝 {escape_markdown(truncate_description(playlist.description, 350))}"
    if not items:
        text += "\n\nاین پلی‌لیست هنوز خالیه؛ چند آهنگ یا ویدیو بهش اضافه کن."
    await safe_edit(message, text, reply_markup=InlineKeyboardMarkup(buttons))


def group_playlist_query(playlist_id: int, chat_id: int):
    return select(Playlist).where(Playlist.id == playlist_id, Playlist.group_chat_id == chat_id).options(
        selectinload(Playlist.items).selectinload(PlaylistItem.file)
    )


def group_playlist_item_name(item: PlaylistItem) -> str:
    """Return the playlist-local title without mutating the source file."""
    return (item.display_name or display_filename(item.file.file_name)).strip()


async def render_group_playlists(message: Message, chat_id: int, page: int = 0) -> None:
    async with async_session() as db:
        playlists = (await db.execute(
            select(Playlist).where(Playlist.group_chat_id == chat_id).options(selectinload(Playlist.items))
            .order_by(Playlist.updated_at.desc(), Playlist.id.desc())
        )).scalars().all()
    page = min(max(page, 0), max(0, (len(playlists) - 1) // PAGE_SIZE))
    shown = playlists[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
    buttons = [[InlineKeyboardButton(
        f"🎧 {playlist.name[:30]}  ·  {to_persian_digits(str(len(playlist.items)))}",
        callback_data=f"gplaylist:{playlist.id}:0",
    )] for playlist in shown]
    if len(playlists) > PAGE_SIZE:
        buttons.append(pagination_row("gplaylists", page, len(playlists)))
    buttons.extend([
        [InlineKeyboardButton("＋ پلی‌لیست تازه", callback_data="gplaylist_new")],
        [InlineKeyboardButton("↩️ منوی گروه", callback_data="grpmenu:home")],
    ])
    item_count = sum(len(playlist.items) for playlist in playlists)
    text = (
        "🎧 **پلی‌لیست‌های گروه**\n"
        f"{to_persian_digits(str(len(playlists)))} پلی‌لیست · {to_persian_digits(str(item_count))} فایل"
    )
    if not playlists:
        text += "\n\nبرای شروع یک پلی‌لیست بساز؛ بعد روی هر صوت یا ویدیو ریپلای کن و `/gplaylist add` را بفرست."
    await safe_edit(message, text, reply_markup=InlineKeyboardMarkup(buttons))


async def render_group_cabinet(message: Message, chat_id: int, page: int = 0, actor: object | None = None) -> None:
    """Render the shared group cabinet with Telegram-native controls."""
    actor = actor or getattr(message, "from_user", None)
    actor_is_manager = bool(
        actor and not getattr(actor, "is_bot", False)
        and await is_group_manager(tg_client, chat_id, actor.id)
    )
    can_edit = False
    actor_user = None
    if actor and not getattr(actor, "is_bot", False):
        # Resolve the account before opening the cabinet transaction. Keeping
        # two sessions open here could leave Telegram's callback unanswered on
        # SQLite and on a busy production connection pool.
        actor_user = await get_or_create_user(
            actor.id, getattr(actor, "username", None),
            getattr(actor, "first_name", None), getattr(actor, "last_name", None),
        )
    async with async_session() as db:
        cabinet = await get_or_create_group_cabinet(db, chat_id, title="کمد گروه")
        if actor_user is not None:
            role = "owner" if actor_is_manager else "viewer"
            cabinet_member = await ensure_group_cabinet_member(db, cabinet.id, actor_user.id, role)
            can_edit = cabinet_member.role in {"owner", "editor"}
            if actor_is_manager and cabinet.created_by_user_id is None:
                cabinet.created_by_user_id = actor_user.id
        await db.commit()
        items = (await db.execute(
            select(GroupCabinetItem).where(GroupCabinetItem.cabinet_id == cabinet.id)
            .options(selectinload(GroupCabinetItem.file))
            .order_by(GroupCabinetItem.created_at.desc(), GroupCabinetItem.id.desc())
        )).scalars().all()
    page = min(max(page, 0), max(0, (len(items) - 1) // PAGE_SIZE))
    shown = items[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
    buttons = [[InlineKeyboardButton(
        f"{FILE_ICONS.get(item.file.file_type, '📎')} {display_filename(item.file.file_name)[:42]}",
        callback_data=f"gcfile:{item.file_id}:{page}",
    )] for item in shown]
    if len(items) > PAGE_SIZE:
        buttons.append(pagination_row("gpcabinet", page, len(items)))
    if can_edit:
        buttons.append([InlineKeyboardButton("➕ افزودن با ریپلای", callback_data="gpcabinet_add")])
    buttons.extend([
        [InlineKeyboardButton("🎧 پلی‌لیست‌های گروه", callback_data="grpmenu:playlists")],
        [InlineKeyboardButton("↩️ منوی گروه", callback_data="grpmenu:home")],
    ])
    if actor_is_manager:
        buttons.insert(-1, [InlineKeyboardButton(
            "⚙️ اعضا و کانال ذخیره‌سازی", callback_data="grpmenu:cabinet_settings",
        )])
    text = f"🗄️ **{escape_markdown(cabinet.title)}**\n{to_persian_digits(str(len(items)))} فایل مشترک برای اعضای گروه"
    if not items:
        text += "\n\nهنوز فایلی در کمد گروه نیست. روی یک فایل صوتی یا ویدیویی ریپلای کن و افزودن را بزن."
    await safe_edit(message, text, reply_markup=InlineKeyboardMarkup(buttons))


async def add_to_group_cabinet(file_id: int, chat_id: int, telegram_user_id: int) -> bool:
    async with async_session() as db:
        user = (await db.execute(select(User).where(User.telegram_id == telegram_user_id))).scalar_one_or_none()
        if user is None:
            raise ValueError("حساب تلگرام برای کمد گروه پیدا نشد.")
        cabinet = await get_or_create_group_cabinet(db, chat_id, user_id=user.id, title="کمد گروه")
        member = (await db.execute(select(GroupCabinetMember).where(
            GroupCabinetMember.cabinet_id == cabinet.id,
            GroupCabinetMember.user_id == user.id,
        ))).scalar_one_or_none()
        if member is None or member.role not in {"owner", "editor"}:
            raise ValueError("برای افزودن فایل، دسترسی ویرایش کمد گروه لازم است.")
        existing = (await db.execute(select(GroupCabinetItem.id).where(
            GroupCabinetItem.cabinet_id == cabinet.id, GroupCabinetItem.file_id == file_id,
        ))).scalar_one_or_none()
        if existing is not None:
            return False
        day_start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
        if cabinet.member_daily_add_limit:
            member_count = (await db.execute(select(func.count(GroupCabinetItem.id)).where(
                GroupCabinetItem.cabinet_id == cabinet.id,
                GroupCabinetItem.added_by_user_id == user.id,
                GroupCabinetItem.created_at >= day_start,
            ))).scalar_one()
            if member_count >= cabinet.member_daily_add_limit:
                raise ValueError("سهمیهٔ روزانهٔ افزودن فایل به کمد گروه برای شما تمام شده است.")
        if cabinet.max_storage_bytes:
            used = (await db.execute(select(func.coalesce(func.sum(File.file_size), 0)).join(
                GroupCabinetItem, GroupCabinetItem.file_id == File.id,
            ).where(GroupCabinetItem.cabinet_id == cabinet.id))).scalar_one() or 0
            file_size = (await db.execute(select(File.file_size).where(File.id == file_id))).scalar_one_or_none() or 0
            if used + file_size > cabinet.max_storage_bytes:
                raise ValueError("فضای کمد گروه پر شده است.")
        db.add(GroupCabinetItem(cabinet_id=cabinet.id, file_id=file_id, added_by_user_id=user.id))
        await db.commit()
        return True


async def render_group_playlist_detail(message: Message, chat_id: int, playlist_id: int, page: int = 0) -> None:
    async with async_session() as db:
        playlist = (await db.execute(group_playlist_query(playlist_id, chat_id))).scalar_one_or_none()
    if playlist is None:
        await safe_edit(message, "این پلی‌لیست گروه پیدا نشد.", reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton("↩️ پلی‌لیست‌های گروه", callback_data="gplaylists:0")],
        ]))
        return
    items = sorted(playlist.items, key=lambda item: (item.position, item.id))
    page = min(max(page, 0), max(0, (len(items) - 1) // PAGE_SIZE))
    shown = items[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
    buttons = [[InlineKeyboardButton(
        f"{'🎬' if item.file.file_type == 'video' else '🎵'}  {to_persian_digits(str(page * PAGE_SIZE + index + 1))}. {group_playlist_item_name(item)[:38]}",
        callback_data=f"gplitem:{playlist.id}:{item.file_id}:{page}",
    )] for index, item in enumerate(shown)]
    if len(items) > PAGE_SIZE:
        buttons.append(pagination_row(f"gplaylist:{playlist.id}", page, len(items)))
    buttons.extend([
        [InlineKeyboardButton("▶️ پخش مورد اول", callback_data=f"gplplay:{playlist.id}:0"), InlineKeyboardButton("🎲 پخش تصادفی", callback_data=f"gplshuffle:{playlist.id}")],
        [InlineKeyboardButton("＋ افزودن فایل", callback_data=f"gpladd:{playlist.id}"), InlineKeyboardButton("🗑 حذف پلی‌لیست", callback_data=f"gpldelete:{playlist.id}", style=enums.ButtonStyle.DANGER)],
        [InlineKeyboardButton("↩️ پلی‌لیست‌های گروه", callback_data="gplaylists:0")],
    ])
    total_duration = sum(item.file.duration or 0 for item in items)
    audio_count = sum(item.file.file_type == "audio" for item in items)
    video_count = sum(item.file.file_type == "video" for item in items)
    stats = f"{to_persian_digits(str(len(items)))} مورد"
    if total_duration:
        stats += f" · {format_duration(total_duration)}"
    kinds = []
    if audio_count:
        kinds.append(f"🎵 {to_persian_digits(str(audio_count))} آهنگ")
    if video_count:
        kinds.append(f"🎬 {to_persian_digits(str(video_count))} ویدیو")
    text = f"🎼 **{escape_markdown(playlist.name)}**\n{stats}"
    if kinds:
        text += "\n" + "  ·  ".join(kinds)
    if not items:
        text += "\n\nروی صوت یا ویدیو ریپلای کن و `/gplaylist add` را بفرست."
    await safe_edit(message, text, reply_markup=InlineKeyboardMarkup(buttons))


def group_playlist_media_type(message: Message | object) -> str | None:
    """Return the playable media type, including audio/video sent as a document."""
    if getattr(message, "video", None) or getattr(message, "video_note", None):
        return "video"
    if getattr(message, "audio", None) or getattr(message, "voice", None):
        return "audio"
    document = getattr(message, "document", None)
    mime_type = str(getattr(document, "mime_type", "") or "").casefold()
    if mime_type.startswith("video/"):
        return "video"
    if mime_type.startswith("audio/"):
        return "audio"
    return None


async def group_playlist_picker(message: Message, chat_id: int, source_message_id: int) -> None:
    """Let a member pick a destination playlist after replying to one media message."""
    async with async_session() as db:
        playlists = (await db.execute(
            select(Playlist).where(Playlist.group_chat_id == chat_id).options(selectinload(Playlist.items))
            .order_by(Playlist.position, Playlist.id)
        )).scalars().all()
    if not playlists:
        await reply_to_request(message, "هنوز پلی‌لیستی در گروه نیست؛ اول با `/gplaylist new نام` یکی بساز.")
        return
    buttons = [[InlineKeyboardButton(
        f"＋  {playlist.name[:30]}  ·  {to_persian_digits(str(len(playlist.items)))} مورد",
        callback_data=f"gplpick:{playlist.id}:{source_message_id}",
    )] for playlist in playlists[:20]]
    buttons.append([InlineKeyboardButton("✕ انصراف", callback_data="gplaylists:0", style=enums.ButtonStyle.DANGER)])
    await reply_to_request(
        message,
        "🎧 **افزودن به پلی‌لیست**\nپلی‌لیست مقصد را انتخاب کن:",
        reply_markup=InlineKeyboardMarkup(buttons),
    )


async def index_group_playlist_media(
    message: Message,
    *,
    source_message: Message | None = None,
    actor: object | None = None,
    chat_id: int | None = None,
) -> File | None:
    """Forward one group media item to storage and return its library record."""
    replied = source_message or message.reply_to_message or message
    actor = actor or message.from_user
    chat_id = chat_id if chat_id is not None else message.chat.id
    media = next((getattr(replied, name, None) for name in ("audio", "voice", "video", "video_note", "document") if getattr(replied, name, None)), None)
    file_type = group_playlist_media_type(replied)
    if media is None or file_type is None:
        return None
    user = await get_or_create_user(
        actor.id, getattr(actor, "username", None),
        getattr(actor, "first_name", None), getattr(actor, "last_name", None),
    )
    async with async_session() as db:
        existing = (await db.execute(select(File).where(
            File.user_id == user.id, File.file_unique_id == media.file_unique_id, File.is_hidden.is_(False),
        ).order_by(File.id.asc()))).scalars().first()
        if existing is not None:
            return existing
    group_storage_channel = None
    try:
        async with async_session() as db:
            group_cabinet = (await db.execute(select(GroupCabinet).where(GroupCabinet.chat_id == chat_id))).scalar_one_or_none()
            group_storage_channel = group_cabinet.storage_channel_id if group_cabinet else None
    except Exception:
        # Group playlists remain usable if the optional cabinet migration is
        # temporarily unavailable; fall back to the user's storage channel.
        logger.exception("Could not read group cabinet storage for playlist media chat=%s", chat_id)
    target_channel = group_storage_channel or user.storage_channel_id or settings.telegram_storage_channel_id
    forwarded = await forward_to_storage_channel(replied, target_channel)
    stored = next((getattr(forwarded, name, None) for name in ("audio", "voice", "video", "video_note", "document") if getattr(forwarded, name, None)), None)
    if stored is None:
        return None
    raw_name = getattr(media, "file_name", None) or (f"video_{replied.id}.mp4" if file_type == "video" else f"audio_{replied.id}.ogg")
    async with async_session() as db:
        folder = await ensure_default_folder(db, user.id)
        record = File(activity_source="telegram",
            user_id=user.id, folder_id=folder.id, channel_message_id=forwarded.id,
            storage_channel_id=target_channel, file_id=stored.file_id,
            file_unique_id=stored.file_unique_id, file_name=sanitize_filename(raw_name),
            file_size=getattr(stored, "file_size", 0) or 0,
            mime_type=getattr(stored, "mime_type", None) or ("video/mp4" if file_type == "video" else "audio/ogg"),
            file_type=file_type, duration=getattr(stored, "duration", None) or getattr(media, "duration", None),
            width=getattr(stored, "width", None), height=getattr(stored, "height", None),
        )
        db.add(record)
        await db.commit()
        await db.refresh(record)
        return record


async def add_group_playlist_media(
    message: Message,
    playlist_id: int,
    *,
    source_message: Message | None = None,
    actor: object | None = None,
    chat_id: int | None = None,
) -> tuple[File | None, bool, str | None]:
    """Index one group media message and attach it to a group playlist."""
    actor = actor or message.from_user
    chat_id = chat_id if chat_id is not None else message.chat.id
    file = await index_group_playlist_media(
        message, source_message=source_message, actor=actor, chat_id=chat_id,
    )
    if file is None:
        return None, False, "یک فایل صوتی یا ویدیویی را ریپلای کن."
    # A playlist is useful on its own. Cabinet indexing is best effort so a
    # cabinet quota or migration issue cannot block the playlist operation.
    with contextlib.suppress(Exception):
        await add_to_group_cabinet(file.id, chat_id, actor.id)
    async with async_session() as db:
        playlist = (await db.execute(group_playlist_query(playlist_id, chat_id))).scalar_one_or_none()
        if playlist is None:
            return file, False, "این پلی‌لیست دیگر وجود ندارد."
        if file.id in {item.file_id for item in playlist.items}:
            return file, False, None
        position = max((item.position for item in playlist.items), default=-1) + 1
        db.add(PlaylistItem(playlist_id=playlist.id, file_id=file.id, position=position))
        await db.commit()
    return file, True, None


def group_playlist_player_keyboard(playlist_id: int, index: int, item_count: int) -> InlineKeyboardMarkup:
    previous_index = (index - 1) % item_count
    next_index = (index + 1) % item_count
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("⏮ قبلی", callback_data=f"gplplay:{playlist_id}:{previous_index}"),
         InlineKeyboardButton(f"{to_persian_digits(str(index + 1))} / {to_persian_digits(str(item_count))}", callback_data="noop"),
         InlineKeyboardButton("بعدی ⏭", callback_data=f"gplplay:{playlist_id}:{next_index}")],
        [InlineKeyboardButton("↩️ فهرست", callback_data=f"gplaylist:{playlist_id}:{index // PAGE_SIZE}"),
         InlineKeyboardButton("✕ بستن", callback_data="gplclose", style=enums.ButtonStyle.DANGER)],
    ])


async def send_group_playlist_media(client, callback: CallbackQuery, playlist_id: int, chat_id: int, index: int) -> None:
    async with async_session() as db:
        playlist = (await db.execute(group_playlist_query(playlist_id, chat_id))).scalar_one_or_none()
    if playlist is None or not playlist.items:
        await callback.answer("پلی‌لیست خالی است یا پیدا نشد.", show_alert=True)
        return
    items = sorted(playlist.items, key=lambda item: (item.position, item.id))
    index %= len(items)
    item = items[index]
    keyboard = group_playlist_player_keyboard(playlist_id, index, len(items))
    try:
        preview = await client.copy_message(callback.message.chat.id, item.file.storage_channel_id or settings.telegram_storage_channel_id, item.file.channel_message_id)
        await safe_edit_reply_markup(preview, keyboard)
        # Keep long media alive while it is playing, but clean stale controls
        # later so group chats are not filled with abandoned player messages.
        asyncio.create_task(delete_preview_later(client, preview.chat.id, preview.id, 3600))
        if any(getattr(callback.message, name, None) for name in ("audio", "voice", "video", "video_note", "document")):
            await safe_delete(callback.message)
        await callback.answer(f"در حال پخش: {group_playlist_item_name(item)[:40]}")
    except Exception:
        logger.exception("Could not preview group playlist item %s", item.file.id)
        await callback.answer("پخش این مورد در گروه ممکن نشد.", show_alert=True)


async def send_playlist_media(client, callback: CallbackQuery, playlist_id: int, index: int) -> None:
    async with async_session() as db:
        playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
    if playlist is None or not playlist.items:
        await callback.answer("پلی‌لیست خالیه یا پیدا نشد.", show_alert=True)
        return
    items = sorted(playlist.items, key=lambda item: (item.position, item.id))
    index %= len(items)
    item = items[index]
    previous_index = (index - 1) % len(items)
    next_index = (index + 1) % len(items)
    keyboard = InlineKeyboardMarkup([
        [InlineKeyboardButton("⏭️ بعدی", callback_data=f"plplay:{playlist_id}:{next_index}"),
         InlineKeyboardButton(f"{to_persian_digits(str(index + 1))}/{to_persian_digits(str(len(items)))}", callback_data="noop"),
         InlineKeyboardButton("⏮️ قبلی", callback_data=f"plplay:{playlist_id}:{previous_index}")],
        [InlineKeyboardButton("↩️ برگشت به پلی‌لیست", callback_data=f"plback:{playlist_id}:{index // PAGE_SIZE}"),
         InlineKeyboardButton("✖️ بستن پیام", callback_data="plclose")],
    ])
    try:
        preview = await client.copy_message(callback.message.chat.id, item.file.storage_channel_id or settings.telegram_storage_channel_id, item.file.channel_message_id)
        await safe_edit_reply_markup(preview, keyboard)
        asyncio.create_task(delete_preview_later(client, preview.chat.id, preview.id))
        if callback.message.video or callback.message.audio or callback.message.document:
            await safe_delete(callback.message)
        await callback.answer(f"در حال پخش: {item.file.file_name[:40]}")
    except Exception as error:
        logger.exception("Could not preview playlist item %s: %s", item.file.id, error)
        await callback.answer("پخش این مورد در تلگرام ممکن نشد.", show_alert=True)

# ============== Authorization Middleware ==============

@tg_client.on_message((filters.private | filters.group) & filters.caption, group=-101)
async def normalize_media_command(client, message: Message):
    normalized = normalize_command_caption(str(message.caption))
    if normalized.startswith("/"):
        message.caption = normalized


@tg_client.on_message(filters.private & filters.incoming, group=-100)
async def track_private_message(client, message: Message):
    if message.from_user and message.chat.id == message.from_user.id:
        await remember_messages(client, message.chat.id, [message.id])


@tg_client.on_message(filters.private, group=-2)
async def check_auth(client, message: Message):
    """Check if the user is authorized to use the bot."""
    async with async_session() as db:
        known_user = (await db.execute(select(User).where(User.telegram_id == message.from_user.id))).scalar_one_or_none()
    blocked = known_user is not None and not known_user.is_active
    command = list(getattr(message, "command", None) or [])
    group_deep_link = bool(
        len(command) > 1
        and str(command[0]).lower() == "start"
        and decode_group_start_payload(str(command[1]).strip()) is not None
    )
    if blocked or (settings.restrict_users and message.from_user.id not in settings.bootstrap_users and known_user is None and not group_deep_link):
        # Ignore if it's a command we don't want to reply to (to avoid spamming unauthorized users)
        # But for /start, we should give a polite rejection
        if message.text and message.text.startswith("/start"):
            await reply_to_request(message, await bot_message("access_denied", telegram_id=message.from_user.id))
        elif any(getattr(message, field, None) for field in ("video", "audio", "voice", "document", "photo", "animation", "video_note")):
            await reply_to_request(message, await bot_message("file_access_denied", telegram_id=message.from_user.id))
        
        # Stop further processing of this message
        message.stop_propagation()

# ============== Command Handlers ==============

@tg_client.on_message(filters.command("start") & filters.private)
@react_to_request("🤝")
async def start_command(client, message: Message):
    """Welcome message and bot instructions. Also handles deep-linked login codes."""
    payload = message.command[1].strip() if len(message.command) > 1 else ""
    group_chat_id = decode_group_start_payload(payload) if payload else None
    if group_chat_id is not None:
        if not await is_connected_group(group_chat_id):
            await reply_to_request(message, "این گروه به کمد متصل نیست یا تأییدش متوقف شده.")
            return
        if not await is_group_manager(client, group_chat_id, message.from_user.id):
            await reply_to_request(message, "مدیریت این بخش فقط در اختیار مدیرهای همان گروه است.")
            return
        # Only a verified manager of an approved group is registered here.
        # This keeps the deep link usable without weakening restricted access.
        await get_or_create_user(
            message.from_user.id,
            message.from_user.username,
            message.from_user.first_name,
            message.from_user.last_name,
        )
        await reply_to_request(message, **(await group_settings_view(group_chat_id, message.from_user.id)))
        return

    if payload.startswith("private_"):
        delivery = verify_recipient_delivery_token(payload.removeprefix("private_"))
        if not delivery or int(delivery["recipient_id"]) != message.from_user.id:
            await reply_to_request(message, "این تحویل خصوصی برای حساب شما نیست یا زمانش تمام شده است.")
            return
        source = await client.get_messages(int(delivery["chat_id"]), int(delivery["message_id"]))
        media_kind = next((
            name for name in ("audio", "voice", "video", "video_note", "animation", "document", "photo")
            if source and getattr(source, name, None)
        ), None)
        if media_kind is None:
            await reply_to_request(message, "فایل اصلی دیگر در گروه در دسترس نیست.")
            return
        media = getattr(source, media_kind)
        raw_name = getattr(media, "file_name", None) or {
            "audio": "audio.mp3", "voice": "voice.ogg", "video": "video.mp4",
            "video_note": "video.mp4", "animation": "animation.mp4", "photo": "photo.jpg",
        }.get(media_kind, "file")
        title = display_filename(raw_name)
        if len(title) > 52:
            title = f"{title[:49]}…"
        base_url = settings.web_base_url.strip().rstrip("/")
        play_token = create_short_link_token("message", int(delivery["chat_id"]), int(delivery["message_id"]), False)
        download_token = create_short_link_token("message", int(delivery["chat_id"]), int(delivery["message_id"]), True)
        await reply_to_request(
            message,
            f"🔐 **لینک خصوصی شما**\n{title}\n\nاین لینک‌ها ۲۴ ساعت اعتبار دارند.",
            reply_markup=InlineKeyboardMarkup([[
                InlineKeyboardButton("▶️ پخش", url=f"{base_url}/p/{play_token}"),
                InlineKeyboardButton("⬇️ دانلود", url=f"{base_url}/l/{download_token}"),
            ]]),
            disable_web_page_preview=True,
            protect_content=True,
        )
        return

    await get_or_create_user(
        message.from_user.id,
        message.from_user.username,
        message.from_user.first_name,
        message.from_user.last_name,
    )
    await load_user_ui_state(message.from_user.id)
    await set_current_drawer(message.from_user.id, None)
    
    # Accept the explicit login payload and old plain-code links.
    if payload:
        code_input = (payload[6:] if payload.lower().startswith("login_") else payload).upper()
        async with async_session() as db:
            result = await db.execute(select(LoginCode).where(LoginCode.code == code_input))
            login_code = result.scalar_one_or_none()
            
            if login_code:
                if login_code.expires_at > datetime.utcnow() and not login_code.telegram_id:
                    # Claim the code
                    login_code.telegram_id = message.from_user.id
                    await db.commit()
                    
                    await reply_to_request(message, await bot_message("login_confirmed"))
                    return
                elif login_code.telegram_id:
                     await reply_to_request(message, await bot_message("login_code_used"))
                     return
                else:
                     await reply_to_request(message, await bot_message("login_code_expired"))
                     return

    await reply_to_request(message,
        await bot_message("welcome", first_name=message.from_user.first_name or "رفیق"),
        reply_markup=main_menu_keyboard(message.from_user.id),
    )


@tg_client.on_message(filters.command(["clear", "clearchat"]) & filters.private)
async def clear_command(client, message: Message):
    await reply_to_request(message,
        "پیام‌ها و فایل‌های قابل‌حذفِ ثبت‌شده در ۴۸ ساعت اخیر از این گفت‌وگو پاک شوند؟\n"
        "فایل‌های کمد و صف بررسی باقی می‌مانند.",
        reply_markup=InlineKeyboardMarkup([[
            InlineKeyboardButton("پاک کن", callback_data="clear_chat:confirm", style=enums.ButtonStyle.DANGER),
            InlineKeyboardButton("انصراف", callback_data="clear_chat:cancel"),
        ]]),
    )


@tg_client.on_message(filters.command("help") & filters.private)
@react_to_request("👀")
async def help_command(client, message: Message):
    """Show help message."""
    await load_user_ui_state(message.from_user.id)
    await set_current_drawer(message.from_user.id, None)
    await reply_to_request(message, (await bot_message("help")) +
        "\n\n📥 **دستور در کپشن**\n"
        "دستور را در سطر اول بنویس یا در یک سطر جدا مثل [دستور: stt] بگذار.\n"
        "برای فایل، /tts و /stt فقط نتیجه را می‌فرستند. برای نگهداری خروجی از /stt save یا /tts save استفاده کن. "
        "برای نگهداری اصل فایل، [ذخیره] را در سطری جدا اضافه کن.\n"
        "نمونهٔ مشخصات، هرکدام در سطری جدا:\n[کشو: درس‌ها/زبان]\n[نام: جلسه اول]\n[تگ: کلاس، زبان]\n[توضیح: تمرین]\n"
        "/clear پاک‌سازی پیام‌های اخیر چت خصوصی", reply_markup=help_keyboard(message.from_user.id))


async def speech_destination(message, user, options):
    if options["folder"]:
        folder = await resolve_caption_folder(user.id, options["folder"])
        if not folder:
            await reply_to_request(message, "کشوی مقصد پیدا نشد. مسیر کامل کشو را بررسی کن.")
            return False
        return folder.id
    return await get_active_drawer_id(user.telegram_id)


def speech_metadata(options):
    return {key: options[key] for key in ("tags", "description") if options[key]} or None


@tg_client.on_message(filters.command("tts") & filters.private)
@react_to_request("👀")
async def tts_command(client, message: Message):
    """Create a voice from text, a replied message, or a text document."""
    user = await get_or_create_user(
        message.from_user.id, message.from_user.username,
        message.from_user.first_name, message.from_user.last_name,
    )
    personal_keys = decrypt_user_keys(user.gemini_api_keys_encrypted)
    if not tts_queue.available and not personal_keys:
        await reply_to_request(message, await bot_message("tts_unavailable"))
        return
    options = command_options(str(message.text or message.caption or ""), user_tag_exclusions(user))
    attached = bool(getattr(message, "document", None))
    source_message = message if attached else message.reply_to_message
    source_text = options["clean_caption"]
    if not source_text and source_message is not None and not attached:
        source_text = (source_message.text or source_message.caption or "").strip()
    if not source_text and source_message is not None and getattr(source_message, "document", None):
        try:
            source_text = await read_direct_tts_document(client, source_message)
        except ValueError as error:
            await reply_to_request(message, f"❌ {error}")
            return
    if not source_text and attached:
        await reply_to_request(message, "فایل متنی قابل خواندن نیست. یک فایل متنی مثل TXT یا Markdown بفرست.")
        return
    if not source_text:
        await reply_to_request(message, **tts_bot_settings_view(load_tts_settings(user)))
        return
    folder_id = await speech_destination(message, user, options)
    if folder_id is False:
        return
    title_line = options["title"] or next((line.strip() for line in source_text.splitlines() if line.strip()), "صدای ساخته‌شده")
    preferences = load_tts_settings(user)
    preferences["model"] = route_ai_model(preferences, "tts", len(source_text))
    async with async_session() as db:
        try:
            await consume_tts_quota(db, user.id, len(source_text))
        except ValueError as error:
            await reply_to_request(message, f"⛔ {error}")
            return
    output = "telegram" if message.caption or getattr(source_message, "document", None) else preferences.get("bot_output_mode", "save")
    if options["mode"]:
        output = "save" if options["mode"] == "save" else "telegram"
    job = TTSJob(
        user_id=user.id, telegram_id=user.telegram_id, text=source_text,
        title=title_line[:80], folder_id=folder_id, output_metadata=speech_metadata(options),
        preferences=preferences, output_mode=output,
        api_keys=personal_keys,
        request_message_id=message.id,
    )
    position = await tts_queue.enqueue(job)
    queue_note = f"\nنوبت {to_persian_digits(str(position))} در صف" if position > 1 else ""
    await reply_to_request(message, await bot_message("tts_queued", queue_note=queue_note))


@tg_client.on_message(filters.command("stt") & filters.private)
@react_to_request("✍️")
async def stt_command(client, message: Message, source_message: Message | None = None, explicit_prompt: str | None = None, explicit_output_mode: str | None = None, explicit_options: dict | None = None):
    """Transcribe a replied audio/video, whether or not it is already stored."""
    user = await get_or_create_user(
        message.from_user.id, message.from_user.username,
        message.from_user.first_name, message.from_user.last_name,
    )
    personal_keys = decrypt_user_keys(user.gemini_api_keys_encrypted)
    if not stt_queue.available and not personal_keys:
        await reply_to_request(message, await bot_message("stt_unavailable"))
        return
    attached = any(getattr(message, name, None) for name in ("audio", "voice", "video", "video_note", "document"))
    replied = source_message or (message if attached else message.reply_to_message)
    options = explicit_options or command_options(str(message.text or message.caption or ""), user_tag_exclusions(user))
    output_mode = explicit_output_mode or options["mode"] or "temporary"
    custom_prompt = explicit_prompt.strip() if explicit_prompt is not None else options["clean_caption"]
    option = options["mode"] or custom_prompt
    await load_user_ui_state(user.telegram_id)
    if replied is None:
        if option:
            pending_stt_modes[message.from_user.id] = output_mode
            pending_stt_inline_prompts[message.from_user.id] = custom_prompt
            await reply_to_request(message, await bot_message("stt_waiting_upload"))
        else:
            pending_stt_modes.pop(message.from_user.id, None)
            pending_stt_inline_prompts.pop(message.from_user.id, None)
            await reply_to_request(message,
                "📝 خروجی متن را چطور می‌خواهی؟",
                reply_markup=InlineKeyboardMarkup([
                    [InlineKeyboardButton("فقط همین‌جا", callback_data="stt_mode:temporary"),
                     InlineKeyboardButton("ذخیره در کمد", callback_data="stt_mode:save")],
                    [InlineKeyboardButton("لغو", callback_data="home")],
                ]),
            )
        return
    media = next((getattr(replied, name, None) for name in ("audio", "voice", "video", "video_note", "document") if replied and getattr(replied, name, None)), None)
    if media is None:
        await reply_to_request(message, await bot_message("stt_reply_required"))
        return
    if stt_ask_prompt_modes.get(message.from_user.id, False) and explicit_prompt is None and not custom_prompt:
        pending_private_stt_prompts[message.from_user.id] = (
            replied.id, output_mode, datetime.now(timezone.utc) + timedelta(minutes=3), options,
        )
        await reply_to_request(message, "✍️ پرامپت تبدیل را در پیام بعدی بفرست. برای تبدیل عادی فقط یک خط تیره (`-`) بفرست.")
        return
    folder_id = await speech_destination(message, user, options)
    if folder_id is False:
        return
    async with async_session() as db:
        source = (await db.execute(select(File).where(
            File.user_id == user.id, File.file_unique_id == media.file_unique_id, File.is_hidden.is_(False),
            File.file_type.in_(("audio", "video")),
        ).order_by(File.id.desc()))).scalars().first()
        mime = getattr(media, "mime_type", None) or ""
        if not source and not (mime.startswith(("audio/", "video/")) or any(
            getattr(replied, key, None) for key in ("audio", "voice", "video", "video_note")
        )):
            await reply_to_request(message, await bot_message("stt_invalid_media"))
            return
        duration = int(getattr(source, "duration", None) or getattr(media, "duration", 0) or 0)
        try:
            await consume_stt_quota(db, user.id, duration)
        except ValueError as error:
            await reply_to_request(message, f"⛔ {error}")
            return
    source_name = Path((source.file_name if source else getattr(media, "file_name", None)) or "صدا").stem
    preferences = load_tts_settings(user)
    routed_stt_model = route_ai_model(preferences, "stt", duration, bool(custom_prompt))
    routed_text_model = route_ai_model(preferences, "text", 0)
    job = STTJob(
        user_id=user.id, source_file_id=source.id if source else 0,
        private_message_id=None if source else replied.id, title=(options["title"] or f"📝 متن {source_name}")[:180],
        output_metadata=speech_metadata(options), folder_id=folder_id, output_mode=output_mode, telegram_id=message.from_user.id,
        api_keys=personal_keys, prompt=custom_prompt,
        stt_model=routed_stt_model, text_model=routed_text_model, stt_mode=preferences["stt_mode"],
        request_message_id=message.id,
    )
    position = await stt_queue.enqueue(job)
    queue_note = f"\nنوبت {to_persian_digits(str(position))} در صف" if position > 1 else ""
    await reply_to_request(message, await bot_message("stt_queued", queue_note=queue_note))


@tg_client.on_message(filters.command(["link", "playlink", "downloadlink"]) & (filters.private | filters.group))
@react_to_request("👀")
async def replied_file_link_command(client, message: Message):
    """Handle a link command either as a reply or in the media caption.

    A media message with ``/link`` in its caption is an ephemeral request. It
    must not fall through to the regular Telegram upload handler and create a
    library item just because the user asked for a link.
    """
    if not message.from_user:
        return
    direct_media = next((
        getattr(message, name, None)
        for name in ("audio", "voice", "video", "video_note", "animation", "document", "photo")
        if getattr(message, name, None)
    ), None)
    if direct_media is not None:
        await _process_replied_file_link(client, message)
        # The ordinary media handler runs after command handlers. Stop it so
        # this one-shot link request never stores the source in the cabinet.
        if not command_options(str(getattr(message, "caption", None) or ""))["save_source"]:
            message.stop_propagation()
        return
    await _process_replied_file_link(client, message)


async def _process_replied_file_link(client, message: Message):
    """Return signed 24-hour play/download links for a replied stored file."""
    if not message.from_user:
        return
    replied = message if any(getattr(message, kind, None) for kind in ("audio", "voice", "video", "video_note", "animation", "document", "photo")) else message.reply_to_message
    media = next((
        getattr(replied, name, None)
        for name in ("audio", "voice", "video", "video_note", "animation", "document", "photo")
        if replied and getattr(replied, name, None)
    ), None)
    if media is None:
        await reply_to_request(message, await bot_message("file_link_reply_required"))
        return

    status_message = await reply_to_request(message, await bot_message("file_link_preparing"))
    try:
        requester = await get_or_create_user(
            message.from_user.id, message.from_user.username,
            message.from_user.first_name, message.from_user.last_name,
        )
        owner = requester
        public_hash: str | None = None
        async with async_session() as db:
            if message.chat.type in {enums.ChatType.GROUP, enums.ChatType.SUPERGROUP}:
                if not await is_connected_group(message.chat.id):
                    await reply_to_request(message, await bot_message("group_not_connected"))
                    return
                destination = (await db.execute(select(TelegramDestination).where(
                    TelegramDestination.chat_id == message.chat.id,
                    TelegramDestination.enabled.is_(True),
                ))).scalars().first()
                if destination is not None:
                    owner = await db.get(User, destination.user_id) or requester
            file = (await db.execute(select(File).where(
                File.user_id == owner.id,
                File.file_unique_id == getattr(media, "file_unique_id", ""),
                File.is_hidden.is_(False),
            ).order_by(File.id.desc()))).scalars().first()
            try:
                await consume_file_link_quota(
                    db, user_id=requester.id, telegram_user_id=message.from_user.id,
                    chat_id=message.chat.id,
                )
            except ValueError as error:
                await reply_to_request(message, f"⛔ {error}")
                return
            if file is not None:
                if not file.public_hash:
                    file.public_hash = secrets.token_hex(16)
                    file.public_expires_at = None
                    file.public_view_limit = None
                    file.public_allow_download = True
                    await db.commit()
                public_hash = file.public_hash

        command = (message.command or ["link"])[0].lower()
        base_url = settings.web_base_url.strip().rstrip("/")
        if file is not None:
            title = display_filename(file.file_name)
            play_token = create_short_link_token("file", owner.id, file.id, False)
            download_token = create_short_link_token("file", owner.id, file.id, True)
        else:
            media_kind = next((name for name in ("audio", "voice", "video", "video_note", "animation", "document", "photo") if getattr(replied, name, None)), "document")
            extension = {"audio":"mp3", "voice":"ogg", "video":"mp4", "video_note":"mp4", "animation":"mp4", "photo":"jpg"}.get(media_kind, "bin")
            raw_name = getattr(media, "file_name", None) or f"telegram-{replied.id}.{extension}"
            mime_type = getattr(media, "mime_type", None) or {"voice":"audio/ogg", "video":"video/mp4", "video_note":"video/mp4", "animation":"video/mp4", "photo":"image/jpeg"}.get(media_kind)
            title = display_filename(raw_name)
            media_size = getattr(media, "file_size", None)
            play_token = create_short_link_token("message", message.chat.id, replied.id, False)
            download_token = create_short_link_token("message", message.chat.id, replied.id, True)
        title = title if len(title) <= 52 else f"{title[:49]}…"
        play_url = f"{base_url}/p/{play_token}"
        download_url = f"{base_url}/l/{download_token}"
        buttons: list[list[InlineKeyboardButton]] = []
        primary_buttons: list[InlineKeyboardButton] = []
        if command != "downloadlink":
            primary_buttons.append(InlineKeyboardButton("▶️ پخش", url=play_url))
        if command != "playlink":
            primary_buttons.append(InlineKeyboardButton("⬇️ دانلود", url=download_url))
        if primary_buttons:
            buttons.append(primary_buttons)
        if public_hash:
            buttons.append([InlineKeyboardButton("🔗 دائمی", url=f"{base_url}/s/{public_hash}")])
        message_key = "file_links_private" if message.chat.type == enums.ChatType.PRIVATE else "file_links_group"
        await reply_to_request(message,
            await bot_message(message_key, title=title),
            reply_markup=InlineKeyboardMarkup(buttons),
            disable_web_page_preview=True,
        )
    finally:
        await safe_delete(status_message)


@tg_client.on_message(filters.command(["sendto", "privatelink"]) & filters.group)
@react_to_request("🔐")
async def private_group_delivery_command(client, message: Message):
    """Privately deliver replied group media or its temporary links to one member."""
    if not message.from_user or not await require_connected_group(message):
        return
    command = (message.command or ["sendto"])[0].lower()
    recipient_arg = (message.command or [])[1] if len(message.command or []) > 1 else ""
    await load_user_ui_state(message.from_user.id)
    replied = message if getattr(message, "caption", None) else message.reply_to_message
    media_kind = next((
        name for name in ("audio", "voice", "video", "video_note", "animation", "document", "photo")
        if replied and getattr(replied, name, None)
    ), None)
    if not recipient_arg:
        await temporary_group_notice(
            client,
            message,
            "نام کاربر را هم بنویس؛ نمونه: `/sendto @username` یا `/privatelink @username`.",
        )
        return
    recipient = await resolve_group_private_recipient(client, message.chat.id, recipient_arg)
    if recipient is None:
        await temporary_group_notice(
            client,
            message,
            "این عضو پیدا نشد. فرد باید عضو همین گروه باشد و قبلاً گفت‌وگوی خصوصی ربات را Start کرده باشد.",
        )
        return
    sender_label = f"@{message.from_user.username}" if message.from_user.username else (message.from_user.first_name or "یکی از اعضای گروه")
    group_label = str(message.chat.title or "گروه")[:80]
    recipient_label = ("@" + recipient.username) if recipient.username else recipient.first_name or str(recipient.telegram_id)
    if media_kind is None:
        pending_private_deliveries[message.from_user.id] = (
            command,
            recipient.telegram_id,
            recipient_label,
            sender_label,
            group_label,
            datetime.now(timezone.utc) + timedelta(minutes=10),
        )
        try:
            await client.send_message(
                message.from_user.id,
                f"🔐 فایل مخصوص {recipient_label}\nفایل را همین‌جا بفرست؛ بدون نمایش در گروه مستقیماً تحویل می‌شود.",
            )
            with contextlib.suppress(Exception):
                await message.delete()
            return
        except Exception:
            pending_private_deliveries.pop(message.from_user.id, None)
            await temporary_group_notice(client, message, "اول ربات را در پیوی Start کن و دوباره دستور را بفرست.")
            return
    media = getattr(replied, media_kind)
    try:
        if command == "privatelink":
            raw_name = getattr(media, "file_name", None) or {
                "audio": "audio.mp3", "voice": "voice.ogg", "video": "video.mp4",
                "video_note": "video.mp4", "animation": "animation.mp4", "photo": "photo.jpg",
            }.get(media_kind, "file")
            title = display_filename(raw_name)
            if len(title) > 52:
                title = f"{title[:49]}…"
            me = await client.get_me()
            bot_username = str(getattr(me, "username", "") or "").strip().lstrip("@")
            if not bot_username:
                raise RuntimeError("Bot username is unavailable")
            delivery_token = create_recipient_delivery_token(recipient.telegram_id, message.chat.id, replied.id)
            await client.send_message(
                recipient.telegram_id,
                f"🔐 **لینک مخصوص شما از {sender_label}**\n{title}\n👥 {group_label}\n\nدکمه فقط برای حساب شما کار می‌کند و ۱۰ دقیقه برای دریافت لینک فرصت دارید.",
                reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton(
                    "🔓 دریافت لینک خصوصی",
                    url=f"https://t.me/{bot_username}?start=private_{delivery_token}",
                )]]),
                disable_web_page_preview=True,
                protect_content=True,
            )
            result_text = "لینک خصوصی"
        else:
            await telegram.copy_message_balanced(
                chat_id=recipient.telegram_id,
                from_chat_id=message.chat.id,
                message_id=replied.id,
                caption=f"🔐 ارسال خصوصی از {sender_label}\n👥 {group_label}",
                protect_content=True,
            )
            result_text = "فایل"
    except Exception as error:
        logger.info(
            "Private group delivery failed chat=%s sender=%s recipient=%s: %s",
            message.chat.id, message.from_user.id, recipient.telegram_id, error,
        )
        await temporary_group_notice(
            client,
            message,
            "ارسال خصوصی انجام نشد. گیرنده باید ابتدا ربات را در پیوی Start کند و دوباره تلاش شود.",
        )
        return
    with contextlib.suppress(Exception):
        if recipient.telegram_id != message.from_user.id:
            await client.send_message(
                message.from_user.id,
                f"✅ {result_text} برای {recipient_label} فرستاده شد.",
            )
    with contextlib.suppress(Exception):
        await message.delete()


@tg_client.on_message(
    filters.private & (filters.video | filters.audio | filters.voice | filters.document | filters.photo | filters.animation | filters.video_note),
    group=-1,
)
async def pending_private_delivery_upload(client, message: Message):
    """Finish a group-initiated delivery without ever publishing the source in the group."""
    if not message.from_user:
        return
    if str(getattr(message, "caption", "") or "").startswith("/"):
        message.continue_propagation()
        return
    pending = pending_private_deliveries.pop(message.from_user.id, None)
    if pending is None:
        return
    command, recipient_id, recipient_label, sender_label, group_label, expires_at = pending
    if expires_at < datetime.now(timezone.utc):
        await reply_to_request(message, "زمان ارسال خصوصی تمام شده؛ دستور را دوباره در گروه بفرست.")
        message.stop_propagation()
        return
    media_kind = next((
        name for name in ("audio", "voice", "video", "video_note", "animation", "document", "photo")
        if getattr(message, name, None)
    ), None)
    if media_kind is None:
        return
    media = getattr(message, media_kind)
    try:
        if command == "privatelink":
            raw_name = getattr(media, "file_name", None) or {
                "audio": "audio.mp3", "voice": "voice.ogg", "video": "video.mp4",
                "video_note": "video.mp4", "animation": "animation.mp4", "photo": "photo.jpg",
            }.get(media_kind, "file")
            title = display_filename(raw_name)
            if len(title) > 52:
                title = f"{title[:49]}…"
            me = await client.get_me()
            bot_username = str(getattr(me, "username", "") or "").strip().lstrip("@")
            if not bot_username:
                raise RuntimeError("Bot username is unavailable")
            delivery_token = create_recipient_delivery_token(recipient_id, message.chat.id, message.id)
            await client.send_message(
                recipient_id,
                f"🔐 **لینک مخصوص شما از {sender_label}**\n{title}\n👥 {group_label}\n\nدکمه فقط برای حساب شما کار می‌کند و ۱۰ دقیقه برای دریافت لینک فرصت دارید.",
                reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton(
                    "🔓 دریافت لینک خصوصی",
                    url=f"https://t.me/{bot_username}?start=private_{delivery_token}",
                )]]),
                disable_web_page_preview=True,
                protect_content=True,
            )
            result_text = "لینک خصوصی"
        else:
            await telegram.copy_message_balanced(
                chat_id=recipient_id,
                from_chat_id=message.chat.id,
                message_id=message.id,
                caption=f"🔐 ارسال خصوصی از {sender_label}\n👥 {group_label}",
                protect_content=True,
            )
            result_text = "فایل"
        await reply_to_request(message, f"✅ {result_text} برای {recipient_label} فرستاده شد.")
    except Exception as error:
        logger.info("Pending private delivery failed sender=%s recipient=%s: %s", message.from_user.id, recipient_id, error)
        await reply_to_request(message, "ارسال خصوصی انجام نشد؛ گیرنده باید ربات را در پیوی Start کرده باشد.")
    finally:
        message.stop_propagation()


@tg_client.on_message(filters.command("tts") & filters.group)
@react_to_request("👀")
async def group_tts_command(client, message: Message, source_message: Message | None = None):
    """Create speech in a group without saving the generated file to a cabinet."""
    if not message.from_user:
        return
    if not await require_connected_group(message):
        return
    user = await get_or_create_user(
        message.from_user.id, message.from_user.username,
        message.from_user.first_name, message.from_user.last_name,
    )
    personal_keys = decrypt_user_keys(user.gemini_api_keys_encrypted)
    if not tts_queue.available and not personal_keys:
        await reply_to_request(message, await bot_message("tts_unavailable"))
        return
    options = command_options(str(message.text or getattr(message, "caption", None) or ""))
    replied = source_message or (message if getattr(message, "document", None) else message.reply_to_message)
    source_text = options["clean_caption"] if source_message is None else ""
    if not source_text and replied and getattr(replied, "document", None):
        try:
            source_text = await read_direct_tts_document(client, replied)
        except ValueError as error:
            await reply_to_request(message, str(error))
            return
    elif not source_text and replied:
        source_text = (replied.text or replied.caption or "").strip()
    if not source_text:
        await reply_to_request(message, await bot_message("tts_text_required"))
        return
    async with async_session() as db:
        try:
            await consume_group_quota(
                db, chat_id=message.chat.id, telegram_user_id=message.from_user.id,
                operation="tts", title=message.chat.title,
            )
        except ValueError as error:
            await reply_to_request(message, f"⛔ {error}")
            return
    title_line = next((line.strip() for line in source_text.splitlines() if line.strip()), "صدای ساخته‌شده")
    preferences=load_tts_settings(user)
    preferences["model"] = route_ai_model(preferences, "tts", len(source_text))
    async with async_session() as db:
        preferences["voice"]=await get_group_voice(db,message.chat.id,preferences.get("voice","Kore"))
    job = TTSJob(
        user_id=user.id, telegram_id=message.chat.id, output_chat_id=message.chat.id,
        text=source_text, title=title_line[:80], folder_id=None,
        preferences=preferences, output_mode="telegram", api_keys=personal_keys,
        request_message_id=message.id,
    )
    status_message = await reply_to_request(message, await bot_message("tts_queued", queue_note=""))
    job.output_caption = await bot_message("group_tts_output_caption", title=job.title)
    job.status_chat_id = message.chat.id
    job.status_message_id = status_message.id
    try:
        position = await tts_queue.enqueue(job)
    except Exception as error:
        logger.exception("Could not queue group TTS: %s", error)
        with contextlib.suppress(Exception):
            await status_message.delete()
        await reply_to_request(message, "❌ ساخت صدا در صف قرار نگرفت؛ کمی بعد دوباره تلاش کن.")
        return
    if position > 1:
        await status_message.edit(await bot_message("tts_queued", queue_note=f" نوبت {to_persian_digits(str(position))} در صف."))


@tg_client.on_message(filters.command("stt") & filters.group)
@react_to_request("✍️")
async def group_stt_command(client, message: Message, source_message: Message | None = None, explicit_prompt: str | None = None):
    """Transcribe replied group media and return a temporary Markdown file."""
    if not message.from_user:
        return
    if not await require_connected_group(message):
        return
    replied = source_message or (message if getattr(message, "caption", None) else message.reply_to_message)
    media = next((getattr(replied, name, None) for name in ("audio", "voice", "video", "video_note", "document") if replied and getattr(replied, name, None)), None)
    if media is None:
        await reply_to_request(message, "روی یک صدا، ویدیو یا فایل صوتی ریپلای کن و `/stt` را بفرست.")
        return
    command_text = str(message.text or message.caption or "")
    inline_prompt = command_options(command_text)["clean_caption"] if command_text.startswith("/stt") else ""
    custom_prompt = explicit_prompt.strip() if explicit_prompt is not None else inline_prompt
    async with async_session() as db:
        group_preferences = await db.get(TelegramGroupSettings, message.chat.id)
    if group_preferences and group_preferences.stt_ask_prompt and explicit_prompt is None and not custom_prompt:
        pending_group_actions[(message.chat.id, message.from_user.id)] = (
            "stt_prompt", datetime.now(timezone.utc) + timedelta(minutes=3), replied.id,
        )
        await reply_to_request(message, "✍️ پرامپت تبدیل را بفرست. برای رونویسی عادی فقط یک خط تیره (`-`) بفرست.")
        return
    mime = getattr(media, "mime_type", None) or ("audio/ogg" if replied.voice else "video/mp4" if replied.video or replied.video_note else "application/octet-stream")
    if not (mime.startswith("audio/") or mime.startswith("video/") or replied.audio or replied.voice or replied.video or replied.video_note):
        await reply_to_request(message, await bot_message("stt_invalid_media"))
        return
    user = await get_or_create_user(
        message.from_user.id, message.from_user.username,
        message.from_user.first_name, message.from_user.last_name,
    )
    personal_keys = decrypt_user_keys(user.gemini_api_keys_encrypted)
    if not stt_queue.available and not personal_keys:
        await reply_to_request(message, await bot_message("stt_unavailable"))
        return
    async with async_session() as db:
        try:
            await consume_group_quota(
                db, chat_id=message.chat.id, telegram_user_id=message.from_user.id,
                operation="stt", title=message.chat.title,
            )
        except ValueError as error:
            await reply_to_request(message, f"⛔ {error}")
            return
    source = None
    status_message = None
    try:
        async with async_session() as db:
            default_folder = await ensure_default_folder(db, user.id)
            source = File(activity_kind=None,
                user_id=user.id, folder_id=default_folder.id, channel_message_id=replied.id,
                storage_channel_id=message.chat.id, file_id=media.file_id,
                file_unique_id=media.file_unique_id,
                file_name=sanitize_filename(getattr(media, "file_name", None) or f"group-stt-{replied.id}"),
                file_size=getattr(media, "file_size", 0) or 0, mime_type=mime,
                file_type="video" if mime.startswith("video/") or replied.video or replied.video_note else "audio",
                duration=getattr(media, "duration", None),
                is_hidden=True,
            )
            db.add(source)
            await db.commit()
            await db.refresh(source)
        preferences = load_tts_settings(user)
        routed_stt_model = route_ai_model(preferences, "stt", int(source.duration or 0), bool(custom_prompt))
        routed_text_model = route_ai_model(preferences, "text", 0)
        status_message = await reply_to_request(message, await bot_message("stt_queued", queue_note=""))
        job = STTJob(
            user_id=user.id, source_file_id=source.id,
            title=f"📝 متن {Path(source.file_name).stem or 'صدا'}"[:180], folder_id=None,
            output_mode="temporary", telegram_id=message.chat.id, api_keys=personal_keys,
            cleanup_source=True, delete_telegram_source=False, stt_model=routed_stt_model, prompt=custom_prompt,
            text_model=routed_text_model, stt_mode=preferences["stt_mode"],
            request_message_id=message.id,
        )
        job.output_caption = await bot_message("group_stt_output_caption", title=job.title)
        job.status_chat_id = message.chat.id
        job.status_message_id = status_message.id
        position = await stt_queue.enqueue(job)
        if position > 1:
            await status_message.edit(await bot_message("stt_queued", queue_note=f" نوبت {to_persian_digits(str(position))} در صف."))
    except Exception as error:
        logger.exception("Could not queue group STT: %s", error)
        if source is not None:
            async with async_session() as db:
                stale = await db.get(File, source.id)
                if stale is not None and stale.is_hidden:
                    await db.delete(stale)
                    await db.commit()
        if status_message is not None:
            with contextlib.suppress(Exception):
                await status_message.delete()
        await reply_to_request(message, "❌ فایل برای استخراج متن آماده نشد؛ دوباره تلاش کن.")


@tg_client.on_message(filters.command("group_settings") & filters.group)
@react_to_request("👨‍💻")
async def group_settings_command(client, message: Message):
    if not message.from_user:
        return
    if not await require_connected_group(message):
        return
    if not await is_group_manager(client, message.chat.id, message.from_user.id):
        await temporary_group_notice(client, message, "مدیریت تنظیمات فقط در اختیار مدیرهای این گروه است.")
        return
    try:
        await send_group_settings_panel(
            client,
            message,
            message.chat.id,
            message.from_user.id,
            message.chat.title,
        )
        with contextlib.suppress(Exception):
            await message.delete()
    except Exception as error:
        logger.exception("Could not open group settings chat=%s user=%s: %s", message.chat.id, message.from_user.id, error)
        try:
            fallback = await send_group_settings_fallback(client, message, message.chat.id)
            asyncio.create_task(delete_preview_later(client, fallback.chat.id, fallback.id, 20))
        except Exception as fallback_error:
            tracking_code = secrets.token_hex(4)
            logger.exception(
                "Group settings fallback failed code=%s chat=%s user=%s: %s",
                tracking_code,
                message.chat.id,
                message.from_user.id,
                fallback_error,
            )
            await temporary_group_notice(client, message, f"بازکردن مدیریت گروه انجام نشد. کد پیگیری: `{tracking_code}`")


@tg_client.on_message(
    filters.group & (filters.text | filters.audio | filters.voice | filters.video | filters.video_note | filters.document),
    group=-3,
)
async def handle_pending_group_action(client, message: Message):
    """Complete a TTS/STT button flow with the member's next group message."""
    if not message.from_user or (message.text and message.text.startswith("/")):
        return
    key = (message.chat.id, message.from_user.id)
    pending = pending_group_actions.get(key)
    if pending is None:
        return
    action, expires_at, prompt_message_id = (*pending, None) if len(pending) == 2 else pending
    if datetime.now(timezone.utc) >= expires_at:
        pending_group_actions.pop(key, None)
        await reply_to_request(message, "⏱ زمان این درخواست تمام شد؛ دوباره از منوی گروه انتخابش کن.")
        return
    pending_group_actions.pop(key, None)
    if action == "stt_prompt":
        prompt_text = str(message.text or message.caption or "").strip()
        if not prompt_text:
            pending_group_actions[key] = (action, expires_at, prompt_message_id)
            await reply_to_request(message, "پرامپت را به‌صورت متن بفرست؛ برای حالت عادی فقط `-` بفرست.")
            return
        try:
            source_message = await client.get_messages(message.chat.id, int(prompt_message_id or 0))
            if not source_message:
                raise RuntimeError("source message unavailable")
            await group_stt_command(
                client, message, source_message,
                explicit_prompt="" if prompt_text in {"-", "—"} else prompt_text,
            )
        except Exception as error:
            logger.exception("Pending group STT prompt failed chat=%s user=%s: %s", message.chat.id, message.from_user.id, error)
            await reply_to_request(message, "❌ فایل اصلی یا پرامپت در دسترس نبود؛ دوباره `/stt` را بفرست.")
    elif action == "tts":
        if not (message.text or message.caption or "").strip():
            await reply_to_request(message, "برای متن به صدا، یک پیام متنی بفرست.")
            return
        try:
            await group_tts_command(client, message, message)
            if prompt_message_id:
                with contextlib.suppress(Exception):
                    await client.edit_message_text(message.chat.id, prompt_message_id, "✅ متن دریافت شد و تبدیل در صف قرار گرفت.", reply_markup=group_menu_keyboard(group_chat_id=message.chat.id))
        except Exception as error:
            logger.exception("Pending group TTS failed chat=%s user=%s: %s", message.chat.id, message.from_user.id, error)
            await reply_to_request(message, "❌ ثبت تبدیل متن به صدا انجام نشد؛ دوباره تلاش کن.")
    elif action == "stt":
        media = next((
            getattr(message, name, None)
            for name in ("audio", "voice", "video", "video_note", "document")
            if getattr(message, name, None)
        ), None)
        if media is None:
            await reply_to_request(message, "برای صوت به متن، یک صدا، ویدیو یا فایل صوتی بفرست.")
            return
        try:
            await group_stt_command(client, message, message)
            if prompt_message_id:
                with contextlib.suppress(Exception):
                    await client.edit_message_text(message.chat.id, prompt_message_id, "✅ فایل دریافت شد و استخراج متن در صف قرار گرفت.", reply_markup=group_menu_keyboard(group_chat_id=message.chat.id))
        except Exception as error:
            logger.exception("Pending group STT failed chat=%s user=%s: %s", message.chat.id, message.from_user.id, error)
            await reply_to_request(message, "❌ ثبت تبدیل صوت به متن انجام نشد؛ دوباره تلاش کن.")
    elif action == "link":
        if not re.search(r"https?://(?:www\.)?(?:youtube\.com|youtu\.be|instagram\.com|pinterest\.com|pin\.it|castbox\.fm|d\.castbox\.fm)/", message.text or "", re.IGNORECASE):
            pending_group_actions[key] = (action, expires_at, prompt_message_id) if prompt_message_id else (action, expires_at)
            await reply_to_request(message, "یک لینک یوتیوب، اینستاگرام، پین پینترست یا Castbox بفرست.")
            return
        if prompt_message_id:
            with contextlib.suppress(Exception):
                await client.edit_message_text(message.chat.id, prompt_message_id, "✅ لینک دریافت شد و در حال ثبت است.", reply_markup=group_menu_keyboard(group_chat_id=message.chat.id))
    elif action == "gcabinet_add":
        if group_playlist_media_type(message) is None:
            await reply_to_request(message, "یک فایل صوتی یا ویدیویی بفرست تا به کمد گروه اضافه شود.")
            return
        try:
            file = await index_group_playlist_media(message)
            if file is None:
                await reply_to_request(message, "فایل قابل افزودن پیدا نشد؛ روی صوت یا ویدیو ریپلای کن.")
                return
            added = await add_to_group_cabinet(file.id, message.chat.id, message.from_user.id)
            panel = await reply_to_request(message, "✅ فایل به کمد گروه اضافه شد." if added else "ℹ️ این فایل از قبل در کمد گروه هست.")
            await render_group_cabinet(panel, message.chat.id, actor=message.from_user)
        except Exception:
            logger.exception("Could not add group cabinet media chat=%s user=%s", message.chat.id, message.from_user.id)
            await reply_to_request(message, "❌ افزودن فایل به کمد گروه انجام نشد؛ دوباره تلاش کن.")
    elif action == "gplaylist_add":
        playlist_id = int(prompt_message_id or 0)
        if group_playlist_media_type(message) is None:
            await reply_to_request(message, "یک فایل صوتی یا ویدیویی بفرست تا به پلی‌لیست اضافه شود.")
            return
        try:
            file, added, error = await add_group_playlist_media(message, playlist_id)
            if error:
                await reply_to_request(message, error)
                return
            panel = await reply_to_request(message, "✅ فایل به پلی‌لیست گروه اضافه شد." if added else "ℹ️ این فایل از قبل در پلی‌لیست هست.")
            await render_group_playlist_detail(panel, message.chat.id, playlist_id)
        except Exception:
            logger.exception("Could not add group playlist media chat=%s playlist=%s", message.chat.id, playlist_id)
            await reply_to_request(message, "❌ افزودن فایل به پلی‌لیست انجام نشد؛ دوباره تلاش کن.")


@tg_client.on_message(filters.command(["komod", "group_menu"]) & filters.group)
@react_to_request("👀")
async def group_menu_command(client, message: Message):
    if not await require_connected_group(message):
        return
    try:
        # Keep the top-level group menu independent from the optional shared
        # cabinet tables. The cabinet is created lazily when its button is
        # opened, so a delayed/unfinished migration can never make /komod
        # disappear for the whole group.
        try:
            menu = await reply_to_request(message, group_menu_text(), reply_markup=group_menu_keyboard(group_chat_id=message.chat.id))
        except Exception:
            # A malformed/unsupported button must not hide the whole menu.
            # Send the same actions as plain text so the group still gets a
            # useful response and the failure remains visible in logs.
            logger.exception("Group menu keyboard delivery failed chat=%s", message.chat.id)
            menu = await reply_to_request(message, group_menu_text())
        asyncio.create_task(delete_preview_later(client, menu.chat.id, menu.id, 180))
        with contextlib.suppress(Exception):
            await message.delete()
    except Exception as error:
        logger.exception("Could not open group menu chat=%s user=%s: %s", message.chat.id, getattr(message.from_user, "id", None), error)
        await reply_to_request(message, "❌ منوی گروه باز نشد؛ دوباره `/komod` را بفرست.")


@tg_client.on_message(filters.command("group_usage") & filters.group)
@react_to_request("👀")
async def group_usage_command(client, message: Message):
    if not message.from_user or not await require_connected_group(message):
        return
    if not await is_group_manager(client, message.chat.id, message.from_user.id):
        await temporary_group_notice(client, message, "گزارش کامل مصرف فقط برای مدیرهای گروه در پیوی ارسال می‌شود.")
        return
    try:
        await client.send_message(message.from_user.id, **(await group_usage_view(message.chat.id)))
        with contextlib.suppress(Exception):
            await message.delete()
    except Exception:
        fallback = await send_group_settings_fallback(client, message, message.chat.id)
        asyncio.create_task(delete_preview_later(client, fallback.chat.id, fallback.id, 20))


@tg_client.on_message(filters.command("group_limit") & filters.group)
@react_to_request("👨‍💻")
async def group_limit_command(client, message: Message):
    if not await require_connected_group(message):
        return
    if not message.from_user or not await is_group_manager(client, message.chat.id, message.from_user.id):
        await reply_to_request(message, "تغییر سهمیه‌ها فقط در اختیار مدیرهای این گروه است.")
        return
    try:
        await send_group_settings_panel(
            client,
            message,
            message.chat.id,
            message.from_user.id,
            message.chat.title,
        )
        with contextlib.suppress(Exception):
            await message.delete()
    except Exception as error:
        logger.exception("Could not open group limits chat=%s user=%s: %s", message.chat.id, message.from_user.id, error)
        fallback = await send_group_settings_fallback(client, message, message.chat.id)
        asyncio.create_task(delete_preview_later(client, fallback.chat.id, fallback.id, 20))


@tg_client.on_message(filters.private & (filters.video | filters.audio | filters.voice | filters.document | filters.video_note), group=0)
async def handle_pending_stt_media(client, message: Message):
    """Claim the next media for STT before the ordinary file saver sees it."""
    caption = str(getattr(message, "caption", "") or "")
    if caption.startswith("/"):
        message.continue_propagation()
        return
    output_mode = pending_stt_modes.pop(message.from_user.id, None)
    if output_mode is None:
        return
    prompt = pending_stt_inline_prompts.pop(message.from_user.id, "")
    options = command_options(caption)
    try:
        await stt_command(client, message, source_message=message, explicit_prompt=prompt or None,
                          explicit_output_mode=output_mode, explicit_options=options)
    finally:
        if not options["save_source"]:
            message.stop_propagation()


def tts_bot_settings_view(preferences: dict) -> dict:
    voice = next((item for item in VOICE_OPTIONS if item["value"] == preferences.get("voice")), VOICE_OPTIONS[0])
    output = "ذخیره در کمد" if preferences.get("bot_output_mode", "save") == "save" else "فقط ارسال در تلگرام"
    gender = {"all": "همه", "female": "زن", "male": "مرد"}.get(preferences.get("gender"), "همه")
    pitch = {"all": "همه", "low": "بم", "medium": "متعادل", "high": "زیر"}.get(preferences.get("pitch"), "همه")
    use_case = {
        "general": "عمومی", "audiobook": "کتاب صوتی", "podcast": "پادکست", "story": "داستان",
        "education": "آموزشی", "news": "خبری", "advertising": "تبلیغاتی", "accessibility": "دسترس‌پذیری",
    }.get(preferences.get("use_case"), "عمومی")
    rows = [
        [InlineKeyboardButton("🙂 طبیعی", callback_data="tts_style:natural"), InlineKeyboardButton("🌙 آرام", callback_data="tts_style:calm")],
        [InlineKeyboardButton("⚡ پرانرژی", callback_data="tts_style:energetic"), InlineKeyboardButton("📰 رسمی", callback_data="tts_style:formal")],
        [InlineKeyboardButton("📖 داستانی", callback_data="tts_style:story"), InlineKeyboardButton("🎧 پادکست", callback_data="tts_style:podcast")],
        [InlineKeyboardButton("🎤 انتخاب گوینده", callback_data="tts_menu:voices"), InlineKeyboardButton(f"⏱ سرعت {preferences.get('speed', 1):g}×", callback_data="tts_menu:speed")],
        [InlineKeyboardButton(f"👤 {gender}", callback_data="tts_menu:gender"), InlineKeyboardButton(f"🎚 {pitch}", callback_data="tts_menu:pitch")],
        [InlineKeyboardButton(f"🎯 {use_case}", callback_data="tts_menu:usecase"), InlineKeyboardButton(f"✨ بیان {'روشن' if preferences.get('auto_expression', True) else 'خاموش'}", callback_data="tts_auto:toggle")],
        [InlineKeyboardButton(f"📤 {output}", callback_data="tts_menu:output")],
    ]
    return {"text": f"🎙️ تنظیمات ساخت صدا\nگوینده: {voice['label']}\n\nبرای ساخت، `/tts متن` را بفرست یا روی یک پیام ریپلای کن.", "reply_markup": InlineKeyboardMarkup(rows)}


@tg_client.on_message(filters.command("myfiles") & filters.private)
@react_to_request("👀")
async def myfiles_command(client, message: Message):
    """List user's recent files."""
    panel = await reply_to_request(message, "در حال آماده‌سازی فایل‌ها…")
    await render_recent_files(panel, message.from_user.id)


@tg_client.on_message(filters.command("drive") & filters.private)
@react_to_request("☁️")
async def drive_upload_command(client, message: Message):
    """Queue an existing cabinet file for upload to the connected Drive account."""
    async with async_session() as db:
        user=(await db.execute(select(User).where(User.telegram_id==message.from_user.id))).scalar_one_or_none()
        if not user:
            await reply_to_request(message,"اول با /start کمد را فعال کن.")
            return
        _,credentials=active_credentials(user)
        scope=str((credentials or {}).get("scope") or "")
        if not credentials or not ("https://www.googleapis.com/auth/drive.file" in scope or "https://www.googleapis.com/auth/drive " in f"{scope} "):
            await reply_to_request(message,"حساب گوگل با اجازهٔ آپلود متصل نیست. در وب‌اپ کمد، از منوی فایل «ارسال به گوگل درایو» را بزن و اتصال حساب را کامل کن؛ سپس /drive را روی فایل ریپلای کن.")
            return
        file_id=None
        if len(message.command)>1 and message.command[1].isdigit():
            file_id=int(message.command[1])
        replied=message if getattr(message, "caption", None) else message.reply_to_message
        media=(getattr(replied,"document",None) or getattr(replied,"audio",None) or getattr(replied,"video",None) or getattr(replied,"voice",None) or getattr(replied,"photo",None)) if replied else None
        query=select(File).where(File.user_id==user.id)
        if file_id is not None:
            query=query.where(File.id==file_id)
        elif media and getattr(media,"file_unique_id",None):
            query=query.where(File.file_unique_id==media.file_unique_id).order_by(File.id.desc())
        else:
            await reply_to_request(message,"برای ارسال، روی پیام فایل ذخیره‌شده در کمد ریپلای کن و /drive بفرست؛ یا شناسهٔ فایل را به صورت /drive 123 وارد کن.")
            return
        source=(await db.execute(query)).scalars().first()
        if not source:
            await reply_to_request(message,"این فایل در کمد پیدا نشد. ابتدا فایل را به ربات بفرست تا ذخیره شود، سپس /drive را روی همان پیام ریپلای کن.")
            return
        source_id,source_name=source.id,source.file_name
        owner_id=user.id
    try:
        await drive_exporter.enqueue(file_id=source_id,user_id=owner_id,title=source_name)
        await reply_to_request(message,f"☁️ ارسال «{source_name}» به گوگل درایو شروع شد. وضعیت را در مرکز انتقال‌های کمد می‌بینی.")
    except Exception:
        logger.exception("Bot Drive upload could not be queued")
        await reply_to_request(message,"ثبت ارسال به گوگل درایو انجام نشد. اتصال حساب را در کمد بررسی کن و دوباره تلاش کن.")


@tg_client.on_message(filters.command("folders") & filters.private)
@react_to_request("👀")
async def folders_command(client, message: Message):
    """Show folder structure."""
    panel = await reply_to_request(message, "در حال آماده‌سازی کمد…")
    await render_folder_page(panel, message.from_user.id)


@tg_client.on_message(filters.command("target") & filters.private)
@react_to_request("📥")
async def target_command(client, message: Message):
    """Choose the drawer for the next private bot uploads."""
    panel = await reply_to_request(message, "در حال آماده‌سازی کشوها…")
    await render_storage_target(panel, message.from_user.id)


@tg_client.on_message(filters.command("playlists") & filters.private)
@react_to_request("👀")
async def playlists_command(client, message: Message):
    """Browse and manage audio/video playlists."""
    panel = await reply_to_request(message, "در حال آماده‌سازی پلی‌لیست‌ها…")
    await render_playlists(panel, message.from_user.id)


@tg_client.on_message(filters.command(["gplaylist", "group_playlists"]) & filters.group)
@react_to_request("🎧")
async def group_playlists_command(client, message: Message):
    """Manage a shared playlist directly inside a connected Telegram group."""
    if not message.from_user or not await require_connected_group(message):
        return
    parts = list(message.command or [])
    action = str(parts[1]).casefold() if len(parts) > 1 else "list"
    if action in {"list", "show", "open"}:
        panel = await reply_to_request(message, "در حال آماده‌سازی پلی‌لیست‌های گروه…")
        await render_group_playlists(panel, message.chat.id)
        return
    if action == "new":
        name = " ".join(parts[2:]).strip()[:255]
        if not name:
            await reply_to_request(message, "اسم پلی‌لیست را بعد از `/gplaylist new` بنویس.")
            return
        user = await get_or_create_user(
            message.from_user.id, message.from_user.username,
            message.from_user.first_name, message.from_user.last_name,
        )
        async with async_session() as db:
            duplicate = (await db.execute(select(Playlist.id).where(
                Playlist.group_chat_id == message.chat.id, func.lower(Playlist.name) == name.casefold(),
            ))).scalar_one_or_none()
            if duplicate:
                await reply_to_request(message, "یک پلی‌لیست با این نام در گروه وجود دارد.")
                return
            position = (await db.execute(select(func.coalesce(func.max(Playlist.position), -1)).where(
                Playlist.group_chat_id == message.chat.id,
            ))).scalar_one()
            playlist = Playlist(user_id=user.id, group_chat_id=message.chat.id, name=name, position=position + 1)
            db.add(playlist)
            await db.commit()
            await db.refresh(playlist)
        panel = await reply_to_request(message, "✅ پلی‌لیست گروه ساخته شد.")
        await render_group_playlist_detail(panel, message.chat.id, playlist.id)
        return
    if action == "add":
        replied = message.reply_to_message
        if len(parts) < 3:
            if replied is None or group_playlist_media_type(replied) is None:
                await reply_to_request(message, "روی یک فایل صوتی یا ویدیویی ریپلای کن و فقط `/gplaylist add` را بفرست.")
                return
            await group_playlist_picker(message, message.chat.id, replied.id)
            return
        if not str(parts[2]).isdigit():
            await reply_to_request(message, "شناسهٔ پلی‌لیست معتبر نیست. روی فایل ریپلای کن و فقط `/gplaylist add` را بفرست تا از فهرست انتخاب کنی.")
            return
        playlist_id = int(parts[2])
        async with async_session() as db:
            playlist = (await db.execute(group_playlist_query(playlist_id, message.chat.id))).scalar_one_or_none()
        if playlist is None:
            await reply_to_request(message, "این پلی‌لیست گروه پیدا نشد.")
            return
        replied_media = message.reply_to_message and group_playlist_media_type(message.reply_to_message) is not None
        if replied_media:
            try:
                file, added, error = await add_group_playlist_media(message, playlist_id)
                if error:
                    await reply_to_request(message, error)
                    return
                panel = await reply_to_request(
                    message,
                    "✅ فایل به پلی‌لیست گروه اضافه شد." if added else "ℹ️ این فایل از قبل در پلی‌لیست هست.",
                )
                await render_group_playlist_detail(panel, message.chat.id, playlist_id)
            except Exception:
                logger.exception("Could not add replied group playlist media chat=%s playlist=%s", message.chat.id, playlist_id)
                await reply_to_request(message, "❌ افزودن فایل به پلی‌لیست انجام نشد؛ دوباره تلاش کن.")
            return
        pending_group_actions[(message.chat.id, message.from_user.id)] = (
            "gplaylist_add", datetime.now(timezone.utc) + timedelta(minutes=2), playlist_id,
        )
        await reply_to_request(message, "حالا روی یک فایل صوتی یا ویدیویی ریپلای کن و همان پیام را بفرست.")
        return
    await reply_to_request(message, "دستورهای قابل استفاده: `/gplaylist`، `/gplaylist new نام` و ریپلای `/gplaylist add` روی فایل.")


@tg_client.on_message(filters.command(["group_storage", "gstorage"]) & filters.group)
@react_to_request("🗄️")
async def group_storage_command(client, message: Message):
    """Configure the optional dedicated Telegram storage channel for a group."""
    if not message.from_user or not await require_connected_group(message):
        return
    if not await is_group_manager(client, message.chat.id, message.from_user.id):
        await reply_to_request(message, "فقط مدیرهای گروه می‌توانند فضای ذخیره‌سازی گروه را تنظیم کنند.")
        return
    value: str | int = " ".join(str(part) for part in (message.command or [])[1:]).strip()
    # A manager can reply to a forwarded channel post with /group_storage. This
    # path works even before the bot has permission to open their private chat.
    if not value and getattr(message, "reply_to_message", None) is not None:
        forwarded_identifier = group_storage_identifier(message.reply_to_message)
        if isinstance(forwarded_identifier, int):
            value = forwarded_identifier
    if not value:
        try:
            await client.send_message(
                message.from_user.id,
                **(await group_cabinet_settings_view(message.chat.id, message.from_user)),
            )
            await temporary_group_notice(client, message, "✅ تنظیم کانال در پیوی فرستاده شد.", delay=8)
        except Exception as error:
            logger.exception("Could not open native group storage settings chat=%s: %s", message.chat.id, error)
            try:
                fallback = await send_group_settings_fallback(client, message, message.chat.id)
                asyncio.create_task(delete_preview_later(client, fallback.chat.id, fallback.id, 30))
            except Exception as fallback_error:
                logger.exception("Could not send group storage fallback chat=%s: %s", message.chat.id, fallback_error)
                await reply_to_request(
                    message,
                    "تنظیم خصوصی باز نشد. ربات را در پیوی Start کن یا همین‌جا "
                    "`/group_storage @channel` را بفرست.",
                )
        return
    if isinstance(value, str) and value.casefold() in {"none", "off", "خاموش"}:
        channel_id = None
        channel_title = None
    else:
        try:
            channel_id, channel_title = await resolve_group_storage_channel(client, value)
        except ValueError as error:
            await reply_to_request(message, f"❌ {error}\n\nنمونه: `/group_storage @my_channel` یا `/group_storage -1001234567890`")
            return
    user = await get_or_create_user(message.from_user.id, message.from_user.username, message.from_user.first_name, message.from_user.last_name)
    async with async_session() as db:
        cabinet = await get_or_create_group_cabinet(db, message.chat.id, user.id, "کمد گروه")
        cabinet.storage_channel_id = channel_id
        await ensure_group_cabinet_member(db, cabinet.id, user.id, "owner")
        await db.commit()
    label = "فضای ذخیره‌سازی پیش‌فرض" if channel_id is None else f"«{channel_title}» (`{channel_id}`)"
    await reply_to_request(message, f"✅ کانال ذخیره‌سازی کمد گروه روی {label} تنظیم شد.")


@tg_client.on_message(filters.command("newfolder") & filters.private)
@react_to_request("✍️")
async def newfolder_command(client, message: Message):
    """Create a new folder."""
    if len(message.command) < 2:
        await reply_to_request(message, await bot_message("folder_name_required"))
        return
    
    folder_name = " ".join(message.command[1:]).strip()
    if not folder_name or len(folder_name) > 255:
        await reply_to_request(message, await bot_message("folder_name_invalid"))
        return
    
    async with async_session() as db:
        # Get user
        user_result = await db.execute(
            select(User).where(User.telegram_id == message.from_user.id)
        )
        user = user_result.scalar_one_or_none()
        
        if not user:
            await reply_to_request(message, "برای شروع، دستور /start رو بفرست.")
            return
        
        # Check if folder exists
        existing = await db.execute(
            select(Folder).where(
                Folder.user_id == user.id,
                Folder.name == folder_name,
                Folder.parent_id.is_(None)
            )
        )
        if existing.scalar_one_or_none():
            await reply_to_request(message, await bot_message("folder_duplicate", folder_name=folder_name))
            return
        
        # Create folder
        folder = Folder(user_id=user.id, name=folder_name)
        db.add(folder)
        await db.commit()
    
    await reply_to_request(message,
        f"✅ کشوی «{folder_name}» ساخته شد.",
        reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton("🗃️ باز کردن کشو", callback_data=f"folder:{folder.id}:0")],
            [InlineKeyboardButton("↩️ بازگشت به کشوهای کمد", callback_data="folders:0:0")],
        ]),
    )


@tg_client.on_message(filters.command("search") & filters.private)
@react_to_request("👀")
async def search_command(client, message: Message):
    """Search file names and descriptions."""
    query = " ".join(message.command[1:]).strip()
    if not query:
        await reply_to_request(message, await bot_message("search_query_required"))
        return
    await load_user_ui_state(message.from_user.id)
    search_queries[message.from_user.id] = query[:100]
    search_filters[message.from_user.id] = set()
    current_drawers[message.from_user.id] = None
    await persist_user_ui_state(message.from_user.id)
    panel = await reply_to_request(message, "در حال جست‌وجو…")
    await render_search_results(panel, message.from_user.id)


@tg_client.on_message(filters.command("web") & filters.private)
@react_to_request("🤝")
async def web_command(client, message: Message):
    """Get authenticated web interface link."""
    user = await get_or_create_user(
        message.from_user.id,
        message.from_user.username,
        message.from_user.first_name,
        message.from_user.last_name,
    )
    
    token = create_telegram_login_token(message.from_user.id)
    base_url = settings.web_base_url.strip().rstrip('/')
    if not base_url.startswith(('http://', 'https://')):
        base_url = f"https://{base_url}"
    web_url = f"{base_url}/auth?token={token}"
    
    await reply_to_request(message,
        "🌐 **نسخهٔ وب کمد**\n\n"
        "با دکمهٔ زیر بازش کن یا لینک رو توی مرورگرت باز کن. این لینک رو برای کسی نفرست.\n"
        f"{web_url}",
        reply_markup=InlineKeyboardMarkup([[get_web_app_button(message.from_user.id, "🌐 باز کردن نسخهٔ وب")]])
    )


@tg_client.on_message(filters.command("login") & filters.private)
@react_to_request("🤝")
async def login_command(client, message: Message):
    """
    Handle login command.
    Usage:
    /login <CODE> - Link TV/Web session
    /login - Generate code to enter on device
    """
    await get_or_create_user(
        message.from_user.id,
        message.from_user.username,
        message.from_user.first_name,
        message.from_user.last_name,
    )

    # Check if code is provided (TV/Web -> User flow)
    if len(message.command) > 1:
        code_input = message.command[1].strip().upper()
        
        async with async_session() as db:
            result = await db.execute(select(LoginCode).where(LoginCode.code == code_input))
            login_code = result.scalar_one_or_none()
            
            if not login_code:
                await reply_to_request(message, "❌ کد معتبر نیست؛ کد روی دستگاه رو دوباره بررسی کن.")
                return
            
            if login_code.expires_at < datetime.utcnow():
                await reply_to_request(message, "❌ اعتبار کد تموم شده؛ یه کد تازه بساز.")
                return
                
            if login_code.telegram_id:
                await reply_to_request(message, "❌ این کد قبلاً استفاده شده.")
                return

            # Claim the code
            login_code.telegram_id = message.from_user.id
            await db.commit()
            
            await reply_to_request(message, await bot_message("login_confirmed"))
        return

    # Use secrets for cryptographically strong random number generation
    alphabet = string.ascii_uppercase + string.digits
    code = ''.join(secrets.choice(alphabet) for _ in range(6))
    
    async with async_session() as db:
        # Save code
        login_code = LoginCode(
            code=code,
            telegram_id=message.from_user.id,
            expires_at=datetime.utcnow() + timedelta(minutes=5)
        )
        db.add(login_code)
        await db.commit()
    
    await reply_to_request(message,
        "🔐 **ورود به کمد**\n\n"
        f"کد یک‌بارمصرفت: `{code}`\n\n"
        "دکمهٔ زیر رو بزن تا صفحهٔ ورود باز بشه. اگر صفحه از قبل بازه، "
        "همین کد رو در بخش «ورود با دستور یا کد» وارد کن.\n\n"
        "⏳ این کد ۵ دقیقه اعتبار داره و فقط یک‌بار استفاده می‌شه.",
        reply_markup=InlineKeyboardMarkup([[
            InlineKeyboardButton("🌐 ورود به کمد", url=web_login_url(code)),
        ]]),
    )

    return


@tg_client.on_message(filters.command("instagram") & filters.private)
@react_to_request("👀")
async def instagram_pair_command(client, message: Message):
    """Link an Instagram scoped sender id to this Telegram account."""
    await get_or_create_user(
        message.from_user.id,
        message.from_user.username,
        message.from_user.first_name,
        message.from_user.last_name,
    )
    if len(message.command) < 2:
        await reply_to_request(message,
            "کد اتصال را بعد از دستور بفرست. نمونه:\n`/instagram ABCD2345`"
        )
        return
    status, _ = await pair_sender_with_telegram(message.command[1], message.from_user.id)
    replies = {
        "invalid": "❌ کد اتصال معتبر نیست یا منقضی شده است.",
        "blocked": "⛔ این حساب اینستاگرام مسدود شده است.",
        "user_unavailable": "❌ حساب کمدت فعال نیست؛ ابتدا /start را بزن.",
        "already_linked": "❌ این حساب اینستاگرام قبلاً به حساب دیگری وصل شده است.",
        "pending_approval": "✅ حساب‌ها به هم وصل شدند. پس از تأیید مدیر، پست برایت ارسال می‌شود.",
        "active": "✅ اتصال فعال شد. پست‌های تأییدشده وارد صف ارسال تلگرام شدند.",
    }
    await reply_to_request(message, replies[status])

@tg_client.on_message(filters.command("logout_all") & filters.private)
@react_to_request("🫡")
async def logout_all_command(client, message: Message):
    """
    Invalidate all active sessions for the current user.
    """
    await get_or_create_user(
        message.from_user.id,
        message.from_user.username,
        message.from_user.first_name,
        message.from_user.last_name,
    )
    
    await reply_to_request(message,
        "⚠️ از همهٔ دستگاه‌ها خارج بشی؟\nنشست نسخهٔ وب و دستگاه‌های متصل باطل می‌شه.",
        reply_markup=InlineKeyboardMarkup([
            [
                InlineKeyboardButton("✅ خروج از همه", callback_data="logout_all_confirm"),
                InlineKeyboardButton("✖️ انصراف", callback_data="logout_all_cancel")
            ]
        ])
    )

# ============== File Handler ==============

_kashoob_lookups = asyncio.Semaphore(3)


def kashoob_forward_audio(message: Message):
    origin = getattr(message, "forward_origin", None)
    forwarded_chat = getattr(origin, "chat", None) or getattr(message, "forward_from_chat", None)
    if (getattr(forwarded_chat, "username", None) or "").casefold() != "kashoob_media":
        return None
    document = getattr(message, "document", None)
    return getattr(message, "audio", None) or (
        document if (getattr(document, "mime_type", None) or "").startswith("audio/") else None
    )


async def resolve_kashoob_forward(message: Message, audio) -> tuple[SourceLyrics | None, str]:
    caption = getattr(message, "caption", None)
    plain_caption = str(caption or "")
    links = re.findall(r'https://[^\s)<>"\']+', telegram_text_with_links(caption), flags=re.IGNORECASE)
    links.extend(
        entity.url for entity in (getattr(message, "caption_entities", None) or [])
        if getattr(entity, "url", None)
    )
    singer_tag = re.search(r"(?m)^[ \t]*🎙️?[ \t]*#([^\s#]+)", plain_caption)
    performer = singer_tag[1].replace("_", " ") if singer_tag else (getattr(audio, "performer", None) or "")
    caption_title = next(iter(plain_caption.strip().splitlines()), "")
    caption_title = caption_title.lstrip("🔉🔊🎧🎵🎶 ▶️▪️◾• ")
    title = (caption_title if singer_tag else "") or (getattr(audio, "title", None) or "").strip() or caption_title or track_title(
        getattr(audio, "file_name", None) or "", performer
    )
    try:
        async with asyncio.timeout(12):
            async with _kashoob_lookups:
                return await asyncio.to_thread(find_kashoob_lyrics, links, title, performer), performer
    except (OSError, ValueError):
        logger.debug("Kashoob lyrics lookup failed", exc_info=True)
        return None, performer


async def inbox_notice(client, message: Message, app_only: bool):
    if getattr(getattr(message, "chat", None), "id", None) != message.from_user.id:
        return
    try:
        if app_only:
            text = "بررسی فقط در اپ فعال است. برای تأیید، ویرایش یا لغو به «ورودی‌های ربات» برو."
        else:
            async with async_session() as db:
                result = await db.execute(
                    update(User).where(User.telegram_id == message.from_user.id, User.inbox_tip_count < 3)
                    .values(inbox_tip_count=User.inbox_tip_count + 1)
                )
                await db.commit()
                if not result.rowcount:
                    return
            text = "می‌توانی تأیید یا لغو را فقط در اپ انجام بدهی. در «ورودی‌های ربات» ← «مقصد و تأیید»، «تأیید و ویرایش فقط در اپ» را روشن کن."
        await temporary_group_notice(client, message, text, delay=7 if app_only else 14)
    except Exception:
        logger.warning("Could not deliver inbox reminder", exc_info=True)


async def app_review_only(message: Message) -> bool:
    if getattr(getattr(message, "chat", None), "id", None) != message.from_user.id:
        return False
    async with async_session() as db:
        return bool(await db.scalar(
            select(BotUserState.app_only_review).join(User, User.id == BotUserState.user_id)
            .where(User.telegram_id == message.from_user.id)
        ))


async def _handle_file_impl(client, message: Message, status_msg: Message | None, *, saving_user=None, show_editor=True, force_editor=False):
    """Handle uploaded files - forward to channel and save to DB."""
    # Get or create user
    saving_user = saving_user or message.from_user
    user = await get_or_create_user(
        saving_user.id,
        saving_user.username,
        saving_user.first_name,
        saving_user.last_name,
    )
    active_drawer_id = await get_active_drawer_id(saving_user.id)
    group_context = getattr(getattr(message, "chat", None), "id", None) != saving_user.id
    kashoob_audio = None
    if not group_context and not getattr(message, "guest_query_id", None) and settings.can_attach_kashoob_lyrics(saving_user.id):
        kashoob_audio = kashoob_forward_audio(message)
    if kashoob_audio is not None:
        show_editor = False
    if show_editor and not force_editor:
        show_editor = review_upload_modes.get(saving_user.id, True)
    review_pending = (status_msg is None or show_editor) and getattr(getattr(message, "chat", None), "id", None) == saving_user.id
    auto_saved_text = "✅ فایل در کمد ذخیره شد." if not group_context else "✅ پیام در کمد خودت ذخیره شد. برای تنظیم جزئیات، گفت‌وگوی خصوصی ربات را آغاز کن."
    caption_meta = parse_file_caption(None if kashoob_audio is not None else message.caption, user_tag_exclusions(user))
    requested_folder = str(caption_meta.get("folder") or "").strip()
    unresolved_folder = False
    if requested_folder:
        destination = await resolve_caption_folder(user.id, requested_folder)
        if destination is not None:
            active_drawer_id = destination.id
        else:
            unresolved_folder = True
    
    # Determine file type and extract metadata
    if kashoob_audio is not None:
        media = kashoob_audio
        file_type = "audio"
    elif getattr(message, "video", None):
        media = message.video
        file_type = "video"
    elif getattr(message, "audio", None):
        media = message.audio
        file_type = "audio"
    elif getattr(message, "voice", None):
        media = message.voice
        file_type = "audio"
    elif getattr(message, "animation", None):
        media = message.animation
        file_type = "video"
    elif getattr(message, "video_note", None):
        media = message.video_note
        file_type = "video"
    elif getattr(message, "document", None):
        media = message.document
        file_type = "image" if (media.mime_type or "").startswith("image/") else "document"
    elif getattr(message, "photo", None):
        media = message.photo.sizes[-1]
        file_type = "image"
    else:
        return

    # An explicit caption wins; otherwise the drawer chosen in the bot takes
    # precedence over the account-wide incoming routing preference.
    if active_drawer_id is None and (user.incoming_file_routing_json or "{}").strip() != "{}":
        async with async_session() as db:
            active_drawer_id = (await resolve_incoming_folder(db, user, file_type)).id
    
    try:
        kashoob_fields = {}
        if kashoob_audio is not None:
            source, performer = await resolve_kashoob_forward(message, kashoob_audio)
            kashoob_fields = {
                "custom_lyrics": source.text if source else None,
                "lyrics_source_url": source.url if source and source.text else None,
                "artist": performer.strip()[:512] or None,
            }
            auto_saved_text = (
                "✅ مداحی همراه متن و لینک کاشوب در کمد ذخیره شد." if source and source.text
                else "✅ مداحی بدون کپشن در کمد ذخیره شد. متن اجرای مطابق پیدا نشد؛ لینک را از جزئیات فایل اضافه کن."
            )
        # Telegram's file_unique_id is stable for the same media. Reuse the
        # stored message and create a lightweight library shortcut instead of
        # forwarding the bytes again.
        async with async_session() as db:
            duplicate = None if kashoob_audio is not None else (await db.execute(select(File).where(
                File.user_id == user.id, File.is_hidden.is_(False),
                File.file_unique_id == media.file_unique_id,
            ).order_by(File.id.asc()))).scalars().first()
            if duplicate is not None:
                if active_drawer_id is None:
                    active_drawer_id = (await ensure_default_folder(db, user.id)).id
                incoming_name = getattr(media, "file_name", None) or (
                    f"photo_{message.id}.jpg" if getattr(message, "photo", None)
                    else f"voice_{message.id}.ogg" if getattr(message, "voice", None)
                    else f"video_note_{message.id}.mp4" if getattr(message, "video_note", None)
                    else f"{file_type}_{message.id}"
                )
                explicit_title = str(caption_meta.get("title") or "").strip()
                if explicit_title:
                    extension = Path(incoming_name).suffix
                    incoming_name = explicit_title if not extension or explicit_title.lower().endswith(extension.lower()) else f"{explicit_title}{extension}"
                shortcut = File(activity_source="telegram",
                    user_id=user.id, folder_id=active_drawer_id,
                    is_hidden=review_pending, pending_review=review_pending,
                    file_id=duplicate.file_id, file_unique_id=duplicate.file_unique_id,
                    channel_message_id=duplicate.channel_message_id,
                    storage_channel_id=duplicate.storage_channel_id,
                    file_name=sanitize_filename(incoming_name),
                    description=caption_meta["description"],
                    search_text=duplicate.search_text, content_hash=duplicate.content_hash,
                    tags_json=json.dumps(caption_meta["tags"], ensure_ascii=False),
                    is_shortcut=True, file_size=duplicate.file_size,
                    mime_type=duplicate.mime_type, file_type=duplicate.file_type,
                    duration=duplicate.duration, width=duplicate.width, height=duplicate.height,
                    thumbnail_file_id=duplicate.thumbnail_file_id,
                    audio_variant_file_id=duplicate.audio_variant_file_id,
                    audio_variant_unique_id=duplicate.audio_variant_unique_id,
                    audio_variant_message_id=duplicate.audio_variant_message_id,
                    audio_variant_storage_channel_id=duplicate.audio_variant_storage_channel_id,
                    audio_variant_size=duplicate.audio_variant_size,
                    compatible_video_file_id=duplicate.compatible_video_file_id,
                    compatible_video_unique_id=duplicate.compatible_video_unique_id,
                    compatible_video_message_id=duplicate.compatible_video_message_id,
                    compatible_video_storage_channel_id=duplicate.compatible_video_storage_channel_id,
                    compatible_video_size=duplicate.compatible_video_size,
                )
                db.add(shortcut)
                await db.commit()
                await db.refresh(shortcut)
                if status_msg is None:
                    return shortcut
                if show_editor and group_context:
                    save_editor_group_context[shortcut.id] = True
                destination_warning = f"\n⚠️ کشوی «{escape_markdown(requested_folder)}» پیدا نشد." if unresolved_folder else ""
                await status_msg.edit(
                    (await save_editor_text(shortcut, db, group_context=group_context)) + destination_warning if show_editor else auto_saved_text,
                    reply_markup=post_upload_keyboard(shortcut, saving_user.id) if show_editor else None,
                )
                if not show_editor:
                    asyncio.create_task(delete_preview_later(client, status_msg.chat.id, status_msg.id, 12))
                return shortcut

        # Forward to storage channel
        target_channel_id = user.storage_channel_id or settings.telegram_storage_channel_id
        if kashoob_audio is not None:
            forwarded = await asyncio.wait_for(forward_to_storage_channel(message, target_channel_id, caption=""), timeout=120)
            telegram.mark_managed_storage_message(target_channel_id, forwarded.id)
        elif getattr(message, "guest_query_id", None):
            guest_media = next((getattr(message, field, None) for field in ("video", "audio", "voice", "animation", "video_note", "document", "photo") if getattr(message, field, None)), None)
            forwarded = await asyncio.wait_for(client.send_cached_media(target_channel_id, guest_media.file_id), timeout=120)
        else:
            forwarded = await asyncio.wait_for(forward_to_storage_channel(message, target_channel_id), timeout=120)
        stored_media = next((getattr(forwarded, field, None) for field in ("video", "audio", "voice", "animation", "video_note", "document") if getattr(forwarded, field, None)), None)
        if getattr(forwarded, "photo", None):
            stored_media = select_best_thumbnail(forwarded.photo.sizes)
        if stored_media is not None:
            media = stored_media
        
        # Extract file info
        raw_filename = getattr(media, "file_name", None) or (f"photo_{message.id}.jpg" if getattr(message, "photo", None) else f"voice_{message.id}.ogg" if getattr(message, "voice", None) else f"video_note_{message.id}.mp4" if getattr(message, "video_note", None) else f"{file_type}_{message.id}")
        explicit_title = str(caption_meta.get("title") or "").strip()
        if explicit_title:
            extension = Path(raw_filename).suffix
            raw_filename = explicit_title if not extension or explicit_title.lower().endswith(extension.lower()) else f"{explicit_title}{extension}"
        elif getattr(message, "video", None) and caption_meta.get("clean_caption"):
            caption_title = next((line.strip() for line in str(caption_meta["clean_caption"]).splitlines() if line.strip()), "")
            if caption_title:
                extension = Path(raw_filename).suffix or ".mp4"
                clean_title = caption_title[:240]
                raw_filename = clean_title if clean_title.lower().endswith(extension.lower()) else f"{clean_title}{extension}"
        file_info = {
            "file_id": media.file_id,
            "file_unique_id": media.file_unique_id,
            "file_name": sanitize_filename(raw_filename),
            "file_size": media.file_size,
            "mime_type": getattr(media, "mime_type", None) or ("image/jpeg" if getattr(message, "photo", None) else "audio/ogg" if getattr(message, "voice", None) else None),
            "duration": getattr(media, "duration", None),
            "width": getattr(media, "width", None),
            "height": getattr(media, "height", None),
            "thumbnail_file_id": media.file_id if getattr(message, "photo", None) else (select_best_thumbnail(getattr(media, "thumbs", None)).file_id if select_best_thumbnail(getattr(media, "thumbs", None)) else None),
            "description": caption_meta["description"],
            "tags_json": json.dumps(caption_meta["tags"], ensure_ascii=False),
        }

        # A server-wide template replaces service/bot signatures with stable,
        # admin-controlled metadata. Forwarded author data is preferred over
        # the bot account that happened to deliver the message.
        template_row = None
        if kashoob_audio is None:
            async with async_session() as db:
                template_row = await db.get(AppSetting, "caption_template_telegram")
        if template_row and template_row.value.strip():
            origin = getattr(message, "forward_from_chat", None) or getattr(message, "sender_chat", None) or getattr(message, "forward_from", None)
            author = getattr(origin, "title", None) or getattr(origin, "username", None) or getattr(origin, "first_name", None)
            file_info["description"] = render_link_caption(
                template_row.value, title=Path(file_info["file_name"]).stem,
                author=author, url=getattr(message, "link", None), platform="تلگرام",
                media_type={"video":"ویدیو","audio":"صدا","image":"عکس","document":"فایل"}.get(file_type,"فایل"),
                description=caption_meta.get("description") or caption_meta.get("clean_caption"),
            )
        
        # Save to database
        async with async_session() as db:
            if active_drawer_id is None:
                active_drawer_id = (await ensure_default_folder(db, user.id)).id
            file = File(activity_source="telegram",
                user_id=user.id,
                folder_id=active_drawer_id,
                is_hidden=review_pending, pending_review=review_pending,
                channel_message_id=forwarded.id,
                storage_channel_id=target_channel_id,
                file_type=file_type,
                **kashoob_fields,
                **file_info
            )
            db.add(file)
            await db.flush()
            if not (file.description or "").strip():
                file.description = (caption_meta.get("clean_caption") or "").strip()[:20_000] or None
            await db.commit()
            await db.refresh(file)
            if show_editor and group_context:
                save_editor_group_context[file.id] = True
        
        if status_msg is None:
            return file
        response = auto_saved_text
        if show_editor:
            async with async_session() as db:
                response = await save_editor_text(file, db, group_context=group_context)
        if unresolved_folder:
            response += f"\n⚠️ کشوی «{escape_markdown(requested_folder)}» پیدا نشد؛ مقصد فعلی استفاده شد."
        detail_back_targets[saving_user.id] = "files:0"
        await status_msg.edit(response if show_editor else auto_saved_text, reply_markup=post_upload_keyboard(file, saving_user.id) if show_editor else None)
        if not show_editor:
            asyncio.create_task(delete_preview_later(client, status_msg.chat.id, status_msg.id, 12))
        return file
        
    except Exception as e:
        logger.exception("Telegram upload failed for user %s: %s", saving_user.id, e)
        if status_msg is None:
            await reply_to_request(message, "❌ فایل ذخیره نشد؛ دوباره تلاش کن.")
        else:
            await status_msg.edit("❌ فایل ذخیره نشد؛ دوباره تلاش کن.")
        return None


@tg_client.on_message(filters.private & (filters.video | filters.audio | filters.voice | filters.document | filters.photo | filters.animation | filters.video_note), group=1)
async def handle_file(client, message: Message):
    """Queue bursts per user so every forwarded message is processed in order."""
    options = command_options(str(getattr(message, "caption", "") or ""))
    if options["command"] and not options["save_source"]:
        return
    if options["save_source"]:
        message.caption = options["source_caption"]
    silent = await app_review_only(message)
    if not silent:
        asyncio.create_task(acknowledge_request(client, message, "👀"))
    user_id = message.from_user.id
    queue = upload_message_queues.setdefault(user_id, asyncio.Queue())
    position = queue.qsize() + (1 if user_id in upload_workers else 0)
    status_msg = None if silent else await reply_to_request(message, await bot_message("file_save_queued", state="در صف ذخیره…" if position else "در حال ذخیره…"))
    await queue.put((client, message, status_msg))
    worker = upload_workers.get(user_id)
    if worker is None or worker.done():
        upload_workers[user_id] = asyncio.create_task(_process_upload_queue(user_id))


class GuestSaveStatus:
    """Edit the one guest response in Saved Messages without entering a bot DM."""

    def __init__(self, client, inline_message_id: str, chat_id: int):
        self.client = client
        self.inline_message_id = inline_message_id
        self.chat = type("GuestChat", (), {"id": chat_id})()
        self.id = 0

    async def edit(self, text: str, **kwargs):
        # Guest callbacks have a different delivery path, so keep this result
        # informational until the regular editor can be supported there.
        guest_text = text.replace("\n\nاز دکمه‌ها برای تنظیم همین مورد استفاده کن.", "\n\nبرای تنظیم کشو، تگ و توضیح از نسخهٔ وب استفاده کن.")
        await self.client.edit_inline_text(self.inline_message_id, guest_text)
        return self


async def answer_guest_save(client, message: Message, text: str) -> GuestSaveStatus:
    sent = await client.answer_guest_query(
        message.guest_query_id,
        InlineQueryResultArticle(
            title="ذخیره در کمد",
            input_message_content=InputTextMessageContent(text),
        ),
    )
    return GuestSaveStatus(client, sent.inline_message_id, message.chat.id)


async def save_command_status(client, message: Message, text: str) -> tuple[Message | GuestSaveStatus, bool]:
    """Use a message that supports the save editor's inline buttons."""
    if getattr(message, "guest_query_id", None):
        return await answer_guest_save(client, message, text), True
    if message.chat.id == message.from_user.id:
        return await reply_to_request(message, text), True
    try:
        return await client.send_message(message.from_user.id, text), True
    except Exception:
        return await reply_to_request(message, "برای دریافت دکمه‌های ذخیره، ابتدا گفت‌وگوی خصوصی ربات را آغاز کن. فایل بدون پنل ویرایش ذخیره می‌شود."), False


@tg_client.on_message(filters.guest_message_query_id(), group=-2)
async def save_from_saved_messages(client, message: Message):
    """Save a replied-to item supplied in a guest query from Saved Messages."""
    if not getattr(message, "guest_query_id", None) or not message.from_user:
        return
    if message.chat.id != message.from_user.id:
        return
    if not re.search(r"(?:^|\s)(?:/save|save|سیو)(?:\s|$)", message.text or "", re.IGNORECASE):
        return
    await save_replied_to_cabinet(client, message)
    message.stop_propagation()


@tg_client.on_message(filters.command("save") & (filters.group | filters.private), group=-1)
async def save_replied_to_cabinet(client, message: Message):
    """Copy a replied-to message into the requester's personal cabinet."""
    if not message.from_user:
        return
    async with async_session() as db:
        known_user = (await db.execute(select(User).where(User.telegram_id == message.from_user.id))).scalar_one_or_none()
    if ((known_user is not None and not known_user.is_active) or
            (settings.restrict_users and message.from_user.id not in settings.bootstrap_users and known_user is None)):
        await save_command_status(client, message, "اجازهٔ استفاده از این ربات را نداری.")
        return
    if getattr(message, "caption", None) and message.chat.id == message.from_user.id:
        # Group 1 accepts this attachment once, with the command stripped.
        return
    source = message.reply_to_message
    if source is None:
        await save_command_status(client, message, "روی پیام موردنظر ریپلای کن و `/save` را بفرست.")
        return
    media_fields = ("video", "audio", "voice", "animation", "video_note", "document", "photo")
    if any(getattr(source, field, None) for field in media_fields):
        status, private_panel = await save_command_status(client, message, "⏳ دارم پیام را به کمد خودت اضافه می‌کنم…")
        file = await _handle_file_impl(client, source, status, saving_user=message.from_user, show_editor=private_panel, force_editor=True)
        if file:
            async with async_session() as db:
                saved = await db.get(File, file.id)
                if private_panel:
                    await safe_edit(status, await save_editor_text(saved, db, group_context=message.chat.id != message.from_user.id), reply_markup=save_editor_keyboard(saved.id))
        return
    content = telegram_text_with_links(source.text or source.caption)
    if not content or not content.strip():
        await save_command_status(client, message, "این نوع پیام قابل ذخیره نیست.")
        return
    status, private_panel = await save_command_status(client, message, "⏳ دارم متن را به کمد خودت اضافه می‌کنم…")
    try:
        user = await get_or_create_user(message.from_user.id, message.from_user.username,
                                        message.from_user.first_name, message.from_user.last_name)
        target_channel = user.storage_channel_id or settings.telegram_storage_channel_id
        stored = await (client.send_message(target_channel, source.text or source.caption) if getattr(source, "guest_query_id", None) else forward_to_storage_channel(source, target_channel))
        caption_meta = parse_file_caption(source.text or source.caption, user_tag_exclusions(user))
        clean_content = str(caption_meta.get("clean_caption") or content).strip()
        active_drawer_id = await get_active_drawer_id(message.from_user.id)
        async with async_session() as db:
            if active_drawer_id is None:
                active_drawer_id = (await resolve_incoming_folder(db, user, "text")).id
            requested_folder = str(caption_meta.get("folder") or "").strip()
            if requested_folder:
                requested = await resolve_caption_folder(user.id, requested_folder)
                if requested:
                    active_drawer_id = requested.id
            title = sanitize_filename(str(caption_meta.get("title") or clean_content.splitlines()[0])[:80])
            file = File(activity_source="telegram",
                user_id=user.id, folder_id=active_drawer_id,
                channel_message_id=stored.id, storage_channel_id=target_channel,
                file_id=f"text:{stored.id}", file_unique_id=f"text:{stored.id}",
                file_name=title, description=caption_meta.get("description"),
                file_size=len(clean_content.encode("utf-8")), search_text=clean_content,
                tags_json=json.dumps(caption_meta.get("tags") or [], ensure_ascii=False),
                mime_type="text/plain; charset=utf-8", file_type="text",
            )
            db.add(file)
            await db.commit()
            await db.refresh(file)
            if private_panel and message.chat.id != message.from_user.id:
                save_editor_group_context[file.id] = True
            await safe_edit(status, await save_editor_text(file, db, group_context=message.chat.id != message.from_user.id) if private_panel else "✅ پیام در کمد خودت ذخیره شد. برای تنظیم جزئیات، گفت‌وگوی خصوصی ربات را آغاز کن.", reply_markup=save_editor_keyboard(file.id) if private_panel else None)
            if not private_panel:
                asyncio.create_task(delete_preview_later(client, status.chat.id, status.id, 12))
    except Exception:
        logger.exception("Reply save failed chat=%s user=%s", message.chat.id, message.from_user.id)
        await safe_edit(status, "❌ ذخیره انجام نشد؛ دوباره تلاش کن.")


async def _process_upload_queue(user_id: int) -> None:
    queue = upload_message_queues[user_id]
    batch_files: list[int] = []
    batch_panels: list[int] = []
    try:
        while True:
            try:
                client, message, status_msg = await asyncio.wait_for(queue.get(), timeout=20)
            except asyncio.TimeoutError:
                if queue.empty():
                    break
                continue
            try:
                logger.info("Processing queued Telegram media user=%s message=%s remaining=%s", user_id, message.id, queue.qsize())
                if status_msg is not None:
                    with contextlib.suppress(Exception):
                        await status_msg.edit("⏳ در حال ذخیره…")
                saved = await _handle_file_impl(client, message, status_msg)
                if saved is not None:
                    await inbox_notice(client, message, status_msg is None)
                if status_msg is not None and saved is not None and saved.pending_review:
                    batch_files.append(saved.id)
                    batch_panels.append(getattr(status_msg, "id", 0))
            except Exception as error:
                logger.exception("Telegram upload queue failed for user %s: %s", user_id, error)
                with contextlib.suppress(Exception):
                    if status_msg is None:
                        await reply_to_request(message, "❌ ذخیره نشد؛ دوباره بفرست.")
                    else:
                        await status_msg.edit("❌ ذخیره نشد؛ دوباره بفرست.")
            finally:
                queue.task_done()
            if queue.empty() and batch_files:
                await asyncio.sleep(1.2)
                if queue.empty():
                    if len(batch_files) > 1:
                        now = datetime.now(timezone.utc)
                        for expired_token, item in list(upload_batches.items()):
                            if item[3] <= now:
                                upload_batches.pop(expired_token, None)
                        token = secrets.token_urlsafe(8)
                        upload_batches[token] = (user_id, batch_files.copy(), batch_panels.copy(), now + timedelta(hours=1))
                        with contextlib.suppress(Exception):
                            await client.send_message(user_id, f"📦 {len(batch_files)} فایل ذخیره شد. تغییرات مشترک را اینجا اعمال کن.", reply_markup=upload_batch_keyboard(token))
                    batch_files.clear()
                    batch_panels.clear()
    finally:
        upload_workers.pop(user_id, None)
        if queue.empty():
            upload_message_queues.pop(user_id, None)
        else:
            upload_workers[user_id] = asyncio.create_task(_process_upload_queue(user_id))


async def import_personal_channel_post(message: Message) -> None:
    """Index a manual post from a user's configured personal storage channel."""
    await asyncio.sleep(5)  # Let normal app/bot uploads write their database row first.
    channel_id = message.chat.id
    if telegram.consume_managed_storage_message(channel_id, message.id):
        return
    async with async_session() as db:
        duplicate = (await db.execute(select(File.id).where(
            File.storage_channel_id == channel_id, File.channel_message_id == message.id,
        ))).scalar_one_or_none()
        if duplicate is not None:
            return
        candidates = (await db.execute(select(User).where(User.is_active.is_(True)))).scalars().all()
        owners = []
        for candidate in candidates:
            try:
                configured_channels = [int(value) for value in json.loads(candidate.storage_channels_json or "[]")]
            except (TypeError, ValueError):
                configured_channels = []
            if candidate.storage_channel_id == channel_id or channel_id in configured_channels:
                owners.append(candidate)
        if len(owners) != 1:
            return
        user = owners[0]
        caption_meta = parse_file_caption(
            getattr(message, "caption", None) or getattr(message, "text", None),
            user_tag_exclusions(user),
        )
        requested_folder = str(caption_meta.get("folder") or "").strip()
        folder = await resolve_caption_folder(user.id, requested_folder) if requested_folder else None
        if folder is None:
            tentative_type = "text" if message.text and not any(getattr(message, field, None) for field in ("video", "audio", "voice", "animation", "video_note", "document", "photo")) else "document"
            if tentative_type != "text":
                mime_hint = getattr(next((getattr(message, field, None) for field in ("video", "audio", "voice", "animation", "video_note", "document") if getattr(message, field, None)), None), "mime_type", "") or ""
                tentative_type = "video" if any(getattr(message, field, None) for field in ("video", "animation", "video_note")) else "audio" if any(getattr(message, field, None) for field in ("audio", "voice")) else "image" if getattr(message, "photo", None) or mime_hint.startswith("image/") else "document"
            folder = await resolve_incoming_folder(db, user, tentative_type)
        if message.text and not any(getattr(message, field, None) for field in ("video", "audio", "voice", "animation", "video_note", "document", "photo")):
            content = message.text.strip()
            if not content:
                return
            clean_content = str(caption_meta.get("clean_caption") or content).strip()
            title = sanitize_filename(str(caption_meta.get("title") or next((line.strip() for line in clean_content.splitlines() if line.strip()), "یادداشت"))[:80])
            record = File(activity_source="channel",
                user_id=user.id, folder_id=folder.id, channel_message_id=message.id, storage_channel_id=channel_id,
                file_id=f"text:{message.id}", file_unique_id=f"channel:{channel_id}:text:{message.id}",
                file_name=title, description=caption_meta.get("description"), file_size=len(clean_content.encode("utf-8")),
                search_text=clean_content, tags_json=json.dumps(caption_meta.get("tags") or [], ensure_ascii=False), mime_type="text/plain; charset=utf-8", file_type="text",
            )
        else:
            media = next((getattr(message, field, None) for field in ("video", "audio", "voice", "animation", "video_note", "document") if getattr(message, field, None)), None)
            is_photo = bool(getattr(message, "photo", None))
            if is_photo:
                media = select_best_thumbnail(message.photo.sizes)
            if media is None:
                return
            mime = getattr(media, "mime_type", None) or ("image/jpeg" if is_photo else "audio/ogg" if getattr(message, "voice", None) else None)
            file_type = "video" if any(getattr(message, field, None) for field in ("video", "animation", "video_note")) else "audio" if any(getattr(message, field, None) for field in ("audio", "voice")) else "image" if is_photo or (mime or "").startswith("image/") else "document"
            raw_name = getattr(media, "file_name", None) or f"{file_type}_{message.id}{'.jpg' if is_photo else '.ogg' if file_type == 'audio' else '.mp4' if file_type == 'video' else ''}"
            explicit_title = str(caption_meta.get("title") or "").strip()
            if explicit_title:
                extension = Path(raw_name).suffix
                raw_name = explicit_title if not extension or explicit_title.lower().endswith(extension.lower()) else f"{explicit_title}{extension}"
            record = File(activity_source="channel",
                user_id=user.id, folder_id=folder.id, channel_message_id=message.id, storage_channel_id=channel_id,
                file_id=media.file_id, file_unique_id=media.file_unique_id, file_name=sanitize_filename(raw_name),
                description=caption_meta.get("description"),
                tags_json=json.dumps(caption_meta.get("tags") or [], ensure_ascii=False),
                file_size=getattr(media, "file_size", 0) or 0, mime_type=mime, file_type=file_type,
                duration=getattr(media, "duration", None), width=getattr(media, "width", None), height=getattr(media, "height", None),
                artist=(getattr(media, "performer", None) or "").strip()[:512] or None,
                thumbnail_file_id=media.file_id if is_photo else (select_best_thumbnail(getattr(media, "thumbs", None)).file_id if select_best_thumbnail(getattr(media, "thumbs", None)) else None),
            )
        db.add(record)
        await db.flush()
        if record.file_type != "text" and not (record.description or "").strip():
            record.description = (caption_meta.get("clean_caption") or "").strip()[:20_000] or None
        await db.commit()
        logger.info("Indexed manual channel post channel=%s message=%s user=%s", channel_id, message.id, user.id)


@tg_client.on_message(filters.channel & (filters.text | filters.video | filters.audio | filters.voice | filters.document | filters.photo | filters.animation | filters.video_note), group=5)
async def handle_personal_channel_post(client, message: Message):
    """Automatically add manual posts from a configured personal channel."""
    if getattr(message, "outgoing", False) or getattr(getattr(message, "from_user", None), "is_self", False):
        return
    asyncio.create_task(import_personal_channel_post(message))


@tg_client.on_deleted_messages(group=5)
async def handle_deleted_storage_messages(client, messages):
    """Remove cabinet records when their source posts are deleted in Telegram."""
    grouped: dict[int, list[int]] = {}
    for message in messages or []:
        chat_id = getattr(getattr(message, "chat", None), "id", None)
        message_id = getattr(message, "id", None)
        if chat_id is None or message_id is None:
            continue
        if telegram.consume_managed_storage_deletion(chat_id, message_id):
            continue
        grouped.setdefault(int(chat_id), []).append(int(message_id))
    if not grouped:
        return
    async with async_session() as db:
        for channel_id, message_ids in grouped.items():
            removed = await purge_deleted_storage_messages(
                db,
                channel_id,
                message_ids,
                include_unassigned=channel_id == settings.telegram_storage_channel_id,
            )
            if removed:
                logger.info(
                    "Removed %d cabinet record(s) after Telegram deletion channel=%s messages=%s",
                    len(removed), channel_id, message_ids,
                )


@tg_client.on_message(filters.command("connect_here") & ~filters.private)
@react_to_request("🤝")
async def connect_current_chat(client, message: Message):
    """Connect a group/channel as a reusable Komod output destination."""
    if not message.from_user:
        await reply_to_request(message, await bot_message("group_admin_required"))
        return
    try:
        member = await client.get_chat_member(message.chat.id, message.from_user.id)
        status = str(getattr(member, "status", "")).lower()
        if not any(value in status for value in ("owner", "administrator")):
            await reply_to_request(message, await bot_message("group_owner_required"))
            return
    except Exception:
        await reply_to_request(message, await bot_message("group_access_check_failed"))
        return
    async with async_session() as db:
        owner = (await db.execute(select(User).where(
            User.telegram_id == message.from_user.id, User.is_active.is_(True)
        ))).scalar_one_or_none()
        if owner is None:
            await reply_to_request(message, await bot_message("group_connect_private_first"))
            return
        destination = (await db.execute(select(TelegramDestination).where(
            TelegramDestination.chat_id == message.chat.id,
        ).order_by(TelegramDestination.created_at.asc()))).scalars().first()
        group = await get_or_create_group_settings(db, message.chat.id, message.chat.title)
        approved = bool(group.approved)
        if destination is None:
            destination = TelegramDestination(
                user_id=owner.id, chat_id=message.chat.id,
                name=str(message.chat.title or "گفت‌وگوی تلگرام")[:120],
                chat_type=str(message.chat.type).split(".")[-1].lower(), enabled=approved,
            )
            db.add(destination)
        else:
            destination.name = str(message.chat.title or destination.name)[:120]
        await db.commit()
    await reply_to_request(message,
        await bot_message("group_connected" if approved else "group_approval_pending"),
        reply_markup=group_menu_keyboard(group_chat_id=message.chat.id) if approved else None,
    )


@tg_client.on_message(filters.regex(r"https?://(?:www\.)?(?:youtube\.com|youtu\.be|instagram\.com|pinterest\.com|pin\.it|castbox\.fm|d\.castbox\.fm)/"), group=-1)
async def handle_import_link(client, message: Message):
    """Queue supported social links without blocking the bot conversation."""
    matches = re.findall(
        r"https?://(?:www\.)?(?:youtube\.com|youtu\.be|instagram\.com|pinterest\.com|pin\.it|castbox\.fm|d\.castbox\.fm)/(?:(?!https?://|\s).)+",
        message.text or "",
        re.IGNORECASE,
    )
    matches = [normalize_castbox_url(url) if classify_import_url(url) == "castbox" else url for url in matches]
    if not matches:
        return
    destination_id = None
    notify_enabled = True
    if message.chat.type != enums.ChatType.PRIVATE:
        if not await is_connected_group(message.chat.id):
            return
        async with async_session() as db:
            destination = (await db.execute(select(TelegramDestination).where(
                TelegramDestination.chat_id == message.chat.id,
                TelegramDestination.enabled.is_(True),
            ))).scalars().first()
            if destination is None:
                return
            user = await db.get(User, destination.user_id)
            group_preferences = await db.get(TelegramGroupSettings, message.chat.id)
            notify_enabled = bool(group_preferences.link_notify_enabled) if group_preferences else True
            global_notify = await db.get(AppSetting, "telegram_link_notifications_enabled")
            if global_notify is not None and global_notify.value.strip().lower() in {"0", "false", "off"}:
                notify_enabled = False
            destination_id = destination.id
        if user is None or not user.is_active:
            return
    else:
        user = await get_or_create_user(message.from_user.id, message.from_user.username, message.from_user.first_name, message.from_user.last_name)
        await load_user_ui_state(message.from_user.id)
        notify_enabled = link_notify_modes.get(message.from_user.id, True)
        async with async_session() as db:
            global_notify = await db.get(AppSetting, "telegram_link_notifications_enabled")
        if global_notify is not None and global_notify.value.strip().lower() in {"0", "false", "off"}:
            notify_enabled = False
    if not link_importer.available:
        await reply_to_request(message, await bot_message("link_service_unavailable"))
        message.stop_propagation()
        return
    youtube_matches = [url for url in matches if "youtu" in url.lower()]
    if youtube_matches:
        token = secrets.token_urlsafe(8)
        pending_link_quality[token] = {
            "created_at": datetime.now(timezone.utc),
            "matches": matches,
            "user_id": user.id,
            "telegram_id": user.telegram_id,
            "destination_id": destination_id,
            "request_message_id": message.id,
            "chat_id": message.chat.id,
            "is_group_import": destination_id is not None,
            "delivery_mode": "telegram" if destination_id is not None else link_delivery_modes.get(message.from_user.id, "both"),
            "notify_enabled": notify_enabled,
        }
        prompt = await reply_to_request(
            message,
            "🎬 کیفیت دریافت یوتیوب را انتخاب کن:\nبرای چند لینک یوتیوب، این انتخاب روی همه اعمال می‌شود.",
            reply_markup=youtube_quality_keyboard(token),
        )
        asyncio.create_task(delete_preview_later(client, prompt.chat.id, prompt.id, 120))
        message.stop_propagation()
        return
    count = to_persian_digits(str(len(matches)))
    asyncio.create_task(acknowledge_link_request(client, message))
    status_message = await reply_to_request(message, await bot_message("link_queued", count=count, queue_note=""))
    if message.chat.type in {enums.ChatType.GROUP, enums.ChatType.SUPERGROUP} and message.from_user:
        async with async_session() as db:
            try:
                await consume_group_quota(
                    db, chat_id=message.chat.id, telegram_user_id=message.from_user.id,
                    operation="link", amount=len(matches), title=message.chat.title,
                )
            except ValueError as error:
                await safe_edit(status_message, f"⛔ {error}")
                asyncio.create_task(delete_preview_later(client, status_message.chat.id, status_message.id, 30))
                message.stop_propagation()
                return
    try:
        positions: list[int] = []
        if destination_id is None:
            await load_user_ui_state(message.from_user.id)
        is_group_import = destination_id is not None
        delivery_mode = "telegram" if is_group_import else link_delivery_modes.get(message.from_user.id, "both")
        batch_id = None if is_group_import else uuid.uuid4().hex
        job_ids: list[str] = []
        detected_titles: list[str] = []
        for raw_url in matches:
            url = raw_url.rstrip(".,;!?)]}>'\"")
            title, author = await castbox_bot_metadata(url)
            job = ImportJob(
                url=url, user_id=user.id, telegram_id=user.telegram_id, folder_id=None,
                notify=notify_enabled and is_group_import, notification_chat_id=message.chat.id if is_group_import else None,
                request_message_id=message.id, requester_telegram_id=message.from_user.id,
                visible_to_user=not is_group_import,
                default_folder=not is_group_import,
                save_to_library=delivery_mode != "telegram",
                send_to_telegram=delivery_mode != "library",
                destination_ids=[destination_id] if destination_id is not None else [],
                title=title, author=author, batch_id=batch_id,
            )
            positions.append(await link_importer.enqueue(job))
            job_ids.append(job.id)
            if title:
                detected_titles.append(title)
        if batch_id:
            from .link_batch_reports import create_batch_report
            await create_batch_report(batch_id, user.id, user.telegram_id, job_ids, [])
        first_position = min(positions) if positions else 1
        queue_note = f" · شروع از نوبت {to_persian_digits(str(first_position))}" if first_position > 1 else ""
        queued_text = await bot_message("link_queued", count=count, queue_note=queue_note)
        if len(matches) == 1 and detected_titles:
            queued_text += f"\n📝 {escape_markdown(detected_titles[0][:150])}"
        await safe_edit(status_message, queued_text)
        asyncio.create_task(delete_preview_later(client, status_message.chat.id, status_message.id, 30))
    except Exception as error:
        logger.exception("Could not enqueue link import: %s", error)
        await safe_edit(status_message, await bot_message("link_enqueue_failed"))
        asyncio.create_task(delete_preview_later(client, status_message.chat.id, status_message.id, 30))
    message.stop_propagation()


@tg_client.on_message(filters.private & filters.text & ~filters.regex(r"^/"), group=-3)
async def handle_private_stt_prompt(client, message: Message):
    pending = pending_private_stt_prompts.get(message.from_user.id)
    if pending is None:
        return
    source_message_id, output_mode, expires_at, options = pending
    pending_private_stt_prompts.pop(message.from_user.id, None)
    if datetime.now(timezone.utc) >= expires_at:
        await reply_to_request(message, "⏱ زمان واردکردن پرامپت تمام شد؛ دوباره `/stt` را بفرست.")
        message.stop_propagation()
        return
    prompt_text = str(message.text or "").strip()
    try:
        source_message = await client.get_messages(message.chat.id, source_message_id)
        if not source_message:
            raise RuntimeError("source message unavailable")
        await stt_command(
            client, message, source_message=source_message,
            explicit_prompt="" if prompt_text in {"-", "—"} else prompt_text,
            explicit_output_mode=output_mode, explicit_options=options,
        )
    except Exception as error:
        logger.exception("Pending private STT prompt failed user=%s: %s", message.from_user.id, error)
        await reply_to_request(message, "❌ فایل اصلی یا پرامپت در دسترس نبود؛ دوباره `/stt` را بفرست.")
    message.stop_propagation()


@tg_client.on_message(filters.private & filters.text & ~filters.regex(r"^/"))
async def handle_text_note(client, message: Message):
    """Save ordinary text messages as notes in the same library."""
    if message.chat.id in pending_input_chats:
        return
    plain_content = str(message.text or "")
    content = telegram_text_with_links(message.text)
    if not plain_content.strip():
        return
    silent = await app_review_only(message)
    if not silent:
        asyncio.create_task(acknowledge_request(client, message, "✍️"))
    user = await get_or_create_user(
        message.from_user.id, message.from_user.username,
        message.from_user.first_name, message.from_user.last_name,
    )
    active_drawer_id = await get_active_drawer_id(message.from_user.id)
    review_pending = silent or review_upload_modes.get(message.from_user.id, True)
    try:
        target_channel_id = user.storage_channel_id or settings.telegram_storage_channel_id
        stored = await forward_to_storage_channel(message, target_channel_id)
        title = sanitize_filename(plain_content.strip().splitlines()[0][:80])
        async with async_session() as db:
            if active_drawer_id is None:
                active_drawer_id = (await resolve_incoming_folder(db, user, "text")).id
            note = File(activity_source="telegram",
                user_id=user.id, folder_id=active_drawer_id, channel_message_id=stored.id, storage_channel_id=target_channel_id,
                is_hidden=review_pending, pending_review=review_pending,
                file_id=f"text:{stored.id}", file_unique_id=f"text:{stored.id}",
                file_name=title, file_size=len(content.encode("utf-8")),
                search_text=content, mime_type="text/plain; charset=utf-8", file_type="text",
            )
            db.add(note)
            await db.commit()
            await db.refresh(note)
        await inbox_notice(client, message, silent)
        if silent:
            return
        detail_back_targets[message.from_user.id] = "files:0"
        async with async_session() as db:
            panel_text = await save_editor_text(note, db)
        await reply_to_request(message,
            panel_text if review_pending else "✅ متن به‌صورت خودکار در کمد ذخیره شد.",
            reply_markup=post_upload_keyboard(note, message.from_user.id) if review_pending else None,
        )
    except Exception as error:
        logger.exception("Telegram text upload failed for user %s: %s", message.from_user.id, error)
        await reply_to_request(message, "❌ متن ذخیره نشد؛ دوباره تلاش کن.")


# ============== Callback Query Handlers ==============

@tg_client.on_message((filters.group | filters.private) & filters.text & ~filters.regex(r"^/"), group=-4)
async def handle_save_editor_input(client, message: Message):
    if not message.from_user:
        return
    batch_pending = pending_batch_description.get(message.from_user.id)
    if batch_pending and message.chat.id == message.from_user.id:
        token, prompt_id, panel_id, expires_at = batch_pending
        pending_batch_description.pop(message.from_user.id, None)
        batch = upload_batches.get(token)
        if datetime.now(timezone.utc) >= expires_at or not batch or batch[0] != message.from_user.id:
            await reply_to_request(message, "زمان ویرایش گروهی تمام شد؛ دوباره از دکمهٔ توضیح استفاده کن.")
        elif len((message.text or "").strip()) > 1024:
            await reply_to_request(message, "توضیح باید حداکثر ۱۰۲۴ نویسه باشد.")
        else:
            async with async_session() as db:
                files = (await db.execute(select(File).where(File.id.in_(batch[1]), File.pending_review.is_(True), File.user_id == (select(User.id).where(User.telegram_id == message.from_user.id).scalar_subquery())))).scalars().all()
                for file in files:
                    file.description = (message.text or "").strip() or None
                await db.commit()
            with contextlib.suppress(Exception):
                await client.edit_message_text(message.chat.id, panel_id, f"📝 توضیح {len(files)} فایل به‌روزرسانی شد.", reply_markup=upload_batch_keyboard(token))
            asyncio.create_task(delete_preview_later(client, message.chat.id, prompt_id, 5))
        message.stop_propagation()
        return
    key = (message.chat.id, message.from_user.id)
    pending = pending_save_edits.get(key)
    if pending is None:
        return
    file_id, field, prompt_id, panel_id, expires_at = pending
    if message.chat.id != message.from_user.id and getattr(message.reply_to_message, "id", None) != prompt_id:
        return
    pending_save_edits.pop(key, None)
    if datetime.now(timezone.utc) >= expires_at:
        await reply_to_request(message, "⏱ زمان ویرایش تمام شد؛ دوباره دکمه را بزن.")
        message.stop_propagation()
        return
    value = (message.text or "").strip()
    if field == "tags":
        tags = [] if value in {"-", "—"} else [tag.lstrip("#").strip() for tag in re.split(r"[,،\s]+", value)]
        tags = list(dict.fromkeys(tag for tag in tags if tag))[:20]
        if any(len(tag) > 64 for tag in tags):
            await reply_to_request(message, "هر تگ باید حداکثر ۶۴ نویسه باشد.")
            message.stop_propagation()
            return
    elif field == "name":
        if not value or len(value) > 255 or sanitize_filename(value) != value:
            await reply_to_request(message, "نام فایل باید ۱ تا ۲۵۵ نویسه باشد و نباید نویسه‌های نامعتبر یا مسیر داشته باشد.")
            message.stop_propagation()
            return
    else:
        if len(value) > 1024:
            await reply_to_request(message, "توضیح باید حداکثر ۱۰۲۴ نویسه باشد.")
            message.stop_propagation()
            return
    async with async_session() as db:
        file = (await db.execute(owned_file(file_id, message.from_user.id))).scalar_one_or_none()
        if file:
            if field == "tags":
                file.tags_json = json.dumps(tags, ensure_ascii=False)
            elif field == "name":
                file.file_name = value
            else:
                file.description = None if value in {"-", "—"} else value
            await db.commit()
            await db.refresh(file)
            panel_text = await save_editor_text(file, db, group_context=save_editor_group_context.get(file_id, message.chat.id != message.from_user.id))
        else:
            panel_text = None
    if panel_text:
        with contextlib.suppress(Exception):
            await client.edit_message_text(message.chat.id, panel_id, panel_text, reply_markup=save_editor_keyboard(file_id))
        asyncio.create_task(delete_preview_later(client, message.chat.id, prompt_id, 5))
        if message.chat.id != message.from_user.id:
            asyncio.create_task(delete_preview_later(client, message.chat.id, message.id, 5))
    message.stop_propagation()

@tg_client.on_callback_query()
async def handle_callback(client, callback: CallbackQuery):
    """Handle inline button callbacks."""
    data = callback.data
    if data.startswith("clear_chat:"):
        if not callback.message or callback.message.chat.id != callback.from_user.id:
            await callback.answer("فقط در گفت‌وگوی خصوصی خودت.", show_alert=True)
            return
        await callback.answer()
        if data == "clear_chat:ask":
            await clear_command(client, callback.message)
        elif data == "clear_chat:cancel":
            await safe_delete(callback.message)
        elif data == "clear_chat:confirm":
            result = await clear_private_chat(client, callback.from_user.id, through=callback.message.id)
            if result["waiting"]:
                await client.send_message(callback.from_user.id,
                    "فایل‌های در حال تبدیل باقی ماندند. پس از پایان تبدیل دوباره /clear را بفرست.")
            if result["failed"]:
                await client.send_message(callback.from_user.id,
                    f"حذف {to_persian_digits(str(result['failed']))} پیام انجام نشد. دوباره /clear را امتحان کن.")
        return
    if data.startswith("savebatch:"):
        _, action, token = data.split(":", 2)
        batch = upload_batches.get(token)
        if not batch or batch[0] != callback.from_user.id or datetime.now(timezone.utc) >= batch[3]:
            await callback.answer("این گروه فایل دیگر در دسترس نیست.", show_alert=True)
            return
        if action == "description":
            prompt = await callback.message.reply("توضیحی را که باید برای همهٔ این فایل‌ها ثبت شود بفرست.")
            pending_batch_description[callback.from_user.id] = (token, prompt.id, callback.message.id, datetime.now(timezone.utc) + timedelta(minutes=5))
        elif action in {"cleartags", "cleardescription"}:
            async with async_session() as db:
                files = (await db.execute(select(File).where(File.id.in_(batch[1]), File.pending_review.is_(True), File.user_id == (select(User.id).where(User.telegram_id == callback.from_user.id).scalar_subquery())))).scalars().all()
                for file in files:
                    if action == "cleartags":
                        file.tags_json = "[]"
                    else:
                        file.description = None
                await db.commit()
            await safe_edit(callback.message, f"✅ {'تگ‌ها' if action == 'cleartags' else 'توضیحات'}ی {len(files)} فایل پاک شد.", reply_markup=upload_batch_keyboard(token))
        elif action == "done":
            async with async_session() as db:
                files = (await db.execute(select(File).where(File.id.in_(batch[1]), File.pending_review.is_(True), File.user_id == (select(User.id).where(User.telegram_id == callback.from_user.id).scalar_subquery())))).scalars().all()
                for file in files:
                    file.is_hidden = False
                    file.pending_review = False
                await db.commit()
                panel_texts = {file.id: await save_editor_text(file, db) for file in files}
            upload_batches.pop(token, None)
            for file_id, panel_id in zip(batch[1], batch[2]):
                if not panel_id or file_id not in panel_texts:
                    continue
                with contextlib.suppress(Exception):
                    await client.edit_message_text(callback.message.chat.id, panel_id, panel_texts[file_id], reply_markup=None)
            await safe_edit(callback.message, "✅ بررسی همهٔ فایل‌ها تمام شد.", reply_markup=None)
        await callback.answer()
        return
    if data.startswith("saveedit:"):
        parts = data.split(":")
        action, file_id = parts[1], int(parts[2])
        async with async_session() as db:
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
            if not file:
                await callback.answer("این مورد در کمد شما نیست.", show_alert=True)
                return
            if not file.is_hidden and "آمادهٔ بررسی" in str(getattr(callback.message, "text", "")):
                await safe_edit(callback.message, await save_editor_text(file, db), reply_markup=None)
                await callback.answer("قبلاً تأیید شده است.")
                return
            owner = await db.get(User, file.user_id)
            if owner is None or not owner.is_active:
                await callback.answer("اجازهٔ ویرایش این مورد را نداری.", show_alert=True)
                return
            if action in {"folder", "to", "panel", "done", "cancel", "confirmcancel", "cleartags", "cleardescription"}:
                pending_save_edits.pop((callback.message.chat.id, callback.from_user.id), None)
            if action == "cancel":
                await safe_edit(callback.message, f"✖️ ذخیرهٔ «{display_filename(file.file_name)}» لغو شود؟\nفایل از کمد و فضای ذخیره‌سازی حذف می‌شود.", reply_markup=InlineKeyboardMarkup([
                    [InlineKeyboardButton("🗑️ بله، لغو و حذف", callback_data=f"saveedit:confirmcancel:{file_id}", style=enums.ButtonStyle.DANGER)],
                    [InlineKeyboardButton("↩️ بازگشت به ذخیره", callback_data=f"saveedit:panel:{file_id}")],
                ]))
            elif action == "confirmcancel":
                messages = await unreferenced_storage_messages(db, [file])
                for channel_id, message_ids in messages.items():
                    if not await delete_from_storage_channel(message_ids, channel_id):
                        await callback.answer("حذف فایل از فضای ذخیره‌سازی انجام نشد؛ دوباره تلاش کن.", show_alert=True)
                        return
                for channel_id, message_ids in (await unreferenced_audio_variant_messages(db, [file])).items():
                    await delete_from_storage_channel(message_ids, channel_id)
                await db.delete(file)
                await db.commit()
                save_editor_group_context.pop(file_id, None)
                await safe_edit(callback.message, "✖️ ذخیره لغو شد و فایل از کمد حذف شد.", reply_markup=None)
            elif action in {"cleartags", "cleardescription"}:
                if action == "cleartags":
                    file.tags_json = "[]"
                else:
                    file.description = None
                await db.commit()
                await safe_edit(callback.message, await save_editor_text(file, db, group_context=save_editor_group_context.get(file_id, callback.message.chat.id != callback.from_user.id)), reply_markup=save_editor_keyboard(file_id))
            elif action == "folder":
                page = int(parts[3]) if len(parts) > 3 else 0
                folders = (await db.execute(select(Folder).where(
                    Folder.user_id == owner.id, Folder.is_hidden.is_(False)
                ).order_by(Folder.name, Folder.id))).scalars().all()
                page = min(max(page, 0), max(0, (len(folders) - 1) // PAGE_SIZE))
                rows = [[InlineKeyboardButton(f"{'✅ ' if folder.id == file.folder_id else '🗃️ '}{folder.name[:35]}",
                                             callback_data=f"saveedit:to:{file_id}:{folder.id}")]
                        for folder in folders[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]]
                if len(folders) > PAGE_SIZE:
                    rows.append(pagination_row(f"saveedit:folder:{file_id}", page, len(folders)))
                rows.append([InlineKeyboardButton("📦 ریشهٔ کمد", callback_data=f"saveedit:to:{file_id}:0")])
                rows.append([InlineKeyboardButton("↩️ بازگشت", callback_data=f"saveedit:panel:{file_id}")])
                await safe_edit(callback.message, "🗃️ **محل ذخیره**\n📁 کشوی دلخواهت را انتخاب کن.", reply_markup=InlineKeyboardMarkup(rows))
            elif action == "to":
                folder_id = int(parts[3])
                if folder_id:
                    folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
                    if not folder:
                        await callback.answer("کشو پیدا نشد.", show_alert=True)
                        return
                file.folder_id = folder_id or None
                await db.commit()
                await safe_edit(callback.message, await save_editor_text(file, db, group_context=save_editor_group_context.get(file_id, callback.message.chat.id != callback.from_user.id)), reply_markup=save_editor_keyboard(file_id))
            elif action in {"tags", "description", "name"}:
                prompt = await callback.message.reply(
                    "🏷️ تگ‌ها را با فاصله یا ویرگول بفرست.\n🧹 برای حذف همهٔ تگ‌ها، فقط «-» را بفرست.\n↩️ در گروه روی همین پیام ریپلای کن."
                    if action == "tags" else f"✏️ نام فعلی: {display_filename(file.file_name)}\nنام جدید را با پسوند فایل بفرست.\n↩️ در گروه روی همین پیام ریپلای کن."
                    if action == "name" else "📝 توضیح تازه را بفرست.\n🧹 برای حذف توضیح، فقط «-» را بفرست.\n↩️ در گروه روی همین پیام ریپلای کن."
                )
                pending_save_edits[(callback.message.chat.id, callback.from_user.id)] = (
                    file_id, action, prompt.id, callback.message.id, datetime.now(timezone.utc) + timedelta(minutes=5)
                )
            elif action == "panel":
                await safe_edit(callback.message, await save_editor_text(file, db, group_context=save_editor_group_context.get(file_id, callback.message.chat.id != callback.from_user.id)), reply_markup=save_editor_keyboard(file_id))
            elif action == "done":
                pending_save_edits.pop((callback.message.chat.id, callback.from_user.id), None)
                file.is_hidden = False
                file.pending_review = False
                await db.commit()
                await safe_edit(callback.message, await save_editor_text(file, db, group_context=save_editor_group_context.pop(file_id, callback.message.chat.id != callback.from_user.id)), reply_markup=None)
        await callback.answer()
        return
    if data.startswith("link_retry:"):
        job_id = data.partition(":")[2]
        async with async_session() as db:
            previous = await db.get(ProcessingJob, job_id)
            payload = json.loads(previous.payload_json) if previous and previous.kind == "link" else {}
        requester = int(payload.get("requester_telegram_id") or payload.get("telegram_id") or 0)
        target_chat = int(payload.get("notification_chat_id") or payload.get("telegram_id") or 0)
        if (previous is None or previous.kind != "link" or previous.state != "error"
                or classify_import_url(str(payload.get("url") or "")) not in {"youtube", "instagram"}
                or requester != callback.from_user.id or target_chat != callback.message.chat.id):
            await callback.answer("این تلاش مجدد برای شما در دسترس نیست.", show_alert=True)
            return
        if job_id in claimed_link_retries:
            await callback.answer("این لینک قبلاً دوباره به صف رفته است.", show_alert=True)
            return
        claimed_link_retries.add(job_id)
        try:
            is_group_import = target_chat < 0
            batch_id = None if is_group_import else uuid.uuid4().hex
            job = ImportJob(
                url=str(payload["url"]), user_id=int(payload["user_id"]),
                telegram_id=int(payload["telegram_id"]), folder_id=payload.get("folder_id"),
                quality=str(payload.get("quality") or "480"),
                notify=bool(payload.get("notify", True)) and is_group_import,
                notification_chat_id=payload.get("notification_chat_id"),
                request_message_id=payload.get("request_message_id"),
                requester_telegram_id=requester,
                visible_to_user=bool(payload.get("visible_to_user", True)),
                default_folder=bool(payload.get("default_folder", False)),
                save_to_library=bool(payload.get("save_to_library", True)),
                send_to_telegram=bool(payload.get("send_to_telegram", False)),
                destination_ids=[int(value) for value in payload.get("destination_ids", [])],
                title=payload.get("title"), author=payload.get("author"), batch_id=batch_id,
            )
            await link_importer.enqueue(job)
            if batch_id:
                from .link_batch_reports import create_batch_report
                await create_batch_report(batch_id, job.user_id, job.telegram_id, [job.id], [])
            await callback.answer("لینک دوباره به صف اضافه شد.")
            await safe_edit(callback.message, "🔄 لینک دوباره به صف اضافه شد؛ نتیجه در گزارش افزودن با لینک می‌آید.")
        except Exception:
            claimed_link_retries.discard(job_id)
            logger.exception("Could not retry Telegram link job %s", job_id)
            await callback.answer("ثبت تلاش مجدد انجام نشد؛ کمی بعد دوباره بزن.", show_alert=True)
        return
    if data.startswith("link_quality:"):
        try:
            _, token, quality = data.split(":", 2)
        except ValueError:
            await callback.answer("این انتخاب معتبر نیست.", show_alert=True)
            return
        valid_qualities = {value for _, value in YOUTUBE_QUALITY_OPTIONS}
        pending = pending_link_quality.pop(token, None)
        if quality not in valid_qualities or pending is None:
            await callback.answer("این درخواست منقضی شده؛ لینک را دوباره بفرست.", show_alert=True)
            return
        if callback.from_user.id != pending["telegram_id"] or callback.message.chat.id != pending["chat_id"]:
            await callback.answer("این انتخاب برای درخواست شما نیست.", show_alert=True)
            return
        if datetime.now(timezone.utc) - pending["created_at"] > timedelta(minutes=2):
            await callback.answer("زمان انتخاب کیفیت تمام شده؛ لینک را دوباره بفرست.", show_alert=True)
            return
        try:
            await callback.answer("✅ انتخاب شد؛ دریافت لینک شروع شد.")
            await safe_edit(callback.message, "⏳ لینک دریافت شد و در حال ثبت در صف است…")
            is_group_import = bool(pending["is_group_import"])
            if is_group_import:
                async with async_session() as db:
                    await consume_group_quota(
                        db, chat_id=pending["chat_id"], telegram_user_id=callback.from_user.id,
                        operation="link", amount=len(pending["matches"]),
                        title=callback.message.chat.title,
                    )
            else:
                await load_user_ui_state(callback.from_user.id)
            delivery_mode = pending["delivery_mode"]
            positions: list[int] = []
            batch_id = None if is_group_import else uuid.uuid4().hex
            job_ids: list[str] = []
            detected_titles: list[str] = []
            for raw_url in pending["matches"]:
                url = raw_url.rstrip(".,;!?)]}>'\"")
                selected_quality = quality if "youtu" in url.lower() else "auto"
                title, author = await castbox_bot_metadata(url)
                job = ImportJob(
                    url=url, user_id=pending["user_id"], telegram_id=pending["telegram_id"], folder_id=None,
                    quality=selected_quality, notify=bool(pending.get("notify_enabled", True)) and is_group_import,
                    notification_chat_id=pending["chat_id"] if is_group_import else None,
                    request_message_id=pending["request_message_id"], requester_telegram_id=callback.from_user.id, visible_to_user=not is_group_import,
                    default_folder=not is_group_import, save_to_library=delivery_mode != "telegram",
                    send_to_telegram=delivery_mode != "library",
                    destination_ids=[pending["destination_id"]] if pending["destination_id"] is not None else [],
                    title=title, author=author, batch_id=batch_id,
                )
                positions.append(await link_importer.enqueue(job))
                job_ids.append(job.id)
                if title:
                    detected_titles.append(title)
            if batch_id:
                from .link_batch_reports import create_batch_report
                await create_batch_report(batch_id, pending["user_id"], pending["telegram_id"], job_ids, [])
            first_position = min(positions) if positions else 1
            count = to_persian_digits(str(len(pending["matches"])))
            queue_note = f" · شروع از نوبت {to_persian_digits(str(first_position))}" if first_position > 1 else ""
            queued_text = await bot_message("link_queued", count=count, queue_note=queue_note)
            if len(pending["matches"]) == 1 and detected_titles:
                queued_text += f"\n📝 {escape_markdown(detected_titles[0][:150])}"
            await safe_edit(callback.message, queued_text)
            asyncio.create_task(delete_preview_later(client, callback.message.chat.id, callback.message.id, 30))
        except ValueError as error:
            await safe_edit(callback.message, f"⛔ {error}")
            asyncio.create_task(delete_preview_later(client, callback.message.chat.id, callback.message.id, 30))
        except Exception:
            logger.exception("Could not enqueue selected-quality link import")
            await safe_edit(callback.message, await bot_message("link_enqueue_failed"))
            asyncio.create_task(delete_preview_later(client, callback.message.chat.id, callback.message.id, 30))
        return
    async with async_session() as db:
        known_user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
    group_settings_callback = data.startswith((
        "grpq:", "grpquota:", "grpvoice:", "grpmanage:", "grpmenu:",
        "gccfg:", "gcmembers:", "gcmember:",
        "gplaylists", "gplaylist", "gpl", "gpcabinet", "gcfile", "gcplay", "gcremove",
    ))
    if ((known_user is not None and not known_user.is_active) or
            (settings.restrict_users and callback.from_user.id not in settings.bootstrap_users and known_user is None and not group_settings_callback)):
        await callback.answer("اجازهٔ استفاده از این ربات رو نداری.", show_alert=True)
        return
    await load_user_ui_state(callback.from_user.id)

    # Old bot versions rendered management controls inside the group. If one of
    # those stale buttons is pressed, move the manager to a private panel before
    # reading or changing any sensitive setting.
    if data.startswith(("grpq:", "grpquota:", "grpvoice:", "grpmanage:", "gccfg:", "gcmembers:", "gcmember:")):
        callback_chat_type = str(getattr(callback.message.chat, "type", "")).lower()
        if "private" not in callback_chat_type:
            try:
                group_chat_id = int(data.split(":", 2)[1])
            except (TypeError, ValueError, IndexError):
                await callback.answer("این درخواست معتبر نیست.", show_alert=True)
                return
            if not await is_connected_group(group_chat_id) or not await is_group_manager(
                client, group_chat_id, callback.from_user.id,
            ):
                await callback.answer("این بخش فقط برای مدیرهای همان گروه است.", show_alert=True)
                return
            try:
                if data.startswith(("gccfg:", "gcmembers:", "gcmember:")):
                    await send_group_cabinet_settings_panel(client, group_chat_id, callback.from_user)
                else:
                    await send_group_settings_panel(
                        client,
                        callback.message,
                        group_chat_id,
                        callback.from_user.id,
                        callback.message.chat.title,
                    )
                with contextlib.suppress(Exception):
                    await callback.message.delete()
                await callback.answer("مدیریت در پیوی فرستاده شد.", show_alert=True)
            except Exception:
                await callback.answer("اول ربات را در پیوی Start کن، سپس دوباره بزن.", show_alert=True)
            return

    if data.startswith("grpq:"):
        try:
            _, chat_id_raw, operation, scope, delta_raw = data.split(":", 4)
            group_chat_id = int(chat_id_raw)
        except (ValueError, TypeError):
            await callback.answer("این تنظیم معتبر نیست.", show_alert=True)
            return
        if not await is_connected_group(group_chat_id):
            await callback.answer("این گروه دیگر به کمد متصل نیست.", show_alert=True)
            return
        if not await is_group_manager(client, group_chat_id, callback.from_user.id):
            await callback.answer("فقط مدیرهای این گروه می‌توانند تنظیمات را تغییر دهند.", show_alert=True)
            return
        try:
            if operation not in {"tts", "stt", "link"} or scope not in {"toggle", "group", "member"}:
                raise ValueError
            async with async_session() as db:
                group = await get_or_create_group_settings(db, group_chat_id)
                if scope == "toggle":
                    field = f"{operation}_enabled"
                    setattr(group, field, not getattr(group, field))
                else:
                    field = f"{operation}_daily_limit" if scope == "group" else f"member_{operation}_daily_limit"
                    setattr(group, field, max(0, min(100000, int(getattr(group, field)) + int(delta_raw))))
                await db.commit()
            view = await group_settings_view(
                group_chat_id,
                callback.from_user.id,
                back_to_group_menu=callback.message.chat.id == group_chat_id,
            ) if scope == "toggle" else await group_quota_view(group_chat_id, operation)
            await callback.message.edit_text(**view)
            await callback.answer("تنظیمات گروه ذخیره شد.")
        except (ValueError, TypeError):
            await callback.answer("این تنظیم معتبر نیست.", show_alert=True)

    elif data.startswith("grpquota:"):
        try:
            _, chat_id_raw, operation = data.split(":", 2)
            group_chat_id = int(chat_id_raw)
        except (ValueError, TypeError):
            await callback.answer("این تنظیم معتبر نیست.", show_alert=True)
            return
        if not await is_group_manager(client, group_chat_id, callback.from_user.id):
            await callback.answer("فقط مدیرهای این گروه می‌توانند سهمیه‌ها را ببینند.", show_alert=True)
            return
        if operation == "menu":
            await callback.message.edit_text(**group_quota_menu_view(group_chat_id))
        elif operation == "back":
            await callback.message.edit_text(**(await group_settings_view(
                group_chat_id,
                callback.from_user.id,
                back_to_group_menu=callback.message.chat.id == group_chat_id,
            )))
        elif operation in {"tts", "stt", "link"}:
            await callback.message.edit_text(**(await group_quota_view(group_chat_id, operation)))
        else:
            await callback.answer("این سهمیه معتبر نیست.", show_alert=True)
            return
        await callback.answer()

    elif data.startswith("grpvoice:"):
        try:
            _,chat_id_raw,voice=data.split(":",2); group_chat_id=int(chat_id_raw)
        except (ValueError,TypeError):
            await callback.answer("این تنظیم معتبر نیست.",show_alert=True); return
        if not await is_group_manager(client, group_chat_id, callback.from_user.id):
            await callback.answer("فقط مدیرهای این گروه می‌توانند گوینده را تغییر دهند.",show_alert=True); return
        if voice=="menu":
            rows=[]
            for index in range(0,len(VOICE_OPTIONS),2):
                rows.append([InlineKeyboardButton(item["label"].split(" · ")[0],callback_data=f"grpvoice:{group_chat_id}:{item['value']}") for item in VOICE_OPTIONS[index:index+2]])
            rows.append([InlineKeyboardButton("↩️ تنظیمات گروه",callback_data=f"grpvoice:{group_chat_id}:back")])
            await callback.message.edit_text("🎤 گوینده پیش‌فرض این گروه را انتخاب کن:",reply_markup=InlineKeyboardMarkup(rows)); await callback.answer(); return
        if voice=="back":
            await callback.message.edit_text(**(await group_settings_view(
                group_chat_id,
                callback.from_user.id,
                back_to_group_menu=callback.message.chat.id == group_chat_id,
            ))); await callback.answer(); return
        if voice not in {item["value"] for item in VOICE_OPTIONS}:
            await callback.answer("این گوینده معتبر نیست.",show_alert=True); return
        async with async_session() as db: await set_group_voice(db,group_chat_id,voice)
        await callback.message.edit_text(**(await group_settings_view(
            group_chat_id,
            callback.from_user.id,
            back_to_group_menu=callback.message.chat.id == group_chat_id,
        )))
        await callback.answer("گوینده گروه ذخیره شد.")

    elif data.startswith("grpmanage:"):
        try:
            group_chat_id = int(data.split(":", 1)[1])
        except (TypeError, ValueError):
            await callback.answer("این درخواست معتبر نیست.", show_alert=True)
            return
        if not await is_connected_group(group_chat_id):
            await callback.answer("اتصال این گروه فعال نیست.", show_alert=True)
            return
        if not await is_group_manager(client, group_chat_id, callback.from_user.id):
            await callback.answer("این بخش فقط برای مدیرهای همان گروه است.", show_alert=True)
            return
        await callback.message.edit_text(**(await group_settings_view(
            group_chat_id,
            callback.from_user.id,
        )))
        await callback.answer()

    elif data.startswith("gccfg:"):
        try:
            _, chat_id_raw, action = data.split(":", 2)
            group_chat_id = int(chat_id_raw)
        except (TypeError, ValueError):
            await callback.answer("این درخواست معتبر نیست.", show_alert=True)
            return
        if not await is_connected_group(group_chat_id):
            await callback.answer("اتصال این گروه فعال نیست.", show_alert=True)
            return
        if not await is_group_manager(client, group_chat_id, callback.from_user.id):
            await callback.answer("این بخش فقط برای مدیرهای همان گروه است.", show_alert=True)
            return
        if action == "home":
            await callback.message.edit_text(**(await group_cabinet_settings_view(group_chat_id, callback.from_user)))
            await callback.answer()
            return
        if action == "disconnect_confirm":
            await callback.message.edit_text(
                "📣 اتصال کانال ذخیره‌سازی قطع شود؟\nفایل‌های قبلی پاک نمی‌شوند؛ فایل‌های تازه از فضای پیش‌فرض استفاده می‌کنند.",
                reply_markup=InlineKeyboardMarkup([
                    [InlineKeyboardButton(
                        "قطع اتصال", callback_data=f"gccfg:{group_chat_id}:disconnect",
                        style=enums.ButtonStyle.DANGER,
                    )],
                    [InlineKeyboardButton("↩️ انصراف", callback_data=f"gccfg:{group_chat_id}:home")],
                ]),
            )
            await callback.answer()
            return
        if action == "disconnect":
            async with async_session() as db:
                cabinet = await get_or_create_group_cabinet(db, group_chat_id, title="کمد گروه")
                cabinet.storage_channel_id = None
                await db.commit()
            await callback.message.edit_text(**(await group_cabinet_settings_view(
                group_chat_id, callback.from_user, "✅ اتصال کانال قطع شد.",
            )))
            await callback.answer("ذخیره شد.")
            return
        if action == "web_unavailable":
            await callback.answer("نسخه وب روی این سرویس با HTTPS تنظیم نشده؛ تنظیمات بومی ربات فعال است.", show_alert=True)
            return
        if action not in {"title", "channel"}:
            await callback.answer("این گزینه معتبر نیست.", show_alert=True)
            return
        pending_input_chats.add(callback.message.chat.id)
        prompt_text = (
            "✏️ نام تازه کمد گروه را بفرست."
            if action == "title" else
            "📣 یک پیام از کانال مقصد فوروارد کن، یا @username / شناسه عددی کانال را بفرست.\n\n"
            "ربات باید در آن کانال مدیر و دارای اجازه ارسال پیام باشد."
        )
        prompt = await callback.message.reply(prompt_text, reply_markup=input_keyboard())
        await callback.answer("منتظر ورودی شما هستم.")
        reply = None
        notice = None
        try:
            reply, input_action = await wait_for_input(client, callback.message.chat.id)
            if input_action == "cancel" or reply is None:
                return
            if action == "title":
                value = str(getattr(reply, "text", None) or getattr(reply, "caption", None) or "").strip()[:255]
                if not value:
                    notice = "❌ نام کمد نمی‌تواند خالی باشد."
                else:
                    async with async_session() as db:
                        cabinet = await get_or_create_group_cabinet(db, group_chat_id, title=value)
                        cabinet.title = value
                        await db.commit()
                    notice = "✅ نام کمد گروه ذخیره شد."
            else:
                identifier = group_storage_identifier(reply)
                if identifier is None:
                    notice = "❌ کانال از این پیام تشخیص داده نشد؛ @username، شناسه عددی یا یک پیام فورواردشده بفرست."
                else:
                    try:
                        channel_id, channel_title = await resolve_group_storage_channel(client, identifier)
                        async with async_session() as db:
                            cabinet = await get_or_create_group_cabinet(db, group_chat_id, title="کمد گروه")
                            cabinet.storage_channel_id = channel_id
                            await db.commit()
                        notice = f"✅ کانال «{channel_title}» برای ذخیره فایل‌های تازه متصل شد."
                    except ValueError as error:
                        notice = f"❌ {error}"
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)
            await callback.message.edit_text(**(await group_cabinet_settings_view(
                group_chat_id, callback.from_user, notice,
            )))

    elif data.startswith("gcmembers:"):
        try:
            _, chat_id_raw, page_raw = data.split(":", 2)
            group_chat_id, page = int(chat_id_raw), int(page_raw)
        except (TypeError, ValueError):
            await callback.answer("این درخواست معتبر نیست.", show_alert=True)
            return
        if not await is_connected_group(group_chat_id) or not await is_group_manager(client, group_chat_id, callback.from_user.id):
            await callback.answer("این بخش فقط برای مدیرهای همان گروه است.", show_alert=True)
            return
        await callback.message.edit_text(**(await group_cabinet_members_view(group_chat_id, callback.from_user, page)))
        await callback.answer()

    elif data.startswith("gcmember:"):
        try:
            _, chat_id_raw, action, target_raw, page_raw = data.split(":", 4)
            group_chat_id, page = int(chat_id_raw), int(page_raw)
        except (TypeError, ValueError):
            await callback.answer("این درخواست معتبر نیست.", show_alert=True)
            return
        if not await is_connected_group(group_chat_id) or not await is_group_manager(client, group_chat_id, callback.from_user.id):
            await callback.answer("این بخش فقط برای مدیرهای همان گروه است.", show_alert=True)
            return
        if action == "add":
            role = target_raw
            if role not in {"editor", "viewer"}:
                await callback.answer("این نقش معتبر نیست.", show_alert=True)
                return
            pending_input_chats.add(callback.message.chat.id)
            prompt = await callback.message.reply(
                "👤 @username، شناسه عددی یا یک پیام فورواردشده از عضو همین گروه را بفرست.",
                reply_markup=input_keyboard(),
            )
            await callback.answer("منتظر مشخصات عضو هستم.")
            reply = None
            try:
                reply, input_action = await wait_for_input(client, callback.message.chat.id)
                if input_action == "cancel" or reply is None:
                    return
                identifier = group_member_identifier(reply)
                try:
                    if identifier is None:
                        raise ValueError("عضو از این پیام تشخیص داده نشد.")
                    name = await set_native_group_cabinet_member(client, group_chat_id, identifier, role)
                    await callback.message.reply(f"✅ دسترسی {name} ذخیره شد.")
                except ValueError as error:
                    await callback.message.reply(f"❌ {error}")
            finally:
                pending_input_chats.discard(callback.message.chat.id)
                await safe_delete(prompt)
                await safe_delete(reply)
                await callback.message.edit_text(**(await group_cabinet_members_view(group_chat_id, callback.from_user, page)))
            return
        try:
            target_user_id = int(target_raw)
        except ValueError:
            await callback.answer("عضو انتخاب‌شده معتبر نیست.", show_alert=True)
            return
        if action == "open":
            await callback.message.edit_text(**(await group_cabinet_member_view(
                group_chat_id, callback.from_user, target_user_id, page,
            )))
            await callback.answer()
            return
        if action in {"role_editor", "role_viewer"}:
            role = action.removeprefix("role_")
            async with async_session() as db:
                cabinet = await get_or_create_group_cabinet(db, group_chat_id, title="کمد گروه")
                membership = (await db.execute(select(GroupCabinetMember).where(
                    GroupCabinetMember.cabinet_id == cabinet.id,
                    GroupCabinetMember.user_id == target_user_id,
                ))).scalar_one_or_none()
                if membership is None or membership.role == "owner":
                    await callback.answer("این دسترسی قابل تغییر نیست.", show_alert=True)
                    return
                membership.role = role
                await db.commit()
            await callback.message.edit_text(**(await group_cabinet_member_view(
                group_chat_id, callback.from_user, target_user_id, page,
            )))
            await callback.answer("نقش عضو ذخیره شد.")
            return
        if action == "remove_confirm":
            await callback.message.edit_text(
                "دسترسی این عضو به کمد گروه حذف شود؟",
                reply_markup=InlineKeyboardMarkup([
                    [InlineKeyboardButton(
                        "حذف دسترسی", callback_data=f"gcmember:{group_chat_id}:remove:{target_user_id}:{page}",
                        style=enums.ButtonStyle.DANGER,
                    )],
                    [InlineKeyboardButton("↩️ انصراف", callback_data=f"gcmember:{group_chat_id}:open:{target_user_id}:{page}")],
                ]),
            )
            await callback.answer()
            return
        if action == "remove":
            async with async_session() as db:
                cabinet = await get_or_create_group_cabinet(db, group_chat_id, title="کمد گروه")
                membership = (await db.execute(select(GroupCabinetMember).where(
                    GroupCabinetMember.cabinet_id == cabinet.id,
                    GroupCabinetMember.user_id == target_user_id,
                ))).scalar_one_or_none()
                if membership is None or membership.role == "owner":
                    await callback.answer("این دسترسی قابل حذف نیست.", show_alert=True)
                    return
                await db.delete(membership)
                await db.commit()
            await callback.message.edit_text(**(await group_cabinet_members_view(group_chat_id, callback.from_user, page)))
            await callback.answer("دسترسی حذف شد.")
            return
        await callback.answer("این عملیات معتبر نیست.", show_alert=True)

    elif data.startswith("grpmenu:"):
        action = data.split(":", 1)[1]
        group_chat_id = callback.message.chat.id
        if not await is_connected_group(group_chat_id):
            await callback.answer("این گروه هنوز تأیید نشده یا اتصال آن متوقف است.", show_alert=True)
            return
        if action == "home":
            pending_group_actions.pop((group_chat_id, callback.from_user.id), None)
            await callback.message.edit_text(group_menu_text(), reply_markup=group_menu_keyboard(group_chat_id=group_chat_id))
            await callback.answer()
        elif action == "cancel":
            pending_group_actions.pop((group_chat_id, callback.from_user.id), None)
            await callback.answer("عملیات لغو شد.")
        elif action in {"tts", "stt", "link"}:
            prompt = {
                "tts": "حالا متن را بفرست؛ فقط درخواست خودت ثبت می‌شود.",
                "stt": "حالا صدا یا ویدیو را بفرست؛ فقط درخواست خودت ثبت می‌شود.",
                "link": "حالا لینک یوتیوب، اینستاگرام یا پینترست را بفرست.",
            }[action]
            pending_group_actions[(group_chat_id, callback.from_user.id)] = (
                action,
                datetime.now(timezone.utc) + timedelta(minutes=2),
            )
            await callback.answer(prompt, show_alert=True)
        elif action == "cabinet":
            await callback.answer("در حال بازکردن کمد گروه…")
            try:
                await render_group_cabinet(callback.message, group_chat_id, actor=callback.from_user)
            except Exception as error:
                tracking_code = secrets.token_hex(4)
                logger.exception(
                    "Could not open group cabinet code=%s chat=%s user=%s: %s",
                    tracking_code, group_chat_id, callback.from_user.id, error,
                )
                await temporary_group_notice(
                    client, callback.message,
                    f"کمد گروه باز نشد. دوباره تلاش کن. کد پیگیری: `{tracking_code}`",
                )
        elif action == "cabinet_settings":
            if not await is_group_manager(client, group_chat_id, callback.from_user.id):
                await callback.answer("این بخش فقط برای مدیرهای گروه است.", show_alert=True)
                return
            await callback.answer("در حال فرستادن تنظیمات کمد…")
            try:
                await send_group_cabinet_settings_panel(client, group_chat_id, callback.from_user)
            except Exception as error:
                logger.exception(
                    "Could not render native cabinet settings chat=%s user=%s: %s",
                    group_chat_id, callback.from_user.id, error,
                )
                try:
                    fallback = await send_group_settings_fallback(client, callback.message, group_chat_id)
                    asyncio.create_task(delete_preview_later(client, fallback.chat.id, fallback.id, 20))
                except Exception as fallback_error:
                    tracking_code = secrets.token_hex(4)
                    logger.exception(
                        "Cabinet settings callback fallback failed code=%s chat=%s user=%s: %s",
                        tracking_code, group_chat_id, callback.from_user.id, fallback_error,
                    )
                    await temporary_group_notice(
                        client, callback.message,
                        f"تنظیمات کمد باز نشد. کد پیگیری: `{tracking_code}`",
                    )
        elif action == "private":
            await callback.answer(
                "روی فایل ریپلای کن و /sendto @username یا /privatelink @username را بفرست.",
                show_alert=True,
            )
        elif action == "playlists":
            await callback.answer("در حال بازکردن پلی‌لیست‌ها…")
            await render_group_playlists(callback.message, group_chat_id)
        elif action == "guide":
            pending_group_actions.pop((group_chat_id, callback.from_user.id), None)
            await callback.answer(
                "/save را روی هر پیام ریپلای کن تا در کمد خودت ذخیره شود. سپس کشو، تگ و توضیح را انتخاب کن. /tts روی متن و /stt روی صوت هم در دسترس‌اند.",
                show_alert=True,
            )
        elif action == "usage":
            if not await is_group_manager(client, group_chat_id, callback.from_user.id):
                await callback.answer("گزارش کامل فقط برای مدیرهای گروه است.", show_alert=True)
                return
            try:
                await client.send_message(callback.from_user.id, **(await group_usage_view(group_chat_id)))
                await callback.answer("گزارش در پیوی فرستاده شد.", show_alert=True)
            except Exception:
                await callback.answer("اول ربات را در پیوی Start کن، سپس دوباره بزن.", show_alert=True)
        elif action == "settings":
            if not await is_group_manager(client, group_chat_id, callback.from_user.id):
                await callback.answer("این بخش فقط برای مدیرهای گروه است.", show_alert=True)
                return
            await callback.answer("در حال فرستادن پنل خصوصی…")
            try:
                await send_group_settings_panel(
                    client,
                    callback.message,
                    group_chat_id,
                    callback.from_user.id,
                    callback.message.chat.title,
                )
            except Exception as error:
                logger.exception("Could not render group settings chat=%s user=%s: %s", group_chat_id, callback.from_user.id, error)
                try:
                    fallback = await send_group_settings_fallback(client, callback.message, group_chat_id)
                    asyncio.create_task(delete_preview_later(client, fallback.chat.id, fallback.id, 20))
                except Exception as fallback_error:
                    tracking_code = secrets.token_hex(4)
                    logger.exception(
                        "Group settings callback fallback failed code=%s chat=%s user=%s: %s",
                        tracking_code,
                        group_chat_id,
                        callback.from_user.id,
                        fallback_error,
                    )
                    await temporary_group_notice(
                        client, callback.message,
                        f"مدیریت باز نشد. کد پیگیری: `{tracking_code}`",
                    )
        else:
            await callback.answer()

    elif data.startswith("input_action:"):
        action = data.split(":", 1)[1]
        queue = input_action_queues.get(callback.message.chat.id)
        if queue is None:
            await callback.answer("این عملیات دیگه فعال نیست.", show_alert=True)
            return
        if queue.empty():
            queue.put_nowait(action)
        await callback.answer("عملیات لغو شد." if action == "cancel" else "توضیحات پاک می‌شه.")

    elif data == "tts_menu:voices":
        rows = []
        for index in range(0, len(VOICE_OPTIONS), 2):
            rows.append([InlineKeyboardButton(item["label"].split(" · ")[0], callback_data=f"tts_voice:{item['value']}") for item in VOICE_OPTIONS[index:index + 2]])
        rows.append([InlineKeyboardButton("↩️ تنظیمات صدا", callback_data="tts_menu:home")])
        await callback.message.edit_text("🎤 گوینده را انتخاب کن:", reply_markup=InlineKeyboardMarkup(rows))
        await callback.answer()

    elif data == "tts_menu:speed":
        await callback.message.edit_text("⏱ سرعت خواندن را انتخاب کن:", reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton("۰٫۸×", callback_data="tts_speed:0.8"), InlineKeyboardButton("۱×", callback_data="tts_speed:1"), InlineKeyboardButton("۱٫۲×", callback_data="tts_speed:1.2")],
            [InlineKeyboardButton("۱٫۵×", callback_data="tts_speed:1.5"), InlineKeyboardButton("۲×", callback_data="tts_speed:2")],
            [InlineKeyboardButton("↩️ تنظیمات صدا", callback_data="tts_menu:home")],
        ]))
        await callback.answer()

    elif data == "tts_menu:output":
        await callback.message.edit_text("📤 خروجی ربات کجا برود؟", reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton("🗄️ ذخیره در کمد", callback_data="tts_output:save")],
            [InlineKeyboardButton("📨 فقط تلگرام", callback_data="tts_output:telegram")],
            [InlineKeyboardButton("↩️ تنظیمات صدا", callback_data="tts_menu:home")],
        ]))
        await callback.answer()

    elif data == "tts_menu:gender":
        await callback.message.edit_text("👤 جنس صدا را انتخاب کن:", reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton("همه", callback_data="tts_gender:all"), InlineKeyboardButton("زن", callback_data="tts_gender:female"), InlineKeyboardButton("مرد", callback_data="tts_gender:male")],
            [InlineKeyboardButton("↩️ تنظیمات صدا", callback_data="tts_menu:home")],
        ]))
        await callback.answer()

    elif data == "tts_menu:pitch":
        await callback.message.edit_text("🎚 زیر و بمی صدا را انتخاب کن:", reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton("همه", callback_data="tts_pitch:all"), InlineKeyboardButton("بم", callback_data="tts_pitch:low")],
            [InlineKeyboardButton("متعادل", callback_data="tts_pitch:medium"), InlineKeyboardButton("زیر", callback_data="tts_pitch:high")],
            [InlineKeyboardButton("↩️ تنظیمات صدا", callback_data="tts_menu:home")],
        ]))
        await callback.answer()

    elif data == "tts_menu:usecase":
        options = [
            ("عمومی", "general"), ("کتاب صوتی", "audiobook"), ("پادکست", "podcast"), ("داستان", "story"),
            ("آموزشی", "education"), ("خبری", "news"), ("تبلیغاتی", "advertising"), ("دسترس‌پذیری", "accessibility"),
        ]
        rows = [[InlineKeyboardButton(label, callback_data=f"tts_usecase:{value}") for label, value in options[index:index + 2]] for index in range(0, len(options), 2)]
        rows.append([InlineKeyboardButton("↩️ تنظیمات صدا", callback_data="tts_menu:home")])
        await callback.message.edit_text("🎯 کاربرد صدا را انتخاب کن:", reply_markup=InlineKeyboardMarkup(rows))
        await callback.answer()

    elif data == "tts_menu:home":
        async with async_session() as db:
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
        if user is None:
            await callback.answer("اول /start رو بفرست.", show_alert=True)
        else:
            await callback.message.edit_text(**tts_bot_settings_view(load_tts_settings(user)))
            await callback.answer()

    elif data.startswith(("tts_voice:", "tts_speed:", "tts_output:", "tts_gender:", "tts_pitch:", "tts_usecase:", "tts_auto:")):
        kind, selected = data.split(":", 1)
        async with async_session() as db:
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
            if user is None:
                await callback.answer("اول /start رو بفرست.", show_alert=True)
                return
            preferences = load_tts_settings(user)
            if kind == "tts_voice" and selected in {item["value"] for item in VOICE_OPTIONS}:
                preferences["voice"] = selected
            elif kind == "tts_speed" and selected in {"0.8", "1", "1.2", "1.5", "2"}:
                preferences["speed"] = float(selected)
            elif kind == "tts_output" and selected in {"save", "telegram"}:
                preferences["bot_output_mode"] = selected
            elif kind == "tts_gender" and selected in {"all", "female", "male"}:
                preferences["gender"] = selected
            elif kind == "tts_pitch" and selected in {"all", "low", "medium", "high"}:
                preferences["pitch"] = selected
            elif kind == "tts_usecase" and selected in {"general", "audiobook", "podcast", "story", "education", "news", "advertising", "accessibility"}:
                preferences["use_case"] = selected
            elif kind == "tts_auto" and selected == "toggle":
                preferences["auto_expression"] = not preferences.get("auto_expression", True)
            else:
                await callback.answer("این گزینه معتبر نیست.", show_alert=True)
                return
            user.tts_settings_json = json.dumps(preferences, ensure_ascii=False)
            await db.commit()
        await callback.message.edit_text(**tts_bot_settings_view(preferences))
        await callback.answer("ذخیره شد.")

    elif data.startswith("tts_style:"):
        selected = data.split(":", 1)[1]
        presets = {
            "natural": ("طبیعی، گرم و واضح", "general", "طبیعی"),
            "calm": ("آرام، نرم و صمیمی", "general", "آرام"),
            "energetic": ("پرانرژی، سرزنده و هیجان‌انگیز", "advertising", "پرانرژی"),
            "formal": ("رسمی، دقیق و شمرده", "news", "رسمی"),
            "story": ("داستانی، احساسی و تصویرساز", "story", "داستانی"),
            "podcast": ("صمیمی، روان و مناسب پادکست", "podcast", "پادکست"),
        }
        preset = presets.get(selected)
        if preset is None:
            await callback.answer("این لحن پیدا نشد.", show_alert=True)
            return
        async with async_session() as db:
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
            if user is None:
                await callback.answer("اول /start رو بفرست.", show_alert=True)
                return
            preferences = load_tts_settings(user)
            preferences.update(style=preset[0], use_case=preset[1])
            user.tts_settings_json = json.dumps(preferences, ensure_ascii=False)
            await db.commit()
        await callback.message.edit_text(**tts_bot_settings_view(preferences))
        await callback.answer(f"لحن {preset[2]} انتخاب شد.")

    elif data == "bot_quick_tools":
        await render_bot_quick_tools(callback.message)
        await callback.answer()

    elif data == "bot_settings":
        await render_bot_settings(callback.message, callback.from_user.id)
        await callback.answer()

    elif data == "bot_toggle_file_actions":
        show_file_actions[callback.from_user.id] = not show_file_actions.get(callback.from_user.id, True)
        await persist_user_ui_state(callback.from_user.id)
        await render_bot_settings(callback.message, callback.from_user.id)
        await callback.answer("ذخیره شد.")

    elif data == "bot_toggle_review_uploads":
        await load_user_ui_state(callback.from_user.id)
        review_upload_modes[callback.from_user.id] = not review_upload_modes.get(callback.from_user.id, True)
        await persist_user_ui_state(callback.from_user.id)
        await render_bot_settings(callback.message, callback.from_user.id)
        await callback.answer("شیوهٔ نمایش فایل‌های تازه ذخیره شد.")

    elif data == "bot_toggle_stt_prompt":
        await load_user_ui_state(callback.from_user.id)
        stt_ask_prompt_modes[callback.from_user.id] = not stt_ask_prompt_modes.get(callback.from_user.id, False)
        await persist_user_ui_state(callback.from_user.id)
        await render_bot_settings(callback.message, callback.from_user.id)
        await callback.answer("تنظیم پرامپت ذخیره شد.")

    elif data == "bot_toggle_link_notify":
        await load_user_ui_state(callback.from_user.id)
        link_notify_modes[callback.from_user.id] = not link_notify_modes.get(callback.from_user.id, True)
        await persist_user_ui_state(callback.from_user.id)
        await render_bot_settings(callback.message, callback.from_user.id)
        await callback.answer("تنظیم پیام پایان ذخیره شد.")

    elif data == "bot_cycle_link_delivery":
        modes = ["both", "library", "telegram"]
        current = link_delivery_modes.get(callback.from_user.id, "both")
        link_delivery_modes[callback.from_user.id] = modes[(modes.index(current) + 1) % len(modes)] if current in modes else "both"
        await persist_user_ui_state(callback.from_user.id)
        await render_bot_settings(callback.message, callback.from_user.id)
        await callback.answer("ذخیره شد.")

    elif data.startswith("bot_link_delivery:"):
        mode = data.split(":", 1)[1]
        if mode not in {"both", "library", "telegram"}:
            await callback.answer("انتخاب معتبر نیست.", show_alert=True)
        else:
            link_delivery_modes[callback.from_user.id] = mode
            await persist_user_ui_state(callback.from_user.id)
            await render_bot_settings(callback.message, callback.from_user.id)
            await callback.answer("ذخیره شد.")

    elif data == "stt_start":
        pending_stt_modes.pop(callback.from_user.id, None)
        pending_stt_inline_prompts.pop(callback.from_user.id, None)
        await callback.message.edit_text(
            "📝 **استخراج متن**\nاول مشخص کن خروجی کجا بماند.",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("فقط همین‌جا", callback_data="stt_mode:temporary"),
                 InlineKeyboardButton("ذخیره در کمد", callback_data="stt_mode:save")],
                [InlineKeyboardButton("↩️ منوی اصلی", callback_data="home")],
            ]),
        )
        await callback.answer()

    elif data.startswith("stt_mode:"):
        mode = data.split(":", 1)[1]
        pending_stt_modes[callback.from_user.id] = "temporary" if mode == "temporary" else "save"
        selected_temporary = mode == "temporary"
        await callback.message.edit_text(
            "🎙️ حالا صدا یا ویدیو را بفرست.\nخود فایل ورودی در کمد ذخیره نمی‌شود.",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton(f"{'✓ ' if selected_temporary else ''}فقط همین‌جا", callback_data="stt_mode:temporary"),
                 InlineKeyboardButton(f"{'✓ ' if not selected_temporary else ''}ذخیره در کمد", callback_data="stt_mode:save")],
                [InlineKeyboardButton("لغو", callback_data="home")],
            ]),
        )
        await callback.answer("حالت انتخاب شد")

    elif data == "noop":
        await callback.answer()

    elif data.startswith("storage_target:"):
        parts = data.split(":")
        if len(parts) >= 3:
            await render_storage_target(callback.message, callback.from_user.id, int(parts[1]) or None, int(parts[2]))
        else:
            await render_storage_target(callback.message, callback.from_user.id, None, int(parts[1]))
        await callback.answer()

    elif data.startswith("storage_set:"):
        folder_id = int(data.split(":", 1)[1])
        async with async_session() as db:
            folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
        if folder is None:
            await callback.answer("این کشو پیدا نشد.", show_alert=True)
            return
        await set_upload_drawer(callback.from_user.id, folder.id)
        await render_storage_target(callback.message, callback.from_user.id, folder.parent_id, 0)
        await callback.answer(f"فایل‌های بعدی داخل «{folder.name[:32]}» ذخیره می‌شن.")

    elif data == "gpcabinet:0" or data.startswith("gpcabinet:"):
        if "private" in str(getattr(callback.message.chat, "type", "")).lower():
            await callback.answer("کمد گروه فقط داخل همان گروه در دسترس است.", show_alert=True)
            return
        await render_group_cabinet(
            callback.message, callback.message.chat.id, int(data.split(":")[1]), actor=callback.from_user,
        )
        await callback.answer()

    elif data == "gpcabinet_add":
        if "private" in str(getattr(callback.message.chat, "type", "")).lower():
            await callback.answer("افزودن فایل به کمد گروه باید داخل همان گروه انجام شود.", show_alert=True)
            return
        manager = await is_group_manager(client, callback.message.chat.id, callback.from_user.id)
        actor = await get_or_create_user(
            callback.from_user.id, callback.from_user.username,
            callback.from_user.first_name, callback.from_user.last_name,
        )
        async with async_session() as db:
            cabinet = await get_or_create_group_cabinet(db, callback.message.chat.id, actor.id, "کمد گروه")
            cabinet_member = await ensure_group_cabinet_member(
                db, cabinet.id, actor.id, "owner" if manager else "viewer",
            )
            if manager and cabinet.created_by_user_id is None:
                cabinet.created_by_user_id = actor.id
            await db.commit()
            can_edit = cabinet_member.role in {"owner", "editor"}
        if not can_edit:
            await callback.answer("برای افزودن فایل، مالک کمد باید دسترسی ویرایش به شما بدهد.", show_alert=True)
            return
        pending_group_actions[(callback.message.chat.id, callback.from_user.id)] = (
            "gcabinet_add", datetime.now(timezone.utc) + timedelta(minutes=2)
        )
        await callback.answer("حالا روی صوت یا ویدیو ریپلای کن و بفرست.", show_alert=True)

    elif data.startswith("gcfile:"):
        try:
            _, file_id_raw, page_raw = data.split(":")
            file_id, page = int(file_id_raw), int(page_raw)
        except (ValueError, TypeError):
            await callback.answer("این فایل معتبر نیست.", show_alert=True)
            return
        async with async_session() as db:
            item = (await db.execute(select(GroupCabinetItem).join(GroupCabinet).where(
                GroupCabinet.chat_id == callback.message.chat.id,
                GroupCabinetItem.file_id == file_id,
            ).options(selectinload(GroupCabinetItem.file)))).scalar_one_or_none()
        if item is None:
            await callback.answer("این فایل دیگر در کمد گروه نیست.", show_alert=True)
            return
        await callback.message.edit_text(
            f"{FILE_ICONS.get(item.file.file_type, '📎')} **{escape_markdown(display_filename(item.file.file_name))}**\n"
            "این فایل در کمد مشترک گروه قرار دارد.",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("▶️ پخش در گروه", callback_data=f"gcplay:{file_id}"),
                 InlineKeyboardButton("🗑 حذف از کمد", callback_data=f"gcremove:{file_id}:{page}")],
                [InlineKeyboardButton("↩️ کمد گروه", callback_data=f"gpcabinet:{page}")],
            ]),
        )
        await callback.answer()

    elif data.startswith("gcplay:"):
        try:
            file_id = int(data.split(":", 1)[1])
        except (ValueError, TypeError):
            await callback.answer("این فایل معتبر نیست.", show_alert=True)
            return
        async with async_session() as db:
            item = (await db.execute(select(GroupCabinetItem).join(GroupCabinet).where(
                GroupCabinet.chat_id == callback.message.chat.id,
                GroupCabinetItem.file_id == file_id,
            ).options(selectinload(GroupCabinetItem.file)))).scalar_one_or_none()
        if item is None:
            await callback.answer("این فایل دیگر در کمد گروه نیست.", show_alert=True)
            return
        try:
            preview = await client.copy_message(callback.message.chat.id, item.file.storage_channel_id or settings.telegram_storage_channel_id, item.file.channel_message_id)
            asyncio.create_task(delete_preview_later(client, preview.chat.id, preview.id))
            await callback.answer("فایل در گروه ارسال شد.")
        except Exception:
            logger.exception("Could not play group cabinet file %s", file_id)
            await callback.answer("پخش این فایل در گروه ممکن نشد.", show_alert=True)

    elif data.startswith("gcremove:"):
        try:
            _, file_id_raw, page_raw = data.split(":")
            file_id, page = int(file_id_raw), int(page_raw)
        except (ValueError, TypeError):
            await callback.answer("این درخواست معتبر نیست.", show_alert=True)
            return
        if not await is_group_manager(client, callback.message.chat.id, callback.from_user.id):
            await callback.answer("حذف از کمد گروه فقط برای مدیرهاست.", show_alert=True)
            return
        async with async_session() as db:
            cabinet = (await db.execute(select(GroupCabinet).where(GroupCabinet.chat_id == callback.message.chat.id))).scalar_one_or_none()
            if cabinet:
                await db.execute(delete(GroupCabinetItem).where(GroupCabinetItem.cabinet_id == cabinet.id, GroupCabinetItem.file_id == file_id))
                await db.commit()
        await render_group_cabinet(callback.message, callback.message.chat.id, page, actor=callback.from_user)
        await callback.answer("از کمد گروه حذف شد.")

    elif data == "gplaylists:0" or data.startswith("gplaylists:"):
        if "private" in str(getattr(callback.message.chat, "type", "")).lower():
            await callback.answer("این پلی‌لیست فقط داخل همان گروه در دسترس است.", show_alert=True)
            return
        await render_group_playlists(callback.message, callback.message.chat.id, int(data.split(":")[1]))
        await callback.answer()

    elif data.startswith("gplaylist:"):
        _, playlist_id, page = data.split(":")
        await render_group_playlist_detail(callback.message, callback.message.chat.id, int(playlist_id), int(page))
        await callback.answer()

    elif data == "gplaylist_new":
        if "private" in str(getattr(callback.message.chat, "type", "")).lower():
            await callback.answer("ساخت پلی‌لیست گروه باید داخل همان گروه انجام شود.", show_alert=True)
            return
        pending_input_chats.add(callback.message.chat.id)
        prompt = await callback.message.reply("🎼 اسم پلی‌لیست گروه را بفرست.", reply_markup=input_keyboard())
        await callback.answer()
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id)
            if action == "cancel" or reply is None or not reply.text:
                await render_group_playlists(callback.message, callback.message.chat.id)
                return
            name = reply.text.strip()[:255]
            user = await get_or_create_user(
                callback.from_user.id, callback.from_user.username,
                callback.from_user.first_name, callback.from_user.last_name,
            )
            async with async_session() as db:
                duplicate = (await db.execute(select(Playlist.id).where(
                    Playlist.group_chat_id == callback.message.chat.id, func.lower(Playlist.name) == name.casefold(),
                ))).scalar_one_or_none()
                if duplicate:
                    await callback.message.edit("یک پلی‌لیست با این نام در گروه وجود دارد.", reply_markup=InlineKeyboardMarkup([
                        [InlineKeyboardButton("↩️ پلی‌لیست‌های گروه", callback_data="gplaylists:0")],
                    ]))
                    return
                position = (await db.execute(select(func.coalesce(func.max(Playlist.position), -1)).where(
                    Playlist.group_chat_id == callback.message.chat.id,
                ))).scalar_one()
                playlist = Playlist(user_id=user.id, group_chat_id=callback.message.chat.id, name=name, position=position + 1)
                db.add(playlist)
                await db.commit()
                await db.refresh(playlist)
            await render_group_playlist_detail(callback.message, callback.message.chat.id, playlist.id)
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)

    elif data.startswith("gplplay:"):
        _, playlist_id, index = data.split(":")
        await send_group_playlist_media(client, callback, int(playlist_id), callback.message.chat.id, int(index))

    elif data.startswith("gplshuffle:"):
        playlist_id = int(data.split(":")[1])
        async with async_session() as db:
            playlist = (await db.execute(group_playlist_query(playlist_id, callback.message.chat.id))).scalar_one_or_none()
            item_count = len(playlist.items) if playlist else 0
            if not item_count:
                await callback.answer("پلی‌لیست خالی است یا پیدا نشد.", show_alert=True)
                return
        # Random playback must never rewrite the members' carefully arranged
        # playlist order. Pick one item and keep next/previous deterministic.
        await send_group_playlist_media(
            client, callback, playlist_id, callback.message.chat.id, random.randrange(item_count),
        )

    elif data == "gplclose":
        await safe_delete(callback.message)
        await callback.answer("پخش بسته شد.")

    elif data.startswith("gplpick:"):
        try:
            _, playlist_id_raw, source_message_id_raw = data.split(":")
            playlist_id, source_message_id = int(playlist_id_raw), int(source_message_id_raw)
        except (TypeError, ValueError):
            await callback.answer("این درخواست معتبر نیست.", show_alert=True)
            return
        if "private" in str(getattr(callback.message.chat, "type", "")).lower():
            await callback.answer("این عملیات باید داخل همان گروه انجام شود.", show_alert=True)
            return
        async with async_session() as db:
            playlist = (await db.execute(select(Playlist.id).where(
                Playlist.id == playlist_id, Playlist.group_chat_id == callback.message.chat.id,
            ))).scalar_one_or_none()
        if playlist is None:
            await callback.answer("این پلی‌لیست دیگر وجود ندارد.", show_alert=True)
            return
        try:
            source_message = await client.get_messages(callback.message.chat.id, source_message_id)
            if source_message is None or group_playlist_media_type(source_message) is None:
                await callback.answer("فایل اصلی حذف شده یا قابل دسترسی نیست.", show_alert=True)
                return
            file, added, error = await add_group_playlist_media(
                callback.message,
                playlist_id,
                source_message=source_message,
                actor=callback.from_user,
                chat_id=callback.message.chat.id,
            )
            if error:
                await callback.answer(error, show_alert=True)
                return
            await render_group_playlist_detail(callback.message, callback.message.chat.id, playlist_id)
            await callback.answer("به پلی‌لیست اضافه شد." if added else "این فایل از قبل در پلی‌لیست بود.")
        except Exception:
            logger.exception(
                "Could not add picked group playlist media chat=%s playlist=%s source=%s",
                callback.message.chat.id, playlist_id, source_message_id,
            )
            await callback.answer("افزودن فایل انجام نشد؛ دوباره تلاش کن.", show_alert=True)

    elif data.startswith("gpladd:"):
        playlist_id = int(data.split(":")[1])
        if "private" in str(getattr(callback.message.chat, "type", "")).lower():
            await callback.answer("این عملیات باید داخل همان گروه انجام شود.", show_alert=True)
            return
        async with async_session() as db:
            playlist = (await db.execute(select(Playlist.id).where(
                Playlist.id == playlist_id, Playlist.group_chat_id == callback.message.chat.id,
            ))).scalar_one_or_none()
        if playlist is None:
            await callback.answer("پلی‌لیست پیدا نشد.", show_alert=True)
            return
        pending_group_actions[(callback.message.chat.id, callback.from_user.id)] = (
            "gplaylist_add", datetime.now(timezone.utc) + timedelta(minutes=2), playlist_id,
        )
        await callback.answer("فایل را بفرست؛ یا روی آن ریپلای کن و `/gplaylist add` را بزن.", show_alert=True)

    elif data.startswith("gplitem:"):
        _, playlist_id, file_id, page = data.split(":")
        async with async_session() as db:
            playlist = (await db.execute(group_playlist_query(int(playlist_id), callback.message.chat.id))).scalar_one_or_none()
        items = sorted(playlist.items, key=lambda item: (item.position, item.id)) if playlist else []
        index = next((index for index, item in enumerate(items) if item.file_id == int(file_id)), 0)
        if playlist is None or not items:
            await callback.answer("این مورد دیگر وجود ندارد.", show_alert=True)
            return
        selected_item = items[index]
        kind_label = "ویدیو" if selected_item.file.file_type == "video" else "آهنگ"
        details = [
            f"{'🎬' if selected_item.file.file_type == 'video' else '🎵'} **{escape_markdown(group_playlist_item_name(selected_item))}**",
            f"#{to_persian_digits(str(index + 1))} از {to_persian_digits(str(len(items)))}  ·  {kind_label}",
        ]
        if selected_item.file.duration:
            details.append(f"⏱ {format_duration(selected_item.file.duration)}")
        if selected_item.file.file_size:
            details.append(f"💾 {format_size(selected_item.file.file_size)}")
        await callback.message.edit(
            "\n".join(details),
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("▶️ پخش", callback_data=f"gplplay:{playlist.id}:{index}")],
                [InlineKeyboardButton("✏️ تغییر نام نمایشی", callback_data=f"gplrename:{playlist.id}:{file_id}:{page}")],
                [InlineKeyboardButton("⬆️ بالاتر", callback_data=f"gplmove:{playlist.id}:{file_id}:-1:{page}"), InlineKeyboardButton("⬇️ پایین‌تر", callback_data=f"gplmove:{playlist.id}:{file_id}:1:{page}")],
                [InlineKeyboardButton("✕ حذف از پلی‌لیست", callback_data=f"gplremove:{playlist.id}:{file_id}:{page}", style=enums.ButtonStyle.DANGER)],
                [InlineKeyboardButton("↩️ برگشت", callback_data=f"gplaylist:{playlist.id}:{page}")],
            ]),
        )
        await callback.answer()

    elif data.startswith("gplrename:"):
        _, playlist_id_raw, file_id_raw, page_raw = data.split(":")
        playlist_id, file_id, page = int(playlist_id_raw), int(file_id_raw), int(page_raw)
        async with async_session() as db:
            playlist = (await db.execute(group_playlist_query(playlist_id, callback.message.chat.id))).scalar_one_or_none()
            item = next((row for row in playlist.items if row.file_id == file_id), None) if playlist else None
        if item is None:
            await callback.answer("این مورد دیگر در پلی‌لیست نیست.", show_alert=True)
            return
        pending_input_chats.add(callback.message.chat.id)
        prompt = await callback.message.reply(
            f"✏️ نام نمایشی تازه را برای «{group_playlist_item_name(item)[:80]}» بفرست.",
            reply_markup=input_keyboard(),
        )
        await callback.answer()
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id)
            if action == "cancel" or reply is None or not reply.text:
                return
            name = reply.text.strip()[:255]
            if not name:
                return
            async with async_session() as db:
                target = (await db.execute(select(PlaylistItem).join(Playlist).where(
                    PlaylistItem.playlist_id == playlist_id,
                    PlaylistItem.file_id == file_id,
                    Playlist.group_chat_id == callback.message.chat.id,
                ))).scalar_one_or_none()
                if target is None:
                    await callback.answer("این مورد دیگر در پلی‌لیست نیست.", show_alert=True)
                    return
                target.display_name = name
                await db.commit()
            await render_group_playlist_detail(callback.message, callback.message.chat.id, playlist_id, page)
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)

    elif data.startswith("gplmove:"):
        _, playlist_id, file_id, offset, page = data.split(":")
        playlist_id, file_id, offset, page = int(playlist_id), int(file_id), int(offset), int(page)
        async with async_session() as db:
            playlist = (await db.execute(group_playlist_query(playlist_id, callback.message.chat.id))).scalar_one_or_none()
            items = sorted(playlist.items, key=lambda item: (item.position, item.id)) if playlist else []
            index = next((index for index, item in enumerate(items) if item.file_id == file_id), None)
            target = (index + offset) if index is not None else None
            if target is None or target < 0 or target >= len(items):
                await callback.answer("این مورد از این جهت جابه‌جا نمی‌شود.")
                return
            items[index].position, items[target].position = items[target].position, items[index].position
            await db.commit()
        await render_group_playlist_detail(callback.message, callback.message.chat.id, playlist_id, page)
        await callback.answer("ترتیب به‌روز شد.")

    elif data.startswith("gplremove:"):
        _, playlist_id, file_id, page = data.split(":")
        playlist_id, file_id, page = int(playlist_id), int(file_id), int(page)
        async with async_session() as db:
            playlist = (await db.execute(group_playlist_query(playlist_id, callback.message.chat.id))).scalar_one_or_none()
            if playlist:
                await db.execute(delete(PlaylistItem).where(PlaylistItem.playlist_id == playlist.id, PlaylistItem.file_id == file_id))
                await db.flush()
                remaining = (await db.execute(
                    select(PlaylistItem).where(PlaylistItem.playlist_id == playlist.id)
                    .order_by(PlaylistItem.position, PlaylistItem.id)
                )).scalars().all()
                for position, item in enumerate(remaining):
                    item.position = position
                await db.commit()
        await render_group_playlist_detail(callback.message, callback.message.chat.id, playlist_id, page)
        await callback.answer("از پلی‌لیست گروه حذف شد.")

    elif data.startswith("gpldelete:"):
        playlist_id = int(data.split(":")[1])
        await callback.message.edit("این پلی‌لیست گروه حذف شود؟ فایل‌های اصلی باقی می‌مانند.", reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton("🗑️ بله، حذف کن", callback_data=f"gpldeleteok:{playlist_id}", style=enums.ButtonStyle.DANGER)],
            [InlineKeyboardButton("↩️ انصراف", callback_data=f"gplaylist:{playlist_id}:0")],
        ]))
        await callback.answer()

    elif data.startswith("gpldeleteok:"):
        playlist_id = int(data.split(":")[1])
        if not await is_group_manager(client, callback.message.chat.id, callback.from_user.id):
            await callback.answer("حذف پلی‌لیست فقط برای مدیرهای گروه است.", show_alert=True)
            return
        async with async_session() as db:
            playlist = (await db.execute(select(Playlist).where(
                Playlist.id == playlist_id, Playlist.group_chat_id == callback.message.chat.id,
            ))).scalar_one_or_none()
            if playlist:
                await db.delete(playlist)
                await db.commit()
        await render_group_playlists(callback.message, callback.message.chat.id)
        await callback.answer("پلی‌لیست حذف شد.")

    elif data.startswith("playlists:"):
        await render_playlists(callback.message, callback.from_user.id, int(data.split(":")[1]))
        await callback.answer()

    elif data.startswith("playlist:"):
        _, playlist_id, page = data.split(":")
        await render_playlist_detail(callback.message, callback.from_user.id, int(playlist_id), int(page))
        await callback.answer()

    elif data == "playlist_new":
        pending_input_chats.add(callback.message.chat.id)
        prompt = await callback.message.reply(
            "🎼 اسم پلی‌لیست تازه رو بفرست.",
            reply_markup=input_keyboard(),
        )
        await callback.answer()
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id)
            if action == "cancel" or reply is None or not reply.text:
                await callback.message.edit("ساخت پلی‌لیست لغو شد.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ پلی‌لیست‌ها", callback_data="playlists:0")]]))
                return
            name = reply.text.strip()[:255]
            if not name:
                await callback.answer("اسم پلی‌لیست نمی‌تونه خالی باشه.", show_alert=True)
                return
            async with async_session() as db:
                user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one()
                duplicate = (await db.execute(select(Playlist.id).where(Playlist.user_id == user.id, Playlist.group_chat_id.is_(None), func.lower(Playlist.name) == name.lower()))).scalar_one_or_none()
                if duplicate:
                    await callback.message.edit("یه پلی‌لیست با این اسم داری.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ پلی‌لیست‌ها", callback_data="playlists:0")]]))
                    return
                playlist = Playlist(user_id=user.id, group_chat_id=None, name=name)
                db.add(playlist)
                try:
                    await db.commit()
                except IntegrityError:
                    await db.rollback()
                    await safe_edit(
                        callback.message,
                        "یه پلی‌لیست با این اسم داری.",
                        reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ پلی‌لیست‌ها", callback_data="playlists:0")]]),
                    )
                    return
                await db.refresh(playlist)
            await render_playlist_detail(callback.message, callback.from_user.id, playlist.id)
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)

    elif data.startswith("plsettings:") or data.startswith("pledit:"):
        playlist_id = int(data.split(":")[1])
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
        if playlist is None:
            await callback.answer("پلی‌لیست پیدا نشد.", show_alert=True)
            return
        await callback.message.edit(
            f"⚙️ **تنظیمات پلی‌لیست {escape_markdown(playlist.name)}**",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("✏️ تغییر نام", callback_data=f"plrename:{playlist_id}"),
                 InlineKeyboardButton("📝 ویرایش توضیحات", callback_data=f"pldesc:{playlist_id}")],
                *([[InlineKeyboardButton("🧹 پاک‌کردن توضیحات", callback_data=f"plcleardesc:{playlist_id}")]] if playlist.description else []),
                [InlineKeyboardButton("↩️ برگشت به پلی‌لیست", callback_data=f"playlist:{playlist_id}:0")],
            ]),
        )
        await callback.answer()

    elif data.startswith("plrename:"):
        playlist_id = int(data.split(":")[1])
        pending_input_chats.add(callback.message.chat.id)
        prompt = await callback.message.reply("✏️ اسم جدید پلی‌لیست رو بفرست.", reply_markup=input_keyboard())
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id)
            if action == "cancel" or reply is None or not reply.text:
                await render_playlist_detail(callback.message, callback.from_user.id, playlist_id)
                return
            name = reply.text.strip()[:255]
            if not name:
                return
            async with async_session() as db:
                playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one()
                playlist.name = name
                await db.commit()
            await render_playlist_detail(callback.message, callback.from_user.id, playlist_id)
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)

    elif data.startswith("pldesc:"):
        playlist_id = int(data.split(":")[1])
        pending_input_chats.add(callback.message.chat.id)
        prompt = await callback.message.reply("📝 توضیحات جدید پلی‌لیست رو بفرست.", reply_markup=input_keyboard(allow_clear=True))
        await callback.answer()
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id)
            if action == "cancel" or (reply and reply.text and reply.text.startswith("/cancel")):
                await render_playlist_detail(callback.message, callback.from_user.id, playlist_id)
                return
            description = None if action == "clear" else (reply.text.strip()[:1024] if reply and reply.text else None)
            async with async_session() as db:
                playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
                if playlist:
                    playlist.description = description or None
                    await db.commit()
            await render_playlist_detail(callback.message, callback.from_user.id, playlist_id)
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)

    elif data.startswith("plcleardesc:"):
        playlist_id = int(data.split(":")[1])
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
            if playlist:
                playlist.description = None
                await db.commit()
        await render_playlist_detail(callback.message, callback.from_user.id, playlist_id)
        await callback.answer("توضیحات پاک شد.")

    elif data.startswith("pladd:"):
        _, playlist_id, page = data.split(":")
        playlist_id, page = int(playlist_id), int(page)
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
            existing = {item.file_id for item in playlist.items} if playlist else set()
            files = (await db.execute(select(File).where(File.user_id == user.id, File.is_hidden.is_(False), File.file_type.in_(("audio", "video"))).order_by(File.created_at.desc()))).scalars().all() if user and playlist else []
        page = min(max(page, 0), max(0, (len(files) - 1) // PAGE_SIZE))
        shown = files[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
        buttons = [[InlineKeyboardButton(
            f"{'✅' if file.id in existing else '➕'} {FILE_ICONS.get(file.file_type, '🎵')} \u200e{file.file_name[:32]}\u200e",
            callback_data="noop" if file.id in existing else f"pladdfile:{playlist_id}:{file.id}:{page}",
        )] for file in shown]
        if len(files) > PAGE_SIZE:
            buttons.append(pagination_row(f"pladd:{playlist_id}", page, len(files)))
        buttons.append([InlineKeyboardButton("↩️ برگشت", callback_data=f"playlist:{playlist_id}:0")])
        await callback.message.edit("🎵 **افزودن به پلی‌لیست**\nروی هر آهنگ یا ویدیو بزن تا اضافه بشه.", reply_markup=InlineKeyboardMarkup(buttons))
        await callback.answer()

    elif data.startswith("pladdfile:"):
        _, playlist_id, file_id, page = data.split(":")
        playlist_id, file_id, page = int(playlist_id), int(file_id), int(page)
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
            if playlist is None or file is None or file.file_type not in ("audio", "video"):
                await callback.answer("نمی‌شه این فایل رو اضافه کرد.", show_alert=True)
                return
            if file_id not in {item.file_id for item in playlist.items}:
                position = max((item.position for item in playlist.items), default=-1) + 1
                db.add(PlaylistItem(playlist_id=playlist.id, file_id=file.id, position=position))
                await db.commit()
        await callback.answer("✅ به پلی‌لیست اضافه شد.")
        page_value = str(page)
        # Re-render in place so the plus immediately becomes a check mark.
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one()
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one()
            existing = {item.file_id for item in playlist.items}
            files = (await db.execute(select(File).where(File.user_id == user.id, File.is_hidden.is_(False), File.file_type.in_(("audio", "video"))).order_by(File.created_at.desc()))).scalars().all()
        shown = files[int(page_value) * PAGE_SIZE:(int(page_value) + 1) * PAGE_SIZE]
        buttons = [[InlineKeyboardButton(
            f"{'✅' if item.id in existing else '➕'} {FILE_ICONS.get(item.file_type, '🎵')} \u200e{item.file_name[:32]}\u200e",
            callback_data="noop" if item.id in existing else f"pladdfile:{playlist_id}:{item.id}:{page_value}",
        )] for item in shown]
        if len(files) > PAGE_SIZE:
            buttons.append(pagination_row(f"pladd:{playlist_id}", int(page_value), len(files)))
        buttons.append([InlineKeyboardButton("↩️ برگشت", callback_data=f"playlist:{playlist_id}:0")])
        await callback.message.edit_reply_markup(InlineKeyboardMarkup(buttons))

    elif data.startswith("plitem:"):
        _, playlist_id, file_id, page = data.split(":")
        playlist_id, file_id, page = int(playlist_id), int(file_id), int(page)
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
        items = sorted(playlist.items, key=lambda item: (item.position, item.id)) if playlist else []
        index = next((i for i, item in enumerate(items) if item.file_id == file_id), -1)
        if index < 0:
            await callback.answer("این مورد پیدا نشد.", show_alert=True)
            return
        item = items[index]
        await safe_edit(callback.message,
            f"{FILE_ICONS.get(item.file.file_type, '🎵')} **{display_filename(item.file.file_name)}**\nجایگاه {to_persian_digits(str(index + 1))} از {to_persian_digits(str(len(items)))}",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("▶️ پخش", callback_data=f"plplay:{playlist_id}:{index}")],
                [InlineKeyboardButton("⬆️ بالاتر", callback_data=f"plmove:{playlist_id}:{file_id}:-1:{page}"), InlineKeyboardButton("⬇️ پایین‌تر", callback_data=f"plmove:{playlist_id}:{file_id}:1:{page}")],
                [InlineKeyboardButton("✕ حذف از پلی‌لیست", callback_data=f"plremove:{playlist_id}:{file_id}:{page}")],
                [InlineKeyboardButton("↩️ برگشت", callback_data=f"playlist:{playlist_id}:{page}")],
            ]),
        )
        await callback.answer()

    elif data.startswith("plmove:"):
        _, playlist_id, file_id, offset, page = data.split(":")
        playlist_id, file_id, offset, page = int(playlist_id), int(file_id), int(offset), int(page)
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
            items = sorted(playlist.items, key=lambda item: (item.position, item.id)) if playlist else []
            index = next((i for i, item in enumerate(items) if item.file_id == file_id), -1)
            target = index + offset
            if index >= 0 and 0 <= target < len(items):
                items[index].position, items[target].position = items[target].position, items[index].position
                await db.commit()
        await render_playlist_detail(callback.message, callback.from_user.id, playlist_id, page)
        await callback.answer("ترتیب ذخیره شد.")

    elif data.startswith("plremove:"):
        _, playlist_id, file_id, page = data.split(":")
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(int(playlist_id), callback.from_user.id))).scalar_one_or_none()
            if playlist:
                await db.execute(delete(PlaylistItem).where(PlaylistItem.playlist_id == playlist.id, PlaylistItem.file_id == int(file_id)))
                await db.flush()
                remaining = (await db.execute(select(PlaylistItem).where(PlaylistItem.playlist_id == playlist.id).order_by(PlaylistItem.position, PlaylistItem.id))).scalars().all()
                for position, item in enumerate(remaining):
                    item.position = position
                await db.commit()
        await render_playlist_detail(callback.message, callback.from_user.id, int(playlist_id), int(page))
        await callback.answer("از پلی‌لیست حذف شد.")

    elif data.startswith("plshuffle:"):
        playlist_id = int(data.split(":")[1])
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
            if playlist:
                items = list(playlist.items)
                random.shuffle(items)
                for position, item in enumerate(items):
                    item.position = position
                await db.commit()
        await render_playlist_detail(callback.message, callback.from_user.id, playlist_id)
        await callback.answer("🔀 پلی‌لیست شافل شد.")

    elif data.startswith("plplay:"):
        _, playlist_id, index = data.split(":")
        await send_playlist_media(client, callback, int(playlist_id), int(index))

    elif data.startswith("plback:"):
        _, playlist_id, page = data.split(":")
        await safe_delete(callback.message)
        panel = await client.send_message(callback.message.chat.id, "در حال بازگشت به پلی‌لیست…")
        await render_playlist_detail(panel, callback.from_user.id, int(playlist_id), int(page))
        await callback.answer()

    elif data == "plclose":
        await safe_delete(callback.message)
        await callback.answer("پخش بسته شد.")

    elif data.startswith("pldelete:"):
        playlist_id = int(data.split(":")[1])
        await callback.message.edit("پلی‌لیست حذف بشه؟ فایل‌های اصلی داخل کمد می‌مونن.", reply_markup=InlineKeyboardMarkup([
            [InlineKeyboardButton("🗑️ بله، حذفش کن", callback_data=f"pldeleteok:{playlist_id}", style=enums.ButtonStyle.DANGER),
             InlineKeyboardButton("↩️ انصراف", callback_data=f"playlist:{playlist_id}:0")],
        ]))
        await callback.answer()

    elif data.startswith("pldeleteok:"):
        playlist_id = int(data.split(":")[1])
        async with async_session() as db:
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
            if playlist:
                await db.delete(playlist)
                await db.commit()
        await render_playlists(callback.message, callback.from_user.id)
        await callback.answer("پلی‌لیست حذف شد.")

    elif data.startswith("fileplaylist:"):
        _, file_id, page = data.split(":")
        file_id, page = int(file_id), int(page)
        async with async_session() as db:
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
            playlists = (await db.execute(select(Playlist).where(Playlist.user_id == user.id, Playlist.group_chat_id.is_(None)).order_by(Playlist.updated_at.desc()))).scalars().all() if user else []
        page = min(max(page, 0), max(0, (len(playlists) - 1) // PAGE_SIZE))
        shown = playlists[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
        buttons = [[InlineKeyboardButton(f"🎧 {item.name[:35]}", callback_data=f"fileplaylistadd:{file_id}:{item.id}")] for item in shown]
        if len(playlists) > PAGE_SIZE:
            buttons.append(pagination_row(f"fileplaylist:{file_id}", page, len(playlists)))
        buttons.extend([[InlineKeyboardButton("➕ پلی‌لیست تازه", callback_data="playlist_new")], [InlineKeyboardButton("↩️ برگشت", callback_data=f"openfile:{file_id}")]])
        await callback.message.edit("این فایل به کدوم پلی‌لیست اضافه بشه؟", reply_markup=InlineKeyboardMarkup(buttons))
        await callback.answer()

    elif data.startswith("fileplaylistadd:"):
        _, file_id, playlist_id = data.split(":")
        file_id, playlist_id = int(file_id), int(playlist_id)
        async with async_session() as db:
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
            playlist = (await db.execute(owned_playlist(playlist_id, callback.from_user.id))).scalar_one_or_none()
            if file and playlist and file.file_type in ("audio", "video") and file.id not in {item.file_id for item in playlist.items}:
                db.add(PlaylistItem(playlist_id=playlist.id, file_id=file.id, position=max((item.position for item in playlist.items), default=-1) + 1))
                await db.commit()
        await callback.answer("✅ به پلی‌لیست اضافه شد.", show_alert=True)
        async with async_session() as db:
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
        if file:
            await callback.message.edit(file_detail_text(file), reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))

    elif data.startswith("sort_open:"):
        target = data.split(":", 1)[1]
        sort_return_targets[callback.from_user.id] = target
        sort_drafts[callback.from_user.id] = list(sort_preferences.get(callback.from_user.id, [("created", "desc")]))
        await callback.message.edit(
            "↕️ **مرتب‌سازی چندمرحله‌ای**\n\nمعیارها به ترتیب انتخاب، اولویت می‌گیرن. هر دکمه رو دوباره بزن تا جهتش عوض بشه یا حذف بشه.",
            reply_markup=sort_keyboard(callback.from_user.id),
        )
        await callback.answer()

    elif data.startswith("sort_toggle:"):
        field = data.split(":", 1)[1]
        draft = sort_drafts.setdefault(callback.from_user.id, [])
        match = next((index for index, item in enumerate(draft) if item[0] == field), None)
        if match is None:
            draft.append((field, "asc"))
        elif draft[match][1] == "asc":
            draft[match] = (field, "desc")
        else:
            draft.pop(match)
        await callback.message.edit_reply_markup(sort_keyboard(callback.from_user.id))
        await callback.answer()

    elif data == "sort_default":
        sort_drafts[callback.from_user.id] = [("created", "desc")]
        await callback.message.edit_reply_markup(sort_keyboard(callback.from_user.id))
        await callback.answer("مرتب‌سازی پیش‌فرض انتخاب شد.")

    elif data in ("sort_apply", "sort_cancel"):
        if data == "sort_apply":
            sort_preferences[callback.from_user.id] = list(sort_drafts.get(callback.from_user.id) or [("created", "desc")])
            await persist_user_ui_state(callback.from_user.id)
        target = sort_return_targets.pop(callback.from_user.id, "files:0")
        sort_drafts.pop(callback.from_user.id, None)
        await render_list_target(callback.message, callback.from_user.id, target)
        await callback.answer("مرتب‌سازی اعمال شد." if data == "sort_apply" else "تغییری اعمال نشد.")

    elif data.startswith("batch_start:"):
        target = data.split(":", 1)[1]
        batch_return_targets[callback.from_user.id] = target
        batch_selections[callback.from_user.id] = set()
        await persist_user_ui_state(callback.from_user.id)
        await render_list_target(callback.message, callback.from_user.id, target)
        await callback.answer("فایل‌ها رو انتخاب کن.")

    elif data.startswith("batch_toggle:"):
        file_id = int(data.split(":", 1)[1])
        async with async_session() as db:
            exists = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
        if exists is None:
            await callback.answer("فایل پیدا نشد.", show_alert=True)
            return
        selected = batch_selections.setdefault(callback.from_user.id, set())
        selected.symmetric_difference_update({file_id})
        await persist_user_ui_state(callback.from_user.id)
        target = batch_return_targets.get(callback.from_user.id, "files:0")
        await render_list_target(callback.message, callback.from_user.id, target)
        await callback.answer("انتخاب شد." if file_id in selected else "از انتخاب خارج شد.")

    elif data == "batch_cancel":
        target = batch_return_targets.pop(callback.from_user.id, "files:0")
        batch_selections.pop(callback.from_user.id, None)
        await persist_user_ui_state(callback.from_user.id)
        await render_list_target(callback.message, callback.from_user.id, target)
        await callback.answer("انتخاب گروهی بسته شد.")

    elif data == "batch_delete":
        count = len(batch_selections.get(callback.from_user.id, set()))
        if not count:
            await callback.answer("اول حداقل یک فایل انتخاب کن.", show_alert=True)
            return
        await callback.message.edit(
            f"🗑️ **حذف {to_persian_digits(str(count))} فایل**\nاین کار قابل برگشت نیست. مطمئنی؟",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("🗑️ بله، حذفشون کن", callback_data="batch_delete_confirm", style=enums.ButtonStyle.DANGER)],
                [InlineKeyboardButton("↩️ برگشت", callback_data="batch_return")],
            ]),
        )
        await callback.answer()

    elif data == "batch_delete_confirm":
        selected_ids = batch_selections.get(callback.from_user.id, set())
        async with async_session() as db:
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
            files = (await db.execute(select(File).where(File.user_id == user.id, File.id.in_(selected_ids)))).scalars().all() if user else []
            if user and user.delete_storage_files:
                messages_by_channel = await unreferenced_storage_messages(db, files)
                audio_messages_by_channel = await unreferenced_audio_variant_messages(db, files)
                for channel_id, message_ids in messages_by_channel.items():
                    for start in range(0, len(message_ids), 100):
                        batch = message_ids[start:start + 100]
                        deleted = await delete_from_storage_channel(batch, channel_id) if channel_id is not None else await delete_from_storage_channel(batch)
                        if not deleted:
                            await callback.answer("حذف از فضای ذخیره‌سازی انجام نشد.", show_alert=True)
                            return
                for channel_id, message_ids in audio_messages_by_channel.items():
                    for start in range(0, len(message_ids), 100):
                        await delete_from_storage_channel(message_ids[start:start + 100], channel_id)
            for file in files:
                await db.delete(file)
            await db.commit()
        target = batch_return_targets.pop(callback.from_user.id, "files:0")
        batch_selections.pop(callback.from_user.id, None)
        await persist_user_ui_state(callback.from_user.id)
        await render_list_target(callback.message, callback.from_user.id, target)
        await callback.answer(f"{to_persian_digits(str(len(files)))} فایل حذف شد.")

    elif data == "batch_return":
        await render_list_target(callback.message, callback.from_user.id, batch_return_targets.get(callback.from_user.id, "files:0"))
        await callback.answer()

    elif data.startswith("batch_move:"):
        if not batch_selections.get(callback.from_user.id):
            await callback.answer("اول حداقل یک فایل انتخاب کن.", show_alert=True)
            return
        page = int(data.split(":", 1)[1])
        async with async_session() as db:
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
            folders = (await db.execute(select(Folder).where(Folder.user_id == user.id, Folder.is_hidden.is_(False)).order_by(Folder.name))).scalars().all() if user else []
            targets = [(folder, await folder_path(db, folder)) for folder in folders]
        page = min(max(page, 0), max(0, (len(targets) - 1) // PAGE_SIZE))
        shown = targets[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
        buttons = [[InlineKeyboardButton(f"🗃️ {path[:42]}", callback_data=f"batch_moveto:{folder.id}")] for folder, path in shown]
        if len(targets) > PAGE_SIZE:
            buttons.append(pagination_row("batch_move", page, len(targets)))
        buttons.extend([[InlineKeyboardButton("📦 فایل‌های بیرون از کشو", callback_data="batch_moveto:0")], [InlineKeyboardButton("↩️ برگشت", callback_data="batch_return")]])
        await callback.message.edit("🗃️ فایل‌های انتخاب‌شده به کجا منتقل بشن؟", reply_markup=InlineKeyboardMarkup(buttons))
        await callback.answer()

    elif data.startswith("batch_moveto:"):
        target_id = int(data.split(":", 1)[1]) or None
        selected_ids = batch_selections.get(callback.from_user.id, set())
        async with async_session() as db:
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
            if target_id is not None:
                target = (await db.execute(select(Folder).where(Folder.id == target_id, Folder.user_id == user.id))).scalar_one_or_none() if user else None
                if target is None:
                    await callback.answer("کشو مقصد پیدا نشد.", show_alert=True)
                    return
            files = (await db.execute(select(File).where(File.user_id == user.id, File.id.in_(selected_ids)))).scalars().all() if user else []
            for file in files:
                file.folder_id = target_id
            await db.commit()
        return_target = batch_return_targets.pop(callback.from_user.id, "files:0")
        batch_selections.pop(callback.from_user.id, None)
        await persist_user_ui_state(callback.from_user.id)
        await render_list_target(callback.message, callback.from_user.id, return_target)
        await callback.answer(f"{to_persian_digits(str(len(files)))} فایل منتقل شد.")

    elif data == "batch_edit":
        if not batch_selections.get(callback.from_user.id):
            await callback.answer("اول حداقل یک فایل انتخاب کن.", show_alert=True)
            return
        await callback.message.edit(
            "✏️ **ویرایش گروهی فایل‌ها**\nچه تغییری اعمال بشه؟",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("📝 جایگزینی توضیحات", callback_data="batch_edit_input:desc_set"), InlineKeyboardButton("➕ افزودن توضیحات", callback_data="batch_edit_input:desc_append")],
                [InlineKeyboardButton("🧹 پاک‌کردن توضیحات", callback_data="batch_edit_apply:desc_clear")],
                [InlineKeyboardButton("پیشوند نام", callback_data="batch_edit_input:name_prefix"), InlineKeyboardButton("پسوند نام", callback_data="batch_edit_input:name_suffix")],
                [InlineKeyboardButton("پیدا و جایگزین نام", callback_data="batch_edit_input:name_replace")],
                [InlineKeyboardButton("↩️ برگشت", callback_data="batch_return")],
            ]),
        )
        await callback.answer()

    elif data.startswith("batch_edit_apply:"):
        action = data.split(":", 1)[1]
        selected_ids = batch_selections.get(callback.from_user.id, set())
        async with async_session() as db:
            user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
            files = (await db.execute(select(File).where(File.user_id == user.id, File.id.in_(selected_ids)))).scalars().all() if user else []
            if action == "desc_clear":
                for file in files:
                    file.description = None
            await db.commit()
        await render_list_target(callback.message, callback.from_user.id, batch_return_targets.get(callback.from_user.id, "files:0"))
        await callback.answer(f"{to_persian_digits(str(len(files)))} فایل ویرایش شد.")

    elif data.startswith("batch_edit_input:"):
        action = data.split(":", 1)[1]
        hints = {
            "desc_set": "توضیحات جدید رو بفرست.", "desc_append": "متنی که باید اضافه بشه رو بفرست.",
            "name_prefix": "پیشوند نام فایل‌ها رو بفرست.", "name_suffix": "پسوند نام فایل‌ها رو بفرست.",
            "name_replace": "عبارت قبلی و جدید رو به شکل `قدیمی => جدید` بفرست.",
        }
        pending_input_chats.add(callback.message.chat.id)
        prompt = await callback.message.reply(hints[action], reply_markup=input_keyboard())
        await callback.answer()
        reply = None
        try:
            reply, input_action = await wait_for_input(client, callback.message.chat.id)
            if input_action == "cancel" or reply is None or not reply.text:
                await callback.message.edit("ویرایش گروهی لغو شد.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ برگشت", callback_data="batch_return")]]))
                return
            value = reply.text.strip()
            if not value:
                return
            replacement = ""
            if action == "name_replace":
                if "=>" not in value:
                    await callback.message.edit("قالب متن درست نبود. نمونه: `قدیمی => جدید`", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ برگشت", callback_data="batch_return")]]))
                    return
                value, replacement = [part.strip() for part in value.split("=>", 1)]
                if not value:
                    return
            selected_ids = batch_selections.get(callback.from_user.id, set())
            async with async_session() as db:
                user = (await db.execute(select(User).where(User.telegram_id == callback.from_user.id))).scalar_one_or_none()
                files = (await db.execute(select(File).where(File.user_id == user.id, File.id.in_(selected_ids)))).scalars().all() if user else []
                for file in files:
                    if action == "desc_set":
                        file.description = value[:1024]
                    elif action == "desc_append":
                        file.description = f"{file.description}\n{value}".strip()[:1024] if file.description else value[:1024]
                    else:
                        stem, dot, extension = file.file_name.rpartition(".")
                        if not dot or not stem:
                            stem, extension = file.file_name, ""
                        if action == "name_prefix": stem = value + stem
                        elif action == "name_suffix": stem = stem + value
                        else: stem = stem.replace(value, replacement)
                        file.file_name = sanitize_filename(f"{stem}.{extension}" if extension else stem)
                await db.commit()
            await render_list_target(callback.message, callback.from_user.id, batch_return_targets.get(callback.from_user.id, "files:0"))
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)

    elif data == "home":
        batch_selections.pop(callback.from_user.id, None)
        batch_return_targets.pop(callback.from_user.id, None)
        current_drawers[callback.from_user.id] = None
        await persist_user_ui_state(callback.from_user.id)
        await safe_edit(callback.message,
            "🗄️ **کمد من**\nفایل بفرست یا یک بخش را باز کن.",
            reply_markup=main_menu_keyboard(callback.from_user.id),
        )
        await callback.answer()

    elif data.startswith("files:"):
        await render_recent_files(callback.message, callback.from_user.id, int(data.split(":")[1]))
        await callback.answer()

    elif data.startswith("library_filter:"):
        filter_return_targets[callback.from_user.id] = data.split(":", 1)[1]
        filter_previous[(callback.from_user.id, "library")] = set(library_filters.get(callback.from_user.id, set()))
        await callback.message.edit(
            "☑️ **چه چیزهایی رو از کمد برات بیارم؟**\nهر چند نوعی که می‌خوای رو انتخاب کن، بعد «اعمال» رو بزن 👇",
            reply_markup=type_filter_keyboard(library_filters.get(callback.from_user.id, set()), "library"),
        )
        await callback.answer()

    elif data.startswith("library_filter_toggle:"):
        item = data.split(":", 1)[1]
        selected = library_filters.setdefault(callback.from_user.id, set())
        selected.symmetric_difference_update({item})
        await persist_user_ui_state(callback.from_user.id)
        await callback.message.edit_reply_markup(type_filter_keyboard(selected, "library"))
        await callback.answer()

    elif data == "library_filter_all":
        library_filters[callback.from_user.id] = set(FILE_ICONS)
        await persist_user_ui_state(callback.from_user.id)
        await callback.message.edit_reply_markup(type_filter_keyboard(library_filters[callback.from_user.id], "library"))
        await callback.answer("همهٔ نوع‌ها انتخاب شد.")

    elif data == "library_filter_clear":
        library_filters[callback.from_user.id] = set()
        await persist_user_ui_state(callback.from_user.id)
        await callback.message.edit_reply_markup(type_filter_keyboard(set(), "library"))
        await callback.answer("فیلتر پاک شد.")

    elif data in ("library_filter_apply", "library_filter_cancel"):
        if data.endswith("cancel"):
            library_filters[callback.from_user.id] = filter_previous.get((callback.from_user.id, "library"), set())
        filter_previous.pop((callback.from_user.id, "library"), None)
        await persist_user_ui_state(callback.from_user.id)
        target = filter_return_targets.get(callback.from_user.id, "files")
        if target == "files":
            await render_recent_files(callback.message, callback.from_user.id)
        elif target == "rootfiles":
            await render_root_files(callback.message, callback.from_user.id)
        else:
            await render_folder_page(callback.message, callback.from_user.id, int(target.split(":")[1]) or None)
        await callback.answer("فیلتر اعمال شد." if data.endswith("apply") else "برگشتیم.")

    elif data.startswith("folders:"):
        _, parent_text, page_text = data.split(":")
        await render_folder_page(callback.message, callback.from_user.id, int(parent_text) or None, int(page_text))
        await callback.answer()

    elif data.startswith("rootfiles:"):
        await render_root_files(callback.message, callback.from_user.id, int(data.split(":")[1]))
        await callback.answer()

    elif data in ("search_choose", "search_refine"):
        search_filter_returns[callback.from_user.id] = "results" if data == "search_refine" else "home"
        filter_previous[(callback.from_user.id, "search")] = set(search_filters.get(callback.from_user.id, set()))
        await callback.message.edit(
            "🔍 **مرحلهٔ ۱ از ۲: توی چه فایل‌هایی بگردم؟**\nیک یا چند نوع رو انتخاب کن و بعد «ادامه» رو بزن 👇",
            reply_markup=search_type_keyboard(callback.from_user.id),
        )
        await callback.answer()

    elif data.startswith("search_filter_toggle:"):
        item = data.split(":", 1)[1]
        selected = search_filters.setdefault(callback.from_user.id, set())
        selected.symmetric_difference_update({item})
        await persist_user_ui_state(callback.from_user.id)
        await callback.message.edit_reply_markup(search_type_keyboard(callback.from_user.id))
        await callback.answer()

    elif data == "search_filter_all":
        search_filters[callback.from_user.id] = set(FILE_ICONS) | {"folder"}
        await persist_user_ui_state(callback.from_user.id)
        await callback.message.edit_reply_markup(search_type_keyboard(callback.from_user.id))
        await callback.answer("همهٔ نوع‌ها انتخاب شد.")

    elif data == "search_filter_clear":
        search_filters[callback.from_user.id] = set()
        await persist_user_ui_state(callback.from_user.id)
        await callback.message.edit_reply_markup(search_type_keyboard(callback.from_user.id))
        await callback.answer("بدون محدودیت جست‌وجو می‌کنم.")

    elif data == "search_filter_cancel":
        search_filters[callback.from_user.id] = filter_previous.pop((callback.from_user.id, "search"), set())
        await persist_user_ui_state(callback.from_user.id)
        if search_filter_returns.pop(callback.from_user.id, "home") == "results" and search_queries.get(callback.from_user.id):
            await render_search_results(callback.message, callback.from_user.id)
        else:
            await callback.message.edit("🗄️ **کمد من**\nفایل بفرست یا یک بخش را باز کن.", reply_markup=main_menu_keyboard(callback.from_user.id))
        await callback.answer("جست‌وجو لغو شد.")

    elif data in ("search_filter_apply", "search_prompt", "search_again"):
        return_to_results = data == "search_again" and bool(search_queries.get(callback.from_user.id))
        filter_previous.pop((callback.from_user.id, "search"), None)
        pending_input_chats.add(callback.message.chat.id)
        selected = search_filters.get(callback.from_user.id, set())
        selected_label = "همهٔ موارد" if not selected else "، ".join(TYPE_LABELS[item] for item in sorted(selected))
        prompt = await callback.message.reply(
            f"🔍 **مرحلهٔ ۲ از ۲: دنبال چی بگردم؟**\nاسم فایل یا عبارت مد نظرت رو برام بفرست.\nنوع‌ها: {selected_label}",
            reply_markup=input_keyboard(),
        )
        await callback.answer()
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id, timeout=60)
            if action == "cancel" or not reply or not reply.text or reply.text.startswith("/cancel"):
                if return_to_results:
                    await render_search_results(callback.message, callback.from_user.id)
                else:
                    await callback.message.edit("جست‌وجو لغو شد.", reply_markup=main_menu_keyboard(callback.from_user.id))
                return
            search_queries[callback.from_user.id] = reply.text.strip()[:100]
            await persist_user_ui_state(callback.from_user.id)
            await render_search_results(callback.message, callback.from_user.id)
        except Exception as exc:
            if "timeout" in str(exc).lower():
                await callback.message.reply("⏱ وقت جست‌وجو تموم شد؛ دوباره تلاش کن.")
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)

    elif data.startswith("search:"):
        await render_search_results(callback.message, callback.from_user.id, int(data.split(":")[1]))
        await callback.answer()

    elif data.startswith("preview:"):
        file_id = int(data.split(":")[1])
        async with async_session() as db:
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
        if not file:
            await callback.answer("فایل پیدا نشد.", show_alert=True)
            return
        try:
            preview = await client.copy_message(callback.message.chat.id, file.storage_channel_id or settings.telegram_storage_channel_id, file.channel_message_id)
            await preview.edit_reply_markup(InlineKeyboardMarkup([[
                InlineKeyboardButton("✖️ بستن پیش‌نمایش", callback_data=f"deletepreview:{preview.id}")
            ]]))
            asyncio.create_task(delete_preview_later(client, callback.message.chat.id, preview.id))
            await callback.answer("پیش‌نمایش فرستاده شد و تا ۵ دقیقه دیگه خودکار پاک می‌شه.")
        except Exception:
            await callback.answer("نمایش این فایل در تلگرام ممکن نشد.", show_alert=True)

    elif data.startswith("deletepreview:"):
        preview_id = int(data.split(":")[1])
        try:
            await client.delete_messages(callback.message.chat.id, preview_id)
        except Exception:
            await callback.answer("پیش‌نمایش قبلاً بسته شده.")
            return
        await callback.answer("پیش‌نمایش بسته شد.")

    elif data.startswith("folder_actions:"):
        folder_id = int(data.split(":")[1])
        async with async_session() as db:
            folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
        if not folder:
            await callback.answer("کشو پیدا نشد.", show_alert=True)
            return
        await callback.message.edit(
            f"⚙️ **مدیریت کشوی {escape_markdown(folder.name)}**\n\n📝 توضیحات: {escape_markdown(folder.description) if folder.description else 'هنوز توضیحی نداره.'}",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("➕ ساخت زیرکشو", callback_data=f"create_folder:{folder.id}")],
                [InlineKeyboardButton("✏️ ویرایش نام/توضیح", callback_data=f"folder_edit:{folder.id}")],
                [InlineKeyboardButton("🗃️ انتقال کشو", callback_data=f"movefolder:{folder.id}"),
                 InlineKeyboardButton("↕️ مرتب‌سازی", callback_data=f"sort_open:folders:{folder.id}:0")],
                [InlineKeyboardButton("🗑️ حذف کشو", callback_data=f"delfolder:{folder.id}", style=enums.ButtonStyle.DANGER)],
                [InlineKeyboardButton("↩️ بازگشت به کشو", callback_data=f"folder:{folder.id}:0"),
                 InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")],
            ]),
        )
        await callback.answer()

    elif data.startswith("folder_edit:"):
        folder_id = int(data.split(":")[1])
        async with async_session() as db:
            folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
        if not folder:
            await callback.answer("کشو پیدا نشد.", show_alert=True)
            return
        description_row = [InlineKeyboardButton(
            "✏️ ویرایش توضیحات" if folder.description else "📝 افزودن توضیحات",
            callback_data=f"folderdesc:{folder.id}",
        )]
        if folder.description:
            description_row.append(InlineKeyboardButton("🧹 حذف توضیحات", callback_data=f"clearfolderdesc:{folder.id}"))
        await callback.message.edit(
            f"✏️ **ویرایش کشوی {escape_markdown(folder.name)}**",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("✏️ تغییر نام", callback_data=f"renamefolder:{folder.id}")],
                description_row,
                [InlineKeyboardButton("↩️ مدیریت این کشو", callback_data=f"folder_actions:{folder.id}")],
            ]),
        )
        await callback.answer()

    elif data.startswith("folderdesc:"):
        folder_id = int(data.split(":")[1])
        async with async_session() as db:
            folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
        if not folder:
            await callback.answer("کشو پیدا نشد.", show_alert=True)
            return
        pending_input_chats.add(callback.message.chat.id)
        current_description = escape_markdown(folder.description) if folder.description else "— بدون توضیحات —"
        prompt = await callback.message.reply(
            f"📝 توضیحات فعلی:\n{current_description}\n\nمتن جدید رو بفرست.",
            reply_markup=input_keyboard(allow_clear=True),
        )
        await callback.answer()
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id, timeout=120)
            if action == "cancel" or (reply and reply.text and reply.text.startswith("/cancel")):
                await render_folder_page(callback.message, callback.from_user.id, folder_id)
                return
            if action == "clear":
                description = None
            elif not reply or not reply.text:
                return
            else:
                description = None if reply.text.startswith("/clear") else reply.text.strip()[:1024]
            async with async_session() as db:
                folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
                if not folder:
                    return
                folder.description = description or None
                await db.commit()
            await callback.message.edit("✅ توضیحات کشو به‌روز شد.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ مدیریت کشو", callback_data=f"folder_actions:{folder_id}"), InlineKeyboardButton("🗃️ باز کردن", callback_data=f"folder:{folder_id}:0")]]))
        except (TimeoutError, asyncio.TimeoutError):
            await callback.message.edit("⏱ زمان ویرایش توضیحات تموم شد.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ مدیریت کشو", callback_data=f"folder_actions:{folder_id}")]]))
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)

    elif data.startswith("clearfolderdesc:"):
        folder_id = int(data.split(":")[1])
        async with async_session() as db:
            folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
            if not folder:
                await callback.answer("کشو پیدا نشد.", show_alert=True)
                return
            folder.description = None
            await db.commit()
        await callback.message.edit("🧹 توضیحات کشو پاک شد.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ مدیریت کشو", callback_data=f"folder_actions:{folder_id}"), InlineKeyboardButton("🗃️ باز کردن", callback_data=f"folder:{folder_id}:0")]]))
        await callback.answer("توضیحات پاک شد.")

    elif data == "logout_all_confirm":
        # Perform global logout
        async with async_session() as db:
            result = await db.execute(select(User).where(User.telegram_id == callback.from_user.id))
            user = result.scalar_one_or_none()
            
            if user:
                user.auth_version += 1
                await db.commit()
                await callback.message.edit(
                    "✅ از همهٔ دستگاه‌ها خارج شدی.",
                    reply_markup=main_menu_keyboard(callback.from_user.id),
                )
            else:
                await callback.answer("حساب کاربری پیدا نشد.", show_alert=True)
        await callback.answer()
        
    elif data == "logout_all_cancel":
        # Cancel logout
        await callback.message.edit("انصراف داده شد؛ نشست‌ها فعال ماندند.", reply_markup=main_menu_keyboard(callback.from_user.id))
        await callback.answer()

    elif data == "get_web_link":
        token = create_telegram_login_token(callback.from_user.id)
        base_url = settings.web_base_url.strip().rstrip('/')
        if not base_url.startswith(('http://', 'https://')):
            base_url = f"https://{base_url}"
        web_url = f"{base_url}/auth?token={token}"
        await callback.message.reply(
            "🌐 نسخهٔ وب کمد\nاین لینک رو خصوصی نگه دار:\n"
            f"{web_url}",
            reply_markup=InlineKeyboardMarkup([
                [get_web_app_button(callback.from_user.id, "🌐 باز کردن نسخهٔ وب")]
            ])
        )
        await callback.answer()
        
    elif data == "show_files":
        await render_recent_files(callback.message, callback.from_user.id)
        await callback.answer()

    elif data == "show_help":
        await set_current_drawer(callback.from_user.id, None)
        await safe_edit(callback.message, await bot_message("help"), reply_markup=help_keyboard(callback.from_user.id))
        await callback.answer()

    elif data.startswith("openfile:"):
        file_id = int(data.split(":")[1])
        async with async_session() as db:
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
        if file is None:
            await callback.answer("فایل پیدا نشد.", show_alert=True)
            return
        await callback.message.edit(file_detail_text(file), reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))
        await callback.answer()

    elif data.startswith("filemore:"):
        file_id = int(data.split(":")[1])
        async with async_session() as db:
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
        if file is None:
            await callback.answer("فایل پیدا نشد.", show_alert=True)
            return
        await callback.message.edit(
            file_detail_text(file),
            reply_markup=file_more_keyboard(file, callback.from_user.id, detail_back_targets.get(callback.from_user.id, "files:0")),
        )
        await callback.answer()

    elif data.startswith("filestt:"):
        file_id = int(data.split(":")[1])
        async with async_session() as db:
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
            if file is None:
                await callback.answer("فایل پیدا نشد.", show_alert=True)
                return
            if file.file_type not in ("audio", "video"):
                await callback.answer("استخراج متن فقط برای صدا و ویدیو در دسترسه.", show_alert=True)
                return
            user = await db.get(User, file.user_id)
            personal_keys = decrypt_user_keys(user.gemini_api_keys_encrypted) if user else []
            if not stt_queue.available and not personal_keys:
                await callback.answer("استخراج متن هنوز روی سرور فعال نشده.", show_alert=True)
                return
            try:
                await consume_stt_quota(db, file.user_id, int(file.duration or 0))
            except ValueError as error:
                await callback.answer(str(error), show_alert=True)
                return
            source_name = Path(file.file_name).stem.strip() or "صدا"
            preferences = load_tts_settings(user) if user else {}
            routed_stt_model = route_ai_model(preferences, "stt", int(file.duration or 0)) if user else settings.gemini_stt_model
            routed_text_model = route_ai_model(preferences, "text", 0) if user else "gemini-3.8-flash"
            job = STTJob(
                user_id=file.user_id,
                source_file_id=file.id,
                title=f"📝 متن {source_name}"[:180],
                folder_id=file.folder_id,
                output_mode="save",
                telegram_id=callback.from_user.id,
                api_keys=personal_keys,
                stt_model=routed_stt_model,
                text_model=routed_text_model,
                stt_mode=preferences.get("stt_mode", "verbatim"),
            )
        position = await stt_queue.enqueue(job)
        queue_note = f" · نوبت {to_persian_digits(str(position))}" if position > 1 else ""
        await callback.answer("استخراج متن شروع شد ✨")
        await callback.message.reply(f"📝 **دارم متن رو آماده می‌کنم**{queue_note}\nوقتی آماده بشه همین‌جا می‌فرستم.")

    elif data.startswith("filedesc:"):
        file_id = int(data.split(":")[1])
        async with async_session() as db:
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
        if not file:
            await callback.answer("فایل پیدا نشد.", show_alert=True)
            return
        pending_input_chats.add(callback.message.chat.id)
        current_description = escape_markdown(file.description) if file.description else "— بدون توضیحات —"
        prompt = await callback.message.reply(
            f"📝 توضیحات فعلی:\n{current_description}\n\nمتن جدید رو بفرست.",
            reply_markup=input_keyboard(allow_clear=True),
        )
        await callback.answer()
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id, timeout=120)
            if action == "cancel" or (reply and reply.text and reply.text.startswith("/cancel")):
                await callback.message.edit(file_detail_text(file), reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))
                return
            if action == "clear":
                description = None
            elif not reply or not reply.text:
                return
            else:
                description = None if reply.text.startswith("/clear") else reply.text.strip()[:1024]
            async with async_session() as db:
                file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
                if not file:
                    return
                owner = await db.get(User, file.user_id)
                file.description = description or None
                if description:
                    new_tags = extract_tags_from_caption(description, user_tag_exclusions(owner) if owner else [])
                    if new_tags:
                        try:
                            existing_tags = json.loads(file.tags_json or "[]")
                        except Exception:
                            existing_tags = []
                        combined = existing_tags + [t for t in new_tags if t.casefold() not in {x.casefold() for x in existing_tags}]
                        file.tags_json = json.dumps(combined[:20], ensure_ascii=False)
                await db.commit()
                await db.refresh(file)
            await callback.message.edit("✅ توضیحات فایل به‌روز شد.\n\n" + file_detail_text(file), reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))
        except (TimeoutError, asyncio.TimeoutError):
            await callback.message.edit("⏱ زمان ویرایش توضیحات تموم شد.\n\n" + file_detail_text(file), reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)

    elif data.startswith("clearfiledesc:"):
        file_id = int(data.split(":")[1])
        async with async_session() as db:
            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
            if not file:
                await callback.answer("فایل پیدا نشد.", show_alert=True)
                return
            file.description = None
            await db.commit()
            await db.refresh(file)
        await callback.message.edit("🧹 توضیحات فایل پاک شد.\n\n" + file_detail_text(file), reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))
        await callback.answer("توضیحات پاک شد.")
        
    elif data == "create_folder" or data.startswith("create_folder:") or data.startswith("create_storage_folder:"):
        # Interactive folder creation using listener
        storage_destination_flow = data.startswith("create_storage_folder:")
        parent_id = int(data.split(":")[1]) if ":" in data else None
        if storage_destination_flow and parent_id == 0:
            parent_id = None
        if parent_id is not None:
            async with async_session() as db:
                parent = (await db.execute(owned_folder(parent_id, callback.from_user.id))).scalar_one_or_none()
            if parent is None:
                await callback.answer("کشو پیدا نشد.", show_alert=True)
                return
        pending_input_chats.add(callback.message.chat.id)
        prompt = await callback.message.reply(
            "📁 نام کشوی جدید رو بفرست.",
            reply_markup=input_keyboard(),
        )
        await callback.answer()
        reply = None
        try:
            # Wait for user's reply (60 second timeout)
            reply, action = await wait_for_input(client, callback.message.chat.id, timeout=60)
            
            if action == "cancel" or (reply and reply.text and reply.text.startswith("/cancel")):
                if storage_destination_flow:
                    await render_storage_target(callback.message, callback.from_user.id, parent_id)
                else:
                    await render_folder_page(callback.message, callback.from_user.id, parent_id)
                return
            
            folder_name = reply.text.strip() if reply.text else None
            
            if not folder_name or len(folder_name) > 255:
                await callback.message.edit("❌ اسم کشو باید بین ۱ تا ۲۵۵ نویسه باشه.", reply_markup=main_menu_keyboard(callback.from_user.id))
                return
            
            # Create folder
            async with async_session() as db:
                user_result = await db.execute(
                    select(User).where(User.telegram_id == callback.from_user.id)
                )
                user = user_result.scalar_one_or_none()
                
                if not user:
                    await callback.message.edit("برای شروع، دستور /start رو بفرست.")
                    return

                if parent_id is not None:
                    parent = (await db.execute(owned_folder(parent_id, callback.from_user.id))).scalar_one_or_none()
                    if parent is None:
                        await callback.message.edit("❌ کشوی قبلی دیگه وجود نداره.", reply_markup=main_menu_keyboard(callback.from_user.id))
                        return
                
                # Check if exists
                existing = await db.execute(
                    select(Folder).where(
                        Folder.user_id == user.id,
                        Folder.name == folder_name,
                        Folder.parent_id == parent_id
                    )
                )
                if existing.scalar_one_or_none():
                    await callback.message.edit(f"❌ یه کشو با اسم «{folder_name}» همین‌جا داری.", reply_markup=main_menu_keyboard(callback.from_user.id))
                    return
                
                folder = Folder(user_id=user.id, parent_id=parent_id, name=folder_name)
                db.add(folder)
                await db.commit()
            
            if storage_destination_flow:
                await set_upload_drawer(callback.from_user.id, folder.id)
                await render_storage_target(callback.message, callback.from_user.id, folder.id, 0)
            else:
                await callback.message.edit(
                    f"✅ کشوی «{folder_name}» ساخته شد.",
                    reply_markup=InlineKeyboardMarkup([
                        [InlineKeyboardButton("🗃️ باز کردن کشو", callback_data=f"folder:{folder.id}:0")],
                        [InlineKeyboardButton("↩️ بازگشت به کشوی قبلی", callback_data=f"folders:{parent_id or 0}:0")],
                    ]),
                )
            
        except Exception as e:
            if "timeout" in str(e).lower():
                await callback.message.edit("⏱ وقت ساخت کشو تموم شد؛ دوباره تلاش کن.", reply_markup=main_menu_keyboard(callback.from_user.id))
            else:
                await callback.message.edit("❌ کشو ساخته نشد؛ دوباره تلاش کن.", reply_markup=main_menu_keyboard(callback.from_user.id))
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)
        
    elif data.startswith("folder:"):
        parts = data.split(":")
        await render_folder_page(callback.message, callback.from_user.id, int(parts[1]), int(parts[2]) if len(parts) > 2 else 0)
        await callback.answer()
        
    elif data == "back_folders":
        await render_folder_page(callback.message, callback.from_user.id)
        await callback.answer()
        
    elif data.startswith("movefolder:"):
        parts = data.split(":")
        folder_id = int(parts[1])
        page = int(parts[2]) if len(parts) > 2 else 0
        async with async_session() as db:
            folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
            if folder is None:
                await callback.answer("کشو پیدا نشد.", show_alert=True)
                return
            folders = (await db.execute(select(Folder).where(
                Folder.user_id == folder.user_id, Folder.id != folder_id
            ).order_by(Folder.name))).scalars().all()
            targets = [(target, await folder_path(db, target)) for target in folders]
        page = min(max(page, 0), max(0, (len(targets) - 1) // PAGE_SIZE))
        shown = targets[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]
        buttons = [[InlineKeyboardButton(f"🗃️ {path[:40]}", callback_data=f"folderto:{folder_id}:{target.id}")] for target, path in shown]
        if len(targets) > PAGE_SIZE:
            buttons.append(pagination_row(f"movefolder:{folder_id}", page, len(targets)))
        buttons.append([InlineKeyboardButton("📦 بیرون از کشو", callback_data=f"folderto:{folder_id}:0")])
        buttons.append([InlineKeyboardButton("↩️ بازگشت", callback_data=f"folder_actions:{folder_id}")])
        await callback.message.edit("🗃️ مقصد کشو رو انتخاب کن:", reply_markup=InlineKeyboardMarkup(buttons))
        await callback.answer()

    elif data.startswith("folderto:"):
        _, source_text, target_text = data.split(":")
        folder_id, target_id = int(source_text), int(target_text)
        async with async_session() as db:
            folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
            target = (await db.execute(owned_folder(target_id, callback.from_user.id))).scalar_one_or_none() if target_id else None
            if folder is None or (target_id and target is None):
                await callback.answer("کشو پیدا نشد.", show_alert=True)
                return
            ancestor = target
            while ancestor is not None:
                if ancestor.id == folder_id:
                    await callback.answer("نمی‌تونی کشو رو داخل خودش یا زیرکشوی خودش ببری.", show_alert=True)
                    return
                ancestor = (await db.execute(owned_folder(ancestor.parent_id, callback.from_user.id))).scalar_one_or_none() if ancestor.parent_id else None
            duplicate = (await db.execute(select(Folder.id).where(
                Folder.user_id == folder.user_id, Folder.parent_id == (target_id or None),
                Folder.name == folder.name, Folder.id != folder_id
            ))).scalar_one_or_none()
            if duplicate is not None:
                await callback.answer("کشویی با همین نام در مقصد هست.", show_alert=True)
                return
            folder.parent_id = target_id or None
            await db.commit()
        await callback.message.edit(
            "✅ کشو با موفقیت منتقل شد.",
            reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("🗃️ باز کردن کشو", callback_data=f"folder:{folder_id}:0")], [InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")]]),
        )
        await callback.answer()

    elif data.startswith("move:"):
        parts = data.split(":")
        file_id = int(parts[1])
        page = int(parts[2]) if len(parts) > 2 else 0
        
        async with async_session() as db:
            # Get user
            user_result = await db.execute(
                select(User).where(User.telegram_id == callback.from_user.id)
            )
            user = user_result.scalar_one_or_none()
            
            if not user:
                await callback.answer("اول /start رو بفرست.", show_alert=True)
                return

            file = (await db.execute(owned_file(file_id, callback.from_user.id))).scalar_one_or_none()
            if file is None:
                await callback.answer("فایل پیدا نشد.", show_alert=True)
                return
            
            # Get folders
            folders_result = await db.execute(
                select(Folder).where(Folder.user_id == user.id).order_by(Folder.name)
            )
            folders = folders_result.scalars().all()
            targets = [(folder, await folder_path(db, folder)) for folder in folders]
        
        if not folders:
            await callback.answer("هنوز کشویی نداری؛ با /newfolder یکی بساز.", show_alert=True)
            return
        
        page = min(max(page, 0), max(0, (len(targets) - 1) // PAGE_SIZE))
        buttons = [[InlineKeyboardButton(f"🗃️ {path[:40]}", callback_data=f"moveto:{file_id}:{folder.id}")] for folder, path in targets[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]]
        if len(targets) > PAGE_SIZE:
            buttons.append(pagination_row(f"move:{file_id}", page, len(targets)))
        buttons.append([InlineKeyboardButton("📦 بیرون از کشو", callback_data=f"moveto:{file_id}:0")])
        buttons.append([InlineKeyboardButton("↩️ بازگشت", callback_data=f"openfile:{file_id}")])
        
        await callback.message.edit_reply_markup(InlineKeyboardMarkup(buttons))
        await callback.answer()
        
    elif data.startswith("moveto:"):
        _, file_id, folder_id = data.split(":")
        file_id = int(file_id)
        folder_id = int(folder_id) if folder_id != "0" else None
        
        async with async_session() as db:
            result = await db.execute(owned_file(file_id, callback.from_user.id))
            file = result.scalar_one_or_none()
            if folder_id is not None:
                folder = (await db.execute(owned_folder(folder_id, callback.from_user.id))).scalar_one_or_none()
                if folder is None:
                    await callback.answer("کشو پیدا نشد.", show_alert=True)
                    return
            
            if file:
                file.folder_id = folder_id
                await db.commit()
                await db.refresh(file)
                await callback.message.edit(file_detail_text(file), reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))
                await callback.answer("فایل با موفقیت منتقل شد.")
            else:
                await callback.answer("فایل پیدا نشد.", show_alert=True)
                
    # ============== New File Management Callbacks ==============
    
    elif data.startswith("renamefile:"):
        file_id = int(data.split(":")[1])
        
        async with async_session() as db:
            result = await db.execute(owned_file(file_id, callback.from_user.id))
            file = result.scalar_one_or_none()
            
            if not file:
                await callback.answer("فایل پیدا نشد.", show_alert=True)
                return
            
            current_name = file.file_name
        
        pending_input_chats.add(callback.message.chat.id)
        prompt = await callback.message.reply(
            f"✏️ اسم فعلی: {display_filename(current_name)}\nاسم جدید رو بفرست.",
            reply_markup=input_keyboard(),
        )
        await callback.answer()
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id, timeout=60)
            
            if action == "cancel" or (reply and reply.text and reply.text.startswith("/cancel")):
                await callback.message.edit(file_detail_text(file), reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))
                return
            
            new_name = reply.text.strip() if reply.text else None
            
            if not new_name or len(new_name) > 255:
                await callback.message.edit("❌ اسم فایل باید بین ۱ تا ۲۵۵ نویسه باشه.", reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))
                return
            
            async with async_session() as db:
                result = await db.execute(owned_file(file_id, callback.from_user.id))
                file = result.scalar_one_or_none()
                
                if file:
                    file.file_name = sanitize_filename(new_name)
                    await db.commit()
                    await db.refresh(file)
                    await callback.message.edit(
                        f"✅ اسم فایل به «{display_filename(file.file_name)}» تغییر کرد.\n\n{file_detail_text(file)}",
                        reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id),
                    )
                else:
                    await callback.message.edit("❌ فایل پیدا نشد.", reply_markup=main_menu_keyboard(callback.from_user.id))
                    
        except Exception as e:
            if "timeout" in str(e).lower():
                await callback.message.edit("⏱ وقت تغییر نام تموم شد؛ دوباره تلاش کن.", reply_markup=main_menu_keyboard(callback.from_user.id))
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)
    
    elif data.startswith("delfile:"):
        file_id = int(data.split(":")[1])
        
        async with async_session() as db:
            result = await db.execute(owned_file(file_id, callback.from_user.id))
            file = result.scalar_one_or_none()
            
            if not file:
                await callback.answer("فایل پیدا نشد.", show_alert=True)
                return
                
            file_name = file.file_name
        
        # Ask for confirmation
        await callback.message.edit(
            f"🗑️ فایل «{display_filename(file_name)}» پاک بشه؟\nاین کار برگشت‌پذیر نیست.",
            reply_markup=InlineKeyboardMarkup([
                [
                    InlineKeyboardButton("🗑️ حذف فایل", callback_data=f"confirmdelfile:{file_id}", style=enums.ButtonStyle.DANGER),
                    InlineKeyboardButton("✖️ انصراف", callback_data=f"openfile:{file_id}"),
                ]
            ])
        )
        await callback.answer()
        
    elif data.startswith("confirmdelfile:"):
        file_id = int(data.split(":")[1])
        
        async with async_session() as db:
            result = await db.execute(owned_file(file_id, callback.from_user.id))
            file = result.scalar_one_or_none()
            
            if not file:
                await callback.answer("فایل پیدا نشد.", show_alert=True)
                return
            
            file_name = file.file_name
            messages = await unreferenced_storage_messages(db, [file])
            if messages:
                channel_id, message_ids = next(iter(messages.items()))
                if not await delete_from_storage_channel(message_ids, channel_id):
                    await callback.answer("فایل از فضای ذخیره‌سازی پاک نشد؛ دوباره تلاش کن.", show_alert=True)
                    return
            for channel_id, message_ids in (await unreferenced_audio_variant_messages(db, [file])).items():
                await delete_from_storage_channel(message_ids, channel_id)
            await db.delete(file)
            await db.commit()
        
        back_target = detail_back_targets.get(callback.from_user.id, "files:0")
        back_label = "↩️ نتایج جست‌وجو" if back_target.startswith("search:") else "↩️ فایل‌ها"
        await callback.message.edit(f"✅ فایل «{display_filename(file_name)}» حذف شد.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton(back_label, callback_data=back_target), InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")]]))
        await callback.answer("فایل حذف شد.")
        
    elif data.startswith("renamefolder:"):
        folder_id = int(data.split(":")[1])
        
        async with async_session() as db:
            result = await db.execute(owned_folder(folder_id, callback.from_user.id))
            folder = result.scalar_one_or_none()
            
            if not folder:
                await callback.answer("کشو پیدا نشد.", show_alert=True)
                return
            
            current_name = folder.name
        
        pending_input_chats.add(callback.message.chat.id)
        prompt = await callback.message.reply(
            f"✏️ نام فعلی: {escape_markdown(current_name)}\nنام جدید رو بفرست.",
            reply_markup=input_keyboard(),
        )
        await callback.answer()
        reply = None
        try:
            reply, action = await wait_for_input(client, callback.message.chat.id, timeout=60)
            
            if action == "cancel" or (reply and reply.text and reply.text.startswith("/cancel")):
                await render_folder_page(callback.message, callback.from_user.id, folder_id)
                return
            
            new_name = reply.text.strip() if reply.text else None
            
            if not new_name or len(new_name) > 255:
                await callback.message.edit("❌ اسم کشو باید بین ۱ تا ۲۵۵ نویسه باشه.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ بازگشت", callback_data=f"folder_actions:{folder_id}")]]))
                return
            
            async with async_session() as db:
                result = await db.execute(owned_folder(folder_id, callback.from_user.id))
                folder = result.scalar_one_or_none()
                
                if folder:
                    duplicate = (await db.execute(select(Folder.id).where(
                        Folder.user_id == folder.user_id, Folder.parent_id == folder.parent_id,
                        Folder.name == new_name, Folder.id != folder_id
                    ))).scalar_one_or_none()
                    if duplicate is not None:
                        await callback.message.edit("❌ کشویی با همین نام در این محل هست.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("↩️ بازگشت", callback_data=f"folder_actions:{folder_id}")]]))
                        return
                    folder.name = new_name
                    await db.commit()
                    await callback.message.edit(
                        f"✅ نام کشو به «{new_name}» تغییر کرد.",
                        reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("🗃️ باز کردن کشو", callback_data=f"folder:{folder_id}:0")], [InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")]]),
                    )
                else:
                    await callback.message.edit("❌ کشو پیدا نشد.", reply_markup=main_menu_keyboard(callback.from_user.id))
                    
        except Exception as e:
            if "timeout" in str(e).lower():
                await callback.message.edit("⏱ وقت تغییر نام تموم شد؛ دوباره تلاش کن.", reply_markup=main_menu_keyboard(callback.from_user.id))
        finally:
            pending_input_chats.discard(callback.message.chat.id)
            await safe_delete(prompt)
            await safe_delete(reply)
    
    elif data.startswith("delfolder:"):
        folder_id = int(data.split(":")[1])
        
        async with async_session() as db:
            result = await db.execute(owned_folder(folder_id, callback.from_user.id))
            folder = result.scalar_one_or_none()
            
            if not folder:
                await callback.answer("کشو پیدا نشد.", show_alert=True)
                return
            
            folder_name = folder.name
            
        text = (
            f"🗑 **حذف کشوی {folder_name}**\n\n"
            "با محتواش چی کار کنیم؟\n"
            "📁 نگه‌داشتن: فایل‌ها و زیرکشوها یه سطح بالاتر می‌رن.\n"
            "🗑️ حذف کامل: همهٔ محتوا هم پاک می‌شه."
        )
        
        await callback.message.edit(
            text,
            reply_markup=InlineKeyboardMarkup([
                [
                     InlineKeyboardButton("📁 نگه‌داشتن محتوا", callback_data=f"confirmdelfolder:{folder_id}:keep"),
                ],
                [InlineKeyboardButton("🗑️ حذف کامل", callback_data=f"confirmdelfolder:{folder_id}:delete")],
                [InlineKeyboardButton("✖️ انصراف", callback_data=f"folder_actions:{folder_id}")]
            ])
        )
        await callback.answer()
        
    elif data.startswith("confirmdelfolder:"):
        parts = data.split(":")
        folder_id = int(parts[1])
        mode = parts[2] if len(parts) > 2 else "keep"
        if mode not in ("keep", "delete"):
            await callback.answer("گزینهٔ حذف درست نیست.", show_alert=True)
            return
        
        async with async_session() as db:
            result = await db.execute(owned_folder(folder_id, callback.from_user.id))
            folder = result.scalar_one_or_none()
            
            if not folder:
                await callback.answer("کشو پیدا نشد.", show_alert=True)
                return
            
            folder_name = folder.name
            
            from fastapi import HTTPException
            from .routers.folders import delete_folder_contents, cleanup_folder_messages
            try:
                cleanup = []
                await delete_folder_contents(db, folder, mode == "delete", cleanup=cleanup)
                await db.commit()
                await cleanup_folder_messages(cleanup)
            except HTTPException:
                await db.rollback()
                await callback.answer("محتوا از فضای ذخیره‌سازی پاک نشد؛ دوباره تلاش کن.", show_alert=True)
                return
        
        await callback.message.edit(f"✅ کشوی «{folder_name}» حذف شد.", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("🗄️ بازگشت به کمد", callback_data="folders:0:0"), InlineKeyboardButton("🚪 منوی اصلی", callback_data="home")]]))
        await callback.answer("کشو حذف شد.")
    
    elif data.startswith("sharefile:"):
        file_id = int(data.split(":")[1])
        
        async with async_session() as db:
            # Verify ownership
            user_result = await db.execute(
                select(User).where(User.telegram_id == callback.from_user.id)
            )
            user = user_result.scalar_one_or_none()
            
            if not user:
                await callback.answer("اول /start رو بفرست.", show_alert=True)
                return
            
            result = await db.execute(
                select(File).where(File.id == file_id, File.user_id == user.id)
            )
            file = result.scalar_one_or_none()
            
            if not file:
                await callback.answer("فایل پیدا نشد.", show_alert=True)
                return
            
            # Generate public hash
            file.public_hash = secrets.token_hex(16)
            await db.commit()
            await db.refresh(file)
            
            public_url = f"{settings.web_base_url}/api/stream/s/{file.public_hash}"
        
        await callback.message.edit(
            f"{file_detail_text(file)}\n\n🔗 **لینک عمومی**\n{public_url}",
            reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id),
        )
        await callback.answer("لینک عمومی ساخته شد.")
    
    elif data.startswith("unsharefile:"):
        file_id = int(data.split(":")[1])
        
        async with async_session() as db:
            # Verify ownership
            user_result = await db.execute(
                select(User).where(User.telegram_id == callback.from_user.id)
            )
            user = user_result.scalar_one_or_none()
            
            if not user:
                await callback.answer("اول /start رو بفرست.", show_alert=True)
                return
            
            result = await db.execute(
                select(File).where(File.id == file_id, File.user_id == user.id)
            )
            file = result.scalar_one_or_none()
            
            if not file:
                await callback.answer("فایل پیدا نشد.", show_alert=True)
                return
            if not file.public_hash:
                await callback.answer("این فایل لینک عمومی فعالی ندارد.", show_alert=True)
                await callback.message.edit(file_detail_text(file), reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id))
                return
            
            file.public_hash = None
            await db.commit()
            await db.refresh(file)
        await callback.message.edit(
            f"✅ لینک عمومی غیرفعال شد.\n\n{file_detail_text(file)}",
            reply_markup=file_detail_keyboard_for_user(file, callback.from_user.id),
        )
        await callback.answer("اشتراک لغو شد.")
    
    elif data == "canceldel":
        await callback.message.edit("حذف لغو شد.", reply_markup=main_menu_keyboard(callback.from_user.id))
        await callback.answer()


# ============== File Action Command ==============

@tg_client.on_message(filters.command("file") & filters.private)
@react_to_request("👀")
async def file_command(client, message: Message):
    """Manage a specific file by ID."""
    if len(message.command) < 2:
        await reply_to_request(message, "شناسهٔ فایل رو بعد از دستور بنویس؛ نمونه: `/file 12`.")
        return
    
    try:
        file_id = int(message.command[1])
    except ValueError:
        await reply_to_request(message, "❌ شناسهٔ فایل درست نیست.")
        return
    
    async with async_session() as db:
        # Get user
        user_result = await db.execute(
            select(User).where(User.telegram_id == message.from_user.id)
        )
        user = user_result.scalar_one_or_none()
        
        if not user:
            await reply_to_request(message, "اول /start رو بفرست.")
            return
        
        # Get file
        result = await db.execute(
            select(File).where(File.id == file_id, File.user_id == user.id)
        )
        file = result.scalar_one_or_none()
    
    if not file:
        await reply_to_request(message, "❌ فایل پیدا نشد یا بهش دسترسی نداری.")
        return
    text = file_detail_text(file)
    if file.public_hash:
        public_url = f"{settings.web_base_url}/api/stream/s/{file.public_hash}"
        text += f"\n🔗 لینک عمومی:\n{public_url}\n"
    detail_back_targets[message.from_user.id] = "files:0"
    await reply_to_request(message, text, reply_markup=file_detail_keyboard(file))


@tg_client.on_message(filters.command("deletefolder") & filters.private)
@react_to_request("👀")
async def deletefolder_command(client, message: Message):
    """Delete a folder by name."""
    if len(message.command) < 2:
        await reply_to_request(message, "روش استفاده: /deletefolder نام‌کشو")
        return
    
    folder_name = " ".join(message.command[1:])
    
    async with async_session() as db:
        # Get user
        user_result = await db.execute(
            select(User).where(User.telegram_id == message.from_user.id)
        )
        user = user_result.scalar_one_or_none()
        
        if not user:
            await reply_to_request(message, "اول /start رو بفرست.")
            return
        
        # Find folder
        result = await db.execute(
            select(Folder).where(
                Folder.user_id == user.id,
                Folder.name == folder_name
            ).limit(2)
        )
        matches = result.scalars().all()
        folder = matches[0] if len(matches) == 1 else None
    if len(matches) > 1:
        await reply_to_request(message, "چند کشو با این اسم داری؛ برای انتخاب دقیق، /folders رو باز کن.")
        return
    
    if not folder:
        await reply_to_request(message, f"❌ کشوی «{folder_name}» پیدا نشد.")
        return
    
    # Show confirmation
    await reply_to_request(message,
        f"🗑 حذف کشوی «{folder_name}»؟\n\n"
        "محتوا بمونه یا همه‌چیز پاک بشه؟",
        reply_markup=InlineKeyboardMarkup([
            [
                InlineKeyboardButton("📁 نگه‌داشتن محتوا", callback_data=f"confirmdelfolder:{folder.id}:keep"),
            ],
            [InlineKeyboardButton("🗑️ حذف کامل", callback_data=f"confirmdelfolder:{folder.id}:delete")],
            [InlineKeyboardButton("✖️ انصراف", callback_data="canceldel")],
        ])
    )
