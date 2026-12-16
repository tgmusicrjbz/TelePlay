import { isNativeApp } from './runtime';

const normalizeServerOrigin = (value?: string | null) => {
    const trimmed = String(value || '').trim().replace(/\/+$/, '');
    if (!trimmed) return window.location.origin;
    try {
        const url = new URL(trimmed);
        return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
            ? url.origin
            : window.location.origin;
    } catch { return window.location.origin; }
};

// A saved reverse-proxy address belongs to the production app. Never let it
// hijack requests while developing on localhost: Vite must proxy those calls
// to the local API instance.
const runningLocally = () => ['localhost', '127.0.0.1'].includes(window.location.hostname);
const bundledServerOrigin = normalizeServerOrigin(import.meta.env.VITE_API_ORIGIN);
export const getServerOrigin = () => {
    if (isNativeApp()) {
        return normalizeServerOrigin(localStorage.getItem('komod-server-origin') || bundledServerOrigin);
    }
    return runningLocally()
        ? window.location.origin
        : normalizeServerOrigin(localStorage.getItem('komod-server-origin'));
};
