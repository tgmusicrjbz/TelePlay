// A late first response can arrive after the entry module retried this script.
if (!window.komodBootStarted) {
window.komodBootStarted = true;
// Register the offline shell before React or any lazy bundle starts. If a
// later script fails, the next launch is still controlled by the worker.
(() => {
  if (!('serviceWorker' in navigator) || location.protocol !== 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname)) return;
  const register = () => {
    window.komodWorker = navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .catch(() => undefined);
  };
  if (new URL(location.href).searchParams.has('recover_reset')) {
    window.addEventListener('komod-app-ready', register, { once: true });
  } else register();
})();
// Start the signed-in shell while the entry module is still loading.
// Login and public shares should never pay for a library they may not open.
(() => {
  if (/^\/(login|auth|s|play|p)(\/|$)/.test(location.pathname)) return;
  try {
    if (!localStorage.getItem('access_token')) return;
    const asset = document.querySelector('meta[name="komod-library-module"]')?.content;
    if (!asset?.startsWith('/assets/FileBrowser-')) return;
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.crossOrigin = 'anonymous';
    link.href = asset;
    document.head.appendChild(link);
  } catch { /* React will still load the module if storage is unavailable. */ }
})();
// Loading Telegram synchronously can block the whole PWA while offline.
// Load it independently and notify React if it becomes available later.
(() => {
  const fonts = new Map([
    ['yekan', 'Noto+Sans+Arabic:wght@300;400;500;600;700'],
    ['iransans', 'IBM+Plex+Sans+Arabic:wght@300;400;500;600;700'],
    ['zar', 'Markazi+Text:wght@400;500;600;700'],
    ['bnazanin', 'Noto+Naskh+Arabic:wght@400;500;600;700'],
    ['serif', 'Noto+Naskh+Arabic:wght@400;500;600;700'],
    ['inter', 'Inter:wght@300;400;500;600;700'],
    ['merriweather', 'Merriweather:wght@400;700'],
  ]);
  const requested = new Set();
  const loadFonts = () => {
    let family;
    try { family = fonts.get(localStorage.getItem('komod-reader-font')); } catch { return; }
    if (!family || requested.has(family) || !navigator.onLine) return;
    requested.add(family);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=' + family + '&display=swap';
    link.onerror = () => { requested.delete(family); link.remove(); };
    document.head.appendChild(link);
  };
  window.addEventListener('komod-reader-font-changed', loadFonts);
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
  const root = document.getElementById('root');
  if (!root || !bootStatus || !recovery) return;
  root.setAttribute('data-starting', '');
  const launch = new URL(location.href);
  const alreadyRetried = launch.searchParams.has('recover');
  // "interactive" spans both sides of DOMContentLoaded. The async script
  // can arrive after the entry failed but before third-party scripts finish.
  const parsed = document.readyState === 'complete'
    || performance.getEntriesByType?.('navigation')[0]?.domContentLoadedEventStart;
  const slow = /^(slow-)?2g$/.test(navigator.connection?.effectiveType);
  let ready = false;
  let recovering = false;
  let failed = false;
  let probe;
  let rootObserver;
  let retryTimer;
  let stallTimer;
  let styleTimer;
  let attempts = 0;
  const retryDelays = [2000, 5000, 10000];
  const storageBlocked = (() => {
    try {
      localStorage.getItem('access_token');
      sessionStorage.getItem('komod-force-offline');
      return false;
    } catch { return true; }
  })();
  const setBootStatus = (message, loading = true, canRetry = false) => {
    bootStatus.querySelector('[data-komod-startup-copy]').textContent = message;
    bootStatus.querySelector('.komod-boot-spinner').style.display = loading ? 'block' : 'none';
    recovery.hidden = !canRetry;
    bootStatus.style.display = 'flex';
  };
  const stylesReady = () => getComputedStyle(root).getPropertyValue('--komod-shell-styles').trim() === 'ready';
  const rootHasContent = () => Boolean(root.childElementCount
    && !root.querySelector('[data-komod-boot]') && stylesReady());
  const finishReady = () => {
    if (ready) return;
    ready = true;
    rootObserver?.disconnect();
    clearTimeout(stallTimer);
    clearTimeout(styleTimer);
    clearTimeout(retryTimer);
    probe?.abort();
    root.removeAttribute('data-starting');
    bootStatus.style.display = 'none';
    window.removeEventListener('komod-startup-error', onStartupError);
    window.removeEventListener('online', onOnline);
    window.dispatchEvent(new Event('komod-app-ready'));
    // Keep the loop guard through the first render and delayed startup effects.
    // A future cold start should have its own retry budget.
    if (alreadyRetried) setTimeout(() => {
      if (document.querySelector('[data-komod-error]')) return;
      const current = new URL(location.href);
      if (current.searchParams.get('recover') !== launch.searchParams.get('recover')) return;
      current.searchParams.delete('recover');
      current.searchParams.delete('recover_reset');
      try { history.replaceState(history.state, '', current); } catch { /* Embedded browser. */ }
    }, 30000);
  };
  const done = () => {
    if (!ready && rootHasContent()) finishReady();
    return ready;
  };

  async function recoverApplication(silent = false) {
    if (recovering || done()) return;
    failed = true;
    clearTimeout(stallTimer);
    clearTimeout(retryTimer);
    if (silent && storageBlocked) {
      setBootStatus('مرورگر اجازهٔ ذخیره‌سازی نمی‌دهد. دسترسی داده‌های سایت را فعال کن یا کمد را در مرورگر دیگری باز کن.', false, true);
      return;
    }
    if (silent && (alreadyRetried || localStorage.getItem('komod-force-offline') === '1')) {
      setBootStatus('برنامه باز نشد. دوباره تلاش کن.', false, true);
      return;
    }
    if (!navigator.onLine) {
      setBootStatus('اتصال قطع است. با برگشت اینترنت دوباره تلاش می‌کنیم.', false, true);
      return;
    }
    recovering = true;
    setBootStatus('در حال بازیابی کمد…');
    probe = new AbortController();
    const timer = setTimeout(() => probe.abort(), 6000);
    try {
      // Verify the actual shell, keeping offline data and the current page
      // intact while an intermittent network or server recovers.
      const response = await fetch(`/index.html?recover_probe=${Date.now()}`, {
        cache: 'no-store', signal: probe.signal,
      });
      if (!response.ok) throw new Error('Shell unavailable');
      const html = await response.text();
      if (!html.includes('id="root"') || !html.includes('/boot.js')
          || !html.includes('type="module"') || !html.includes('</html>')) throw new Error('Invalid shell');
    } catch {
      recovering = false;
      if (done()) return;
      if (!alreadyRetried && attempts < retryDelays.length) {
        setBootStatus('ارتباط برقرار نشد. دوباره تلاش می‌کنیم…', true, true);
        retryTimer = setTimeout(() => void recoverApplication(true), retryDelays[attempts++]);
      } else {
        setBootStatus('دریافت برنامه ممکن نشد. اتصال را بررسی کن و دوباره تلاش کن.', false, true);
      }
      return;
    } finally {
      clearTimeout(timer);
      probe = undefined;
    }
    if (done()) return;
    const target = new URL(location.href);
    if (!silent && alreadyRetried && navigator.serviceWorker?.controller) {
      // Only a second, explicit recovery can release a broken registration.
      let workerTimeout;
      try {
        await Promise.race([
          navigator.serviceWorker.getRegistration().then(registration => registration?.unregister()),
          new Promise(resolve => { workerTimeout = setTimeout(resolve, 2000); }),
        ]);
      } catch { /* Continue with a network-first navigation. */ }
      finally { clearTimeout(workerTimeout); }
      target.searchParams.set('recover_reset', '1');
    }
    if (done()) return;
    target.searchParams.set('recover', String(Date.now()));
    location.replace(target.toString());
  }

  function onStartupError(event) {
    if (ready || alreadyRetried || storageBlocked) return;
    event.preventDefault();
    // React commits the boundary's pending marker before the next microtask.
    queueMicrotask(() => void recoverApplication(true));
  }
  function onOnline() {
    if (ready || storageBlocked || recovering) return;
    if (failed) void recoverApplication(true);
    else if (!stylesReady()) retryStyle();
  }
  window.addEventListener('komod-startup-error', onStartupError);
  window.addEventListener('online', onOnline);
  recovery.addEventListener('click', () => void recoverApplication());

  // A slow but progressing download should get a full deadline for the
  // workspace chunk after the entry module has mounted.
  const armDeadline = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => void recoverApplication(true), slow ? 40000 : 20000);
  };
  let mounted = Boolean(root.childElementCount);
  if ('MutationObserver' in window) {
    rootObserver = new MutationObserver(() => {
      if (done() || failed || mounted || !root.childElementCount) return;
      mounted = true;
      armDeadline();
    });
    rootObserver.observe(root, { childList: true, subtree: true });
  }
  if (done()) return;
  armDeadline();

  // The browser can wait forever for a blocking stylesheet, even before
  // DOMContentLoaded. Watch each request, ignoring late events from old links.
  let stylesheet = document.querySelector('link[rel="stylesheet"][href^="/assets/index-"]');
  let styleAttempts = 0;
  function retryStyle() {
    if (done() || !stylesheet?.isConnected || stylesReady() || recovering) return;
    if (styleAttempts >= 2 || !navigator.onLine) {
      void recoverApplication(true);
      return;
    }
    const replacement = stylesheet.cloneNode();
    const url = new URL(stylesheet.href);
    url.searchParams.set('retry', String(++styleAttempts));
    replacement.href = url.href;
    watchStyle(replacement);
    stylesheet.replaceWith(replacement);
    stylesheet = replacement;
  }
  const watchStyle = link => {
    clearTimeout(styleTimer);
    const check = () => {
      if (ready || stylesheet !== link) return;
      clearTimeout(styleTimer);
      if (!stylesReady()) retryStyle();
      else if (!done() && !failed) armDeadline();
    };
    link.addEventListener('load', check, { once: true });
    link.addEventListener('error', check, { once: true });
    styleTimer = setTimeout(check, slow ? 24000 : 12000);
  };
  if (stylesheet && !stylesReady()) {
    const initialStyle = stylesheet;
    watchStyle(initialStyle);
    const recheck = () => {
      if (document.readyState !== 'loading' && stylesheet === initialStyle && !stylesReady()) retryStyle();
    };
    if (parsed) recheck();
    else document.addEventListener('DOMContentLoaded', recheck, { once: true });
  }

  window.addEventListener('error', event => {
    const script = event.target;
    if (!ready && script instanceof HTMLScriptElement && script.type === 'module') {
      void recoverApplication(true);
    }
  }, true);
  // The async boot script can miss an early module error. Don't wait for
  // window.load, which also waits for optional third-party scripts.
  const checkEmptyRoot = () => setTimeout(() => {
    if (!ready && !failed && !root.childElementCount && stylesReady()) void recoverApplication(true);
  }, 1500);
  if (parsed) checkEmptyRoot();
  else {
    document.addEventListener('DOMContentLoaded', checkEmptyRoot, { once: true });
    window.addEventListener('load', checkEmptyRoot, { once: true });
  }
  setTimeout(() => {
    if (done() || failed) return;
    if (storageBlocked) void recoverApplication(true);
    else setBootStatus('در حال آماده‌سازی کمد…');
  }, 3000);
  setTimeout(() => {
    if (!done() && !failed) setBootStatus('در حال آماده‌سازی کمد…', true, true);
  }, 12000);
})();

}
