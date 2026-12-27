import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TelegramFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import MediaPlayer from './MediaPlayer';

vi.mock('../lib/api', async importOriginal => ({
    ...await importOriginal<typeof import('../lib/api')>(),
    useUpdateProgress: () => ({ mutate: save }),
}));
const save = vi.fn();

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    useAppStore.getState().clearQueue();
});

it('replays a finished landscape video from zero when returning in portrait', () => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(()=>{});
    const queue = [1,2].map(id=>({
        id, stream_url:'blob:test-'+id, file_type:'video', file_name:'test-'+id+'.mp4',
        width:1280, height:720, duration:60,
    } as TelegramFile));
    const store=useAppStore.getState();
    store.startQueue(queue,0);
    const { container, unmount } = render(<QueryClientProvider client={new QueryClient()}><MediaPlayer/></QueryClientProvider>);
    const current = () => container.querySelector('video')!;
    expect(container.querySelector('.portrait-touch')).toBeTruthy();
    const first = current();
    Object.defineProperty(first,'duration',{value:60});
    fireEvent.loadedMetadata(first);
    first.currentTime=60;
    Object.defineProperty(first,'ended',{value:true});
    fireEvent.ended(first);
    expect(useAppStore.getState().queueIndex).toBe(1);
    expect(localStorage.getItem('komod-playback-position:guest:1')).toBeNull();
    expect(save).toHaveBeenCalledWith({fileId:1,position:60,duration:60});
    act(()=>{store.playPrevious()});
    expect(useAppStore.getState().queueIndex).toBe(0);
    Object.defineProperty(current(),'duration',{value:60});
    fireEvent.loadedMetadata(current());
    expect(current().currentTime).toBe(0);
    unmount();
});
