const MAX_BYTES = 19 * 1024 * 1024;
const API_JOB_PREFIX = 'api-transcribe:';
const API_JOB_TTL = 24 * 60 * 60;

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const apiJob = /^\/(?:api\/)?transcribe\/jobs\/([a-f0-9]{32})$/.exec(pathname);
    if (apiJob) return handleApiJob(request, env, ctx, apiJob[1]);
    if (pathname === '/transcribe' || pathname === '/api/transcribe') {
      return handleApi(request, env);
    }
    if (request.method === 'GET') return handleGet(request, env);
    if (request.method === 'POST') return handlePost(request, env, ctx);
    return new Response('Method not allowed', { status: 405 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(pollJobs(env));
  },
};

// ---- Transcription API for Mehdi's other bots ----
// POST /transcribe with header  X-API-Key: <TRANSCRIBE_API_KEY secret>
// Body options: multipart form (field "file"), raw audio/video bytes with a
// matching Content-Type, or JSON { audio_base64, mime_type } / { url }.
// Returns JSON { ok: true, text, duration_ms }.
async function handleApi(request, env) {
  if (request.method === 'GET') {
    return json({
      ok: true,
      endpoint: 'POST /transcribe',
      auth: 'X-API-Key header (TRANSCRIBE_API_KEY secret)',
      body: 'multipart field "file", raw audio/video bytes, or JSON {audio_base64, mime_type} / {url}',
      max_bytes: MAX_BYTES,
      gemini_keys: geminiKeys(env).length,
      async_jobs: Boolean(env.JOBS),
    });
  }
  if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
  const denied = authorizeApi(request, env);
  if (denied) return denied;
  const started = Date.now();
  try {
    const { bytes, mime, kind } = await readApiMedia(request);
    if (!bytes?.byteLength) return json({ ok: false, error: 'empty file' }, 400);
    if (bytes.byteLength > MAX_BYTES) {
      return json({ ok: false, error: `file larger than ${MAX_BYTES} bytes` }, 413);
    }
    const text = (await transcribeWithGemini(bytes, mime, env, kind)).trim();
    return json({ ok: true, text, duration_ms: Date.now() - started });
  } catch (err) {
    console.error('[api]', err?.message || err);
    const status = err?.status === 429 ? 429 : err?.status >= 400 && err?.status < 500 ? 502 : 500;
    return json({ ok: false, error: String(err?.message || 'transcription failed') }, status);
  }
}

function authorizeApi(request, env) {
  if (!env.TRANSCRIBE_API_KEY) {
    return json({ ok: false, error: 'TRANSCRIBE_API_KEY secret is not set' }, 503);
  }
  const given =
    request.headers.get('X-API-Key') ||
    (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!given || given !== env.TRANSCRIBE_API_KEY) {
    return json({ ok: false, error: 'unauthorized' }, 401);
  }
  return null;
}

async function geminiKeyReference(key) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function apiJobResult(job, status = 200) {
  const result = { ok: true, state: job.state };
  if (job.state === 'done') result.text = job.text;
  if (job.state === 'failed') result.error = job.error;
  return json(result, status);
}

