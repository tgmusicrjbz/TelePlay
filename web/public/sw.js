const BUILD_ID = '__KOMOD_BUILD_ID__';
const CACHE_NAME = `komod-shell-${BUILD_ID}`;
const COVER_CACHE = 'komod-covers-v4';
const MAX_COVER_ENTRIES = 250;
const CORE_ASSETS = ['/', '/index.html', '/boot.js', '/offline.html', '/offline.js', '/manifest.webmanifest', '/komod.svg', '/komod-192.png', '/komod-512.png', '/komod-maskable-512.png', '/apple-touch-icon.png'];
// Vite replaces these lists after the bundle graph is known. Only the entry
// and its static imports gate installation; lazy screens are warmed separately
// so one flaky optional request cannot invalidate an otherwise working update.
const CORE_BUILD_ASSETS = /*__KOMOD_CORE_BUILD_ASSETS__*/ [];
const OPTIONAL_BUILD_ASSETS = /*__KOMOD_OPTIONAL_BUILD_ASSETS__*/ [];
const INTEGRITY = /*__KOMOD_INTEGRITY__*/ {};
const STATIC_HOST = 'https://komod-static.rjbzmhd.ir';
let cdnReady = false;
let checkedAt = 0;

async function checkCdn() {
  if (self.location.origin !== 'https://komod.rjbzmhd.ir' || Date.now() - checkedAt < 300000
      || !('integrity' in Request.prototype)) return;
  checkedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(STATIC_HOST + '/.well-known/komod-assets', {
      credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal:controller.signal,
    });
    cdnReady = response.status === 204;
  } catch { cdnReady = false; }
  finally { clearTimeout(timer); }
}

async function trimCache(cacheName, maximumEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length <= maximumEntries) return;
  await Promise.all(keys.slice(0, keys.length - maximumEntries).map(key => cache.delete(key)));
}

function validAsset(path, response) {
  if (!response?.ok || response.status === 206) return false;
  const type = response.headers.get('content-type') || '';
  if (path.endsWith('.js')) return /(?:java|ecma)script/i.test(type);
  if (path.endsWith('.css')) return /^text\/css/i.test(type);
  return !type.includes('text/html');
}

// Returning a mirror's Response directly propagates its URL to the browser.
// CSP then blocks scripts and relative imports resolve against the mirror.
// Only rewrap integrity-verified bytes. The body is already decompressed.
function localAsset(response) {
  const headers = new Headers();
  for (const name of ['content-type', 'cache-control']) {
    if (response.headers.has(name)) headers.set(name, response.headers.get(name));
  }
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(response.body, { status: response.status, headers });
}

async function cachedAsset(path, response) {
  if (!validAsset(path, response)) return;
  const mirrored = response.url && new URL(response.url).origin !== self.location.origin;
  const digest = INTEGRITY[path];
  if (mirrored && !digest) return;
  // CacheStorage does not recheck fetch integrity. Never carry a damaged
  // module into a new installation or execute it on the next cold start.
  if (digest && (mirrored || /\.(js|css)$/.test(path))) {
    try {
      const hash = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
      if ('sha256-' + btoa(String.fromCharCode(...new Uint8Array(hash))) !== digest) return;
    } catch { return; }
  }
  return mirrored ? localAsset(response) : response;
}

// Keep the deadline active through body consumption, including stalled
// connections that return headers but never finish sending the script.
async function fetchShellResource(input, consume, timeout = 12000, alternate = false) {
  const url = new URL(typeof input === 'string' ? input : input.url, self.location.origin);
  const digest = url.origin === self.location.origin && INTEGRITY[url.pathname];
  const mirror = self.location.origin === 'https://komod.rjbzmhd.ir' && digest && 'integrity' in Request.prototype;
  const cdn = mirror && cdnReady && !alternate;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cdn ? 4000 : timeout);
  try {
    const response = alternate || cdn
      ? await fetch((cdn ? STATIC_HOST : 'https://komod.up.railway.app') + url.pathname, {
          mode:'cors', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer',
          integrity:digest, signal:controller.signal,
        })
      : await fetch(input, { cache: digest && !url.searchParams.has('retry') && input.cache !== 'reload' ? 'default' : 'no-store',
          ...(digest && input.mode !== 'no-cors' ? { integrity: digest } : {}), signal: controller.signal });
    return await consume(alternate || cdn ? localAsset(response) : response);
  } catch (error) {
    if (!mirror || alternate || error?.name === 'QuotaExceededError') throw error;
    if (cdn) {
      cdnReady = false;
      return fetchShellResource(input, consume, timeout);
    }
    return fetchShellResource(input, consume, 10000, true);
  } finally {
    clearTimeout(timer);
  }
}

