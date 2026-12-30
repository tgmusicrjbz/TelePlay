"""Shared Telegram controls and short-lived, user-bound interactions."""

import secrets
from collections import OrderedDict
from dataclasses import dataclass
from time import monotonic

from pyrogram import enums
from pyrogram.types import InlineKeyboardButton, InlineKeyboardMarkup


def button(label: str, action: str, *, danger=False, primary=False):
    style = (
        enums.ButtonStyle.DANGER
        if danger
        else enums.ButtonStyle.PRIMARY
        if primary
        else None
    )
    return InlineKeyboardButton(label, callback_data=action, style=style)


def keyboard(*rows):
    return InlineKeyboardMarkup([list(row) for row in rows if row])


def short_name(value, width=38):
    if len(value) <= width:
        return value
    tail = min(12, width // 3)
    return value[: width - tail - 1] + "…" + value[-tail:]


@dataclass
class Request:
    user: int
    chat: int
    kind: str
    payload: object
    expires: float
    panel: int | None = None


class Requests:
    """Never consume another user's prompt. Claims are atomic before any await."""

    def __init__(self):
        self.items = OrderedDict()

    def add(self, user, chat, kind, payload, panel=None, seconds=300):
        now = monotonic()
        while self.items and (
            len(self.items) >= 4096 or next(iter(self.items.values())).expires <= now
        ):
            self.items.popitem(last=False)
        token = secrets.token_urlsafe(9)
        self.items[token] = Request(user, chat, kind, payload, now + seconds, panel)
        return token

    def claim(self, token, user, chat, kind, panel=None):
        request = self.items.get(token)
        if not request or (request.user, request.chat, request.kind) != (
            user,
            chat,
            kind,
        ):
            return None
        if request.panel is not None and request.panel != panel:
            return None
        del self.items[token]
        return request.payload if request.expires > monotonic() else None

    def cancel(self, user, chat):
        for token, request in list(self.items.items()):
            if (request.user, request.chat) == (user, chat):
                del self.items[token]


def group_menu_keyboard(management_url=None, group_chat_id=None):
    return keyboard(
        [
            button("🗄️ کمد گروه", "grpmenu:cabinet"),
            button("🎧 پلی‌لیست گروه", "grpmenu:playlists"),
        ],
        [
            button("🧰 ابزارهای گروه", "grpmenu:tools"),
            button("🔒 ارسال خصوصی", "grpmenu:private"),
        ],
        [
            button("💡 راهنمای گروه", "grpmenu:guide"),
            button("⚙️ مدیریت خصوصی", "grpmenu:settings"),
        ],
    )


def group_tools_keyboard():
    return keyboard(
        [button("🎙️ متن به صدا", "grpmenu:tts"), button("📝 صدا به متن", "grpmenu:stt")],
        [
            button("📥 دریافت از سایت", "grpmenu:link"),
            button("🔗 لینک فایل", "grpmenu:filelink"),
        ],
        [button("✖️ لغو درخواست", "grpmenu:cancel"), button("↩️ بازگشت", "grpmenu:home")],
    )


HELP_TOPICS = {
    "save": (
        "📂 ذخیره و کشو",
        "فایل یا متن را بفرست. اگر تأیید دستی روشن است، «تأیید و ذخیره» را بزن. برای یک پیام قبلی روی آن پاسخ بده و /save بفرست.\nدر پیام‌های ذخیره‌شده روی پیام پاسخ بده و بنویس @نام_ربات save.\n/target مقصد فایل‌های بعدی را تغییر می‌دهد.",
        "📍 انتخاب مقصد",
        "storage_target:0",
    ),
    "find": (
        "🔍 پیدا کردن فایل",
        "نام یا بخشی از توضیح را جست‌وجو کن. نمونه‌ٔ سریع\n/search سفر\n/myfiles همهٔ فایل‌ها • /folders کشوها • /playlists پلی‌لیست‌ها\n/newfolder نام • /deletefolder نام • /file 12",
        "🔍 جست‌وجو",
        "search_choose",
    ),
    "voice": (
        "🎙️ صدا و متن",
        "برای ساخت صدا بنویس /tts سلام یا روی متن پاسخ بده. روی صدا یا ویدیو /stt بفرست.\n\nبعد از تحویل، اول برای ذخیرهٔ خروجی و بعد برای اصل می‌پرسم. هر سؤال ۵ دقیقه فرصت داره. پیش‌فرض فقط چته و می‌تونی برای خروجی تغییرش بدی.\n\nبا save یا temp بعد از دستور، انتخابت رو از قبل مشخص کن.",
        "⚙️ تنظیمات صدا و متن",
        "prefs:voice",
    ),
    "caption": (
        "✍️ دستور در کپشن",
        "دستور را اول کپشن یا در سطر جدا مثل [دستور: stt] بنویس. روی پیوست، نتیجه در چت می‌آید. برای نگهداری نتیجه /stt save و برای اصل فایل یک سطر [ذخیره] اضافه کن. سند متنی را با /tts بفرست.\n[کشو: درس‌ها/زبان]\n[نام: جلسه اول]\n[تگ: کلاس، زبان]\n[توضیح: تمرین]",
        "📥 تنظیم دریافت",
        "prefs:save",
    ),
    "link": (
        "🔗 لینک و دانلود",
        "لینک یوتیوب، اینستاگرام، پینترست یا Castbox را مستقیم بفرست. برای فایل تلگرام روی آن پاسخ بده و /link بفرست. /playlink فقط پخش و /downloadlink فقط دانلود است. لینک موقت ۲۴ ساعت اعتبار دارد. لینک عمومی از مدیریت فایل ساخته می‌شود.",
        "🔗 تنظیم لینک",
        "prefs:link",
    ),
    "account": (
        "👤 حساب و اتصال‌ها",
        "/web باز کردن کمد در وب\n/login کد ورود یک‌بارمصرف • /logout_all خروج از دستگاه‌ها\n/instagram CODE اتصال با کد دریافتی در اینستاگرام\n/drive ارسال فایل به گوگل درایو\n/clear پاک‌سازی پیام‌های اخیر • /cancel لغو درخواست",
        "👤 حساب",
        "prefs:account",
    ),
}
