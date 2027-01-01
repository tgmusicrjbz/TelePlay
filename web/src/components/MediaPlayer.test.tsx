import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, type TelegramFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import MediaPlayer from './MediaPlayer';
import {useChatMedia} from '../lib/chatMedia';

vi.mock('../lib/api', async importOriginal => ({
    ...await importOriginal<typeof import('../lib/api')>(),
    useUpdateProgress: () => ({ mutate: save }),
}));
const save = vi.fn();

afterEach(() => {
    useChatMedia.setState({dock:null,files:[]});
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    useAppStore.getState().clearQueue();
});

function renderPortraitPlayer(description: string | null = null, type='video', firstTrack: Partial<TelegramFile> = {}) {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    let resizePlayer!: (width: number, height: number) => void;
    vi.stubGlobal('ResizeObserver', class {
        constructor(private callback: (entries: Pick<ResizeObserverEntry, 'contentRect'>[]) => void) {}
        observe(target: Element) {
            if (target.matches('.komod-player')) {
                resizePlayer = (width, height) => this.callback([{ contentRect: new DOMRect(0, 0, width, height) }]);
            }
        }
        disconnect() {}
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(()=>{});
    const queue = [1,2].map(id=>({
        id, stream_url:'blob:test-'+id, file_type:type, file_name:'test-'+id+(type==='video'?'.mp4':'.mp3'),
        width:1280, height:720, duration:60, description: id === 1 ? description : null,
        ...(id === 1 ? firstTrack : {}),
    } as TelegramFile));
    const store=useAppStore.getState();
    store.startQueue(queue,0);
    const client=new QueryClient();
    const view = render(<QueryClientProvider client={client}><MediaPlayer/></QueryClientProvider>);
    return { ...view, resizePlayer,client };
}

it('locks portrait controls directly and restores them after a sustained press',()=>{
    const view=renderPortraitPlayer('توضیح');
    vi.useFakeTimers();
    const lock=view.getByRole('button',{name:'قفل لمس'});
    expect(lock.closest('.portrait-actions')).not.toBeNull();
    fireEvent.click(lock);
    const unlock=view.getByRole('button',{name:'برای باز کردن قفل نگه دارید'});
    fireEvent.keyDown(unlock,{key:'Enter'});
    act(()=>{vi.advanceTimersByTime(460)});
    expect(view.getByRole('button',{name:'قفل لمس'})).toBeVisible();
    view.unmount();
});

it('swipes on the mini bar navigate the queue and expand without restarting the player', () => {
    localStorage.setItem('komod-mini-player-default','bar');
    const player=renderPortraitPlayer(null, 'audio');
    act(()=>useAppStore.getState().setPlayerMinimized(true));
    const swipe=(dx:number,dy:number)=>{
        const target=player.getByTitle('بازکردن پخش‌کننده');
        for(const type of ['pointerdown','pointermove','pointerup']){
            const start=type==='pointerdown';
            const event=new MouseEvent(type,{bubbles:true,clientX:180+(start?0:dx),clientY:700+(start?0:dy)});
            fireEvent(target,Object.assign(event,{pointerType:'touch',pointerId:1,isPrimary:true}));
        }
    };
    swipe(-90,4);
    expect(useAppStore.getState().queueIndex).toBe(1);
    expect(useAppStore.getState().isPlayerMinimized).toBe(true);
    swipe(100,2);
    expect(useAppStore.getState().queueIndex).toBe(0);
    const media=player.container.querySelector('audio')!;
    media.currentTime=19;
    swipe(2,-76);
    expect(useAppStore.getState().isPlayerMinimized).toBe(false);
    expect(player.container.querySelector('audio')).toBe(media);
    expect(media.currentTime).toBe(19);
    player.unmount();
});

it('keeps one audio element while switching between the bar, badge and full player', () => {
    localStorage.setItem('komod-mini-player-default','bar');
    const view = renderPortraitPlayer(null, 'audio');
    const media = view.container.querySelector('audio')!;
    act(() => useAppStore.getState().setPlayerMinimized(true));
    expect(view.container.querySelector('audio')).toBe(media);
    expect(view.getByRole('group',{name:'نوار پخش'})).toHaveTextContent('test-1');
    fireEvent.click(view.getByRole('button',{name:'بعدی'}));
    expect(view.getByRole('group',{name:'نوار پخش'})).toHaveTextContent('test-2');
    fireEvent.click(view.getByRole('button',{name:'قبلی'}));
    expect(view.getByRole('group',{name:'نوار پخش'})).toHaveTextContent('test-1');
    const currentTrack = view.container.querySelector('audio');
    expect(view.queryByRole('button',{name:'جمع‌کردن به نشان کوچک'})).toBeNull();
    act(()=>{
        localStorage.setItem('komod-mini-player-default','badge');
        window.dispatchEvent(new Event('komod-mini-player-default-changed'));
    });
    fireEvent.click(view.getByRole('button',{name:'نمایش نوار پخش پایین'}));
    fireEvent.click(view.getByTitle('بازکردن پخش‌کننده'));
    expect(useAppStore.getState().isPlayerMinimized).toBe(false);
    expect(view.container.querySelector('audio')).toBe(currentTrack);
    view.unmount();
});

it('loads full artwork from the configured server for downloaded audio and keeps the sharper cover', () => {
    vi.spyOn(api, 'get').mockResolvedValue({data:{artist:null, lyrics:null}});
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true });
    localStorage.setItem('komod-server-origin', 'https://media.example.test');
    localStorage.setItem('access_token', 'access+token');
    sessionStorage.setItem('komod-vault-token', 'vault+token');
    const view = renderPortraitPlayer(null, 'audio', {
        user_id: 42, is_hidden: true, thumbnail_url: 'https://media.example.test/api/stream/1/thumbnail?quality=best',
    });
    sessionStorage.removeItem('komod-vault-token');
    const [thumb, art] = view.container.querySelectorAll<HTMLImageElement>('[data-player-cover-art] img');
    const url = new URL(art.src);
    expect(url.origin).toBe('https://media.example.test');
    expect(url.pathname).toBe('/api/stream/1/thumbnail');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
        artwork:'1', workspace:'42', token:'access+token', vault_token:'vault+token',
    });
    function load(img: HTMLImageElement, size: number) {
        Object.defineProperties(img, {
            naturalWidth:{value:size, configurable:true}, naturalHeight:{value:size, configurable:true},
        });
        fireEvent.load(img);
    }
    load(thumb, 320);
    load(art, 96);
    expect(art.style.opacity).toBe('0');
    load(art, 1400);
    expect(art.style.opacity).toBe('1');
    fireEvent.error(art);
    expect(art.style.opacity).toBe('0');
    expect(thumb.style.opacity).toBe('1');
    act(() => useAppStore.getState().playNext());
    const next = view.container.querySelector<HTMLImageElement>('[data-player-cover-art] img')!;
    expect(next.src).toContain('/api/stream/2/thumbnail?artwork=1');
    expect(next.style.opacity).toBe('0');
    view.unmount();
});