async function readShell(response) {
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) throw new Error('Shell unavailable');
  const html = await response.clone().text();
  if (response.status !== 200 || !html.includes('id="root"') || !html.includes('/boot.js')
      || !html.includes('type="module"') || !html.includes('</html>')) throw new Error('Invalid shell');
  return { response, html };
}

// A cached response may be an interrupted write, a proxy page, or HTML from
// the previous deployment. Try the second copy before abandoning this build.
async function installedShell(name) {
  const cache = await caches.open(name);
  for (const path of ['/index.html', '/']) {
    try {
      const response = await cache.match(path);
      if (!response) continue;
      const {html} = await readShell(response);
      if (name === CACHE_NAME && !html.includes(`name="komod-build-id" content="${BUILD_ID}"`)) continue;
      return response;
    } catch { /* The other copy can still work offline. */ }
  }
}

async function cacheRequiredAsset(cache, asset) {
  if (INTEGRITY[asset]) {
    const existing = await cachedAsset(asset, await caches.match(asset).catch(() => undefined));
    if (existing) {
      await cache.put(asset, existing);
      return;
    }
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await fetchShellResource(asset, response => {
        if (!validAsset(asset, response)) throw new Error(`Invalid asset ${asset}: ${response.status}`);
        return cache.put(asset, response);
      });
      return;
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
}

self.addEventListener('install', event => {
  event.waitUntil(checkCdn());
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      const { response, html } = await fetchShellResource('/index.html', readShell);
      if (!html.includes(`name="komod-build-id" content="${BUILD_ID}"`)) {
        throw new Error('Worker and HTML are from different deployments');
      }
      const assetPaths = [...html.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)].map(match => match[1]);
      const bootPath = html.match(/src="(\/boot\.js\?v=[a-f0-9]+)"/)?.[1] || '/boot.js';
      const requiredAssets = [...new Set([bootPath, ...CORE_BUILD_ASSETS, ...assetPaths])];
      // Keep the boot graph atomic. The previous worker remains active if the
      // HTML, entry script, CSS, or one of their static imports is unavailable.
      let cursor = 0;
      const link = self.navigator?.connection;
      const parallel = link?.saveData || /2g|3g/.test(link?.effectiveType || '') ? 1 : 3;
      await Promise.all(Array.from({length:parallel}, async () => {
        while (cursor < requiredAssets.length) await cacheRequiredAsset(cache, requiredAssets[cursor++]);
      }));
      await Promise.all([
        cache.put('/index.html', response.clone()),
        cache.put('/', response.clone()),
        ...(bootPath === '/boot.js' ? [] : [cache.match(bootPath).then(boot => cache.put('/boot.js', boot))]),
        ...CORE_ASSETS.filter(asset => !['/', '/index.html', '/boot.js'].includes(asset)).map(asset =>
          fetchShellResource(asset, optional => optional.ok ? cache.put(asset, optional) : undefined, 4000)
            .catch(() => undefined)
        ),
      ]);
    })
  );
});