async function handleApiJob(request, env, ctx, id) {
  const denied = authorizeApi(request, env);
  if (denied) return denied;
  if (request.method !== 'GET' && request.method !== 'PUT') {
    return json({ ok: false, error: 'method not allowed' }, 405);
  }
  if (!env.JOBS) return json({ ok: false, error: 'job storage unavailable' }, 503);
  const storageKey = API_JOB_PREFIX + id;
  try {
    const job = await env.JOBS.get(storageKey, 'json');
    if (request.method === 'PUT') {
      if (job) return apiJobResult(job, job.state === 'pending' ? 202 : 200);
      const type = (request.headers.get('Content-Type') || '').toLowerCase();
      if (!type.startsWith('multipart/form-data')) {
        return json({ ok: false, error: 'multipart file is required' }, 400);
      }
      const { bytes, mime, kind } = await readApiMedia(request).catch(() => ({}));
      if (!bytes?.byteLength) return json({ ok: false, error: 'empty or invalid file' }, 400);
      if (bytes.byteLength > MAX_BYTES) return json({ ok: false, error: 'file too large' }, 413);
      if (kind !== 'audio' || !mime.startsWith('audio/')) {
        return json({ ok: false, error: 'audio file is required' }, 400);
      }
      const keys = geminiKeys(env);
      if (!keys.length) return json({ ok: false, error: 'transcription provider unavailable' }, 503);
      const models = new Set([env.GEMINI_MODEL || 'gemini-transcribe-1', env.FALLBACK_MODEL || 'gemini-3.8-flash']);
      let lastError;
      for (const model of models) {
        for (const key of keys) {
          let interaction;
          try {
            interaction = await startLongJob(bytes, mime, env, key, model);
          } catch (error) {
            if (!error.retryable && error.status !== 404) throw error;
            lastError = error;
            continue;
          }
          const accepted = { ...interaction, state: 'pending', keyRef: await geminiKeyReference(key) };
          await env.JOBS.put(storageKey, JSON.stringify(accepted), { expirationTtl: API_JOB_TTL });
          return apiJobResult(accepted, 202);
        }
      }
      throw lastError;
    }
    if (!job) return json({ ok: false, error: 'job not found' }, 404);
    if (job.state !== 'pending') return apiJobResult(job);
    let apiKey;
    for (const key of geminiKeys(env)) {
      if (await geminiKeyReference(key) === job.keyRef) {
        apiKey = key;
        break;
      }
    }
    let result;
    if (!apiKey) {
      result = { state: 'failed', error: 'transcription key is no longer available' };
    } else {
      const poll = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(job.id)}`,
        { headers: { 'x-goog-api-key': apiKey } }
      );
      if (poll.status === 401 || poll.status === 403 || poll.status === 404) {
        result = { state: 'failed', error: 'transcription job is no longer available at the provider' };
      } else {
        if (!poll.ok) throw httpError(poll.status, await poll.text().catch(() => ''));
        const interaction = await poll.json();
        if (interaction.status === 'completed') {
          const text = parseInteraction(interaction).trim();
          result = text ? { state: 'done', text: fixTerms(text) }
            : { state: 'failed', error: 'empty transcript' };
        } else if (['failed', 'cancelled', 'incomplete'].includes(interaction.status)) {
          result = { state: 'failed', error: `transcription ${interaction.status}` };
        } else {
          return apiJobResult(job);
        }
      }
    }
    await env.JOBS.put(storageKey, JSON.stringify(result), { expirationTtl: API_JOB_TTL });
    if (apiKey && job.fileName) ctx.waitUntil(deleteGeminiFile(job.fileName, apiKey));
    return apiJobResult(result);
  } catch (error) {
    const status = error?.status === 429 ? 429 : 502;
    console.error('[api job]', error?.status || error?.name || 'failed');
    return json({ ok: false, error: 'transcription provider or job storage unavailable' }, status);
  }
}

function mediaKind(mime, filename = '') {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  const byExt = EXT_MIME[ext];
  const effective = (mime || '').startsWith('audio/') || (mime || '').startsWith('video/')
    ? mime
    : byExt || mime || 'audio/ogg';
  return {
    mime: normalizeMime({ mime_type: effective }),
    kind: effective.startsWith('video/') ? 'video' : 'audio',
  };
}

async function readApiMedia(request) {
  const type = (request.headers.get('Content-Type') || '').toLowerCase();
  if (type.startsWith('multipart/form-data')) {
    const form = await request.formData();
    const file = form.get('file') || form.get('audio') || form.get('video');
    if (!file || typeof file === 'string') throw new Error('multipart field "file" is required');
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { bytes, ...mediaKind(file.type, file.name || '') };
  }
  if (type.includes('application/json')) {
    const body = await request.json();
    if (body.url) {
      const url = new URL(body.url);
      if (url.protocol !== 'https:') throw new Error('url must be https');
      const res = await fetch(url);
      if (!res.ok) throw new Error(`download failed: ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { bytes, ...mediaKind(body.mime_type || res.headers.get('Content-Type'), url.pathname) };
    }
    const b64 = body.audio_base64 || body.data || body.base64;
    if (!b64) throw new Error('audio_base64 or url is required');
    const bytes = base64ToBytes(b64);
    return { bytes, ...mediaKind(body.mime_type, body.filename || '') };
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  const filename =
    request.headers.get('X-Filename') || new URL(request.url).searchParams.get('filename') || '';
  return { bytes, ...mediaKind(type.split(';')[0], filename) };
}

