import SheetPresence from './SheetPresence';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, PlusSquare, RefreshCw, Share, WifiOff, X } from 'lucide-react';
import { useConnectivity } from '../lib/connectivity';
import { constrainedNetwork, networkLink } from '../lib/networkQuality';
import { isNativeApp } from '../lib/runtime';

interface InstallPromptEvent extends Event {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export default function PwaManager() {
    const nativeApp = isNativeApp();
    const connectivity = useConnectivity();
    const online = connectivity !== 'offline';
    const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
    const [installed, setInstalled] = useState(isStandalone());
    const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
    const [showInstallHelp, setShowInstallHelp] = useState(false);
    const [showNudge, setShowNudge] = useState(() => Number(localStorage.getItem('komod-install-nudge-until') || 0) < Date.now());
    const updateRequested = useRef(false);
    const isIos = useMemo(() => /iphone|ipad|ipod/i.test(navigator.userAgent)
        || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1), []);

    useEffect(() => {
        const beforeInstall = (event: Event) => {
            event.preventDefault();
            setInstallPrompt(event as InstallPromptEvent);
        };
        const appInstalled = () => { setInstalled(true); setInstallPrompt(null); };
        window.addEventListener('beforeinstallprompt', beforeInstall);
        window.addEventListener('appinstalled', appInstalled);
        return () => {
            window.removeEventListener('beforeinstallprompt', beforeInstall);
            window.removeEventListener('appinstalled', appInstalled);
        };
    }, []);

    useEffect(() => {
        if (nativeApp || !('serviceWorker' in navigator) || !import.meta.env.PROD) return;
        let refreshing = false;
        let disposed = false;
        const register = async () => {
            try {
                const early = (window as Window & {komodWorker?: Promise<ServiceWorkerRegistration | undefined>}).komodWorker;
                const registration = await early ?? await navigator.serviceWorker.register('/sw.js', {
                    scope: '/',
                    updateViaCache: 'none',
                });
                await navigator.serviceWorker.ready;
                // Ask the browser to avoid evicting downloaded media and the
                // complete application shell under storage pressure.
                if (disposed) return;
                void navigator.storage?.persist?.().catch(() => false);
                let warmTimer: number | undefined;
                const warmOffline = () => {
                    window.clearTimeout(warmTimer);
                    const playing = () => Array.from(document.querySelectorAll('video,audio')).some(m => !(m as HTMLMediaElement).paused);
                    if (constrainedNetwork() || playing() || localStorage.getItem('komod-force-offline') === '1') {
                        registration.active?.postMessage({type:'PAUSE_WARM'});
                        return;
                    }
                    warmTimer = window.setTimeout(() => {
                        if (navigator.onLine && !constrainedNetwork() && !playing()) registration.active?.postMessage({type:'WARM_OFFLINE'});
                    }, 5000);
                };
                warmOffline();
                if (registration.waiting) setWaitingWorker(registration.waiting);
                const onUpdate = () => {
                    const worker = registration.installing;
                    worker?.addEventListener('statechange', () => {
                        if (worker.state === 'installed' && navigator.serviceWorker.controller) setWaitingWorker(worker);
                    });
                };
                registration.addEventListener('updatefound', onUpdate);
                let lastCheck = Date.now();
                const timer = window.setInterval(() => { lastCheck=Date.now(); void registration.update(); }, 60 * 60 * 1000);
                const checkForUpdate = () => {
                    if (document.visibilityState === 'visible' && navigator.onLine && Date.now()-lastCheck>30*60*1000) {
                        lastCheck=Date.now();
                        void registration.update();
                    }
                };
                document.addEventListener('visibilitychange', checkForUpdate);
                window.addEventListener('focus', checkForUpdate);
                window.addEventListener('online', warmOffline);
                const link = networkLink();
                link?.addEventListener?.('change', warmOffline);
                window.addEventListener('komod-network-quality', warmOffline);
                window.addEventListener('komod-connectivity-mode', warmOffline);
                document.addEventListener('playing', warmOffline, true);
                document.addEventListener('pause', warmOffline, true);
                return () => {
                    window.clearInterval(timer);
                    window.clearTimeout(warmTimer);
                    registration.removeEventListener('updatefound', onUpdate);
                    document.removeEventListener('visibilitychange', checkForUpdate);
                    window.removeEventListener('focus', checkForUpdate);
                    window.removeEventListener('online', warmOffline);
                    link?.removeEventListener?.('change', warmOffline);
                    window.removeEventListener('komod-network-quality', warmOffline);
                    window.removeEventListener('komod-connectivity-mode', warmOffline);
                    document.removeEventListener('playing', warmOffline, true);
                    document.removeEventListener('pause', warmOffline, true);
                };
            } catch (error) {
                console.error('Service worker registration failed', error);
            }
        };
        let cleanup: (() => void) | undefined;
        register().then(result => { if (disposed) result?.(); else cleanup = result; });
        const controllerChanged = () => {
            // A new shell reloads only when playback is idle.
            if (!updateRequested.current) return;
            if (refreshing) return;
            refreshing = true;
            window.location.reload();
        };
        navigator.serviceWorker.addEventListener('controllerchange', controllerChanged);
        return () => {
            disposed = true;
            cleanup?.();
            navigator.serviceWorker.removeEventListener('controllerchange', controllerChanged);
        };
    }, [nativeApp]);

