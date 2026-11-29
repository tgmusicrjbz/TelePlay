const SHELL_CACHE_PREFIX = 'komod-shell-';
const LAZY_RETRY_PREFIX = 'komod-lazy-retry:';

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

export async function clearBrokenAppShell(): Promise<void> {
    Object.keys(sessionStorage)
        .filter(key => key.startsWith(LAZY_RETRY_PREFIX))
        .forEach(key => sessionStorage.removeItem(key));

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
                        .filter(key => key.startsWith(SHELL_CACHE_PREFIX))
                        .map(key => caches.delete(key)),
                ),
            ),
        );
    }
    await Promise.allSettled(tasks);
}

export async function recoverApplication(path?: string): Promise<void> {
    // Keep the last known-good shell when the origin is blocked or the device
    // is offline. Deleting it here makes the next navigation fall through to
    // the browser's generic "You are offline" page.
    if (await originIsReachable()) {
        await clearBrokenAppShell();
    } else if ('serviceWorker' in navigator) {
        const registration = await navigator.serviceWorker.ready.catch(() => null);
        registration?.active?.postMessage({ type: 'WARM_OFFLINE' });
    }
    window.location.replace(buildRecoveryUrl(path));
}
