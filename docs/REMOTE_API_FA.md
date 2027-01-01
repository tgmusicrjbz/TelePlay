# کنترل کمد از راه دور

## راه‌اندازی

بعد از نصب این نسخه، در پوشهٔ `backend` دستور `python -m alembic upgrade head` را اجرا و سرویس را با نسخهٔ جدید وب و بک‌اند راه‌اندازی کنید. مهاجرت `20270101_0036` جدول `remote_api_grants` را برای مجوزها و مصرف روزانهٔ هر حساب اضافه می‌کند.

### افزودن کاربر و تعیین دسترسی

۱. مدیر از **تنظیمات ← مدیریت ← کاربران ← افزودن کاربر** شناسهٔ عددی تلگرام را ثبت می‌کند. در چت خصوصی ربات هم می‌تواند دستور `/adduser 123456789` را با شناسهٔ کاربر بفرستد. ثبت دوبارهٔ شناسه حساب غیرفعال را با حفظ اطلاعات قبلی فعال می‌کند.

۲. برای دادن مجوز به کاربر عادی، در **کاربران ← فعال‌ها ← جزئیات و محدودیت‌ها**، قابلیت‌ها را انتخاب و سقف روزانهٔ هرکدام را ذخیره کنید. مدیران دسترسی کامل قبلی را دارند. کاربر عادی تا فعال شدن حداقل یک قابلیت نمی‌تواند کلید بسازد. تغییر مجوز روی کلید فعلی اعمال می‌شود. برداشتن همهٔ مجوزها و ذخیره، کلید را هم باطل می‌کند.

۳. صاحب حساب در **تنظیمات ← ورود و امنیت ← کلید API** مجوزها و مصرف امروز را می‌بیند و «ساخت کلید» را می‌زند. هر حساب یک کلید مستقل با پیشوند `komod_api_` دارد. متن کلید تنها یک بار نمایش داده می‌شود. آن را مثل رمز عبور نگه دارید. تعویض یا لغو کلید و خروج از همهٔ دستگاه‌ها دسترسی قبلی را قطع می‌کند. کلید قدیمی [ارسال لینک](LINK_AUTOMATION_FA.md) همچنان دسترسی محدود قبلی را دارد.

### نحوهٔ شمارش

- صفر یعنی بدون سقف روزانهٔ API برای قابلیت انتخاب‌شده. سهمیه‌های حساب و محدودیت‌های سرویس همچنان اعمال می‌شوند. شمارنده‌ها ساعت ۰۰:۰۰ به وقت جهانی (UTC) از نو شروع می‌شوند. تعویض کلید و تغییر مجوز مصرف را پاک نمی‌کند.
- هر درخواست مجاز یک واحد از هر قابلیت موردنیاز کم می‌کند، حتی اگر اجرای آن بعداً خطا بدهد. درخواست‌های جداگانهٔ پخش با هدر Range و واکشی تصویر بندانگشتی هم جدا شمرده می‌شوند. مشاهدهٔ وضعیت و کنترل کارهای صف و دریافت پیش‌نمایش صدا سهمیهٔ جدید مصرف نمی‌کنند.
- تبدیل فایل متنی به صدا به مجوز خواندن هم نیاز دارد. برای تبدیل متن به صدا بدون مجوز ارسال به تلگرام، از حالت `preview` استفاده کنید. ذخیرهٔ صدای ساخته‌شده همراه با ارسال است. ارسال خروجی رونویسی یا دریافت لینک به تلگرام هم به مجوز ارسال نیاز دارد. ساخت کشوی تازه هنگام دریافت لینک به مجوز ویرایش نیاز دارد.

برای تغییر حساب کلید همان حساب را به کار ببرید. ارسال `workspace` یا هدر `X-Workspace-User` مجاز نیست. خود کلید گاوصندوق را باز نمی‌کند. با این کلید نمی‌توان کلید دیگری ساخت، کاربران را مدیریت کرد یا تنظیمات امنیتی را تغییر داد.

نشانی پایه `https://YOUR-HOST/api/v1` است. مشخصات کامل مسیرها و پارامترها را از `/api/v1/openapi.json` بگیرید و در ابزارهایی مثل Postman وارد کنید. کلید را فقط در هدر `Authorization: Bearer <key>` و روی HTTPS بفرستید. بدنه‌ها به‌جز آپلود از نوع JSON هستند.

## شروع با PowerShell

کلید را در متغیر محیطی `KOMOD_API_KEY` قرار دهید. نمونه‌ها در PowerShell 7 اجرا می‌شوند.

```powershell
$base = 'https://YOUR-HOST/api/v1'
$headers = @{ Authorization = "Bearer $env:KOMOD_API_KEY" }
$files = Invoke-RestMethod "$base/files?all_levels=true&per_page=50" -Headers $headers
$files.files | Select-Object id, file_name, file_type, folder_id
Invoke-RestMethod "$base/folders/tree" -Headers $headers
Invoke-RestMethod "$base/delivery/destinations" -Headers $headers
```

