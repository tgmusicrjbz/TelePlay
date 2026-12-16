// Register the offline shell before React or any lazy bundle starts. If a
// later script fails, the next launch is still controlled by the worker.
(() => {
  if (!('serviceWorker' in navigator) || location.protocol !== 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname)) return;
  navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then(() => navigator.storage?.persist?.())
    .catch(() => undefined);
})();
// Loading Telegram synchronously can block the whole PWA while offline.
// Load it independently and notify React if it becomes available later.
(() => {
  let fontsRequested = false;
  const loadFonts = () => {
    if (fontsRequested || !navigator.onLine) return;
    fontsRequested = true;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@300;400;500;600;700&family=Inter:wght@300;400;500;600;700&family=Markazi+Text:wght@400;500;600;700&family=Merriweather:wght@400;700&family=Noto+Naskh+Arabic:wght@400;500;600;700&family=Noto+Sans+Arabic:wght@300;400;500;600;700&family=Vazirmatn:wght@300;400;500;600;700&display=swap';
    link.onerror = () => { fontsRequested = false; };
    document.head.appendChild(link);
  };
  const scheduleFonts = () => {
    if ('requestIdleCallback' in window) window.requestIdleCallback(loadFonts, { timeout: 5000 });
    else setTimeout(loadFonts, 1800);
  };
  window.addEventListener('komod-app-ready', scheduleFonts, { once: true });
  window.addEventListener('online', scheduleFonts);
})();
(() => {
  const notifyTelegram = () => {
    try { window.Telegram?.WebApp?.ready?.(); } catch { /* Optional host bridge. */ }
  };
  window.addEventListener('komod-app-ready', notifyTelegram, { once: true });
  let requested = false;
  const loadTelegram = () => {
    if (requested || !navigator.onLine) return;
    requested = true;
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-web-app.js';
    script.async = true;
    script.onload = () => {
      if (document.getElementById('root')?.childElementCount) notifyTelegram();
      window.dispatchEvent(new Event('komod-telegram-ready'));
    };
    script.onerror = () => { requested = false; };
    document.head.appendChild(script);
  };
  loadTelegram();
  window.addEventListener('online', loadTelegram);
})();
(() => {
  const recovery = document.getElementById('komod-recovery');
  const bootStatus = document.getElementById('komod-startup-status');
  let ready = false;
  let recovering = false;
  let rootObserver;
  const retryMarkup = recovery.innerHTML;
  const storageBlocked = (() => {
    try {
      localStorage.getItem('access_token');
      sessionStorage.getItem('komod-force-offline');
      return false;
    } catch { return true; }
  })();
  const setBootStatus = (message, loading = true) => {
    if (!bootStatus) return;
    const copy = bootStatus.querySelector('[data-komod-startup-copy]');
    const spinner = bootStatus.querySelector('.komod-boot-spinner');
    if (copy) copy.textContent = message;
    else bootStatus.textContent = message;
    if (spinner) spinner.style.display = loading ? 'block' : 'none';
    bootStatus.style.display = 'flex';
  };
  const rootHasContent = () => {
    const root = document.getElementById('root');
    return Boolean(root?.childElementCount && !root.querySelector('[data-komod-boot]'));
  };
  const finishReady = () => {
    if (ready) return;
    ready = true;
    rootObserver?.disconnect();
    if (bootStatus) bootStatus.style.display = 'none';
    if (recovery) recovery.style.display = 'none';
    window.dispatchEvent(new Event('komod-app-ready'));
  };
  const root = document.getElementById('root');
  if (root && 'MutationObserver' in window) {
    rootObserver = new MutationObserver(() => { if (rootHasContent()) finishReady(); });
    rootObserver.observe(root, { childList: true });
  }
  // A stalled render-blocking stylesheet can also hold back module
  // execution. Retry it independently and release the parser's original link.
  const stylesheet = document.querySelector('link[rel="stylesheet"][href^="/assets/index-"]');
  if (stylesheet) {
    const retryStyle = () => {
      if (!stylesheet.isConnected || !navigator.onLine) return;
      // Chromium can expose an empty CSSStyleSheet for a failed request.
      try { if (stylesheet.sheet?.cssRules.length) return; }
      catch { /* An unreadable same-origin stylesheet should also be retried. */ }
      const replacement = stylesheet.cloneNode();
      const url = new URL(stylesheet.href);
      url.searchParams.set('retry', '1');
      replacement.href = url.href;
      stylesheet.replaceWith(replacement);
    };
    stylesheet.addEventListener('error', retryStyle, { once: true });
    if (document.readyState === 'complete') retryStyle();
    else window.addEventListener('load', retryStyle, { once: true });
    setTimeout(retryStyle, 8000);
  }
  if (rootHasContent()) { finishReady(); return; }
  const recoverApplication = async (silent = false) => {
    if (recovering || ready) return;
    recovering = true;
    if (!silent) {
      if (recovery) recovery.style.display = 'flex';
      recovery.disabled = true;
      recovery.innerHTML = '<span style="display:grid;width:28px;height:28px;place-items:center;border-radius:10px;background:rgb(168 85 247 / .16);color:rgb(216 180 254)"><span class="komod-boot-spinner" aria-hidden="true"></span></span><span>در حال بازیابی…</span>';
      setBootStatus('در حال دریافت نسخهٔ سالم برنامه…');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      // A health endpoint can be up while the frontend is missing. Only
      // navigate after verifying the shell, and never delete offline caches.
      const response = await fetch(`/index.html?recover_probe=${Date.now()}`, {
        cache: 'no-store', signal: controller.signal,
      });
      if (!response.ok) throw new Error('Shell unavailable');
      const html = await response.text();
      if (!html.includes('id="root"') || !html.includes('/boot.js')) throw new Error('Invalid shell');
    } catch {
      if (ready || rootHasContent()) return;
      recovering = false;
      recovery.disabled = false;
      recovery.innerHTML = retryMarkup;
      recovery.style.display = 'flex';
      setBootStatus('دریافت برنامه ممکن نشد. اتصال را بررسی کن و دوباره تلاش کن.', false);
      return;
    } finally {
      clearTimeout(timer);
    }
    if (ready || rootHasContent()) return;
    const target = new URL(location.href);
    // A URL marker survives disabled session storage and broken entry scripts.
    if (silent && target.searchParams.has('recover')) {
      recovering = false;
      recovery.style.display = 'flex';
      setBootStatus('برنامه هنوز باز نشده است. دوباره تلاش کن.', false);
      return;
    }
    target.searchParams.set('recover', String(Date.now()));
    location.replace(target.toString());
  };
  window.addEventListener('error', event => {
    const script = event.target;
    if (script instanceof HTMLScriptElement && script.type === 'module' && !ready && !storageBlocked) {
      void recoverApplication(true);
    }
  }, true);
  // A fast module failure may predate this async script. Once deferred
  // modules have finished, a completely empty root warrants an early retry.
  const checkEmptyRoot = () => setTimeout(() => {
    if (!ready && !storageBlocked && !root?.childElementCount) void recoverApplication(true);
  }, 1500);
  if (document.readyState === 'complete') checkEmptyRoot();
  else window.addEventListener('load', checkEmptyRoot, { once: true });
  // Recover a stalled boot automatically, with a bounded reload count. Keep
  // the manual button for a server that cannot be reached yet.
  setTimeout(() => {
    if (ready || rootHasContent() || !bootStatus) return;
    if (storageBlocked) {
      setBootStatus('مرورگر اجازهٔ ذخیره‌سازی نمی‌دهد. دسترسی داده‌های سایت را فعال کن یا کمد را در مرورگر دیگری باز کن.', false);
      recovery.style.display = 'flex';
    } else setBootStatus('در حال آماده‌سازی کمد…');
  }, 3000);
  setTimeout(() => {
    if (ready || rootHasContent() || !bootStatus) return;
    if (!storageBlocked) void recoverApplication(true);
  }, 20000);
  setTimeout(() => {
    if (!ready && !rootHasContent() && !recovering && recovery) recovery.style.display = 'flex';
  }, 12000);
  window.addEventListener('online', () => { if (!ready && recovery.style.display === 'flex' && !rootHasContent()) void recoverApplication(true); });
  recovery?.addEventListener('click', () => void recoverApplication());
})();