it('shows the artist below the name and separates lyrics from the caption for the active audio file', async () => {
    localStorage.setItem('access_token','test');
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({data:{artist:'هنرمند آزمایشی',lyrics:'سطر اول\nسطر دوم'}})
        .mockResolvedValue({data:{artist:null,lyrics:null}});
    const view = renderPortraitPlayer('کپشن مستقل', 'audio');
    const artist = await view.findByText('هنرمند آزمایشی');
    expect(get).toHaveBeenCalledWith('/stream/1/audio-info', expect.anything());
    expect(artist.previousElementSibling?.textContent).toBe('test-1');
    fireEvent.click(view.getByRole('button',{name:'نمایش متن آهنگ و کپشن'}));
    const content = () => view.getByRole('dialog').querySelector('p')?.textContent;
    expect(content()).toBe('سطر اول\nسطر دوم');
    fireEvent.click(view.getByRole('button',{name:'کپشن'}));
    expect(content()).toBe('کپشن مستقل');
    fireEvent.click(view.getByRole('button',{name:'متن آهنگ'}));
    expect(content()).toBe('سطر اول\nسطر دوم');
    act(()=>useAppStore.getState().playNext());
    expect(view.queryByRole('dialog')).toBeNull();
    expect(view.queryByText('هنرمند آزمایشی')).toBeNull();
    expect(view.container.querySelector('[data-player-panel-trigger="caption"]')).toBeVisible();
    view.unmount();
});