برای هر درخواست بعدی، شناسهٔ عددی `id` را از پاسخ بخوانید. مثلاً ورودی `file_id` برای رونویسی، همان `id` عددی فایل است. فیلد رشته‌ای `file_id` در پاسخ فهرست فایل‌ها شناسهٔ داخلی تلگرام است. در مثال‌های زیر اعداد نمونه را با شناسه‌های حساب خود جایگزین کنید.

```powershell
$body = @{ text = 'سلام، این یک نمونه است.'; output_mode = 'preview' } | ConvertTo-Json
$job = Invoke-RestMethod "$base/tts/jobs" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $body
$result = Invoke-RestMethod "$base/tts/jobs/$($job.job_id)" -Headers $headers
$result | Select-Object state, progress, message, stream_url
```

درخواست دوم را هر چند ثانیه یک‌بار تا وضعیت `done`، `error` یا `cancelled` تکرار کنید. در صورت موفقیت پیش‌نمایش، صدا را با همان هدر بگیرید.

```powershell
Invoke-RestMethod "$base/tts/jobs/$($job.job_id)/audio" -Headers $headers -OutFile 'preview.wav'
```

## فایل‌ها، پوشه‌ها و جعبه‌ها

مسیرهای جدول به نشانی پایه اضافه می‌شوند. برای جست‌وجو در تمام پوشه‌ها از `GET /files?all_levels=true&search=demo&page=1&per_page=20` استفاده کنید.

| عملیات | درخواست | نمونهٔ بدنه یا توضیح |
|---|---|---|
| آپلود | `POST /files/upload` | فرم multipart با فیلد فایل `upload` و فیلدهای اختیاری `folder_id` و `description` |
| مشخصات و دانلود | `GET /files/12` و `GET /stream/12?download=1` | برای پخش از هدر Range هم می‌توان استفاده کرد |
| ویرایش فایل | `PATCH /files/12` | `{"file_name":"demo.md","folder_id":7,"tags":["درس"],"is_favorite":true}` |
| خواندن یا تغییر متن یادداشت | `GET` یا `PATCH /files/12/text` | `{"content":"متن تازه"}` |
| حذف فایل | `DELETE /files/12` | بسته به تنظیم `delete_storage_files` ممکن است پیام ذخیره‌سازی هم حذف شود |
| پوشه‌ها | `GET /folders/tree` یا `GET /folders/7` | فهرست فرزندان با `GET /folders?parent_id=7` |
| ساخت پوشه | `POST /folders` | `{"name":"آموزش","parent_id":7}` |
| ویرایش و حذف پوشه | `PATCH` یا `DELETE /folders/8` | `{"name":"جلسه‌ها"}`، حذف پوشه محتویات را یک سطح بالا می‌برد |
| جعبه‌ها | `GET /packs?all_folders=true` یا `GET /packs/4` | هر عضو جعبه یک `id` مجزا دارد |
| ساخت جعبه | `POST /packs` | `{"name":"درس‌ها","parent_folder_id":7,"file_ids":[12,13]}` |
| ویرایش و حذف جعبه | `PATCH` یا `DELETE /packs/4` | `{"name":"آرشیو","description":"ترم اول"}`، حذف جعبه فایل‌های اصلی را نگه می‌دارد |
| افزودن عضو | `POST /packs/4/items` | `{"file_ids":[14]}` |
| مرتب‌سازی | `PUT /packs/4/reorder` | `{"item_ids":[31,33,32]}` با شناسهٔ تمام اعضا |
| حذف عضو | `DELETE /packs/4/items/31` | عدد آخر شناسهٔ عضو است |

```powershell
$form = @{ upload = Get-Item -LiteralPath './lesson.md'; folder_id = 7 }
Invoke-RestMethod "$base/files/upload" -Method Post -Headers $headers -Form $form
```

## تبدیل متن و صدا

درخواست ساخت با کد `202` و `job_id` پاسخ می‌گیرد. وضعیت، درصد پیشرفت و نتیجه را با `GET /tts/jobs/{job_id}` یا `GET /stt/jobs/{job_id}` بخوانید. برای لغو، `POST` را به همان مسیر با پسوند `/cancel` بفرستید.

### متن به صدا

برای `POST /tts/jobs` یکی از دو ورودی `text` یا `file_id` را بدهید. بازه اختیاری است. `start` از صفر شروع می‌شود و `end` اولین نویسهٔ خارج از انتخاب است. مبنا متن برگشتی از `GET /files/{id}/text` و شمارش نویسه‌های Unicode در پایتون است. فایل متنی باید قابل پیش‌نمایش و حداکثر ۱ مگابایت باشد. طول انتخاب حداکثر ۲۰۰ هزار نویسه و تابع سقف حساب است.

```json
{"file_id":12,"start":0,"end":120,"title":"مقدمه","speed":1.1,"folder_id":7,"destination_id":3}
```

