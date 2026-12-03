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
  let requested = false;
  const loadTelegram = () => {
    if (requested || !navigator.onLine) return;
    requested = true;
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-web-app.js';
    script.async = true;
    script.onload = () => window.dispatchEvent(new Event('komod-telegram-ready'));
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
  let autoTimer;
  let probeFailures = 0;
  const reloadKey = 'komod-auto-recovery-reloads';
  let rootObserver;
  const firstSuccessful = probes => new Promise((resolve, reject) => {
    let failures = 0;
    probes.forEach(probe => Promise.resolve(probe).then(resolve, () => {
      failures += 1;
      if (failures === probes.length) reject(new Error('All recovery probes failed'));
    }));
  });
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
    clearTimeout(autoTimer);
    sessionStorage.removeItem(reloadKey);
    rootObserver?.disconnect();
    if (bootStatus) bootStatus.style.display = 'none';
    if (recovery) recovery.style.display = 'none';
  };
  const root = document.getElementById('root');
  if (root && 'MutationObserver' in window) {
    rootObserver = new MutationObserver(() => { if (rootHasContent()) finishReady(); });
    rootObserver.observe(root, { childList: true });
  }
  const scheduleAutomaticRecovery = (delay = 15000) => {
    clearTimeout(autoTimer);
    if (!ready) autoTimer = setTimeout(() => void recoverApplication(true), delay);
  };
  const recoverApplication = async (silent = false) => {
    if (recovering || ready) return;
    recovering = true;
    if (!silent) {
      if (recovery) recovery.style.display = 'flex';
      recovery.disabled = true;
      recovery.innerHTML = '<span style="display:grid;width:28px;height:28px;place-items:center;border-radius:10px;background:rgb(168 85 247 / .16);color:rgb(216 180 254)"><span class="komod-boot-spinner" aria-hidden="true"></span></span><span>در حال بازیابی…</span>';
      setBootStatus('در حال دریافت نسخهٔ سالم برنامه…');
    }
    let reachable = false;
    try {
      if (navigator.onLine) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        const stamp = Date.now();
        const healthProbe = fetch(`/health?recover_probe=${stamp}`, { cache: 'no-store', signal: controller.signal })
          .then(response => { if (!response.ok) throw new Error('health unavailable'); return true; });
        const shellProbe = fetch(`/index.html?recover_probe=${stamp}`, { cache: 'no-store', signal: controller.signal })
          .then(async response => {
            if (!response.ok) throw new Error('shell unavailable');
            const html = await response.text();
            if (!html.includes('id="root"') || !html.includes('/boot.js')) throw new Error('invalid shell');
            return true;
          });
        try { reachable = await firstSuccessful([healthProbe, shellProbe]); }
        catch { reachable = false; }
        finally { clearTimeout(timer); controller.abort(); }
      }
      if (ready || rootHasContent()) { recovering = false; return; }
      if (reachable) {
        const tasks = [];
        if ('serviceWorker' in navigator) tasks.push(navigator.serviceWorker.getRegistrations().then(items => Promise.allSettled(items.map(item => item.unregister()))));
        if ('caches' in window) tasks.push(caches.keys().then(keys => Promise.allSettled(keys.filter(key => key.startsWith('komod-shell-')).map(key => caches.delete(key)))));
        await Promise.allSettled(tasks);
      } else if ('serviceWorker' in navigator) {
        const registration = await navigator.serviceWorker.getRegistration().catch(() => null);
        registration?.active?.postMessage({ type: 'WARM_OFFLINE' });
      }
    } catch {}
    if (!reachable) {
      recovering = false;
      if (silent) {
        probeFailures += 1;
        scheduleAutomaticRecovery(Math.min(30000, 5000 * 2 ** Math.min(probeFailures, 3)));
        return;
      }
      if (recovery) {
        recovery.disabled = false;
        recovery.innerHTML = '<span style="display:grid;width:28px;height:28px;place-items:center;border-radius:10px;background:rgb(168 85 247 / .16);color:rgb(216 180 254)">↻</span><span>تلاش دوباره</span>';
      }
      setBootStatus(navigator.onLine ? 'سرور هنوز پاسخ نداده است؛ اتصال یا VPN را بررسی کن و دوباره تلاش کن.' : 'اینترنت دستگاه قطع است؛ برای بازیابی نسخهٔ برنامه باید آنلاین شوی.', false);
      return;
    }
    const previous = JSON.parse(sessionStorage.getItem(reloadKey) || 'null');
    const reloads = previous && Date.now() - previous.since < 5 * 60 * 1000 ? previous.count : 0;
    if (silent && reloads >= 2) {
      recovering = false;
      if (recovery) recovery.style.display = 'flex';
      return;
    }
    sessionStorage.setItem(reloadKey, JSON.stringify({ since: reloads ? previous.since : Date.now(), count: reloads + 1 }));
    if (!silent) setBootStatus('نسخهٔ سالم دریافت شد؛ در حال بازکردن کمد…');
    const target = new URL(location.href);
    target.searchParams.delete('recover');
    target.searchParams.set('recover', String(Date.now()));
    location.replace(target.toString());
  };
  // Give slow connections time to finish the initial bundle. Probe and recover
  // silently afterward; cap successful reloads so a broken bundle cannot loop.
  setTimeout(() => {
    if (ready || rootHasContent() || !bootStatus) return;
    setBootStatus('در حال آماده‌سازی کمد…');
  }, 3000);
  setTimeout(() => {
    if (ready || rootHasContent() || !bootStatus) return;
    if (navigator.onLine) scheduleAutomaticRecovery(5000);
  }, 7000);
  setTimeout(() => { if (!ready && !rootHasContent()) scheduleAutomaticRecovery(1000); }, 14000);
  window.addEventListener('online', () => { if (!ready && !rootHasContent()) { probeFailures = 0; scheduleAutomaticRecovery(1000); } });
  recovery?.addEventListener('click', () => void recoverApplication());
  window.addEventListener('komod-app-ready', finishReady);
})();
