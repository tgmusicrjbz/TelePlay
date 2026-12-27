// Apply the same saved appearance even if the main bundle is unavailable.
try {
    const id = localStorage.getItem('access_token') && localStorage.getItem('komod-current-account');
    const prefs = JSON.parse(localStorage.getItem('teleplay.appearance.v1.' + (id || 'guest')) || 'null');
    const root = document.documentElement;
    if (prefs?.design !== 'classic') {
        root.classList.add('ny');
        root.dataset.nyPalette = prefs?.palette || 'midnight';
        const systemDark = matchMedia('(prefers-color-scheme: dark)').matches;
        root.dataset.nyTheme = prefs?.mode === 'light' || (prefs?.mode === 'system' && !systemDark) ? 'light' : 'dark';
        if (Number.isFinite(prefs?.scale)) root.style.setProperty('--ny-scale', Math.max(.85, Math.min(1.5, prefs.scale)));
        if (/^#[\da-f]{6}$/i.test(prefs?.colors?.global)) root.style.setProperty('--ny-custom', prefs.colors.global);
    }
} catch { /* The retry link works without storage. */ }

// Let the browser retry the original route, even when service worker
// registration is unavailable. The ordinary link also works without JS.
window.addEventListener('online', () => location.reload(), { once: true });
