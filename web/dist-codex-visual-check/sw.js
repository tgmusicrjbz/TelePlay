const BUILD_ID = '38e9c2de3a22';
const CACHE_NAME = `komod-shell-${BUILD_ID}`;
const COVER_CACHE = 'komod-covers-v4';
const MAX_COVER_ENTRIES = 250;
const CORE_ASSETS = ['/', '/index.html', '/boot.js', '/offline.html', '/offline.js', '/manifest.webmanifest', '/komod.svg', '/komod-192.png', '/komod-512.png', '/komod-maskable-512.png', '/apple-touch-icon.png'];
// Vite replaces these lists after the bundle graph is known. Only the entry
// and its static imports gate installation; lazy screens are warmed separately
// so one flaky optional request cannot invalidate an otherwise working update.
const CORE_BUILD_ASSETS = ["/assets/CoverImage-De53c9sp.js","/assets/DrawerIcon-Cv9RTiW5.js","/assets/FileBrowser-CXQnqKuH.js","/assets/FileBrowser-DyHh8eHv.css","/assets/ModalShell-UuChYWQe.js","/assets/TagChips-DYNn4GGv.js","/assets/data-vendor-CX4x-f2-.js","/assets/deviceDownload-ByGR-bBP.js","/assets/icons-vendor-DzeqTBBr.js","/assets/index-BhpuVeJS.css","/assets/index-CMiY_g-L.js","/assets/keyboardShortcuts-DYB30acw.js","/assets/react-vendor-Dc3dTWbe.js","/assets/shallow-DWjWI6hK.js","/assets/vazirmatn-arabic-wght-normal-Cafbb7Zc.woff2","/assets/vazirmatn-latin-wght-normal-BFexNX-K.woff2"];
const OPTIONAL_BUILD_ASSETS = ["/assets/AIModelsAdminPanel-BODgjTNF.js","/assets/AddToPlaylistDialog-CwbggRwR.js","/assets/AddToPlaylistDialog-D9DZ-lEX.css","/assets/AdminAnalyticsDashboard-I7xwF7G7.js","/assets/AdminGroupsSettings-ZoLNX9Ga.js","/assets/BotMessagesSettings-Bqz48I83.js","/assets/CaptionVariableChips-HZAiZ6v0.js","/assets/CardDisplaySettings-CJDyUHdk.js","/assets/ChatAppearance-B5cuoCPG.js","/assets/ChatThumbnail-Dc-H2KIw.js","/assets/ContentPreview-Q8MkznYf.js","/assets/DeliverySettingsPanel-BcuQQRiN.js","/assets/DescriptionModal-CxbP6nAF.js","/assets/DownloadsPage-CXWeTSHz.js","/assets/DrawerChat-B1ixAdwa.js","/assets/FileAIToolsModal-AR467wq7.js","/assets/FileDetailsSheet-D15dBvJc.js","/assets/GlobalContextMenu-aAekGHSh.js","/assets/GroupCabinetPage-C1WArwAJ.js","/assets/HeaderBreadcrumb-CSqoB6Wo.js","/assets/HelpCenter-BHQtSryd.js","/assets/InstagramInboxSettings-CD8jXTng.js","/assets/InternalFileLinkPicker-CkK7689d.js","/assets/KaTeX_AMS-Regular-BQhdFMY1.woff2","/assets/KaTeX_Caligraphic-Bold-Dq_IR9rO.woff2","/assets/KaTeX_Caligraphic-Regular-Di6jR-x-.woff2","/assets/KaTeX_Fraktur-Bold-CL6g_b3V.woff2","/assets/KaTeX_Fraktur-Regular-CTYiF6lA.woff2","/assets/KaTeX_Main-Bold-Cx986IdX.woff2","/assets/KaTeX_Main-BoldItalic-DxDJ3AOS.woff2","/assets/KaTeX_Main-Italic-NWA7e6Wa.woff2","/assets/KaTeX_Main-Regular-B22Nviop.woff2","/assets/KaTeX_Math-BoldItalic-CZnvNsCZ.woff2","/assets/KaTeX_Math-Italic-t53AETM-.woff2","/assets/KaTeX_SansSerif-Bold-D1sUS0GD.woff2","/assets/KaTeX_SansSerif-Italic-C3H0VqGB.woff2","/assets/KaTeX_SansSerif-Regular-DDBCnlJ7.woff2","/assets/KaTeX_Script-Regular-D3wIWfF6.woff2","/assets/KaTeX_Size1-Regular-mCD8mA8B.woff2","/assets/KaTeX_Size2-Regular-Dy4dx90m.woff2","/assets/KaTeX_Size4-Regular-Dl5lxZxV.woff2","/assets/KaTeX_Typewriter-Regular-CO6r4hn1.woff2","/assets/KeyboardShortcutsPanel-5Xl98-an.js","/assets/LinkBatchReports-DsTlu4CU.js","/assets/LinkCaptionSettings-BQFr0C6z.js","/assets/LyricsEditor-CdESSv5G.js","/assets/MarkdownContent-CYGI6hfu.js","/assets/MarkdownInline-DdPyw44o.js","/assets/MarkdownSettingsPanel-BamckZMC.js","/assets/MathFormula-CGDMb_Zn.css","/assets/MathFormula-DGfB1jV_.js","/assets/MediaPlayer-DoCNLOda.js","/assets/MediaPlayer-ceMsJu6i.css","/assets/MediaStudioPage-B9PzNji1.js","/assets/PackChat-c2QBx-ST.js","/assets/PackModal-D0L71vM8.js","/assets/PlayerSeekIcon-C7DSFIEn.css","/assets/PlayerSeekIcon-XsJ8pZ5z.js","/assets/PlaylistBrowser-CLHR4J4O.js","/assets/PlaylistCollage-C6QsnfTw.js","/assets/PublicSharePage-aPjdhgf4.js","/assets/RoomsPage-BV1XnuIr.js","/assets/SettingsPage-BcEVPaNv.js","/assets/TTSSettingsPanel-OZoUabFJ.js","/assets/TagSettingsPanel-BA6lshhu.js","/assets/TransferCenter-BkjtDAaO.js","/assets/ZoomableImage-B6Vistur.js","/assets/chatMedia-6Sv2yQVk.js","/assets/interaction-vendor-Chm1ZJ7g.js","/assets/markdown-parser-DgaWAQAa.js","/assets/markdown-reader-DdMhSauE.css","/assets/markdown-vendor-BMCSVH00.js","/assets/markdownSettings-DQSG1WHG.js","/assets/playerMotion-CbuO8-R4.js"];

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

