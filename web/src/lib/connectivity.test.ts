import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

describe('connectivity probes', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.restoreAllMocks();
        vi.resetModules();
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    });

    it('honors forced offline mode without issuing a request', async () => {
        localStorage.setItem('komod-force-offline', '1');
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const connectivity = await import('./connectivity');
        expect(connectivity.connectivityState()).toBe('offline');
        expect(await connectivity.checkServerReachability({ force: true })).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('marks the server online only after a successful health response', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const connectivity = await import('./connectivity');
        expect(await connectivity.checkServerReachability({ force: true, timeout: 100 })).toBe(true);
        expect(connectivity.connectivityState()).toBe('online');
        expect(fetchMock).toHaveBeenCalledWith(`${window.location.origin}/health`, expect.objectContaining({ cache: 'no-store' }));
    });

    it('probes the configured API from a native localhost WebView', async () => {
        vi.stubGlobal('Capacitor', { isNativePlatform: () => true });
        try {
            localStorage.setItem('komod-server-origin', 'https://api.example/');
            const fetchMock = vi.fn().mockResolvedValue(new Response(''));
            vi.stubGlobal('fetch', fetchMock);
            const connectivity = await import('./connectivity');
            await connectivity.checkServerReachability({ force: true });
            expect(fetchMock).toHaveBeenCalledWith('https://api.example/health', expect.any(Object));
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('rejects an insecure remote server origin', async () => {
        localStorage.setItem('komod-server-origin', 'http://unsafe.example');
        const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const connectivity = await import('./connectivity');
        await connectivity.checkServerReachability({ force: true });
        expect(fetchMock).toHaveBeenCalledWith(`${window.location.origin}/health`, expect.any(Object));
    });

    it('keeps the app usable through a transient server failure', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('temporary network failure')));
        const connectivity = await import('./connectivity');
        expect(connectivity.isEffectivelyOnline()).toBe(true);
        expect(await connectivity.checkServerReachability({ force: true, timeout: 100 })).toBe(false);
        expect(connectivity.connectivityState()).not.toBe('offline');
        expect(connectivity.isEffectivelyOnline()).toBe(true);
    });

    it('rechecks a stuck checking state and recovers after a VPN change', async () => {
        vi.useFakeTimers();
        const fetchMock = vi.fn()
            .mockRejectedValueOnce(new TypeError('origin blocked'))
            .mockResolvedValue(new Response('', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const connectivity = await import('./connectivity');
        const hook = renderHook(() => connectivity.useConnectivity());
        await vi.advanceTimersByTimeAsync(0);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(8_000);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(connectivity.connectivityState()).toBe('online');
        hook.unmount();
        vi.useRealTimers();
    });
});