let optionalWarmPromise = null;
let warmingPaused = false;
function warmOptionalAssets(slow) {
  warmingPaused = !!slow;
  if (warmingPaused) return;
  if (optionalWarmPromise) return optionalWarmPromise;
  optionalWarmPromise = (async () => {
    const cache = await caches.open(CACHE_NAME);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(slow ? 1 : 2, OPTIONAL_BUILD_ASSETS.length) }, async () => {
      while (!warmingPaused && cursor < OPTIONAL_BUILD_ASSETS.length) {
        const asset = OPTIONAL_BUILD_ASSETS[cursor++];
        if (await cache.match(asset)) continue;
        try {
          const existing = await cachedAsset(asset, await caches.match(asset));
          if (existing) await cache.put(asset, existing);
          else await fetchShellResource(asset, response => {
            if (!validAsset(asset, response)) throw new Error('Invalid optional asset');
            return cache.put(asset, response);
          }, 8000);
        } catch { /* Retried when the app next comes online. */ }
      }
    });
    await Promise.all(workers);
  })().finally(() => { optionalWarmPromise = null; });
  return optionalWarmPromise;
}

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => {
      // Keep two previous shells. An already-open client can still
      // request one of its lazy chunks after a deployment; deleting that cache
      // made Downloads/MediaPlayer crash whenever the network was unavailable.
      const oldShells = keys.filter(key => key.startsWith('komod-shell-') && key !== CACHE_NAME);
      const previousShells = oldShells.slice(-2);
      const keep = new Set([CACHE_NAME, ...previousShells, COVER_CACHE]);
      return Promise.all(keys.filter(key =>
        ((key.startsWith('komod-shell-') || key.startsWith('komod-covers-')) && !keep.has(key))
      ).map(key => caches.delete(key)));
    })
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'PAUSE_WARM') warmingPaused = true;
  if (event.data?.type === 'WARM_OFFLINE') {
    event.waitUntil(checkCdn());
    event.waitUntil(warmOptionalAssets(event.data.slow));
  }
});