// Keep the deadline active through body consumption, including stalled
// connections that return headers but never finish sending the script.
async function fetchShellResource(input, consume, timeout = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(input, { cache: 'no-store', signal: controller.signal });
    return await consume(response);
  } finally {
    clearTimeout(timer);
  }
}

async function readShell(response) {
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) throw new Error('Shell unavailable');
  const html = await response.clone().text();
  if (!html.includes('id="root"') || !html.includes('/boot.js')) throw new Error('Invalid shell');
  return { response, html };
}

async function cacheRequiredAsset(cache, asset) {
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
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      const { response, html } = await fetchShellResource('/index.html', readShell);
      if (!html.includes(`name="komod-build-id" content="${BUILD_ID}"`)) {
        throw new Error('Worker and HTML are from different deployments');
      }
      const assetPaths = [...html.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)].map(match => match[1]);
      const requiredAssets = [...new Set(['/boot.js', ...CORE_BUILD_ASSETS, ...assetPaths])];
      // Keep the boot graph atomic. The previous worker remains active if the
      // HTML, entry script, CSS, or one of their static imports is unavailable.
      await Promise.all(requiredAssets.map(asset => cacheRequiredAsset(cache, asset)));
      await Promise.all([
        cache.put('/index.html', response.clone()),
        cache.put('/', response.clone()),
        ...CORE_ASSETS.filter(asset => !['/', '/index.html', '/boot.js'].includes(asset)).map(asset =>
          fetchShellResource(asset, optional => optional.ok ? cache.put(asset, optional) : undefined, 4000)
            .catch(() => undefined)
        ),
      ]);
    })
  );
});

