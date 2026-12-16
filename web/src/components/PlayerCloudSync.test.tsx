import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore, playerWasDismissed } from '../lib/store';
import type { TelegramFile } from '../lib/api';
import PlayerCloudSync from './PlayerCloudSync';

const mocks = vi.hoisted(() => ({get: vi.fn(), put: vi.fn()}));
vi.mock('../lib/api', () => ({api: mocks}));
vi.mock('../lib/connectivity', () => ({useConnectivity: () => 'online'}));
const media = {id: 71, file_name: 'track.mp3', file_type: 'audio', stream_url: '/api/stream/71'} as TelegramFile;
const remote = {files: [media], current_index: 0, repeat_mode: 'off'};

describe('player cloud restoration', () => {
    beforeEach(() => {
        localStorage.clear();
        mocks.get.mockReset();
        mocks.put.mockReset().mockResolvedValue({data: {}});
        useAppStore.setState({playQueue: [], queueIndex: -1, previewFile: null, playerRestoredFromStorage: false});
    });
    it('restores a remote queue paused and minimized', async () => {
        mocks.get.mockResolvedValue({data: remote});
        render(<PlayerCloudSync/>);
        await waitFor(() => expect(useAppStore.getState().previewFile?.id).toBe(71));
        expect(useAppStore.getState().playerRestoredFromStorage).toBe(true);
        expect(useAppStore.getState().isPlayerMinimized).toBe(true);
    });
    it('does not resurrect a closed player when an earlier fetch resolves', async () => {
        let finish!: (value: unknown) => void;
        mocks.get.mockReturnValue(new Promise(resolve => {finish = resolve}));
        render(<PlayerCloudSync/>);
        act(() => useAppStore.getState().setPreviewFile(null));
        await act(async () => finish({data: remote}));
        expect(useAppStore.getState().previewFile).toBeNull();
        expect(playerWasDismissed()).toBe(true);
        await waitFor(() => expect(mocks.put).toHaveBeenCalledWith('/files/player-state', expect.objectContaining({file_ids: []})));
    });
    it('publishes an offline dismissal instead of loading the stale remote queue', async () => {
        useAppStore.getState().startQueue([media]);
        useAppStore.getState().setPreviewFile(null);
        mocks.get.mockResolvedValue({data: remote});
        render(<PlayerCloudSync/>);
        await waitFor(() => expect(mocks.put).toHaveBeenCalledWith('/files/player-state', expect.objectContaining({file_ids: []})));
        expect(mocks.get).not.toHaveBeenCalled();
        expect(useAppStore.getState().previewFile).toBeNull();
    });
    it('honors a remote close over a stale restored local queue', async () => {
        useAppStore.getState().startQueue([media], 0, 'other', true);
        mocks.get.mockResolvedValue({data: {files: []}});
        render(<PlayerCloudSync/>);
        await waitFor(() => expect(useAppStore.getState().previewFile).toBeNull());
        expect(useAppStore.getState().playQueue).toHaveLength(0);
    });
    it('saves close after an in-flight queue save, so the older write cannot win', async () => {
        useAppStore.getState().startQueue([media]);
        mocks.get.mockResolvedValue({data: {files: []}});
        let finish!: (value: unknown) => void;
        mocks.put.mockImplementationOnce(() => new Promise(resolve => {finish = resolve}));
        render(<PlayerCloudSync/>);
        await waitFor(() => expect(mocks.put).toHaveBeenCalledWith('/files/player-state', expect.objectContaining({file_ids: [71]})), {timeout: 2000});
        act(() => useAppStore.getState().setPreviewFile(null));
        expect(mocks.put).toHaveBeenCalledTimes(1);
        await act(async () => finish({data: {}}));
        await waitFor(() => expect(mocks.put).toHaveBeenLastCalledWith('/files/player-state', expect.objectContaining({file_ids: []})));
    });
});
