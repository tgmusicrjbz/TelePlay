import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, type TelegramFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import FileDetailsSheet from './FileDetailsSheet';

vi.mock('../lib/api', async importOriginal => ({
    ...await importOriginal<typeof import('../lib/api')>(),
    useFolderTree: () => ({ data: [] }),
}));

const file: TelegramFile = {
    id: 1, user_id: 21, folder_id: null, file_id: 'file', file_unique_id: 'song',
    file_name: 'song.ogg', file_type: 'audio', file_size: 12000, mime_type: 'audio/ogg',
    created_at: '2026-01-01', updated_at: '2026-01-01', duration: 60, description: null,
    thumbnail_url: null, stream_url: 'blob:test', width: null, height: null,
};

function showDetails(selected = file, tab:'info'|'lyrics'='info') {
    localStorage.setItem('access_token', 'test');
    useAppStore.getState().setDetailsFile(selected,tab);
    return render(<QueryClientProvider client={new QueryClient()}><FileDetailsSheet/></QueryClientProvider>);
}

afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    useAppStore.getState().setDetailsFile(null);
});

it('preserves lyrics line breaks and clears the open text when the file changes', async () => {
    const get = vi.spyOn(api, 'get')
        .mockResolvedValueOnce({ data: { artist: 'خواننده اول', lyrics: 'خط اول\nخط دوم' } })
        .mockResolvedValueOnce({ data: { artist: null, lyrics: null } });
    showDetails();
    expect(await screen.findByText('خواننده اول')).toBeVisible();
    expect(get).toHaveBeenCalledWith('/stream/1/audio-info', expect.anything());
    const lyrics = screen.getByText('خط اول خط دوم');
    expect(lyrics).not.toBeVisible();
    fireEvent.click(screen.getByText('متن آهنگ'));
    expect(lyrics).toBeVisible();
    expect(lyrics.textContent).toBe('خط اول\nخط دوم');
    act(() => useAppStore.getState().setDetailsFile({ ...file, id: 2, file_unique_id: 'second' }));
    expect(screen.queryByText('خواننده اول')).toBeNull();
    expect(lyrics).not.toBeInTheDocument();
    expect(await screen.findByText('نام خواننده و متن آهنگ در فایل ثبت نشده‌اند.')).toBeVisible();
});

it('offers a retry after a failed request and shows lyrics even without an artist', async () => {
    vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('connection lost'))
        .mockResolvedValueOnce({ data: { artist: null, lyrics: 'متن آزمایشی' } });
    showDetails();
    fireEvent.click(await screen.findByRole('button', { name: 'تلاش دوباره' }));
    fireEvent.click(await screen.findByText('متن آهنگ'));
    expect(screen.getByText('متن آزمایشی')).toBeVisible();
    expect(screen.queryByText('خواننده')).toBeNull();
});

it('hides the Kashoob attribution while preserving the lyrics', async () => {
    const source = 'https://kashoob.com/audio/example';
    vi.spyOn(api, 'get').mockResolvedValue({ data: { artist: null, lyrics: 'متن آزمایشی', source_url: source } });
    showDetails();
    const heading = await screen.findByText('متن آهنگ');
    fireEvent.click(heading);
    expect(screen.getByText('متن آزمایشی')).toBeVisible();
    expect(screen.queryByRole('link', { name: source })).toBeNull();
    expect(screen.queryByText('منبع متن در کاشوب')).toBeNull();
});

it('does not request audio tags for other file types', () => {
    const get = vi.spyOn(api, 'get');
    showDetails({ ...file, file_type: 'document', file_name: 'notes.pdf' });
    expect(screen.getByText('notes.pdf')).toBeVisible();
    expect(get).not.toHaveBeenCalled();
});

it('saves multiline lyrics without changing the caption', async()=>{
    const lyrics='یک\nدو';
    vi.spyOn(api,'get').mockResolvedValueOnce({data:{artist:'آزمایش',lyrics:null}})
        .mockImplementation(async url=>({data:url==='/stt/jobs'?[]:{artist:'آزمایش',lyrics,custom:true}}));
    const patch=vi.spyOn(api,'patch').mockResolvedValue({data:file});
    showDetails({...file,description:'کپشن'},'lyrics');
    await screen.findByText('آزمایش');
    fireEvent.click(screen.getByText('افزودن متن آهنگ'));
    fireEvent.change(screen.getByRole('textbox',{name:'متن آهنگ'}),{target:{value:lyrics}});
    fireEvent.click(screen.getByText('ذخیره متن'));
    await screen.findByText('ویرایش متن آهنگ');
    expect(patch).toHaveBeenCalledWith('/files/1',{lyrics});
    expect(useAppStore.getState().detailsFile?.description).toBe('کپشن');
});

it('requests automatic matching only for the lyrics view', async()=>{
    const get=vi.spyOn(api,'get').mockResolvedValue({data:{artist:'نمونه',lyrics:'متن آزمایشی'}});
    showDetails(file,'lyrics');
    expect(await screen.findByText('متن آزمایشی')).toBeVisible();
    expect(get).toHaveBeenCalledWith('/stream/1/audio-info',expect.objectContaining({params:{lookup:true}}));
});
