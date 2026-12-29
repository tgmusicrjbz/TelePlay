import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRecoveryUrl, clearBrokenAppShell, clearStaleUiState, originIsReachable } from './appRecovery';

describe('application recovery', () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        vi.restoreAllMocks();
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    });

    it('preserves the requested path and replaces an old recovery marker', () => {
        expect(buildRecoveryUrl('/downloads?tab=ready&recover=old', 1234)).toBe(`${window.location.origin}/downloads?tab=ready&recover=1234`);
    });

    it('does not probe the origin while the browser is offline', async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        const fetchMock = vi.spyOn(globalThis, 'fetch');
        expect(await originIsReachable(10)).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('accepts a valid application shell when the health endpoint is slow or unavailable', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
            const url = String(input);
            if (url.startsWith('/health')) return new Response('', { status: 503 });
            return new Response('<!doctype html><html><div id="root"></div><script src="/boot.js"></script><script type="module" src="/assets/index-test.js"></script></html>', { status: 200 });
        });
        expect(await originIsReachable(100)).toBe(true);
    });

    it('rejects a truncated shell before resetting the working cache',async()=>{
        vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('<div id="root"></div><script src="/boot.js"></script>'));
        expect(await originIsReachable(100)).toBe(false);
    });

    it('rejects a proxy login page even if health is green', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>proxy login</html>'));
        expect(await originIsReachable(100)).toBe(false);
    });

    it('clears only Komod shell caches and lazy retry markers', async () => {
        sessionStorage.setItem('komod-lazy-retry:chunk', '1');
        sessionStorage.setItem('keep-me', '1');
        const unregister = vi.fn().mockResolvedValue(true);
        Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: vi.fn().mockResolvedValue([{ unregister }]) } });
        const deleteCache = vi.fn().mockResolvedValue(true);
        Object.defineProperty(globalThis, 'caches', { configurable: true, value: { keys: vi.fn().mockResolvedValue(['komod-shell-old', 'other-cache']), delete: deleteCache } });
        await clearBrokenAppShell();
        expect(sessionStorage.getItem('komod-lazy-retry:chunk')).toBeNull();
        expect(sessionStorage.getItem('keep-me')).toBe('1');
        expect(unregister).toHaveBeenCalledOnce();
        expect(deleteCache).toHaveBeenCalledOnce();
        expect(deleteCache).toHaveBeenCalledWith('komod-shell-old');
    });

    it('can clear every app-owned cache during a deep recovery', async () => {
        Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: vi.fn().mockResolvedValue([]) } });
        const deleteCache = vi.fn().mockResolvedValue(true);
        Object.defineProperty(globalThis, 'caches', { configurable: true, value: { keys: vi.fn().mockResolvedValue(['komod-shell-old','komod-covers-v3','workbox-precache-v1','unrelated']), delete: deleteCache } });
        await clearBrokenAppShell(true);
        expect(deleteCache.mock.calls.map(call=>call[0])).toEqual(['komod-shell-old','komod-covers-v3','workbox-precache-v1']);
    });

    it('resets incompatible UI state without signing out or deleting offline work', () => {
        localStorage.setItem('access_token','token');
        localStorage.setItem('komod-saved-accounts','accounts');
        localStorage.setItem('komod-offline-mutations-v1','mutations');
        localStorage.setItem('komod-player-state:1:own','broken-player');
        localStorage.setItem('komod-tag-settings','broken-tags');
        localStorage.setItem('komod-force-offline','1');
        sessionStorage.setItem('komod-lazy-retry:player','1');
        clearStaleUiState();
        expect(localStorage.getItem('access_token')).toBe('token');
        expect(localStorage.getItem('komod-saved-accounts')).toBe('accounts');
        expect(localStorage.getItem('komod-offline-mutations-v1')).toBe('mutations');
        expect(localStorage.getItem('komod-player-state:1:own')).toBeNull();
        expect(localStorage.getItem('komod-tag-settings')).toBeNull();
        expect(localStorage.getItem('komod-force-offline')).toBeNull();
        expect(sessionStorage.getItem('komod-lazy-retry:player')).toBeNull();
    });
});