async function isRecoveryRequest(event, url) {
  if (url.searchParams.has('retry')) return true;
  const {referrer} = event.request;
  if (referrer && new URL(referrer).searchParams.has('recover')) return true;
  // Production sends Referrer-Policy: no-referrer. Use the requesting tab
  // without relaxing that policy or affecting other tabs during recovery.
  if (!event.clientId) return false;
  const client = await self.clients.get(event.clientId).catch(() => undefined);
  return !!client && new URL(client.url).searchParams.has('recover');
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const requestUrl = new URL(request.url);
  if (request.method === 'POST' && requestUrl.origin === self.location.origin && requestUrl.pathname === '/share-target') {
    event.respondWith((async () => {
      const form = await request.formData();
      const params = new URLSearchParams({
        'share-target': '1',
        title: String(form.get('title') || ''),
        text: String(form.get('text') || ''),
        url: String(form.get('url') || ''),
      });
      return Response.redirect(`/?${params.toString()}`, 303);
    })());
    return;
  }
  if (request.method !== 'GET') return;

  const url = requestUrl;
  if (url.origin !== self.location.origin) return;

  // Cache only small thumbnails. Full image/media streams can be very large and
  // belong to the explicit offline-download store instead of the shell cache.
  const isCoverRequest = request.destination === 'image' && /^\/api\/stream\/\d+\/thumbnail$/.test(url.pathname);
  // Playlist covers use authenticated HTTP revalidation and the server-side thumbnail cache.
  if (isCoverRequest && !url.searchParams.has('inbox') && !url.searchParams.has('playlist_cover') && !url.searchParams.has('vault_token')) {
    event.respondWith(
      caches.open(COVER_CACHE).then(async cache => {
        // Access tokens rotate. Cache by resource/workspace instead of the token,
        // otherwise every refresh produces a different cache key.
        const cacheUrl = new URL(request.url);
        cacheUrl.searchParams.delete('token');
        const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
        const cached = await cache.match(cacheKey);
        const stamp = Date.parse(cached?.headers.get('date') || '');
        if (cached && Date.now() >= stamp && Date.now() - stamp < 60000) return cached;
        const network = fetch(request).then(async response => {
          const size = Number(response.headers.get('content-length'));
          const canStore = !/no-store/i.test(response.headers.get('cache-control') || '');
          if (response.ok && canStore && (!url.searchParams.has('artwork') || (size > 0 && size <= 2 * 1024 * 1024))) {
            // A full offline cache should never discard a successful download.
            try {
              await cache.put(cacheKey, response.clone());
              await trimCache(COVER_CACHE, MAX_COVER_ENTRIES);
            } catch { /* The image can still be displayed. */ }
          }
          return response;
        }).catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  // API and compact media links must always reach the backend. Treating /l/*
  // as a navigation returned the cached SPA shell instead of the file body in
  // installed PWA/Android builds, which broke both download and playback.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/l/')) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      if (url.searchParams.has('recover')) {
        try {
          const fresh = await fetchShellResource(request, readShell, 6500);
          return fresh.response;
        } catch { /* Fall through to the last complete installation. */ }
      }
      try {
        const cachedShell = await installedShell(CACHE_NAME);
        if (cachedShell) return cachedShell;
        const oldShells = (await caches.keys()).filter(key => key.startsWith('komod-shell-') && key !== CACHE_NAME);
        for (const previousShell of oldShells.reverse()) {
          const previous = await installedShell(previousShell);
          if (previous) return previous;
        }
      } catch { /* Cache storage can be unavailable in private WebViews. */ }
      try {
        // A 200 from a captive portal or headers without the response body
        // must not strand the user on an empty screen.
        return (await fetchShellResource(request, readShell, 6500)).response;
      } catch {
        try {
          const offline = await (await caches.open(CACHE_NAME)).match('/offline.html');
          if (offline) return offline;
        } catch { /* The built-in retry link needs no storage or JavaScript. */ }
        return new Response(`<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="theme-color" content="#7c3aed"><title>کمد آفلاین است</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070b16;color:#f8fafc;font-family:system-ui;padding:24px;box-sizing:border-box}.c{max-width:360px;text-align:center;border:1px solid #ffffff18;background:#111827;padding:28px;border-radius:24px}a{text-decoration:none;border:0;border-radius:14px;padding:12px 18px;background:#7c3aed;color:white;font:inherit}</style><div class="c"><h1>کمد آفلاین است</h1><p>پوستهٔ آفلاین هنوز روی این دستگاه آماده نشده. پس از اولین بازشدن کامل با اینترنت، بدون اینترنت هم در دسترس خواهد بود.</p><a href="">تلاش دوباره</a></div><script async src="/offline.js"></script></html>`, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }

  const isStaticAsset = ['style', 'script', 'image', 'font'].includes(request.destination)
    || url.pathname === '/manifest.webmanifest';
  if (!isStaticAsset) return;

  const critical = request.destination === 'script' || request.destination === 'style';
  const recovery = critical && isRecoveryRequest(event, url);
  // Repair the original key so the next normal launch also gets the fresh CSS.
  let cacheKey = request;
  if (critical && url.searchParams.has('retry') && (url.pathname.startsWith('/assets/') || url.pathname === '/boot.js')) {
    const original = new URL(url);
    original.searchParams.delete('retry');
    cacheKey = original.href;
  }
  const response = (async () => {
    let fallback;
    try {
      // Global CacheStorage.match searches oldest first, which can return
      // the previous release's unversioned boot.js after an update.
      const current = await (await caches.open(CACHE_NAME)).match(cacheKey);
      fallback = await cachedAsset(url.pathname, current);
      if (!fallback && (url.pathname.startsWith('/assets/') || (url.pathname === '/boot.js' && url.searchParams.has('v')))) {
        fallback = await cachedAsset(url.pathname, await caches.match(cacheKey));
      }
    } catch { /* Serve from the network even when cache access fails. */ }

    const repairing = await recovery;
    if (fallback && !repairing) return { result: fallback };
    const input = repairing ? new Request(request, { cache: 'reload' }) : request;
    const result = critical ? await fetchShellResource(input, async resource => {
      if (!validAsset(url.pathname, resource)) throw new Error('Invalid application resource');
      await resource.clone().arrayBuffer();
      return resource;
    }, repairing ? 8000 : 18000).catch(error => {
      if (fallback) return fallback;
      throw error;
    }) : await fetch(request);
    if (result === fallback) return { result };
    if (!validAsset(url.pathname, result)) return { result };
    const copy = result.clone();
    const saved = caches.open(CACHE_NAME).then(cache => cache.put(cacheKey, copy)).catch(() => undefined);
    return { result, saved };
  })();
  event.respondWith(response.then(({ result }) => result));
  event.waitUntil(response.then(({ saved }) => saved).catch(() => undefined));
});
