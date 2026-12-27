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

function renderPortraitPlayer(description: string | null = null, type='video') {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(()=>{});
    const queue = [1,2].map(id=>({
        id, stream_url:'blob:test-'+id, file_type:type, file_name:'test-'+id+(type==='video'?'.mp4':'.mp3'),
        width:1280, height:720, duration:60, description: id === 1 ? description : null,
    } as TelegramFile));
    const store=useAppStore.getState();
    store.startQueue(queue,0);
    return render(<QueryClientProvider client={new QueryClient()}><MediaPlayer/></QueryClientProvider>);
}

it('replays a finished landscape video from zero when returning in portrait', () => {
    const { container, unmount } = renderPortraitPlayer();
    const store = useAppStore.getState();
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

it('opens a one-line caption preview, keeps the original text and clears it on navigation', () => {
    const text = 'سطر اول\nسطر بعدی';
    const player = renderPortraitPlayer(text);
    const trigger = player.getByRole('button', { name: 'نمایش توضیحات ویدیو' });
    expect(trigger.textContent).toBe('سطر اول…');
    fireEvent.click(trigger);
    expect(player.getByRole('dialog').querySelector('p')?.textContent).toBe(text);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(player.queryByRole('dialog')).toBeNull();
    fireEvent.click(trigger);
    act(() => useAppStore.getState().playQueueItem(1));
    expect(player.queryByRole('dialog')).toBeNull();
    expect(player.queryByText('سطر اول…')).toBeNull();
    player.unmount();
});

it('uses the landscape player when fullscreen is unavailable and restores orientation on exit', () => {
    const nativePromise = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('Capacitor', { getPlatform: () => 'android', nativePromise });
    const player = renderPortraitPlayer('توضیح کوتاه');
    const video = player.container.querySelector('video');
    fireEvent.click(player.getByRole('button', { name: 'چرخش صفحه' }));
    expect(nativePromise).toHaveBeenCalledWith('PlayerOrientation', 'setLandscape', { enabled: true });
    expect(player.container.querySelector('[data-rotated] .video-layout')).toBeTruthy();
    expect(player.container.querySelector('video')).toBe(video);
    fireEvent.click(player.getByRole('button', { name: 'نمایش توضیحات ویدیو' }));
    expect(player.getByRole('dialog').textContent).toContain('توضیح کوتاه');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(player.getByRole('button', { name: 'بازگشت به نمای عمودی' }));
    expect(nativePromise).toHaveBeenLastCalledWith('PlayerOrientation', 'setLandscape', { enabled: false });
    expect(player.container.querySelector('.portrait-touch')).toBeTruthy();
    player.unmount();
});

it('shows the audio caption and only changes tracks on horizontal cover swipes',()=>{
    const view=renderPortraitPlayer('متن آهنگ','audio');
    fireEvent.click(view.getByRole('button',{name:'نمایش توضیحات آهنگ'}));
    expect(view.getByRole('dialog',{name:'توضیحات آهنگ'})).toHaveTextContent('متن آهنگ');
    fireEvent.keyDown(window,{key:'Escape'});
    function swipe(dx:number,dy:number){
        const cover=view.container.querySelector<HTMLElement>('[data-player-cover]')!;
        cover.setPointerCapture=vi.fn();
        for(const [type,x,y] of [['pointerdown',150,120],['pointerup',150+dx,120+dy]] as const){
            const event=new MouseEvent(type,{bubbles:true,clientX:x,clientY:y});
            Object.assign(event,{pointerId:1,isPrimary:true,pointerType:'touch'});
            fireEvent(cover,event);
        }
    }
    swipe(-50,100);
    expect(useAppStore.getState().queueIndex).toBe(0);
    swipe(-100,5);
    expect(useAppStore.getState().queueIndex).toBe(1);
    expect(view.queryByRole('button',{name:'نمایش توضیحات آهنگ'})).toBeNull();
    swipe(85,-3);
    expect(useAppStore.getState().queueIndex).toBe(0);
    view.unmount();
});