حالت پیش‌فرض `save` فایل را ذخیره می‌کند و یک کپی به مقصد مشخص‌شده یا چت صاحب حساب می‌فرستد. `telegram` فقط ارسال می‌کند و `preview` پیش‌نمایش موقت می‌سازد و مقصد نمی‌پذیرد. مسیر `stream_url` نسبت به دامنهٔ سرور است و هدر احراز هویت لازم دارد.

### صدا یا ویدیو به متن

`POST /stt/jobs` فایل صوتی یا ویدیویی موجود را می‌پذیرد. برای فایل جدید ابتدا آن را آپلود کنید.

```json
{"file_id":13,"title":"متن جلسه","folder_id":7,"destination_id":3,"prompt":"زمان هر بخش را بنویس.","post_prompts":["غلط‌های نگارشی را اصلاح کن."]}
```

در حالت `save` متن در کمد ذخیره می‌شود. با `output_mode: "temporary"` نتیجه را بدون ذخیره در کمد از `content` بخوانید. در هر دو حالت `destination_id` اختیاری است و ارسال به تلگرام را فعال می‌کند. اگر کپی خروجی ذخیره‌شده ارسال نشود، `delivery_failed` را بررسی کنید. برای ویرایش هوشمند متن انتخابی هم `POST /stt/refine/jobs` با `{"content":"متن من","prompt":"نشانه‌گذاری را اصلاح کن"}` و سپس `GET /stt/refine/jobs/{job_id}` در دسترس است.

## افزودن لینک و ارسال به تلگرام

برای یوتیوب، اینستاگرام، پین پینترست و Castbox از `POST /files/import-link` استفاده کنید. نمونهٔ ذخیره و ارسال هم‌زمان چنین است.

```json
{"url":"https://www.youtube.com/watch?v=VIDEO_ID","quality":"720","folder_id":7,"destination_ids":[3,6],"save_to_library":true}
```

- تنها فیلد الزامی `url` است. پیش‌فرض، ذخیره در کمد است. برای یوتیوب کیفیت‌های `auto`، `audio`، `480`، `720` و `1080` پذیرفته می‌شوند.
- `destination_ids` ارسال را فعال می‌کند. برای ارسال بدون ذخیره از `save_to_library: false` استفاده کنید. با `send_to_telegram: true` و بدون شناسهٔ مقصد، مقصد پیش‌فرض یا چت صاحب حساب انتخاب می‌شود.
- وضعیت را با `GET /files/import-link/status/{job_id}` دنبال کنید. برای فایل‌های ذخیره‌شده، شناسه‌های `saved_items[].file_id` را می‌توان در درخواست بعدی به کار برد. سقف ثبت لینک ۱۰ درخواست در دقیقه به ازای IP است.
- برای ارسال فایل‌های موجود، `POST /files/send-to-telegram` با `{"ids":[12,13],"destination_ids":[3]}` بفرستید.

## مقصد و تنظیمات

| درخواست | کاربرد |
|---|---|
| `GET /delivery/destinations` | دریافت شناسهٔ عددی مقصد برای `destination_id` یا `destination_ids` |
| `POST /delivery/destinations` | `{"name":"کانال من","chat_id":-1001234567890,"is_default":true}` با شناسهٔ چت تلگرام و دسترسی ربات |
| `PATCH /delivery/destinations/3` | `{"enabled":true,"is_default":true,"name":"آموزش"}` |
| `DELETE /delivery/destinations/3` | حذف مقصد |
| `GET /tts/settings` | مشاهدهٔ صداها، مدل‌ها، سهمیه و تنظیمات TTS و STT |
| `PUT /tts/settings` | `voice` و `model` را از پاسخ GET بفرستید و در صورت نیاز `speed`، `stt_model`، `stt_mode`، `folder_id` یا `style` را تغییر دهید |
| `GET` و `PUT /accounts/preferences` | مثلاً `{"incoming_routing_mode":"type","incoming_type_folders":{"audio":7},"delete_storage_files":false}` |
| `GET` و `PUT /accounts/bot-upload-drawer` | محل آپلود ربات با `{"folder_id":7}` |
| `GET` و `PUT /accounts/tags` و `/accounts/saved-filters` | تنظیم برچسب‌ها و فیلترها طبق OpenAPI |

این مسیرها تنظیمات ذخیره‌شده روی سرور را تغییر می‌دهند. تنظیمات محلی دستگاه مثل ظاهر و انتخاب‌های ذخیره‌شده در مرورگر مستقل هستند.

در خطاها فیلد `detail` را بخوانید. کد `401` برای کلید نامعتبر، `403` برای دسترسی غیرمجاز، `404` برای منبع یا مقصد ناموجود، `423` برای گاوصندوق قفل‌شده، `422` برای ورودی نامعتبر، `429` برای محدودیت درخواست یا سهمیه و `503` برای سرویس پیکربندی‌نشده است.

برای اجرای تست HTTP در محیط توسعه، در پوشهٔ backend ابتدا `python -m pip install "httpx>=0.27,<1"` و سپس `python -m unittest discover -s tests -p test_remote_api.py` را اجرا کنید.