it('uses a matching timed transcript without starting a new speech job',async()=>{
    localStorage.setItem('access_token','test');
    vi.spyOn(api,'get').mockResolvedValue({data:{artist:null,lyrics:'سطر اول\nسطر دوم'}});
    const post=vi.spyOn(api,'post');
    const view=renderPortraitPlayer(null,'audio');
    fireEvent.click(await view.findByRole('button',{name:'نمایش متن آهنگ'}));
    await view.findByText(/سطر اول/);
    act(()=>view.client.setQueryData(['stt-jobs'],[
        {source_file_id:1,state:'done',content:'[00:03]سطر اول\n[00:14]سطر دوم'}
    ]));
    fireEvent.click(await view.findByRole('button',{name:'سطر دوم'}));
    expect(view.container.querySelector('audio')?.currentTime).toBe(14);
    expect(post).not.toHaveBeenCalled();
    view.unmount();
});

it('opens lyrics without a caption and omits the artist when absent', async () => {
    localStorage.setItem('access_token','test');
    vi.spyOn(api,'get').mockResolvedValue({data:{artist:null, lyrics:'متن آزمایشی'}});
    const view = renderPortraitPlayer(null, 'audio');
    fireEvent.click(await view.findByRole('button',{name:'نمایش متن آهنگ'}));
    expect(view.getByRole('dialog')).toHaveTextContent('متن آزمایشی');
    fireEvent.click(view.getByRole('button',{name:'کپشن'}));
    expect(view.getByRole('dialog')).toHaveTextContent('این آهنگ کپشن ندارد.');
    expect(view.container.querySelector('.audio-artist')).toBeNull();
    view.unmount();
});

it('uses the queue drawer for choosing a playlist and creating one', async () => {
    vi.spyOn(api,'get').mockResolvedValue({data:[{id:34,name:'مسیر خانه',item_count:12,cover_urls:[]}]});
    const view = renderPortraitPlayer(null, 'audio');
    fireEvent.click(view.getAllByRole('button',{name:'افزودن به پلی‌لیست'})[0]);
    const picker = view.getByRole('dialog',{name:'افزودن به پلی‌لیست'});
    expect(picker).toHaveClass('komod-queue-panel','playback-queue');
    expect((await view.findByText('مسیر خانه')).closest('.queue-item')).toHaveTextContent('۱۲ مورد');
    fireEvent.click(view.getByText('ساخت پلی‌لیست تازه'));
    expect(view.getByText('ساخت و افزودن')).toBeDisabled();
    fireEvent.change(view.getByLabelText('نام پلی‌لیست تازه'),{target:{value:'صبح'}});
    expect(view.getByText('ساخت و افزودن')).toBeEnabled();
    fireEvent.click(view.getByLabelText('لغو ساخت پلی‌لیست'));
    fireEvent.keyDown(window,{key:'Escape'});
    expect(view.queryByRole('dialog')).toBeNull();
    view.unmount();
});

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

function pullDown(target: Element) {
    const touch = (clientY: number) => ({touches:[{identifier:1, clientX:150, clientY}]});
    fireEvent.touchStart(target, touch(100));
    fireEvent.touchMove(target, touch(230));
    fireEvent.touchEnd(target, {touches:[]});
}

it('dismisses the speed sheet by pulling its header, leaving slider gestures alone', () => {
    const player = renderPortraitPlayer();
    fireEvent.click(player.getByRole('button', {name:'گزینه‌های بیشتر'}));
    fireEvent.click(player.getByText('سرعت پخش'));
    const slider = player.getByRole('slider', {name:'سرعت پخش'});
    pullDown(slider);
    expect(slider).toBeInTheDocument();
    pullDown(slider.closest('.komod-sheet')!.querySelector('header')!);
    expect(slider).not.toBeInTheDocument();
    player.unmount();
});

it('keeps drag gestures inside the queue list and dismisses from its header', () => {
    const player = renderPortraitPlayer(null, 'audio');
    fireEvent.click(player.getAllByLabelText('صف پخش')[0]);
    const queue = player.getByRole('dialog', {name:'صف پخش'});
    pullDown(queue.querySelector('.queue-item')!);
    expect(queue).toBeInTheDocument();
    pullDown(queue.querySelector('header')!);
    expect(queue).not.toBeInTheDocument();
    player.unmount();
});

