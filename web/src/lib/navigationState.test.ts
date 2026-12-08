import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TelegramFile } from './api';

describe('cabinet location restoration', () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        window.history.replaceState({}, '', '/?folder=42&type=audio,text');
        vi.resetModules();
    });

    it('starts in the folder and file types encoded in the URL', async () => {
        const { useAppStore } = await import('./store');
        expect(useAppStore.getState().activeSection).toBe('files');
        expect(useAppStore.getState().currentFolderId).toBe(42);
        expect(useAppStore.getState().fileTypeFilter).toEqual(['audio', 'text']);
    });

    it('keeps a content preview in the URL until it closes', async () => {
        const { useAppStore } = await import('./store');
        useAppStore.getState().setContentPreviewFile({ id: 17, file_name: 'یادداشت', file_type: 'text' } as TelegramFile);
        expect(new URLSearchParams(location.search).get('preview')).toBe('17');
        expect(new URLSearchParams(location.search).get('folder')).toBe('42');
        useAppStore.getState().setContentPreviewFile(null);
        expect(new URLSearchParams(location.search).has('preview')).toBe(false);
        expect(new URLSearchParams(location.search).get('folder')).toBe('42');
    });

    it('restores an open player without changing its minimized state', async () => {
        const media={ id: 8, file_name: 'آهنگ', file_type: 'audio', stream_url: '/files/8/stream' };
        localStorage.setItem('komod-player-state:guest:own',JSON.stringify({version:1,queue:[media],queueIndex:0,current:media,repeatMode:'off',autoAdvance:true,minimized:false}));
        const { useAppStore } = await import('./store');
        expect(useAppStore.getState().previewFile?.id).toBe(8);
        expect(useAppStore.getState().isPlayerMinimized).toBe(false);
        expect(useAppStore.getState().playerRestoredFromStorage).toBe(true);
        useAppStore.getState().setPlayerMinimized(true);
        expect(JSON.parse(localStorage.getItem('komod-player-state:guest:own')||'{}').minimized).toBe(true);
    });
});