    useEffect(() => {
        if (!waitingWorker || updateRequested.current) return;
        const applyWhenIdle = () => {
            const playing = [...document.querySelectorAll('audio,video')].some(element => !(element as HTMLMediaElement).paused);
            if (playing) return;
            updateRequested.current = true;
            waitingWorker.postMessage({ type: 'SKIP_WAITING' });
        };
        applyWhenIdle();
        document.addEventListener('pause', applyWhenIdle, true);
        document.addEventListener('ended', applyWhenIdle, true);
        document.addEventListener('visibilitychange', applyWhenIdle);
        return () => { document.removeEventListener('pause', applyWhenIdle, true); document.removeEventListener('ended', applyWhenIdle, true); document.removeEventListener('visibilitychange', applyWhenIdle); };
    }, [waitingWorker]);

    const install = async () => {
        if (installPrompt) {
            await installPrompt.prompt();
            const choice = await installPrompt.userChoice;
            if (choice.outcome !== 'accepted') setInstallPrompt(null);
        } else {
            // Chromium only exposes the native prompt after its own install
            // checks succeed.  Keep this action useful in every browser by
            // showing the appropriate manual path while that prompt is absent.
            setShowInstallHelp(true);
        }
    };

    useEffect(() => {
        const requested = () => void install();
        window.addEventListener('komod-install-request', requested);
        return () => window.removeEventListener('komod-install-request', requested);
    });

    const dismissNudge = () => {
        localStorage.setItem('komod-install-nudge-until', String(Date.now() + 7 * 24 * 60 * 60 * 1000));
        setShowNudge(false);
    };

    const applyUpdate = () => {
        if (!waitingWorker) return;
        updateRequested.current = true;
        waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    };
    const showInstall = !nativeApp && !installed && (Boolean(installPrompt) || isIos);

    return <>
        {!online && <div className="fixed inset-x-0 top-0 z-[200] flex items-center justify-center gap-2 bg-amber-500 px-4 py-2 text-center text-xs font-semibold text-black shadow-lg" role="status">
            <WifiOff className="h-4 w-4" /> آفلاینی؛ فایل‌های ذخیره‌شده در بخش دانلودها آمادهٔ پخش‌اند.
        </div>}

        {((showInstall && showNudge) || waitingWorker) && <div className="pwa-safe-bottom fixed bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] left-3 z-[190] flex max-w-[calc(100vw-1.5rem)] flex-col items-end gap-2 md:bottom-4 md:left-4" dir="rtl">
            {waitingWorker && <button onClick={applyUpdate} className="flex items-center justify-center gap-2 rounded-xl border border-primary-400/30 bg-dark-900/95 px-4 py-3 text-sm font-semibold text-white shadow-2xl backdrop-blur">
                <RefreshCw className="h-4 w-4 text-primary-300" /> نسخه جدید آماده است
            </button>}
            {showInstall && showNudge && <div className="flex w-[min(22rem,calc(100vw-1.5rem))] items-center gap-2 rounded-2xl border border-primary-400/25 bg-dark-900/95 p-2 shadow-2xl backdrop-blur-xl"><img src="/komod-192.png" className="h-11 w-11 shrink-0 rounded-xl" alt=""/><button onClick={install} className="min-w-0 flex-1 text-right"><strong className="block text-sm">نصب کمد</strong><small className="block truncate text-[10px] text-dark-400">درایو ابری تلگرام؛ فایل‌هات همیشه دم دست</small></button><button onClick={install} className="accessible-accent-button rounded-xl px-3 py-2 text-xs font-semibold">نصب</button><button onClick={dismissNudge} className="btn-icon h-9 w-9" title="فعلاً نه"><X className="h-4 w-4"/></button></div>}
        </div>}

        <SheetPresence>{showInstallHelp && <div className="fixed inset-0 z-[210] flex items-end justify-center bg-black/70 p-4 backdrop-blur-sm sm:items-center" onClick={() => setShowInstallHelp(false)}>
            <div data-mobile-sheet className="w-full max-w-sm rounded-2xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl" dir="rtl" onClick={event => event.stopPropagation()}>
                <div className="flex items-center justify-between"><h2 className="font-bold">نصب کمد روی دستگاه</h2><button className="btn-icon" onClick={() => setShowInstallHelp(false)}><X className="h-5 w-5" /></button></div>
                {isIos ? <ol className="mt-5 space-y-4 text-sm leading-7 text-dark-200">
                    <li className="flex gap-3"><Share className="mt-1 h-5 w-5 shrink-0 text-primary-300" /><span>در Safari دکمهٔ <strong>Share</strong> را بزن.</span></li>
                    <li className="flex gap-3"><PlusSquare className="mt-1 h-5 w-5 shrink-0 text-primary-300" /><span>گزینهٔ <strong>Add to Home Screen</strong> را انتخاب کن.</span></li>
                </ol> : <ol className="mt-5 space-y-4 text-sm leading-7 text-dark-200">
                    <li className="flex gap-3"><Download className="mt-1 h-5 w-5 shrink-0 text-primary-300" /><span>منوی مرورگر را باز کن و گزینهٔ <strong>Install app</strong> یا <strong>نصب برنامه</strong> را بزن.</span></li>
                    <li className="flex gap-3"><RefreshCw className="mt-1 h-5 w-5 shrink-0 text-primary-300" /><span>اگر این گزینه را نمی‌بینی، صفحه را با اینترنت باز و یک‌بار تازه‌سازی کن؛ سپس از Chrome یا Edge امتحان کن.</span></li>
                </ol>}
                <button className="btn-primary mt-5 w-full" onClick={() => setShowInstallHelp(false)}>متوجه شدم</button>
            </div>
        </div>}</SheetPresence>
    </>;
}
