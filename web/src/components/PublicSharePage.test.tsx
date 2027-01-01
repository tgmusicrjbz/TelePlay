import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { PublicMediaPlayer } from './MediaPlayer';

function renderPlayer(kind: 'audio'|'video' = 'video') {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
    vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue();
    const info = { file_name:'نمونه.mp4', file_type:kind, file_size:1024 };
    return render(<QueryClientProvider client={new QueryClient()}>
        <PublicMediaPlayer info={info} streamUrl="/api/stream/s/share?access_token=public"/>
    </QueryClientProvider>);
}

afterEach(()=>{
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
});

it.each(['audio','video'] as const)('uses only the public %s source and keeps private actions out',kind=>{
    localStorage.setItem('access_token','private');
    const get=vi.spyOn(api,'get');
    const post=vi.spyOn(api,'post');
    const view=renderPlayer(kind);
    const media=view.container.querySelector<HTMLMediaElement>(kind)!;
    expect(media.closest('.komod-player')).toHaveAttribute('data-public-player','true');
    expect(media.getAttribute('src')).toBe('/api/stream/s/share?access_token=public');
    expect(media.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByTitle('گزینه‌های بیشتر')[0]);
    expect(screen.queryByText('دانلود فایل')).toBeNull();
    expect(screen.queryByText('افزودن به پلی‌لیست')).toBeNull();
    expect(screen.queryByText('حذف از کمد')).toBeNull();
    if (kind==='video') {
        fireEvent.click(screen.getByText('فقط صدا'));
        expect(media).toHaveClass('invisible');
        expect(view.container.querySelector('video')).toBe(media);
    }
    Object.defineProperty(media,'duration',{value:60});
    media.currentTime=15;
    fireEvent.timeUpdate(media);
    view.unmount();
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(Object.keys(localStorage).some(key=>key.startsWith('komod-playback-position'))).toBe(false);
});

it('uses the app speed controls and starts on explicit play',()=>{
    const view=renderPlayer();
    const media=view.container.querySelector('video')!;
    fireEvent.click(screen.getAllByTitle('پخش')[0]);
    expect(media.play).toHaveBeenCalledOnce();
    fireEvent.click(screen.getAllByTitle('سرعت پخش')[0]);
    fireEvent.change(screen.getByRole('slider',{name:'سرعت پخش'}),{target:{value:'80'}});
    expect(media.playbackRate).toBe(2);
    view.unmount();
});

it('does not request a private fallback on a public playback error',()=>{
    const get=vi.spyOn(api,'get');
    const post=vi.spyOn(api,'post');
    const view=renderPlayer();
    const media=view.container.querySelector('video')!;
    Object.defineProperty(media,'error',{value:{code:4}});
    fireEvent.error(media);
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.queryByText('دانلود')).toBeNull();
    expect(screen.queryByText('کپی پیوند')).toBeNull();
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    view.unmount();
});
