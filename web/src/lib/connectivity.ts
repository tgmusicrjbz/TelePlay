import { getServerOrigin } from './serverOrigin';
import { recordProbe, constrainedNetwork, backupOrigin } from './networkQuality';
import { useSyncExternalStore } from 'react';

export type ConnectivityState = 'online' | 'offline' | 'checking';

const EVENT_NAME = 'komod-connectivity-changed';
let state: ConnectivityState = navigator.onLine ? 'checking' : 'offline';
let lastCheckedAt = 0;
let lastReachableAt = 0;
let consecutiveFailures = 0;
let pendingProbe: Promise<boolean> | null = null;
const subscribers = new Set<() => void>();
let stopMonitoring: (() => void) | null = null;
const CHECKING_RETRY_MS = 8_000;
const OFFLINE_RETRY_MS = 20_000;

const forcedOffline = () => localStorage.getItem('komod-force-offline') === '1';

const publish = (next: ConnectivityState) => {
    if (state === next) return;
    state = next;
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
    subscribers.forEach(callback => callback());
};

export const connectivityState = () => forcedOffline() || !navigator.onLine ? 'offline' : state;
// A reachability check is advisory. While it is running, requests may proceed;
// otherwise every cold start waits for /health before loading useful content.
export const isEffectivelyOnline = () => connectivityState() !== 'offline';

export const markServerReachable = () => {
    lastCheckedAt = Date.now();
    lastReachableAt = lastCheckedAt;
    consecutiveFailures = 0;
    if (!forcedOffline() && navigator.onLine) publish('online');
};

export const markServerUnreachable = () => {
    lastCheckedAt = Date.now();
    consecutiveFailures += 1;
    // Do not interrupt playback or switch the whole app to offline because of
    // one lost packet. Require repeated failures after a short grace period.
    const recentlyReachable = lastReachableAt > 0 && Date.now() - lastReachableAt < 20_000;
    if (consecutiveFailures >= 3 && !recentlyReachable) publish('offline');
};

const markBrowserOffline = () => { lastCheckedAt=Date.now(); consecutiveFailures=3; publish('offline'); };

export async function checkServerReachability(options: { force?: boolean; timeout?: number } = {}): Promise<boolean> {
    if (forcedOffline() || !navigator.onLine) {
        publish('offline');
        return false;
    }
    if (!options.force && Date.now() - lastCheckedAt < 10_000 && state !== 'checking') return state === 'online';
    if (pendingProbe) return pendingProbe;
    publish('checking');
    pendingProbe = (async () => {
        const controller = new AbortController();
        const started = performance.now();
        const timer = window.setTimeout(() => controller.abort(), options.timeout ?? (constrainedNetwork() ? 8000 : 5000));
        try {
            const origin = getServerOrigin();
            const probe = (host:string) => fetch(host+'/health', {cache:'no-store', signal:controller.signal});
            const backup = backupOrigin(origin);
            const main = probe(origin);
            const response = backup ? await new Promise<Response>((resolve, reject) => {
                let failures = 0;
                const failed = () => { if (++failures === 2) reject(new Error('Routes unavailable')); };
                for (const pending of [main, probe(backup)]) {
                    pending.then(result => result.ok ? resolve(result) : failed(), failed);
                }
            }) : await main;
            if (!response.ok) throw new Error(`Health check failed with ${response.status}`);
            recordProbe(performance.now() - started);
            markServerReachable();
            return true;
        } catch {
            recordProbe(Infinity);
            markServerUnreachable();
            return false;
        } finally {
            window.clearTimeout(timer);
            controller.abort();
            pendingProbe = null;
        }
    })();
    return pendingProbe;
}

function beginMonitoring() {
    if (stopMonitoring) return;
    const modeChanged = () => {
        if (forcedOffline()) publish('offline');
        else void checkServerReachability({ force: true });
        subscribers.forEach(callback => callback());
    };
    const browserOnline = () => { publish('checking'); void checkServerReachability({ force: true }); };
    const browserOffline = () => markBrowserOffline();
    const onVisible = () => {
        if (document.visibilityState === 'visible') void checkServerReachability({ force: state === 'offline' });
    };
    window.addEventListener('komod-connectivity-mode', modeChanged);
    window.addEventListener('online', browserOnline);
    window.addEventListener('offline', browserOffline);
    document.addEventListener('visibilitychange', onVisible);
    // VPN/proxy changes usually do not fire the browser's `online` event: the
    // network adapter is still up while only our origin becomes reachable (or
    // unreachable). Keep probing both the indeterminate and offline states so
    // the app can recover by itself without a reload.
    const timer = window.setInterval(() => {
        if (state === 'online' || !navigator.onLine || forcedOffline() || pendingProbe) return;
        const retryAfter = state === 'checking' ? CHECKING_RETRY_MS : OFFLINE_RETRY_MS;
        if (Date.now() - lastCheckedAt >= retryAfter) void checkServerReachability({ force: true });
    }, 2_000);
    void checkServerReachability();
    stopMonitoring = () => {
        window.removeEventListener('komod-connectivity-mode', modeChanged);
        window.removeEventListener('online', browserOnline);
        window.removeEventListener('offline', browserOffline);
        document.removeEventListener('visibilitychange', onVisible);
        window.clearInterval(timer);
        stopMonitoring = null;
    };
}

const subscribe = (callback: () => void) => {
    subscribers.add(callback);
    beginMonitoring();
    return () => {
        subscribers.delete(callback);
        if (!subscribers.size) stopMonitoring?.();
    };
};

export function useConnectivity() {
    return useSyncExternalStore(subscribe, connectivityState, () => 'offline');
}