it('retains the selected video rate across loads and skips the empty portrait caption', () => {
    const view = renderPortraitPlayer('    ');
    expect(view.container.querySelector('.portrait-caption')).toBeNull();
    fireEvent.click(view.getByRole('button', {name:'گزینه‌های بیشتر'}));
    fireEvent.click(view.getByText('سرعت پخش'));
    fireEvent.change(view.getByRole('slider',{name:'سرعت پخش'}), {target:{value:'60'}});
    expect(view.container.querySelector('video')!.playbackRate).toBe(1.5);
    act(()=>{useAppStore.getState().playNext()});
    const media = view.container.querySelector('video')!;
    expect(media.defaultPlaybackRate).toBe(1.5);
    media.playbackRate=1;
    fireEvent.loadedMetadata(media);
    expect(media.playbackRate).toBe(1.5);
    view.unmount();
    const audio = renderPortraitPlayer(null,'audio');
    expect(audio.container.querySelector('audio')!.playbackRate).toBe(1);
    audio.unmount();
    const reopened = renderPortraitPlayer();
    expect(reopened.container.querySelector('video')!.playbackRate).toBe(1.5);
    reopened.unmount();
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

it('waits for native rotation before using the landscape fallback, then restores orientation', () => {
    vi.useFakeTimers();
    const nativePromise = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('Capacitor', { getPlatform: () => 'android', nativePromise });
    const player = renderPortraitPlayer('توضیح کوتاه');
    const video = player.container.querySelector('video');
    const fullscreen = vi.fn().mockResolvedValue(undefined);
    player.container.querySelector<HTMLElement>('.komod-player')!.requestFullscreen = fullscreen;
    fireEvent.click(player.getByRole('button', { name: 'چرخش صفحه' }));
    expect(fullscreen).not.toHaveBeenCalled();
    expect(nativePromise).toHaveBeenCalledWith('PlayerOrientation', 'setLandscape', { enabled: true });
    expect(player.container.querySelector('[data-rotated]')).toBeNull();
    act(() => vi.advanceTimersByTime(1100));
    vi.useRealTimers();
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

it('keeps the same video and skips CSS rotation when Android resizes the player', () => {
    vi.useFakeTimers();
    const nativePromise = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('Capacitor', { getPlatform: () => 'android', nativePromise });
    const view = renderPortraitPlayer();
    const media = view.container.querySelector('video')!;
    const play = vi.mocked(media.play).mockClear();
    fireEvent.click(view.getByLabelText('چرخش صفحه'));
    act(() => view.resizePlayer(844, 390));
    act(() => vi.advanceTimersByTime(1200));
    expect(view.container.querySelector('.video-layout')).toBeTruthy();
    expect(view.container.querySelector('[data-rotated]')).toBeNull();
    fireEvent.click(view.getByLabelText('بازگشت به نمای عمودی'));
    act(() => view.resizePlayer(390, 844));
    expect(view.container.querySelector('.portrait-touch')).toBeTruthy();
    expect(view.container.querySelector('video')).toBe(media);
    expect(play).not.toHaveBeenCalled();
    expect(nativePromise.mock.calls.map(([, , args]) => args.enabled)).toEqual([true, false]);
    view.unmount();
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

it('follows a horizontal drag, resists a queue boundary and cancels without switching',()=>{
    const view=renderPortraitPlayer(null,'audio');
    const cover=view.container.querySelector<HTMLElement>('[data-player-cover]')!;
    const rail=cover.querySelector<HTMLElement>('.audio-cover-rail')!;
    cover.setPointerCapture=vi.fn();
    Object.defineProperty(cover,'clientWidth',{value:260});
    const point=(type:string,x:number)=>{
        const event=new MouseEvent(type,{bubbles:true,clientX:x,clientY:130});
        Object.assign(event,{pointerId:1,isPrimary:true,pointerType:'touch'});
        fireEvent(cover,event);
    };
    point('pointerdown',120);
    point('pointermove',200);
    const resistance=Number(rail.style.transform.split('(')[1].split('px')[0]);
    expect(resistance).toBeGreaterThan(0);
    expect(resistance).toBeLessThan(16);
    point('pointermove',50);
    expect(rail.style.transform).toContain('-17.5px');
    expect(Number(rail.querySelector<HTMLElement>('[data-cover-step="1"]')!.style.opacity)).toBeCloseTo(70/260);
    expect(Number(rail.querySelector<HTMLElement>('[data-cover-step="0"]')!.style.opacity)).toBeCloseTo(1-70/260);
    expect(rail.style.transition).toBe('none');
    point('pointercancel',50);
    expect(rail.style.transform).toBe('translate3d(0px,0,0)');
    expect(useAppStore.getState().queueIndex).toBe(0);
    view.unmount();
});

it('does not reapply the saved checkpoint after returning to zero', () => {
    const player = renderPortraitPlayer();
    const media = player.container.querySelector('video')!;
    Object.defineProperty(media, 'duration', {value:60});
    fireEvent.loadedMetadata(media);
    media.currentTime = 27;
    fireEvent.timeUpdate(media);
    fireEvent.change(player.getByLabelText('موقعیت پخش'), { target:{value:'0'} });
    fireEvent.timeUpdate(media);
    expect(media.currentTime).toBe(0);
    expect(localStorage.getItem('komod-playback-position:guest:1')).toBeNull();
    player.unmount();
});

it('shows only relevant queue controls, and never labels the off repeat icon', () => {
    const player = renderPortraitPlayer(null, 'audio');
    expect(player.container.querySelector('.repeat-label')).toBeNull();
    expect(player.getByLabelText('تکرار')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(player.getAllByLabelText('صف پخش')[0]);
    fireEvent.click(player.getByLabelText('مکث test-1'));
    expect(player.getByLabelText('پخش test-1')).toBeInTheDocument();
    expect(player.getByRole('dialog')).toBeInTheDocument();
    expect(player.getByLabelText('معکوس کردن ترتیب صف')).toBeTruthy();
    fireEvent.click(player.getByTitle('برداشتن از صف'));
    expect(player.queryByLabelText('معکوس کردن ترتیب صف')).toBeNull();
    expect(player.queryByLabelText('جابه‌جایی در صف')).toBeNull();
    expect(player.queryByLabelText('ذخیره صف به‌عنوان پلی‌لیست')).toBeNull();
    expect(player.queryByTitle('برداشتن از صف')).toBeNull();
    player.unmount();
});

it('seeks by ten seconds on portrait double taps without changing playback state', () => {
    vi.useFakeTimers();
    const player = renderPortraitPlayer();
    const media = player.container.querySelector('video')!;
    Object.defineProperty(media, 'duration', { value: 60 });
    fireEvent.loadedMetadata(media);
    const touch = player.container.querySelector<HTMLElement>('.portrait-touch')!;
    touch.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844);
    touch.setPointerCapture = vi.fn();
    const doubleTap = (x: number) => {
        for (const pointerId of [1, 2]) {
            for (const type of ['pointerdown', 'pointerup']) {
                const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 400 });
                fireEvent(touch, Object.assign(event, { pointerType: 'touch', pointerId }));
            }
            fireEvent.click(touch, { detail: pointerId });
        }
    };
    media.currentTime = 25;
    doubleTap(300);
    expect(media.currentTime).toBe(35);
    expect(player.getByText('۱۰ ثانیه').parentElement).toHaveTextContent('۱۰ ثانیه جلو');
    doubleTap(90);
    expect(media.currentTime).toBe(25);
    expect(player.getByText('۱۰ ثانیه').parentElement).toHaveTextContent('۱۰ ثانیه عقب');
    act(() => vi.advanceTimersByTime(700));
    expect(player.queryByText('۱۰ ثانیه')).toBeNull();
    expect(touch).toHaveAttribute('aria-label', 'مکث');
    fireEvent.click(touch);
    media.currentTime = 5;
    doubleTap(90);
    expect(media.currentTime).toBe(0);
    media.currentTime = 56;
    doubleTap(300);
    expect(media.currentTime).toBe(60);
    act(() => vi.advanceTimersByTime(700));
    expect(touch).toHaveAttribute('aria-label', 'پخش');
    player.unmount();
});

it('commits a portrait scrub once, ignores stale playback ticks and cancels interrupted drags', () => {
    const player = renderPortraitPlayer();
    const media = player.container.querySelector('video')!;
    Object.defineProperty(media, 'duration', {value:60});
    fireEvent.loadedMetadata(media);
    const input = player.getByLabelText('موقعیت پخش') as HTMLInputElement;
    const rail = input.parentElement!;
    rail.setPointerCapture = vi.fn();
    rail.getBoundingClientRect = () => new DOMRect(40, 700, 300, 44);
    const pointer = (type:string, x:number, pointerId=1) => {
        const event = new MouseEvent(type,{bubbles:true,clientX:x,cancelable:true});
        Object.assign(event,{pointerId,isPrimary:true,pointerType:'touch'});
        fireEvent(rail,event);
    };
    media.currentTime = 12;
    fireEvent.timeUpdate(media);
    pointer('pointerdown',100);
    pointer('pointermove',265);
    fireEvent.timeUpdate(media);
    pointer('pointerup',110,2);
    expect(input.valueAsNumber).toBe(45);
    expect(media.currentTime).toBe(12);
    pointer('pointerup',265);
    pointer('lostpointercapture',0);
    expect(media.currentTime).toBe(45);
    pointer('pointerdown',190);
    pointer('pointercancel',0);
    expect(input.valueAsNumber).toBe(45);
    pointer('pointerdown',50);
    pointer('pointerup',10);
    sessionStorage.setItem('komod-player-resume-1','45');
    fireEvent.loadedMetadata(media);
    expect(media.currentTime).toBe(0);
    player.unmount();
});

it('keeps the quick sheet open on release, changes speed and opens the queue', () => {
    vi.useFakeTimers();
    localStorage.setItem('komod-playback-speed','2');
    const player = renderPortraitPlayer('سفر');
    const touch = player.container.querySelector<HTMLElement>('.portrait-touch')!;
    touch.getBoundingClientRect = () => new DOMRect(0,0,390,844);
    touch.setPointerCapture = vi.fn();
    for (const type of ['pointerdown','pointerup']) {
        const event = new MouseEvent(type,{bubbles:true,clientX:195,clientY:400});
        Object.assign(event,{pointerId:1,pointerType:'touch'});
        fireEvent(touch,event);
        if (type === 'pointerdown') act(() => vi.advanceTimersByTime(480));
    }
    fireEvent.click(touch,{detail:1});
    const menu = player.getByRole('dialog',{name:'کنترل‌های سریع ویدیو'});
    const presets=menu.querySelectorAll('.quick-speed [aria-pressed]');
    expect(presets).toHaveLength(4);
    expect(presets[3]).toHaveAttribute('aria-pressed','true');
    fireEvent.click(presets[1]);
    expect(player.container.querySelector('video')!.playbackRate).toBe(1);
    fireEvent.click(presets[3]);
    expect(player.container.querySelector('video')!.playbackRate).toBe(2);
    fireEvent.click(player.getByRole('switch'));
    expect(useAppStore.getState().autoAdvance).toBe(false);
    fireEvent.click(player.getByText('صف پخش'));
    expect(player.getByRole('dialog',{name:'صف پخش'})).toBeInTheDocument();
    player.unmount();
});

it.each(['audio','video'])('mounts one stable bar throughout the %s collapse',async type=>{
    localStorage.setItem('komod-mini-player-default','bar');
    const view=renderPortraitPlayer(null,type);
    const player=view.container.querySelector<HTMLElement>('.komod-player')!;
    const media=player.querySelector(type);
    let finish!:()=>void;
    const finished=new Promise<void>(resolve=>{finish=resolve});
    const animate=vi.fn(()=>({finished,cancel:vi.fn()}));
    Object.assign(player,{animate});
    fireEvent.click(view.getByLabelText('کوچک‌نمایی'));
    const bar=view.container.querySelector('.mini-bar')!;
    expect(bar).toHaveAttribute('aria-hidden','true');
    expect(animate).toHaveBeenCalledWith([expect.anything(),expect.objectContaining({opacity:0})],expect.anything());
    await act(async()=>finish());
    expect(view.container.querySelector('.mini-bar')).toBe(bar);
    expect(bar).toHaveAttribute('aria-hidden','false');
    expect(view.container.querySelector(type)).toBe(media);
    expect(useAppStore.getState().isPlayerMinimized).toBe(true);
    view.unmount();
});

it('docks controls in the chat and restores without recreating the media element',()=>{
    const dock=document.createElement('div');
    useChatMedia.setState({dock});
    const view=renderPortraitPlayer(null,'audio');
    const media=view.container.querySelector('audio');
    fireEvent.click(view.getByLabelText('کوچک‌نمایی'));
    expect(dock.querySelector('[aria-label="پخش در چت"]')).toHaveTextContent('test-1');
    expect(dock.querySelector('[aria-label="توقف و بستن"]')).not.toBeNull();
    fireEvent.click(dock.querySelector('[aria-label="بازکردن پخش‌کننده"]')!);
    expect(useAppStore.getState().isPlayerMinimized).toBe(false);
    expect(view.container.querySelector('audio')).toBe(media);
    view.unmount();
});

it('renders the saved artist immediately and submits an artist-only change',async()=>{
    const patch=vi.spyOn(api,'patch').mockResolvedValue({data:{id:1,artist:'نام تازه',file_name:'test-1.mp3'}});
    const view=renderPortraitPlayer(null,'audio',{artist:'خواننده قبلی'});
    expect(view.getByText('خواننده قبلی')).toBeVisible();
    fireEvent.click(view.getAllByTitle('گزینه‌های بیشتر')[0]);
    fireEvent.click(view.getByText('ویرایش نام فایل و خواننده'));
    fireEvent.change(view.getByPlaceholderText('تشخیص خودکار'),{target:{value:'نام تازه'}});
    fireEvent.click(view.getByText('ذخیره'));
    await view.findByText('نام تازه');
    expect(patch).toHaveBeenCalledWith('/files/1',{artist:'نام تازه'},{libraryManaged:true});
    view.unmount();
});

it('renames a file and artist in one request and has one lyrics entry',async()=>{
    const patch=vi.spyOn(api,'patch').mockResolvedValue({data:{id:1,artist:'هنرمند',file_name:'تازه.mp3'}});
    const view=renderPortraitPlayer(null,'audio');
    fireEvent.click(view.getAllByTitle('گزینه‌های بیشتر')[0]);
    expect(view.queryByText('متن و همگام‌سازی')).toBeNull();
    fireEvent.click(view.getByText('ویرایش نام فایل و خواننده'));
    fireEvent.change(view.getByLabelText('نام فایل'),{target:{value:'تازه'}});
    fireEvent.change(view.getByPlaceholderText('تشخیص خودکار'),{target:{value:'هنرمند'}});
    fireEvent.click(view.getByText('ذخیره'));
    await view.findByText('هنرمند');
    expect(patch).toHaveBeenCalledWith('/files/1',{artist:'هنرمند',file_name:'تازه.mp3'},{libraryManaged:true});
    view.unmount();
});

it('edits the caption inside the audio sheet',async()=>{
    const put=vi.spyOn(api,'put').mockResolvedValue({data:{id:1,description:'کپشن تازه',file_name:'test-1.mp3'}});
    const view=renderPortraitPlayer('کپشن قدیمی','audio');
    fireEvent.click(view.getByTitle('توضیحات آهنگ'));
    fireEvent.click(view.getByText('ویرایش کپشن فایل'));
    fireEvent.change(view.getByLabelText('کپشن فایل'),{target:{value:'کپشن تازه'}});
    fireEvent.click(view.getByText('ذخیره کپشن'));
    await view.findByText('کپشن تازه');
    expect(put).toHaveBeenCalledWith('/files/1/description',{description:'کپشن تازه'},{libraryManaged:true});
    view.unmount();
});

it('releases the shuffle highlight even when the button keeps focus',()=>{
    vi.useFakeTimers();
    const view=renderPortraitPlayer(null,'audio');
    const shuffle=view.getByRole('button',{name:'پخش تصادفی'});
    shuffle.focus();
    fireEvent.click(shuffle);
    expect(shuffle).toHaveClass('active');
    act(()=>vi.advanceTimersByTime(350));
    expect(shuffle).not.toHaveClass('active');
    view.unmount();
});

it('searches only when requested and requires confirmation before saving a lyrics suggestion',async()=>{
    localStorage.setItem('access_token','test');
    vi.spyOn(api,'get').mockResolvedValue({data:{artist:null,lyrics:null}});
    const post=vi.spyOn(api,'post').mockResolvedValue({data:{tracks:[],matches:[{title:'نام آهنگ',artist:'هنرمند',source:'musictag',lyrics:'متن پیشنهادی'}]}});
    const patch=vi.spyOn(api,'patch').mockResolvedValue({data:{}});
    const view=renderPortraitPlayer(null,'audio');
    fireEvent.click(view.container.querySelector('[data-player-panel-trigger="caption"]')!);
    fireEvent.click(await view.findByText('جست‌وجوی بیشتر'));
    const search=await view.findByRole('button',{name:'جست‌وجو'});
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(search);
    expect(await view.findByText('متن پیشنهادی')).toBeVisible();
    expect(view.queryByText('موزیک‌تگ')).toBeNull();
    expect(view.queryByRole('button',{name:'کاشوب'})).toBeNull();
    fireEvent.click(await view.findByText('انتقال به پیش‌نویس'));
    expect(post).toHaveBeenCalledWith('/stream/1/lyrics-search',{mode:'search'},expect.anything());
    expect(view.getByDisplayValue('متن پیشنهادی')).toBeVisible();
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(view.getByText('ذخیره متن'));
    await vi.waitFor(()=>expect(patch).toHaveBeenCalledWith('/files/1',{lyrics:'متن پیشنهادی'}));
    view.unmount();
});

it('shows authorized search controls, Persian errors and a back action in the lyrics editor',async()=>{
    localStorage.setItem('access_token','test');
    vi.spyOn(api,'get').mockImplementation(async url=>({
        data:url==='/stt/jobs'?[]:{artist:null,lyrics:null,can_attach_kashoob:true}
    }) as any);
    vi.spyOn(api,'post').mockRejectedValue({response:{status:503,data:{detail:'API_KEY_INVALID'}}});
    const view=renderPortraitPlayer(null,'audio');
    fireEvent.click(view.container.querySelector('[data-player-panel-trigger="caption"]')!);
    fireEvent.click(await view.findByText('جست‌وجوی بیشتر'));
    expect(await view.findByRole('button',{name:'کاشوب'})).toBeVisible();
    fireEvent.click(view.getByText('بازگشت به ویرایش'));
    expect(view.getByPlaceholderText('هر بند را در یک خط بنویس…')).toHaveAttribute('dir','rtl');
    fireEvent.click(view.getByRole('button',{name:'رونوشت صدا'}));
    const transcribe=view.getByRole('button',{name:'تبدیل گفتار به متن'});
    await vi.waitFor(()=>expect(transcribe).toBeEnabled());
    fireEvent.click(transcribe);
    expect(await view.findByRole('alert')).toHaveTextContent('کلید جمنای');
    fireEvent.click(view.getByRole('dialog').querySelector('header button')!);
    expect(view.getByText('جست‌وجوی بیشتر')).toBeVisible();
    view.unmount();
});

it('keeps the locked gesture speed when opening quick controls and releases it on manual choice',()=>{
    vi.useFakeTimers();
    localStorage.setItem('komod-playback-speed','1.25');
    const view=renderPortraitPlayer();
    const media=view.container.querySelector('video')!;
    const touch=view.container.querySelector<HTMLElement>('.portrait-touch')!;
    touch.getBoundingClientRect=()=>new DOMRect(0,0,390,844);
    touch.setPointerCapture=vi.fn();
    const point=(type:string,x:number,y:number)=>{
        const event=new MouseEvent(type,{bubbles:true,clientX:x,clientY:y});
        fireEvent(touch,Object.assign(event,{pointerType:'touch',pointerId:1}));
    };
    point('pointerdown',20,400);
    act(()=>vi.advanceTimersByTime(350));
    point('pointermove',20,300);
    point('pointerup',20,300);
    point('pointerdown',190,400);
    act(()=>vi.advanceTimersByTime(500));
    const quick=view.container.querySelector('.quick-speed')!;
    expect(quick.querySelector('bdi')).toHaveTextContent('۲×');
    expect(media.playbackRate).toBe(2);
    expect(localStorage.getItem('komod-playback-speed')).toBe('1.25');
    fireEvent.click(quick.querySelectorAll('button')[2]);
    expect(media.playbackRate).toBe(1);
    view.unmount();
});

it('retains the final moved position when a mobile browser drops pointer capture',()=>{
    const view=renderPortraitPlayer();
    const media=view.container.querySelector('video')!;
    Object.defineProperty(media,'duration',{value:60});
    fireEvent.loadedMetadata(media);
    const rail=view.getByLabelText('موقعیت پخش').parentElement!;
    rail.getBoundingClientRect=()=>new DOMRect(0,700,300,44);
    for(const [name,x] of [['pointerdown',30],['pointermove',200],['lostpointercapture',0]] as const){
        const event=new MouseEvent(name,{bubbles:true,clientX:x});
        fireEvent(rail,Object.assign(event,{pointerId:1,isPrimary:true,pointerType:'touch'}));
    }
    expect(media.currentTime).toBe(40);
    for(const [name,x] of [['pointerdown',200],['pointermove',150],['pointerup',0]] as const){
        const event=new MouseEvent(name,{bubbles:true,clientX:x});
        fireEvent(rail,Object.assign(event,{pointerId:2,isPrimary:true,pointerType:'touch'}));
    }
    expect(media.currentTime).toBe(30);
    view.unmount();
});
