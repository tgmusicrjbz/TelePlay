"""Bounded operational metadata. Never copy provider payloads, prompts or media here."""
from datetime import datetime
from html import escape
import subprocess
from urllib.error import URLError

from .transcribe_worker import TranscribeConnectionError

# Only fixed, local messages are accepted. Never render a provider exception.
REASONS = {
    "توقف پیشرفت برای بیش از ۱۰ دقیقه": "بیش از ۱۰ دقیقه بدون پیشرفت",
    "پردازش در میانهٔ کار قطع شد": "پردازش در میانهٔ کار قطع شد",
    "پاسخ Gemini معتبر نبود.": "پاسخ نامعتبر Gemini",
    "Gemini متن معتبری از فایل برنگرداند.": "پاسخ خالی Gemini",
    "آماده‌شدن فایل برای تبدیل بیش از حد طول کشید.": "پایان مهلت آماده‌سازی فایل",
    "Gemini نتوانست فایل صوتی را پردازش کند.": "خطا در پردازش فایل Gemini",
    "پیام تلگرام رسانهٔ قابل دریافت ندارد.": "پیام خالی یا بدون رسانهٔ قابل دانلود",
    "مشخصات رسانه با فایل درخواستی یکسان نیست.": "کانال یا شناسهٔ فایل متفاوت است",
    "دریافت فایل ناقص بود.": "اندازهٔ فایل دانلودشده کمتر از مقدار ثبت‌شده است",
    "برای این نوع رونویسی یا ویرایش متن، کلید Gemini لازم است.": "کلید Gemini تنظیم نشده است",
    "کشوی مقصد پیدا نشد.": "کشوی مقصد پیدا نشد",
    "زمان انتظار برای پاسخ سرویس رونویسی تمام شد.": "پایان مهلت پاسخ Worker",
    "سرویس رونویسی متن معتبری برنگرداند.": "پاسخ خالی",
    "سرویس رونویسی نتوانست تبدیل فایل بلند را کامل کند.": "شکست پردازش پس‌زمینه",
    "کار رونویسی در سرویس پیدا نشد.": "درخواست در Worker پیدا نشد",
    "پاسخ سرویس رونویسی JSON معتبر نبود.": "پاسخ نامعتبر Worker",
    "پاسخ سرویس رونویسی معتبر نبود.": "پاسخ نامعتبر Worker",
    "فایل صوتی پیدا نشد.": "فایل پیدا نشد",
    "پیام صوتی اصلی دیگر در دسترس نیست.": "پیام در دسترس نیست",
    "نسخه اصلی فایل در دسترس نیست.": "نسخهٔ اصلی در دسترس نیست",
    "دریافت فایل از فضای ذخیره‌سازی انجام نشد.": "دریافت فایل ناموفق بود",
    "زمان انتظار برای رونویسی فایل بلند تمام شد.": "پایان مهلت پاسخ",
    "پاسخ خالی": "پاسخ خالی",
}

def failure_reason(error: Exception) -> str:
    cause = error.__cause__ or error
    status = getattr(error, "status", None) or getattr(cause, "status", None)
    if isinstance(status, int):
        label = {400: "درخواست نامعتبر", 401: "کلید نامعتبر", 403: "دسترسی رد شد",
                 404: "مدل یا کار پیدا نشد", 413: "حجم بیش از حد", 429: "محدودیت درخواست یا سهمیه"}
        return f"HTTP {status} · {label.get(status, 'خطای سرویس')}"
    if str(error) in REASONS:
        return REASONS[str(error)]
    if isinstance(error, (TimeoutError, subprocess.TimeoutExpired)) or isinstance(cause, TimeoutError):
        return "پایان مهلت پاسخ"
    if isinstance(error, (TranscribeConnectionError, URLError, ConnectionError)) or isinstance(cause, URLError):
        return "قطع ارتباط با سرویس"
    if isinstance(error, subprocess.CalledProcessError):
        return "خطای تبدیل قالب صدا با FFmpeg"
    if "contain any downloadable media" in str(error):
        return "پیام تلگرام رسانهٔ قابل دانلود ندارد"
    if type(error).__name__ == "IncompleteTranscriptError":
        return "پاسخ ناقص یا قطع‌شده"
    return type(error).__name__


def record(trace: dict, stage: str, *, reason: str = "", part: int = 0) -> None:
    event = {"stage": stage, "at": datetime.utcnow().isoformat(), "reason": reason, "part": part}
    trace["events"] = [*trace.get("events", [])[-29:], event]
    if reason:
        trace["last_issue"] = event


