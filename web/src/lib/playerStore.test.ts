import { beforeEach, describe, expect, it } from 'vitest';
import type { TelegramFile } from './api';
import { useAppStore } from './store';

const media = (id: number): TelegramFile => ({
    id,
    file_name: `track-${id}.mp3`,
    file_type: 'audio',
    stream_url: `/files/${id}/stream`,
} as TelegramFile);

describe('player store', () => {
    beforeEach(() => {
        localStorage.clear();
        useAppStore.setState({
            autoAdvance: false,
            playQueue: [],
            queueIndex: -1,
            queueSource: 'other',
            previewFile: null,
        });
    });

    it('enables continuous playback whenever a multi-item queue starts', () => {
        useAppStore.getState().startQueue([media(1), media(2)], 0);

        expect(useAppStore.getState().autoAdvance).toBe(true);
        expect(useAppStore.getState().playNext()).toBe(true);
        expect(useAppStore.getState().queueIndex).toBe(1);
        expect(useAppStore.getState().previewFile?.id).toBe(2);
    });

    it('keeps the active track and enables continuation when shuffling', () => {
        useAppStore.getState().startQueue([media(1), media(2), media(3)], 1);
        useAppStore.setState({ autoAdvance: false });
        useAppStore.getState().shuffleQueue();

        const state = useAppStore.getState();
        expect(state.autoAdvance).toBe(true);
        expect(state.queueIndex).toBe(0);
        expect(state.previewFile?.id).toBe(2);
        expect(state.playQueue[0].id).toBe(2);
    });

    it('restores the original order without changing the current occurrence', () => {
        const actions = useAppStore.getState();
        actions.startQueue([media(1), media(2), media(1)], 1);
        const original = useAppStore.getState().playQueue;
        actions.shuffleQueue();
        actions.playNext();
        const current = useAppStore.getState().previewFile;
        actions.shuffleQueue();
        const state = useAppStore.getState();
        expect(state.originalQueue).toBeNull();
        expect(state.playQueue).toEqual(original);
        expect(state.playQueue[state.queueIndex]).toBe(current);
    });

    it('discards the shuffle snapshot after a queue edit', () => {
        const actions = useAppStore.getState();
        actions.startQueue([media(1), media(2), media(3)]);
        actions.shuffleQueue();
        actions.removeQueueItem(1);
        expect(useAppStore.getState().originalQueue).toBeNull();
        actions.shuffleQueue();
        expect(useAppStore.getState().playQueue).toHaveLength(2);
    });

    it('retains playlist origin separately from temporary queues', () => {
        useAppStore.getState().startQueue([media(1), media(2)], 0, 'playlist');
        expect(useAppStore.getState().queueSource).toBe('playlist');

        useAppStore.getState().startQueue([media(3)], 0);
        expect(useAppStore.getState().queueSource).toBe('other');
    });
    it('closes atomically and removes the queue snapshot, retaining only dismissal', () => {
        useAppStore.getState().startQueue([media(1), media(2)]);
        useAppStore.getState().setPlayerMinimized(true);
        useAppStore.getState().setPreviewFile(null);
        expect(useAppStore.getState().previewFile).toBeNull();
        expect(useAppStore.getState().playQueue).toHaveLength(0);
        expect(useAppStore.getState().isPlayerMinimized).toBe(false);
        expect(localStorage.getItem('komod-player-state:guest:own')).toBeNull();
        expect(localStorage.getItem('komod-player-state:guest:own:closed')).toBe('true');
    });
    it('closes a running queue when another tab dismisses it', () => {
        useAppStore.getState().startQueue([media(1)]);
        window.dispatchEvent(new StorageEvent('storage', {key: 'komod-player-state:guest:own:closed', newValue: 'true'}));
        expect(useAppStore.getState().previewFile).toBeNull();
        expect(useAppStore.getState().playQueue).toHaveLength(0);
    });

});
