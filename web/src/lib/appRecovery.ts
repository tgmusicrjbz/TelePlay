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

const firstSuccessful = <T>(probes: Promise<T>[]): Promise<T> => new Promise((resolve, reject) => {
    let failures = 0;
    probes.forEach(probe => void probe.then(resolve, () => {
        failures += 1;
        if (failures === probes.length) reject(new Error('All recovery probes failed'));
    }));
});

export async function originIsReachable(timeout = 5000): Promise<boolean> {
    if (!navigator.onLine) return false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeout);
    try {
        const stamp = Date.now();
        const healthProbe = fetch(`/health?recover_probe=${stamp}`, { cache: 'no-store', signal: controller.signal })
            .then(response => {
                if (!response.ok) throw new Error('Health endpoint is unavailable');
                return true;
            });
        const shellProbe = fetch(`/index.html?recover_probe=${stamp}`, { cache: 'no-store', signal: controller.signal })
            .then(async response => {
                if (!response.ok) throw new Error('Application shell is unavailable');
                const html = await response.text();
                if (!html.includes('id="root"') || !html.includes('/boot.js')) throw new Error('Application shell is invalid');
                return true;
            });
        return await firstSuccessful([healthProbe, shellProbe]);
    } catch {
        return false;
    } finally {
        window.clearTimeout(timer);
        controller.abort();
    }
}

export function buildRecoveryUrl(path?: string, timestamp = Date.now()): string {
    const target = new URL(path || `${window.location.pathname}${window.location.search}`, window.location.origin);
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
    // Keep the last known-good shell when the origin is blocked or the device
    // is offline. Deleting it here makes the next navigation fall through to
    // the browser's generic "You are offline" page.
    if (await originIsReachable()) {
        // Never let a browser-specific service-worker operation keep the
        // recovery button spinning forever. Navigation proceeds after the
        // deadline and the recover query still bypasses the cached shell.
        await Promise.race([
            clearBrokenAppShell(Boolean(options.resetUiState)),
            new Promise<void>(resolve => window.setTimeout(resolve, 4000)),
        ]);
    } else if ('serviceWorker' in navigator) {
        const registration = await Promise.race([
            navigator.serviceWorker.ready.catch(() => null),
            new Promise<null>(resolve => window.setTimeout(() => resolve(null), 1200)),
        ]);
        registration?.active?.postMessage({ type: 'WARM_OFFLINE' });
    }
    const target = new URL(buildRecoveryUrl(path));
    if (options.resetUiState) target.searchParams.set('recover_reset', '1');
    window.location.replace(target.toString());
}
