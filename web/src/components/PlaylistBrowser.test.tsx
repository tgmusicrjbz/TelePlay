import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { useAppStore } from '../lib/store';
import PlaylistBrowser from './PlaylistBrowser';

const playlist = {
    id: 12, name: 'شب', updated_at: '2026-01-01', item_count: 2,
    audio_count: 2, video_count: 0, total_duration: 120, cover_urls: [],
};
const items = [21, 22].map(id => ({
    id, file: { id: id + 100, file_name: `Track ${id}.mp3`, file_type: 'audio', duration: 60 },
}));

function renderLibrary() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['playlists'], [playlist, { ...playlist, id: 13, name: 'خالی', item_count: 0 }]);
    return render(<QueryClientProvider client={client}><PlaylistBrowser /></QueryClientProvider>);
}

afterEach(() => {
    vi.restoreAllMocks();
    useAppStore.getState().setPreviewFile(null);
    localStorage.clear();
});

it('loads only the chosen playlist and keeps item identities for queue actions', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { ...playlist, items } });
    const view = renderLibrary();
    const recent = within(view.getByLabelText('تازه‌ترین پلی‌لیست‌ها'));
    expect(recent.queryByText('خالی')).toBeNull();
    expect(get).not.toHaveBeenCalled();
    fireEvent.click(recent.getByRole('button', { name: 'پخش شب' }));
    await waitFor(() => expect(useAppStore.getState().queueSource).toBe('playlist'));
    expect(get).toHaveBeenCalledWith('/playlists/12');
    expect(useAppStore.getState().playQueue).toMatchObject([
        { id: 121, _playlistId: 12, _playlistItemId: 21 },
        { id: 122, _playlistId: 12, _playlistItemId: 22 },
    ]);
});

it('starts a cached playlist offline and retains the saved catalog view', async () => {
    localStorage.setItem('komod-playlist-view', 'grid');
    localStorage.setItem('komod-force-offline', '1');
    localStorage.setItem('komod-playlist:guest:12', JSON.stringify({ ...playlist, items }));
    const get = vi.spyOn(api, 'get');
    const view = renderLibrary();
    expect(view.getByLabelText('نمای کارتی')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(view.getByLabelText('پخش تصادفی شب'));
    await waitFor(() => expect(useAppStore.getState().playQueue).toHaveLength(2));
    expect(get).not.toHaveBeenCalled();
    expect(useAppStore.getState().playQueue.map(f => f._playlistItemId).sort()).toEqual([21, 22]);
    expect(useAppStore.getState().queueSource).toBe('playlist');
});

it('saves a custom featured order independently of the playlist catalog',()=>{
    function show(){
        const client=new QueryClient({defaultOptions:{queries:{staleTime:Infinity}}});
        client.setQueryData(['playlists'],[playlist,{...playlist,id:14,name:'صبح'}]);
        return render(<QueryClientProvider client={client}><PlaylistBrowser/></QueryClientProvider>);
    }
    const view=show();
    fireEvent.click(view.getByLabelText('انتخاب و ترتیب کاورها'));
    fireEvent.click(view.getByLabelText('پایین بردن شب'));
    fireEvent.click(view.getByText('ذخیره'));
    view.unmount();
    const reopened=show();
    const cards=within(reopened.getByLabelText('تازه‌ترین پلی‌لیست‌ها')).getAllByRole('article');
    expect(cards[0]).toHaveTextContent('صبح');
    expect(cards[1]).toHaveTextContent('شب');
    fireEvent.click(reopened.getByLabelText('انتخاب و ترتیب کاورها'));
    fireEvent.click(reopened.getByRole('checkbox',{name:'صبح'}));
    fireEvent.click(reopened.getByText('ذخیره'));
    expect(within(reopened.getByLabelText('تازه‌ترین پلی‌لیست‌ها')).queryByText('صبح')).toBeNull();
    reopened.unmount();
});
