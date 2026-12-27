import { useSyncExternalStore } from 'react';

const change = 'komod-playback-speed-changed';

function subscribe(refresh: () => void) {
    window.addEventListener(change, refresh);
    window.addEventListener('storage', refresh);
    return () => {
        window.removeEventListener(change, refresh);
        window.removeEventListener('storage', refresh);
    };
}

export function usePlaybackSpeed(video: boolean) {
    // Keep the original preference for videos. Music has its own rate.
    const key = video ? 'komod-playback-speed' : 'komod-audio-speed';
    const speed = useSyncExternalStore(subscribe, () => {
        const value = Number(localStorage.getItem(key));
        return value >= .25 && value <= 4 ? value : 1;
    });
    return [speed, (value: number) => {
        localStorage.setItem(key, String(value));
        window.dispatchEvent(new Event(change));
    }] as const;
}
