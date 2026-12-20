# ارسال خودکار لینک به کمد

این قابلیت فقط برای حساب‌های مدیر فعال است. در «تنظیمات ← حساب‌ها ← ارسال لینک با API» برای حساب مدیرِ فعال یک کلید بسازید. کلید فقط یک‌بار نمایش داده می‌شود. هر حساب مدیر کلید مستقل دارد؛ حساب مقصد از خود کلید مشخص می‌شود و نیازی به ارسال شناسهٔ حساب در درخواست نیست. برای عوض‌کردن حساب در MacroDroid، کلید حساب مدیر دیگر را استفاده کنید.

درخواست HTTP:

```http
POST https://YOUR-KOMOD-HOST/api/automation/links
Authorization: Bearer komod_link_YOUR_KEY
Content-Type: application/json

{"url":"https://www.youtube.com/watch?v=EXAMPLE"}
```

برای ارسال مستقیم فایل در تلگرام (مثلاً از طریق ایجنت میوز یا MacroDroid):

```json
{
  "url": "https://www.instagram.com/reel/EXAMPLE/",
  "send_to_telegram": true,
  "save_to_library": false
}
```

لینک اینستاگرام و یوتیوب پذیرفته می‌شود. پارامترهای اختیاری:
- `folder_id`: شناسهٔ کشوی مقصد؛ در صورت حذف (یا نبود آن کشو)، فایل در کشوی پیش‌فرض همان حساب ذخیره می‌شود.
- `send_to_telegram` (پیش‌فرض: `false`): در صورت `true`، فایل پس از دانلود به مقصد پیش‌فرض تلگرام یا چت خصوصی ربات برای همین حساب ارسال می‌شود.
- `save_to_library` (پیش‌فرض: `true`): در صورت `false` (همراه با `send_to_telegram: true`)، فایل فقط به تلگرام ارسال شده و در کتابخانه کمد ذخیره نمی‌ماند.
- `destination_ids` (پیش‌فرض: `[]`): فهرست شناسهٔ مقصدهای تلگرام ثبت‌شده در کمد (در صورت ارسال این فهرست، `send_to_telegram` خودکار فعال می‌شود).
- `quality` (اختیاری: `auto`، `audio`، `480`، `720`، `1080`؛ پیش‌فرض `480` برای یوتیوب و `auto` برای اینستاگرام).

پاسخ `202` شامل `job_id`، `telegram_id`، `save_to_library` و `send_to_telegram` است و به معنی ورود به صف است، نه پایان دانلود. نتیجهٔ پردازش در صف انتقال‌های برنامه دیده می‌شود.

برای لغو دسترسی، در همان صفحه «لغو کلید» را بزنید. «ساخت کلید تازه» کلید قبلی را فوراً بی‌اعتبار می‌کند. این کلید فقط در مسیرهای `/api/automation/links` پذیرفته می‌شود و برای APIهای دیگر کمد مجوز ندارد.

## اتصال ایجنت اینستاگرام (مثل میوز) به «دریافت از اینستاگرام» (چندکاربره)

اگر حساب اینستاگرامت به یک ایجنت خارجی (مثل میوز) وصل است و می‌خواهی هر شخصی که در دایرکت پست/ریلز یا لینک یوتیوب می‌فرستد فایلش را در تلگرامِ **خودش** تحویل بگیرد (بدون نیاز به Webhook مستقیم Meta)، ایجنت باید با همان کلید `komod_link_...` این درخواست را بفرستد:

```http
POST https://YOUR-KOMOD-HOST/api/automation/links/instagram-inbox
Authorization: Bearer komod_link_YOUR_KEY
Content-Type: application/json

{
  "sender_id": "INSTAGRAM_SENDER_ID",
  "sender_username": "ali_example",
  "sender_name": "علی",
  "url": "https://www.instagram.com/reel/EXAMPLE/",
  "text": "",
  "message_id": "optional-unique-message-id"
}
```

نکته‌ها:
- حداقل یکی از `sender_id` یا `sender_username` الزامی است.
- می‌توانی متن کامل دایرکت (مثلاً پیام شامل لینک یا دستور `مقصد` / `مقصد 1`) را در `text` بفرستی.
- پاسخ سرور یک فیلد آماده `reply_text` دارد که ایجنت می‌تواند مستقیم در دایرکت برای کاربر ارسال کند:
  - `status: "pairing_required"`: کاربر تازه است؛ `reply_text` شامل دستور `/instagram CODE` برای اتصال به ربات تلگرام است و پستش هم در صف انتظار ذخیره شده.
  - `status: "pending_approval"`: کاربر به تلگرام وصل شده و منتظر تأیید مدیر در **تنظیمات ← مدیریت ← دریافت از اینستاگرام** است.
  - `status: "queued"`: پست وارد صف دانلود و ارسال به تلگرام همان شخص شد.
  - `status: "command_handled"`: دستور `مقصد` پردازش شد و متن فهرست/تأیید مقصد در `reply_text` است.
  - `status: "limited"`: سهمیه یا فاصله زمانی رعایت نشده و پیام مناسب در `reply_text` برمی‌گردد.
  - `status: "blocked"` یا `"duplicate"`: `reply_text` مقدار `null` است.

پیش از اجرای نسخهٔ تازهٔ سرور، مهاجرت دیتابیس را با `alembic upgrade head` اجرا کنید.
