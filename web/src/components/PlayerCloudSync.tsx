import { useCallback, useEffect, useRef, useState } from 'react';
import { api, TelegramFile } from '../lib/api';
import { useConnectivity } from '../lib/connectivity';
import { playerWasDismissed, useAppStore } from '../lib/store';

type Snapshot = { file_ids: number[]; current_index: number; repeat_mode: string; position: number };
const empty: Snapshot = { file_ids: [], current_index: -1, repeat_mode: 'off', position: 0 };

export default function PlayerCloudSync() {
    const connectivity = useConnectivity();
    const queue = useAppStore(s => s.playQueue);
    const index = useAppStore(s => s.queueIndex);
    const current = useAppStore(s => s.previewFile);
    const repeat = useAppStore(s => s.repeatMode);
    const lastSnapshot = useRef<string>();
    const [hydrated, setHydrated] = useState(false);
    // Preserve write order, including a close that happens during an older save.
    const writes = useRef<Promise<unknown>>(Promise.resolve());
    const save = useCallback((snapshot: Snapshot) => {
        const key=JSON.stringify(snapshot);
        if(lastSnapshot.current===key)return;
        lastSnapshot.current=key;
        writes.current = writes.current.catch(() => undefined).then(() => api.put('/files/player-state', snapshot));
        void writes.current.catch(() => { if(lastSnapshot.current===key)lastSnapshot.current=undefined; });
    }, []);
    useEffect(() => {
        if (connectivity !== 'online' || localStorage.getItem('komod-active-workspace')) return;
        let cancelled = false;
        const before = useAppStore.getState();
        if (playerWasDismissed()) {
            setHydrated(true);
            return;
        }
        void api.get<{files: TelegramFile[]; current_index: number; repeat_mode: 'off'|'all'|'one'}>('/files/player-state').then(({data}) => {
            const state = useAppStore.getState();
            if (cancelled || playerWasDismissed() || state.playQueue !== before.playQueue || state.previewFile !== before.previewFile) return;
            if (Array.isArray(data.files)) lastSnapshot.current=JSON.stringify(data.files.length ? {
                file_ids:data.files.map(file=>file.id), current_index:Math.max(0,data.current_index),
                repeat_mode:data.repeat_mode||'off', position:0,
            } : empty);
            if (data.files?.length === 0 && state.playerRestoredFromStorage) {state.setPreviewFile(null);return;}
            if (((!state.previewFile && !state.playQueue.length) || state.playerRestoredFromStorage) && data.files?.length) {
                state.startQueue(data.files, Math.max(0, data.current_index), 'other', true);
                state.setRepeatMode(data.repeat_mode || 'off');
            }
        }).catch(() => undefined).finally(() => {if (!cancelled) setHydrated(true)});
        return () => {cancelled = true};
    }, [connectivity]);
    useEffect(() => {
        if (!hydrated || connectivity !== 'online' || localStorage.getItem('komod-active-workspace')) return;
        const snapshot: Snapshot = {file_ids: queue.length ? queue.map(file => file.id) : current && ['audio','video'].includes(current.file_type) ? [current.id] : [], current_index: queue.length ? index : current ? 0 : -1, repeat_mode: repeat, position: 0};
        if (!current && !queue.length) {save(empty);return;}
        const timer = window.setTimeout(() => save(snapshot), 900);
        return () => window.clearTimeout(timer);
    }, [connectivity, hydrated, queue, index, repeat, current, save]);
    return null;
}
