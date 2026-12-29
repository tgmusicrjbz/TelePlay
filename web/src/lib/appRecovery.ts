const SHELL_CACHE_PREFIX = 'komod-shell-';
const LAZY_RETRY_PREFIX = 'komod-lazy-retry:';
const RECOVERY_PRESERVED_LOCAL_KEYS = new Set([
    'access_token',
    'refresh_token',
    'user',
    'komod-current-account',
    'komod-device-id',
    'komod-manual-account',
    'komod-saved-accounts',
    'komod-server-origin',
    'komod-telegram-init-data',
    'komod-telegram-user-id',
    'komod-offline-device-sync',
    'komod-offline-id-map-v1',
    'komod-offline-mutations-v1',
]);

type RecoveryOptions = { resetUiState?: boolean };

export async function originIsReachable(timeout = 5000): Promise<boolean> {
    if (!navigator.onLine) return false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeout);
    try {
        const response = await fetch(`/index.html?recover_probe=${Date.now()}`, {
            cache: 'no-store', signal: controller.signal,
        });
        if (!response.ok) return false;
        const html = await response.text();
        return response.status===200 && html.includes('id="root"') && html.includes('/boot.js')
            && html.includes('type="module"') && html.includes('</html>');
    } catch {
        return false;
    } finally {
        window.clearTimeout(timer);
        controller.abort();
    }
}

export function buildRecoveryUrl(path?: string, timestamp = Date.now()): string {
    const target = new URL(path || `${window.location.pathname}${window.location.search}${window.location.hash}`, window.location.origin);
    target.searchParams.set('recover', String(timestamp));
    return target.toString();
}

export function clearStaleUiState(): void {
    // Keep authentication, queued offline edits and IndexedDB downloads. Only
    // reset local UI preferences/runtime snapshots that can be incompatible
    // with a much newer application build.
    try {
        Object.keys(localStorage)
            .filter(key => key.startsWith('komod-')
                && !RECOVERY_PRESERVED_LOCAL_KEYS.has(key)
                && !key.startsWith('komod-profile-photo-'))
            .forEach(key => localStorage.removeItem(key));
    } catch { /* Storage can be disabled by browser privacy settings. */ }
    try {
        Object.keys(sessionStorage)
            .filter(key => key.startsWith('komod-'))
            .forEach(key => sessionStorage.removeItem(key));
    } catch { /* Continue with cache and service-worker recovery. */ }
}

export async function clearBrokenAppShell(allKomodCaches = false): Promise<void> {
    try {
        Object.keys(sessionStorage)
            .filter(key => key.startsWith(LAZY_RETRY_PREFIX))
            .forEach(key => sessionStorage.removeItem(key));
    } catch { /* Continue with cache and service-worker recovery. */ }

    const tasks: Promise<unknown>[] = [];
    if ('serviceWorker' in navigator) {
        tasks.push(
            navigator.serviceWorker.getRegistrations().then(registrations =>
                Promise.allSettled(registrations.map(registration => registration.unregister())),
            ),
        );
    }
    if ('caches' in window) {
        tasks.push(
            caches.keys().then(keys =>
                Promise.allSettled(
                    keys
                        .filter(key => key.startsWith(SHELL_CACHE_PREFIX)
                            || (allKomodCaches && (key.startsWith('komod-') || key.startsWith('workbox-') || key.startsWith('vite-pwa-'))))
                        .map(key => caches.delete(key)),
                ),
            ),
        );
    }
    await Promise.allSettled(tasks);
}

export async function recoverApplication(path?: string, options: RecoveryOptions = {}): Promise<void> {
    if (options.resetUiState) clearStaleUiState();
    // A successful health check doesn't guarantee that all new chunks are
    // available. Keep the last complete shell through ordinary recovery.
    if (options.resetUiState && await originIsReachable()) {
        await Promise.race([
            clearBrokenAppShell(true),
            new Promise<void>(resolve => window.setTimeout(resolve, 4000)),
        ]);
    }
    const target = new URL(buildRecoveryUrl(path));
    if (options.resetUiState) target.searchParams.set('recover_reset', '1');
    window.location.replace(target.toString());
}