def snapshot(status: dict, trace: dict) -> dict:
    end = datetime.fromisoformat(status["finished_at"]) if status.get("finished_at") else datetime.utcnow()
    created = datetime.fromisoformat(status["created_at"])
    started = datetime.fromisoformat(trace["started"]) if trace.get("started") else end

    def seconds(delta):
        return max(0, round(delta.total_seconds(), 1))

    events = trace.get("events", [])
    if not trace and status["state"] == "error" and "contain any downloadable media" in status.get("message", ""):
        # Older deployments only persisted a raw error. Never return its identifiers.
        event = {"stage": "دریافت فایل از تلگرام", "part": 0, "at": end.isoformat(),
                 "reason": "پیام تلگرام رسانهٔ قابل دانلود ندارد"}
        events = [event]
        trace = {"last_issue": event}
    return {
        "id": status["id"][:10], "state": status["state"], "progress": status.get("progress", 0),
        "created_at": created.isoformat() + "Z", "elapsed": seconds(end - created),
        "queue": seconds(started - created) if trace.get("started") or status["state"] == "queued" else None,
        "download": trace.get("download"), "delivery_failed": bool(status.get("delivery_failed")),
        "active_seconds": {part: seconds(end - datetime.fromisoformat(since))
                           for part, since in trace.get("active_since", {}).items()},
        "audio": trace.get("audio", 0), "active": trace.get("active", {}),
        "completed": trace.get("completed", 0), "total": trace.get("total", 0),
        "idle": seconds(end - datetime.fromisoformat(events[-1]["at"])) if events else seconds(end - created),
        "last_issue": trace.get("last_issue"),
        "events": [{**event, "offset": seconds(datetime.fromisoformat(event["at"]) - created)} for event in events],
    }


def format_report(info: dict, limit: int = 5, *, show_title: bool = False) -> str:
    """Render one Telegram report using only escaped diagnostic text."""
    def number(value: int | float) -> str:
        return f"{value:g}".translate(str.maketrans("0123456789.", "۰۱۲۳۴۵۶۷۸۹٫"))

    def stage_label(event: dict) -> str:
        prefix = f"قطعهٔ {number(event['part'])} · " if event["part"] else ""
        return prefix + escape(event["stage"])

    state = info["state"]
    status = {
        "queued": "⏳ در صف", "done": "✅ متن آماده است",
        "error": "⚠️ رونویسی ناموفق", "cancelled": "⏹️ لغو شد",
        "downloading": "📥 دریافت فایل", "saving": "💾 ذخیرهٔ متن",
    }.get(state, "🎙️ در حال رونویسی")
    running = state not in {"done", "error", "cancelled", "queued"}
    if info.get("delivery_failed"):
        status = "⚠️ متن آماده است · ارسال به تلگرام ناموفق بود"
    if running:
        progress = info.get("download") if state == "downloading" else None
        status += f" · {number(info['progress'] if progress is None else progress)}٪"

    lines = ["<b>📝 صدا به متن</b>\n"] if show_title else []
    lines.append(f"<b>{status}</b>")

    issue = info.get("last_issue")
    events = list(info["events"])
    if info["total"] and (running or state == "error"):
        lines.append(f"{number(info['completed'])} از {number(info['total'])} قطعه آماده")
    if running:
        if info["active"]:
            for part, stage in info["active"].items():
                elapsed = info.get("active_seconds", {}).get(part)
                duration = f" · {number(elapsed)} ثانیه" if elapsed is not None else ""
                lines.append(f"قطعهٔ {number(int(part))} · {escape(stage)}{duration}")
        elif events and not events[-1]["reason"]:
            current = events.pop()
            if current["stage"] not in {"دریافت فایل از تلگرام", "ذخیره در کمد"}:
                lines.append(stage_label(current))
        if info["idle"] >= 60:
            lines.append(f"⌛ {number(info['idle'])} ثانیه بدون تغییر مرحله")

    if state == "error" and not issue:
        lines.append("علت دقیق در گزارش این درخواست ثبت نشده است.")
    if issue:
        title = "علت خطا" if state == "error" else "آخرین مشکل"
        lines.append(f"<blockquote>{title} · {stage_label(issue)}\n{escape(issue['reason'])}</blockquote>")

    timing = [f"{number(info['elapsed'])} ثانیه"]
    if running and info.get("queue"):
        timing.append(f"صف {number(info['queue'])} ثانیه")
    timing.append(f"<code>#{escape(info['id'])}</code>")
    lines.append(" · ".join(timing))

    events = [
        event for event in events
        if event["stage"] not in {"متن آماده است", "متن ذخیره شد"}
        and not (running and info["active"].get(str(event["part"])) == event["stage"] and not event["reason"])
        and not (issue and all(event[key] == issue[key] for key in ("stage", "part", "reason")))
    ]
    if limit > 0 and (events or info["audio"] or (not running and info.get("queue"))):
        history = []
        if not running and info.get("queue"):
            history.append(f"انتظار در صف · {number(info['queue'])} ثانیه")
        if info["audio"]:
            history.append(f"طول صوت · {number(info['audio'])} ثانیه")
        for event in events[-limit:]:
            detail = f" — {escape(event['reason'])}" if event["reason"] else ""
            history.append(f"+{number(event['offset'])} ثانیه · {stage_label(event)}{detail}")
        lines.append("<blockquote expandable>" + "\n".join(history) + "</blockquote>")
    return "\n".join(lines)
