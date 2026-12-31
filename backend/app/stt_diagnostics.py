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


def _number(value: int | float) -> str:
    return f"{value:g}".translate(str.maketrans("0123456789.", "۰۱۲۳۴۵۶۷۸۹٫"))


def _duration(seconds: float) -> str:
    minutes, tenths = divmod(round(seconds * 10), 600)
    if not minutes:
        return f"{_number(tenths / 10)} ثانیه"
    result = f"{_number(minutes)} دقیقه"
    if tenths:
        result += f" و {_number(tenths / 10)} ثانیه"
    return result


def _stage(stage: str) -> str:
    for prefix, label in (
        ("ارسال مستقیم و انتظار پاسخ Gemini · ", "انتظار پاسخ"),
        ("انتظار پاسخ مدل Gemini · ", "انتظار پاسخ"),
        ("بررسی آماده‌شدن فایل در Gemini · ", "آماده‌سازی فایل"),
        ("بارگذاری صدا در Gemini · ", "بارگذاری صدا"),
    ):
        if stage.startswith(prefix):
            return f"{label} از <code>{escape(stage[len(prefix):])}</code>" if label == "انتظار پاسخ" else label
    return escape(stage)


def _speech_progress(state: str, progress: int | None, *, tts: bool, download: int | None = None,
                  compact: bool = False) -> str:
    if state == "queued":
        return "⏳ <b>در صف تبدیل متن به صدا</b>" if tts else "⏳ <b>در صف تبدیل صدا به متن</b>"
    title = {
        "synthesizing": "🎙️ در حال تبدیل متن به صدا",
        "merging": "🎧 آماده‌سازی صدای نهایی",
        "uploading": "📤 در حال ارسال صدا",
        "paused": "⏸️ ساخت صدا متوقف شده",
        "downloading": "📥 در حال دریافت صدا",
        "saving": "📄 در حال آماده‌سازی متن",
    }.get(state, "📝 در حال تبدیل صدا به متن")
    downloading = state == "downloading" and download is not None
    value = download if downloading else progress
    if value is None:
        return f"<b>{title}</b>"
    value = max(0, min(100, int(value)))
    if compact:
        return f"<b>{title}  ·  {_number(value)}٪</b>"
    filled = value // 10
    bar = "▰" * filled + "▱" * (10 - filled)
    label = "دریافت فایل" if downloading else "پیشرفت کل"
    return f"<b>{title}</b>\n{label}  <b>{_number(value)}٪</b>  <code>{bar}</code>"


def format_report(info: dict, *, tts: bool = False, history: bool = False, compact: bool = False) -> str:
    """Admin-only Telegram view. Keep the live message stable and history opt-in."""
    state = info["state"]
    running = state not in {"done", "error", "cancelled", "queued"}
    result = "صدا" if tts else "متن"
    direction = "متن به صدا" if tts else "صدا به متن"
    if info.get("delivery_failed"):
        heading = f"⚠️ <b>{result} آماده شد، ارسال به تلگرام ناموفق بود</b>"
    elif running or state == "queued":
        heading = _speech_progress(state, info["progress"], tts=tts, download=info.get("download"), compact=compact)
    else:
        heading = {
            "done": f"✅ <b>{result} آماده است</b>",
            "error": f"❌ <b>تبدیل {direction} ناموفق بود</b>",
            "cancelled": f"⏹️ <b>تبدیل {direction} لغو شد</b>",
        }[state]

    identifier = f"<code>#{escape(info['id'])}</code>"
    lines = [heading]
    if compact:
        lines.append(f"{_duration(info['elapsed'])}  ·  {identifier}")
    elif info["total"] and state != "queued":
        lines.append(f"🧩 {_number(info['completed'])} از {_number(info['total'])} قطعه آماده")
    events = info["events"]
    if running and not compact:
        # Parallel segments frequently share the same model, phase and start time.
        groups = {}
        for part, stage in info["active"].items():
            elapsed = info.get("active_seconds", {}).get(part, 0)
            groups.setdefault((_stage(stage), int(elapsed)), []).append(int(part))
        if groups:
            lines.append("")
            for (stage, elapsed), parts in groups.items():
                label = "قطعهٔ " if len(parts) == 1 else "قطعه‌های "
                label += "، ".join(_number(p) for p in sorted(parts))
                lines.append(f"⏳ <b>{label}</b>  ·  {_duration(elapsed)}")
                lines.append(stage)
        elif events and not events[-1]["reason"] and events[-1]["stage"] not in {
            "تکمیل قطعه", "دریافت فایل از تلگرام", "ذخیره در کمد",
        }:
            lines.append(_stage(events[-1]["stage"]))
        if info["idle"] >= 60 and not groups and state != "paused":
            lines.append(f"⌛ {_duration(info['idle'])} بدون تغییر مرحله")

    issue = info.get("last_issue")
    if issue and (not compact or state == "error"):
        title = "علت خطا" if state == "error" else "آخرین مشکل"
        if issue["part"]:
            title += f" در قطعهٔ {_number(issue['part'])}"
        if not compact:
            lines.append("")
        lines.append(f"⚠️ <b>{title}</b>\n{escape(issue['reason'])}")
        lines.append(_stage(issue["stage"]))
    elif state == "error":
        lines.append("علت دقیق ثبت نشده است.")

    if not compact:
        time_label = "زمان سپری‌شده" if running or state == "queued" else "زمان کل"
        lines.extend(["", f"⏱️ {time_label}: <b>{_duration(info['elapsed'])}</b>"])
        if state != "queued" and (info.get("queue") or 0) >= 1:
            lines.append(f"⏳ انتظار در صف: {_duration(info['queue'])}")
        if info["audio"]:
            lines.append(f"🎧 مدت صدا: {_duration(info['audio'])}")
        lines.append(f"🔖 شناسه: {identifier}")

    if history:
        rows = []
        for event in events:
            if event["stage"] in {"متن آماده است", "متن ذخیره شد"} or (issue and event["at"] == issue["at"]):
                continue
            part = f"قطعهٔ {_number(event['part'])}  ·  " if event["part"] else ""
            detail = f" — {escape(event['reason'])}" if event["reason"] else ""
            rows.append(f"{_duration(event['offset'])}  ·  {part}{_stage(event['stage'])}{detail}")
        if rows:
            lines.extend(["", "📋 <b>آخرین مراحل از شروع درخواست</b>", *rows[-8:]])
    return "\n".join(lines)


def public_speech_status(status: dict, *, tts: bool) -> str:
    """Render only public, fixed labels. Never interpolate provider or job messages."""
    state = status["state"]
    if status.get("delivery_failed"):
        return "⚠️ <b>ارسال به تلگرام انجام نشد</b>\nنتیجه در کمد آماده است."
    if state == "done":
        return "✅ <b>صدا آماده است</b>" if tts else "✅ <b>متن آماده است</b>"
    action = "ساخت صدا" if tts else "رونویسی"
    if state in {"error", "cancelled"}:
        return f"❌ <b>{action} ناموفق بود</b>" if state == "error" else f"⏹ <b>{action} لغو شد</b>"
    return _speech_progress(state, status.get("progress"), tts=tts)