let optionalWarmPromise = null;
function warmOptionalAssets(slow) {
  if (optionalWarmPromise) return optionalWarmPromise;
  optionalWarmPromise = (async () => {
    const cache = await caches.open(CACHE_NAME);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(slow ? 1 : 2, OPTIONAL_BUILD_ASSETS.length) }, async () => {
      while (cursor < OPTIONAL_BUILD_ASSETS.length) {
        const asset = OPTIONAL_BUILD_ASSETS[cursor++];
        if (await cache.match(asset)) continue;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        try {
          const response = await fetch(asset, { cache: 'reload', signal: controller.signal });
          if (validAsset(asset, response)) await cache.put(asset, response);
        } catch { /* Retried when the app next comes online. */ }
        finally { clearTimeout(timeout); }
      }
    });
    await Promise.all(workers);
  })().finally(() => { optionalWarmPromise = null; });
  return optionalWarmPromise;
}

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => {
      // Keep the immediately previous shell. An already-open client can still
      // request one of its lazy chunks after a deployment; deleting that cache
      // made Downloads/MediaPlayer crash whenever the network was unavailable.
      const oldShells = keys.filter(key => key.startsWith('komod-shell-') && key !== CACHE_NAME);
      const previousShell = oldShells[oldShells.length - 1];
      const keep = new Set([CACHE_NAME, previousShell, COVER_CACHE].filter(Boolean));
      return Promise.all(keys.filter(key =>
        ((key.startsWith('komod-shell-') || key.startsWith('komod-covers-')) && !keep.has(key))
      ).map(key => caches.delete(key)));
    })
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'WARM_OFFLINE') event.waitUntil(warmOptionalAssets(event.data.slow));
});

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
  if (isCoverRequest && !url.searchParams.has('playlist_cover') && !url.searchParams.has('vault_token')) {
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
        const cache = await caches.open(CACHE_NAME);
        const cachedShell = await cache.match('/index.html') || await cache.match('/');
        if (cachedShell) return cachedShell;
        const oldShells = (await caches.keys()).filter(key => key.startsWith('komod-shell-') && key !== CACHE_NAME);
        for (const previousShell of oldShells.reverse()) {
          const previousCache = await caches.open(previousShell);
          const previous = await previousCache.match('/index.html') || await previousCache.match('/');
          if (previous) return previous;
        }
      } catch { /* Cache storage can be unavailable in private WebViews. */ }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      try {
        const response = await fetch(request, { cache: 'no-store', signal: controller.signal });
        if (response.status >= 500) throw new Error('Server unavailable');
        return response;
      } catch {
        try {
          const offline = await (await caches.open(CACHE_NAME)).match('/offline.html');
          if (offline) return offline;
        } catch { /* The built-in retry link needs no storage or JavaScript. */ }
        return new Response(`<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="theme-color" content="#7c3aed"><title>کمد آفلاین است</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070b16;color:#f8fafc;font-family:system-ui;padding:24px;box-sizing:border-box}.c{max-width:360px;text-align:center;border:1px solid #ffffff18;background:#111827;padding:28px;border-radius:24px}a{text-decoration:none;border:0;border-radius:14px;padding:12px 18px;background:#7c3aed;color:white;font:inherit}</style><div class="c"><h1>کمد آفلاین است</h1><p>پوستهٔ آفلاین هنوز روی این دستگاه آماده نشده. پس از اولین بازشدن کامل با اینترنت، بدون اینترنت هم در دسترس خواهد بود.</p><a href="">تلاش دوباره</a></div><script async src="/offline.js"></script></html>`, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      } finally {
        clearTimeout(timeout);
      }
    })());
    return;
  }

  const isStaticAsset = ['style', 'script', 'image', 'font'].includes(request.destination)
    || url.pathname === '/manifest.webmanifest';
  if (!isStaticAsset) return;

  const response = (async () => {
    try {
      // Global CacheStorage.match searches oldest first, which can return
      // the previous release's unversioned boot.js after an update.
      const current = await (await caches.open(CACHE_NAME)).match(request);
      if (validAsset(url.pathname, current)) return { result: current };
      if (url.pathname.startsWith('/assets/')) {
        const previous = await caches.match(request);
        if (validAsset(url.pathname, previous)) return { result: previous };
      }
    } catch { /* Serve from the network even when cache access fails. */ }

    const critical = request.destination === 'script' || request.destination === 'style';
    const result = critical ? await fetchShellResource(request, async resource => {
      if (!validAsset(url.pathname, resource)) throw new Error('Invalid application resource');
      await resource.clone().arrayBuffer();
      return resource;
    }, 18000) : await fetch(request);
    if (!validAsset(url.pathname, result)) return { result };
    const copy = result.clone();
    const saved = caches.open(CACHE_NAME).then(cache => cache.put(request, copy)).catch(() => undefined);
    return { result, saved };
  })();
  event.respondWith(response.then(({ result }) => result));
  event.waitUntil(response.then(({ saved }) => saved).catch(() => undefined));
});