function base64ToBytes(b64) {
  const clean = String(b64).replace(/^data:[^,]+,/, '').replace(/\s/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function handleGet(request, env) {
  const url = new URL(request.url);
  const base = `${url.origin}${url.pathname}`;
  const keyCount = geminiKeys(env).length;
  const checks = [
    ['BOT_TOKEN', !!env.BOT_TOKEN],
    [`GEMINI_API_KEY (${keyCount} key${keyCount === 1 ? '' : 's'})`, keyCount > 0],
    ['ALLOWED_CHAT_ID', !!env.ALLOWED_CHAT_ID],
  ];
  let webhook = '⚠️ ثبت نشده';
  if (env.BOT_TOKEN) {
    const secret = await deriveSecret(env.BOT_TOKEN);
    const r = await tg('setWebhook', env.BOT_TOKEN, {
      url: base,
      secret_token: secret,
      allowed_updates: ['message'],
    });
    webhook = r?.ok ? '✅ ثبت شد' : `❌ ${r?.description || 'failed'}`;
  }
  const rows = checks
    .map(([name, ok]) => `<li><code>${name}</code> ${ok ? '✅' : '❌ missing'}</li>`)
    .join('');
  const ready = checks.every(([, ok]) => ok);
  return new Response(
    `<!DOCTYPE html><html lang="fa" dir="rtl"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>وضعیت ربات ویس به متن</title>
<style>body{background:#0f172a;color:#e2e8f0;font-family:Tahoma,sans-serif;display:flex;justify-content:center;padding:40px 16px;margin:0}.card{background:#1e293b;border:1px solid #334155;border-radius:16px;padding:28px;max-width:520px;width:100%}li{padding:8px 0;border-bottom:1px dashed #334155}code{background:#0f172a;padding:2px 8px;border-radius:6px}.ok{color:#22c55e;font-weight:bold}</style>
</head><body><div class="card"><h1>🎙️ ربات ویس به متن مهدی</h1><ul>${rows}</ul>
<p>وب‌هوک: ${webhook}</p>
<p class="${ready ? 'ok' : ''}">${ready ? '✅ همه‌چیز آماده است؛ در تلگرام ویس یا فایل صوتی بفرست.' : 'مقادیر ❌ را در Cloudflare → Worker → Settings → Variables and Secrets اضافه کن و این صفحه را دوباره باز کن.'}</p>
<p>مدل: <code>${escapeHtml(env.GEMINI_MODEL || 'gemini-transcribe-1')}</code></p>
</div></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

async function handlePost(request, env, ctx) {
  if (!env.BOT_TOKEN) return json({ ok: false }, 500);
  const secret = await deriveSecret(env.BOT_TOKEN);
  if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== secret) {
    return json({ ok: false }, 403);
  }
  const update = await request.json();
  ctx.waitUntil(processUpdate(update, env));
  return json({ ok: true });
}

const EXT_MIME = {
  mp3: 'audio/mpeg', m4a: 'audio/m4a', aac: 'audio/aac', wav: 'audio/wav',
  wave: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus',
  flac: 'audio/flac', aiff: 'audio/aiff', aif: 'audio/aiff', webm: 'audio/webm',
  amr: 'audio/amr', wma: 'audio/x-ms-wma', mp4: 'video/mp4', m4v: 'video/mp4',
  mov: 'video/quicktime', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  mpg: 'video/mpeg', mpeg: 'video/mpeg', wmv: 'video/x-ms-wmv',
  '3gp': 'video/3gpp', flv: 'video/x-flv',
};

function getMedia(msg) {
  if (msg.voice) return { ...msg.voice, kind: 'audio', mime_type: msg.voice.mime_type || 'audio/ogg' };
  if (msg.audio) return { ...msg.audio, kind: 'audio', mime_type: msg.audio.mime_type || 'audio/mpeg' };
  if (msg.video) return { ...msg.video, kind: 'video', mime_type: msg.video.mime_type || 'video/mp4' };
  if (msg.video_note) return { ...msg.video_note, kind: 'video', mime_type: 'video/mp4' };
  if (msg.animation) return { ...msg.animation, kind: 'video', mime_type: msg.animation.mime_type || 'video/mp4' };
  if (msg.document) {
    const doc = msg.document;
    const ext = (doc.file_name || '').split('.').pop()?.toLowerCase() || '';
    const mime = (doc.mime_type || '').toLowerCase();
    if (mime.startsWith('audio/') || EXT_MIME[ext]?.startsWith('audio/')) {
      return { ...doc, kind: 'audio', mime_type: mime.startsWith('audio/') ? mime : EXT_MIME[ext] };
    }
    if (mime.startsWith('video/') || EXT_MIME[ext]?.startsWith('video/')) {
      return { ...doc, kind: 'video', mime_type: mime.startsWith('video/') ? mime : EXT_MIME[ext] };
    }
  }
  return null;
}

async function processUpdate(update, env) {
  const msg = update?.message;
  if (!msg?.chat?.id) return;
  const chatId = msg.chat.id;
  const token = env.BOT_TOKEN;
  const allowed = parseIds(env.ALLOWED_CHAT_ID);
  const isAllowed = allowed.includes(chatId);

  if (msg.text === '/id') {
    return sendMessage(token, chatId, `شناسه چت تو: <code>${chatId}</code>`, msg.message_id);
  }
  if (msg.text === '/start') {
    const missing = [];
    if (!geminiKeys(env).length) missing.push('GEMINI_API_KEY');
    if (!allowed.length) missing.push('ALLOWED_CHAT_ID');
    const text = missing.length
      ? `⚠️ راه‌اندازی کامل نیست: ${missing.join(', ')}\nشناسه چت تو: <code>${chatId}</code>`
      : isAllowed
        ? '✅ آماده‌ام مهدی 🎙️ ویس، فایل صوتی یا ویدیو بفرست تا متنش رو دربیارم.'
        : '⛔ این ربات خصوصی است.';
    return sendMessage(token, chatId, text, msg.message_id);
  }

  const media = getMedia(msg);
  if (!media) {
    if (isAllowed) {
      return sendMessage(token, chatId, 'یک <b>ویس</b>، <b>فایل صوتی</b> یا <b>ویدیو</b> بفرست 🎙️\nفرمت‌های صوتی مثل MP3 و M4A و ویدیوهای MP4 هم قبولن.', msg.message_id);
    }
    return;
  }
  if (!allowed.length) {
    return sendMessage(
      token,
      chatId,
      `🚧 اول <code>ALLOWED_CHAT_ID</code> را در Cloudflare ثبت کن.\nشناسه چت تو: <code>${chatId}</code>`,
      msg.message_id
    );
  }
  if (!isAllowed) {
    return sendMessage(token, chatId, '⛔ این ربات خصوصی است.', msg.message_id);
  }
  return transcribe(msg, media, env);
}

async function transcribe(msg, media, env) {
  const chatId = msg.chat.id;
  const token = env.BOT_TOKEN;
  let feedbackId = null;
  try {
    if (media.file_size && media.file_size > MAX_BYTES) {
      return sendMessage(
        token,
        chatId,
        '⚠️ فایل بزرگ‌تر از ۱۹ مگابایت است. فعلاً فایل را کوچک‌تر یا چندتکه بفرست.',
        msg.message_id
      );
    }
    const feedback = await sendMessage(
      token,
      chatId,
      '⏳ فایل رسید؛ دارم متنش رو درمیارم…',
      msg.message_id
    );
    feedbackId = feedback?.result?.message_id || null;
    tg('sendChatAction', token, { chat_id: chatId, action: 'typing' }).catch(() => {});

    const file = await tg('getFile', token, { file_id: media.file_id });
    if (!file?.ok || !file?.result?.file_path) {
      throw new Error(`getFile failed: ${file?.description || 'unknown'}`);
    }
    const res = await fetch(
      `https://api.telegram.org/file/bot${token}/${file.result.file_path}`
    );
    if (!res.ok) throw new Error(`download failed: ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > MAX_BYTES) throw new Error('file too large');

    const mime = normalizeMime(media);
    const isLong = media.kind !== 'video' && ((media.duration || 0) > 900 || bytes.byteLength > 8 * 1024 * 1024);
    if (isLong && env.JOBS) {
      const keys = geminiKeys(env);
      let started = null;
      let lastErr = null;
      for (let i = 0; i < keys.length && !started; i++) {
        try {
          started = { ...(await startLongJob(bytes, mime, env, keys[i], env.GEMINI_MODEL || 'gemini-transcribe-1')), keyIndex: i };
        } catch (err) {
          lastErr = err;
          if (!err.retryable) throw err;
        }
      }
      if (!started) throw lastErr || new Error('could not start long job');
      await env.JOBS.put('job:' + started.id, JSON.stringify({
        id: started.id, fileName: started.fileName, keyIndex: started.keyIndex,
        chatId, messageId: msg.message_id, feedbackId, createdAt: Date.now(), attempts: 0, fileId: media.file_id, mime, duration: media.duration || 0,
      }), { expirationTtl: 6 * 60 * 60 });
      if (feedbackId) {
        tg('editMessageText', token, {
          chat_id: chatId, message_id: feedbackId,
          text: '⏳ فایل طولانی رسید؛ در پس‌زمینه دارم متنش رو درمیارم و وقتی آماده شد همین‌جا می‌فرستم.',
        }).catch(() => {});
      }
      return;
    }
    const text = (await transcribeWithGemini(bytes, mime, env, media.kind, media.duration || 0)).trim();
    if (feedbackId) {
      tg('deleteMessage', token, { chat_id: chatId, message_id: feedbackId }).catch(() => {});
    }
    if (!text) {
      return sendMessage(token, chatId, '🤔 صدای واضحی نشنیدم.', msg.message_id);
    }
    await sendTranscript(token, chatId, text, msg.message_id);
  } catch (err) {
    console.error('[transcribe]', err?.message || err);
    if (feedbackId) {
      tg('deleteMessage', token, { chat_id: chatId, message_id: feedbackId }).catch(() => {});
    }
    let text = '🤖 تبدیل انجام نشد؛ چند ثانیه بعد دوباره بفرست.';
    if (err?.status === 429) text = '😴 سهمیهٔ همهٔ کلیدهای Gemini موقتاً پر شده؛ حدود یک دقیقه بعد دوباره بفرست.';
    if (err?.status === 400 || err?.status === 401 || err?.status === 403) {
      text = '⚠️ Gemini درخواست را قبول نکرد؛ احتمالاً کلید، مدل یا دسترسی منطقه‌ای مشکل دارد.';
    }
    return sendMessage(token, chatId, text, msg.message_id);
  }
}

function normalizeMime(media) {
  let mime = (media.mime_type || 'audio/ogg').split(';')[0].trim().toLowerCase();
  if (mime === 'audio/x-m4a' || mime === 'audio/mp4') mime = 'audio/m4a';
  if (mime === 'audio/mp3') mime = 'audio/mpeg';
  if (mime === 'audio/x-wav') mime = 'audio/wav';
  if (mime === 'audio/x-flac') mime = 'audio/flac';
  if (mime === 'video/x-matroska') mime = 'video/mp4';
  return mime;
}

const DEFAULT_VOCABULARY = [
  'API', 'SDK', 'Cloudflare', 'Worker', 'webhook', 'deploy', 'deployment',
  'server', 'client', 'frontend', 'backend', 'database', 'query', 'cache',
  'token', 'prompt', 'Gemini', 'Telegram', 'Python', 'JavaScript',
  'TypeScript', 'React', 'Node.js', 'GitHub', 'Docker', 'Kubernetes',
  'Linux', 'Android', 'iOS', 'CPU', 'GPU', 'RAM', 'SSD', 'HTTP', 'HTTPS',
  'JSON', 'SQL', 'MongoDB', 'PostgreSQL', 'Redis', 'AWS', 'Azure',
  'Google Cloud', 'machine learning', 'deep learning', 'neural network',
  'dataset', 'inference', 'embedding', 'algorithm', 'function', 'variable',
  'class', 'object', 'array', 'string', 'boolean', 'bug', 'debug',
  'runtime', 'framework', 'library', 'package', 'module', 'interface',
  'protocol', 'VPN', 'DNS', 'IP', 'URL', 'domain', 'hosting', 'latency',
  'firewall', 'encryption', 'authentication', 'authorization', 'username',
  'software', 'hardware', 'download', 'upload', 'backup', 'branch',
  'commit', 'merge', 'pull request', 'terminal', 'bash', 'PowerShell',
  'VS Code', 'ChatGPT', 'OpenAI', 'Muse',
  'Nginx', 'Metricbeat', 'Heartbeat', 'Filebeat', 'Packetbeat', 'Auditbeat',
  'Winlogbeat', 'Elasticsearch', 'Logstash', 'Kibana', 'Elastic Agent',
  'Grafana', 'Prometheus', 'Alertmanager', 'Zabbix', 'Nagios', 'Datadog',
  'New Relic', 'Splunk', 'Sentry', 'uptime', 'latency', 'throughput',
  'monitoring', 'observability', 'dashboard', 'endpoint', 'reverse proxy',
  'load balancer', 'SSL', 'TLS', 'certificate', 'firewall', 'VPN', 'DNS',
];

function customVocabulary(env) {
  const extra = (env.CUSTOM_VOCABULARY || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  return [...new Set([...DEFAULT_VOCABULARY, ...extra])].slice(0, 1000);
}

function geminiKeys(env) {
  const keys = [];
  const add = (value) => {
    for (const part of String(value || '').split(/[\s,;]+/)) {
      const key = part.trim();
      if (key && !keys.includes(key)) keys.push(key);
    }
  };
  add(env.GEMINI_API_KEY);
  add(env.GEMINI_API_KEYS);
  for (let i = 2; i <= 10; i++) add(env[`GEMINI_API_KEY_${i}`]);
  return keys;
}

const TERM_FIXES = [
  [/انجین[\s\u200c-]*ایکس/g, 'Nginx'],
  [/متریک[\s\u200c-]*بیت/g, 'Metricbeat'],
  [/هارت[\s\u200c-]*بیت/g, 'Heartbeat'],
  [/فایل[\s\u200c-]*بیت/g, 'Filebeat'],
  [/پکت[\s\u200c-]*بیت/g, 'Packetbeat'],
  [/الاستیک[\s\u200c-]*سرچ/g, 'Elasticsearch'],
  [/لاگ[\s\u200c-]*استش/g, 'Logstash'],
  [/کیبانا/g, 'Kibana'],
  [/گرافانا/g, 'Grafana'],
  [/پرومتئوس/g, 'Prometheus'],
  [/زابیکس/g, 'Zabbix'],
  [/کلاود[\s\u200c-]*فلر/g, 'Cloudflare'],
  [/داکر/g, 'Docker'],
  [/کوبرنتیز|کوبرنتس/g, 'Kubernetes'],
  [/گیت[\s\u200c-]*هاب/g, 'GitHub'],
  [/وب[\s\u200c-]*هوک/g, 'webhook'],
  [/اند[\s\u200c-]*پوینت/g, 'endpoint'],
  [/ای[\s\u200c-]*پی[\s\u200c-]*آی/g, 'API'],
];

function fixTerms(text) {
  let out = text;
  for (const [pattern, replacement] of TERM_FIXES) out = out.replace(pattern, replacement);
  return out;
}

async function polishEnglishTerms(text, env, apiKey) {
  if (env.POLISH_TERMS === 'off' || !/[\u0600-\u06FF]/.test(text)) return text;
  try {
    const chunks = [];
    for (let i = 0; i < text.length; i += 6000) chunks.push(text.slice(i, i + 6000));
    const out = [];
    for (const chunk of chunks) {
      const res = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text:
              'متن رونویسی فارسی زیر را عیناً برگردان، با فقط یک تغییر: هر واژه یا اصطلاح انگلیسی، مخصوصاً اصطلاحات فنی و کامپیوتری، که با حروف فارسی نوشته شده را به شکل دقیق انگلیسی‌اش با حروف لاتین بنویس (مثلاً انجین‌ایکس ← Nginx، متریک‌بیت ← Metricbeat). هیچ کلمهٔ فارسی، عدد، نشانه‌گذاری یا ترتیب جمله‌ای را تغییر نده، چیزی اضافه یا حذف نکن و فقط متن نهایی را برگردان.\n\n' + chunk }] }],
            generation_config: { temperature: 0 },
          }),
        }
      );
      if (!res.ok) return text;
      const body = await res.json();
      const polished = body?.candidates?.[0]?.content?.parts?.map((x) => x.text || '').join('').trim();
      if (!polished) return text;
      const ratio = polished.length / chunk.length;
      if (ratio < 0.7 || ratio > 1.3) return text;
      out.push(polished);
    }
    return out.join('');
  } catch {
    return text;
  }
}

async function transcribeWithGemini(bytes, mime, env, kind, durationSec = 0, forceInline = false) {
  const keys = geminiKeys(env);
  if (!keys.length) {
    const err = new Error('no gemini keys');
    err.status = 401;
    throw err;
  }
  const start = Math.floor(Math.random() * keys.length);
  let lastErr = null;
  for (let i = 0; i < keys.length; i++) {
    try {
      const text = await transcribeOnce(bytes, mime, env, kind, keys[(start + i) % keys.length], durationSec, null, forceInline);
      if (text.trim()) return polishEnglishTerms(fixTerms(text), env, keys[(start + i) % keys.length]);
      lastErr = new Error('empty transcript');
    } catch (err) {
      lastErr = err;
      if (!err.retryable) throw err;
      console.error(`[gemini] key ${i + 1}/${keys.length} failed (${err.status || err.message}); trying next`);
    }
  }
  if (kind !== 'video' && lastErr?.retryable) {
    try {
      const text = await transcribeOnce(bytes, mime, env, kind, keys[0], durationSec, env.FALLBACK_MODEL || 'gemini-3.8-flash', forceInline);
      if (text.trim()) return polishEnglishTerms(fixTerms(text), env, keys[0]);
    } catch (err) {
      console.error('[gemini] fallback model failed', err?.status || err?.message);
    }
  }
  throw lastErr || new Error('all gemini keys failed');
}

function parseInteraction(body) {
  if (body?.output_text) return body.output_text;
  const texts = [];
  const words = [];
  for (const step of body?.steps || []) {
    for (const item of step?.content || []) {
      if (item?.type === 'text' && item?.text) texts.push(item.text);
      for (const ann of item?.annotations || []) {
        if (ann?.type === 'word_info' && ann?.text) words.push(ann.text);
      }
    }
  }
  if (texts.length) return texts.join('');
  if (words.length) return words.join(' ');
  return (body?.outputs || []).map((o) => o?.text || '').join('');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startLongJob(bytes, mime, env, apiKey, model) {
  const start = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files', {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(bytes.byteLength),
      'X-Goog-Upload-Header-Content-Type': mime,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: 'mehdi-voice' } }),
  });
  if (!start.ok) throw httpError(start.status, await start.text().catch(() => ''));
  const uploadUrl = start.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new Error('files upload: no upload url');
  const uploaded = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(bytes.byteLength),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: bytes,
  });
  if (!uploaded.ok) throw httpError(uploaded.status, await uploaded.text().catch(() => ''));
  const file = (await uploaded.json())?.file;
  if (!file?.uri) throw new Error('files upload: no file uri');
  try {
    const created = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(
        model.startsWith('gemini-transcribe-')
          ? {
              model,
              background: true,
              store: true,
              input: [{ type: 'audio', uri: file.uri, mime_type: mime }],
              generation_config: {
                transcription_config: {
                  language_codes: [env.LANGUAGE_CODE || 'fa-IR', 'en-US'],
                  custom_vocabulary: customVocabulary(env),
                  mode: { type: 'verbatim', timestamp_granularities: ['word'] },
                },
              },
            }
          : {
              model,
              background: true,
              store: true,
              input: [
                { type: 'text', text: 'صدای این فایل را دقیقاً همان‌طور که گفته شده و به‌طور کامل رونویسی کن. متن فارسی را فارسی بنویس و هر واژه یا اصطلاح انگلیسی، مخصوصاً اصطلاحات فنی، را دقیقاً با حروف انگلیسی بنویس. هیچ بخشی را حذف یا خلاصه نکن و فقط متن رونویسی را برگردان.' },
                { type: 'audio', uri: file.uri, mime_type: mime },
              ],
            }
      ),
    });
    if (!created.ok) throw httpError(created.status, await created.text().catch(() => ''));
    const interaction = await created.json();
    if (!interaction?.id) throw new Error('background job: no interaction id');
    return { id: interaction.id, fileName: file.name || null };
  } catch (err) {
    if (file?.name) deleteGeminiFile(file.name, apiKey);
    throw err;
  }
}

function deleteGeminiFile(name, apiKey) {
  return fetch(`https://generativelanguage.googleapis.com/v1beta/${name}`, {
    method: 'DELETE',
    headers: { 'x-goog-api-key': apiKey },
  }).catch(() => {});
}

async function transcribeLong(bytes, mime, env, apiKey, model) {
  const job = await startLongJob(bytes, mime, env, apiKey, model);
  try {
    const deadline = Date.now() + 25 * 60 * 1000;
    while (true) {
      const poll = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(job.id)}`,
        { headers: { 'x-goog-api-key': apiKey } }
      );
      if (!poll.ok) throw httpError(poll.status, await poll.text().catch(() => ''));
      const interaction = await poll.json();
      if (interaction?.status === 'completed') return parseInteraction(interaction);
      if (['failed', 'cancelled', 'incomplete'].includes(interaction?.status)) {
        throw new Error(`transcription ${interaction.status}`);
      }
      if (Date.now() > deadline) throw new Error('transcription timed out');
      await sleep(5000);
    }
  } finally {
    if (job.fileName) deleteGeminiFile(job.fileName, apiKey);
  }
}

async function pollJobs(env) {
  if (!env.JOBS || !env.BOT_TOKEN) return;
  const keys = geminiKeys(env);
  if (!keys.length) return;
  const list = await env.JOBS.list({ prefix: 'job:' });
  for (const entry of list.keys) {
    const job = await env.JOBS.get(entry.name, 'json').catch(() => null);
    if (!job) continue;
    if (job.nextRetryAt && Date.now() < job.nextRetryAt) continue;
    const apiKey = keys[job.keyIndex || 0] || keys[0];
    try {
      const poll = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(job.id)}`,
        { headers: { 'x-goog-api-key': apiKey } }
      );
      if (!poll.ok) throw httpError(poll.status, await poll.text().catch(() => ''));
      const interaction = await poll.json();
      const ageMs = Date.now() - (job.createdAt || 0);
      if (interaction?.status === 'completed') {
        const text = (await polishEnglishTerms(fixTerms(parseInteraction(interaction)), env, apiKey)).trim();
        if (job.feedbackId) tg('deleteMessage', env.BOT_TOKEN, { chat_id: job.chatId, message_id: job.feedbackId }).catch(() => {});
        if (text) await sendTranscript(env.BOT_TOKEN, job.chatId, text, job.messageId);
        else await sendMessage(env.BOT_TOKEN, job.chatId, '🤔 صدای واضحی نشنیدم.', job.messageId);
        if (job.fileName) deleteGeminiFile(job.fileName, apiKey);
        await env.JOBS.delete(entry.name);
      } else if (['failed', 'cancelled', 'incomplete'].includes(interaction?.status) || ageMs > 2 * 60 * 60 * 1000) {
        console.error('[pollJobs] job failed', interaction?.status, JSON.stringify(interaction?.errors || interaction?.error || {}).slice(0, 500));
        if (job.fileName) deleteGeminiFile(job.fileName, apiKey);
        if ((job.attempts || 0) < 8 && job.fileId) {
          try {
            const file = await tg('getFile', env.BOT_TOKEN, { file_id: job.fileId });
            const res = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${file.result.file_path}`);
            const bytes = new Uint8Array(await res.arrayBuffer());
            if (bytes.byteLength < 14 * 1024 * 1024) {
              console.error('[pollJobs] trying synchronous transcription');
              const text = await transcribeWithGemini(bytes, job.mime || 'audio/ogg', env, 'audio', 0, true)
                .then((t) => t.trim())
                .catch((err) => { console.error('[pollJobs] synchronous failed', err?.status || err?.message); return ''; });
              if (text) {
                if (job.feedbackId) tg('deleteMessage', env.BOT_TOKEN, { chat_id: job.chatId, message_id: job.feedbackId }).catch(() => {});
                await sendTranscript(env.BOT_TOKEN, job.chatId, text, job.messageId);
                await env.JOBS.delete(entry.name);
                console.error('[pollJobs] synchronous transcription delivered');
                continue;
              }
            }
            const retryModel = (job.attempts || 0) % 2 === 0
              ? env.FALLBACK_MODEL || 'gemini-3.8-flash'
              : env.GEMINI_MODEL || 'gemini-transcribe-1';
            console.error('[pollJobs] retrying with model', retryModel);
            const started = await startLongJob(bytes, job.mime || 'audio/ogg', env, apiKey, retryModel);
            await env.JOBS.delete(entry.name);
            const attempt = (job.attempts || 0) + 1;
            await env.JOBS.put('job:' + started.id, JSON.stringify({
              ...job, id: started.id, fileName: started.fileName,
              attempts: attempt, createdAt: Date.now(),
              nextRetryAt: Date.now() + Math.min(attempt, 5) * 60 * 1000,
            }), { expirationTtl: 6 * 60 * 60 });
            console.error('[pollJobs] job restarted');
            continue;
          } catch (err) {
            console.error('[pollJobs] restart failed', err?.message || err);
          }
        }
        if (job.feedbackId) tg('deleteMessage', env.BOT_TOKEN, { chat_id: job.chatId, message_id: job.feedbackId }).catch(() => {});
        await sendMessage(env.BOT_TOKEN, job.chatId, '🤖 تبدیل فایل طولانی انجام نشد؛ دوباره بفرست.', job.messageId);
        await env.JOBS.delete(entry.name);
      } else {
        console.log('[pollJobs] job status', interaction?.status);
      }
    } catch (err) {
      console.error('[pollJobs]', err?.message || err);
    }
  }
}

async function sendTranscript(token, chatId, text, replyTo) {
  const parts = splitText(text, 3400);
  for (let i = 0; i < parts.length; i++) {
    const prefix = parts.length > 1 ? `<b>بخش ${i + 1} از ${parts.length}</b>\n\n` : '';
    await sendMessage(token, chatId, prefix + escapeHtml(parts[i]), replyTo);
  }
}

async function transcribeOnce(bytes, mime, env, kind, apiKey, durationSec = 0, modelOverride = null, forceInline = false) {
  const model = modelOverride ||
    (kind === 'video'
      ? env.VIDEO_MODEL || 'gemini-3.8-flash'
      : env.GEMINI_MODEL || 'gemini-transcribe-1');
  const data = bytesToBase64(bytes);

  if (kind !== 'video' && model.startsWith('gemini-transcribe-')) {
    if (!forceInline && (durationSec > 900 || bytes.byteLength > 8 * 1024 * 1024)) {
      return transcribeLong(bytes, mime, env, apiKey, model);
    }
    const res = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/interactions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          model,
          store: false,
          input: [{ type: 'audio', mime_type: mime, data }],
          generation_config: {
            transcription_config: {
              // Persian plus English so code-switched technical terms stay in Latin script.
              language_codes: [env.LANGUAGE_CODE || 'fa-IR', 'en-US'],
              custom_vocabulary: customVocabulary(env),
              mode: {
                type: 'verbatim',
                timestamp_granularities: ['word'],
              },
            },
          },
        }),
      }
    );
    if (!res.ok) throw httpError(res.status, await res.text().catch(() => ''));
    return parseInteraction(await res.json());
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: 'صدای این فایل را دقیقاً همان‌طور که گفته شده رونویسی کن. متن فارسی را فارسی بنویس و هر واژه یا اصطلاح انگلیسی، مخصوصاً اصطلاحات کامپیوتری، را دقیقاً با حروف انگلیسی بنویس. فقط متن رونویسی را با نشانه‌گذاری درست برگردان؛ بدون توضیح اضافه.',
              },
              { inline_data: { mime_type: mime, data } },
            ],
          },
        ],
      }),
    }
  );
  if (!res.ok) throw httpError(res.status, await res.text().catch(() => ''));
  const body = await res.json();
  return (
    body?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || ''
  );
}

function httpError(status, body = '') {
  const err = new Error(`gemini ${status}`);
  err.status = status;
  const text = String(body).toLowerCase();
  err.retryable =
    status === 401 ||
    status === 403 ||
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    /api[_ ]?key|quota|rate limit|resource_exhausted|permission/.test(text);
  return err;
}

function splitText(text, max) {
  const parts = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function parseIds(value) {
  return (value || '')
    .split(',')
    .map((x) => parseInt(x.trim(), 10))
    .filter((n) => Number.isFinite(n));
}

async function tg(method, token, payload) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  return res.json();
}

async function sendMessage(token, chatId, text, replyTo) {
  return tg('sendMessage', token, {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    ...(replyTo ? { reply_to_message_id: replyTo } : {}),
  });
}

async function deriveSecret(token) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>\"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
  );
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
