import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, type TelegramFile } from '../lib/api';
import { stamp, parseLines, activeLine } from '../lib/timedText';
import LyricsEditor from './LyricsEditor';
import SyncedText from './SyncedText';

const file={id:35,user_id:1,file_type:'audio',file_name:'جلسه.ogg'} as TelegramFile;
afterEach(()=>vi.restoreAllMocks());

it('reviews a temporary transcription before saving only the original audio text', async()=>{
    const job={id:'job',source_file_id:file.id,output_mode:'temporary',state:'done',content:'متن جلسه'};
    const post=vi.spyOn(api,'post').mockResolvedValue({data:{job_id:job.id}});
    const patch=vi.spyOn(api,'patch').mockResolvedValue({data:file});
    vi.spyOn(api,'get').mockImplementation(async()=>({data:post.mock.calls.length?[job]:[]}));
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <LyricsEditor file={file} info={{artist:null,lyrics:'متن قبلی',custom:true}}/>
    </QueryClientProvider>);
    fireEvent.click(view.getByText('رونوشت صدا'));
    const start=view.getByText('تبدیل گفتار به متن');
    await waitFor(()=>expect(start).toBeEnabled());
    fireEvent.click(start);
    const insert=await view.findByText('جایگزینی پیش‌نویس با رونوشت');
    expect(post).toHaveBeenCalledWith('/stt/jobs',expect.objectContaining({file_id:35,output_mode:'temporary'}));
    expect(view.getByLabelText('متن آهنگ')).toHaveValue('متن قبلی');
    fireEvent.click(insert);
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(view.getByText('ذخیره متن'));
    await waitFor(()=>expect(patch).toHaveBeenCalledWith('/files/35',{lyrics:job.content}));
});

it('stamps the selected line at the actual playback position and saves the timing',async()=>{
    const patch=vi.spyOn(api,'patch').mockResolvedValue({data:file});
    vi.spyOn(api,'get').mockResolvedValue({data:[]});
    const playback={now:()=>5.25,time:5,duration:60,playing:true,seek:vi.fn(),toggle:vi.fn()};
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <LyricsEditor file={file} info={{artist:null,lyrics:'یک\nدو'}} playback={playback}/>
    </QueryClientProvider>);
    fireEvent.click(view.getByText('همگام‌سازی سطرها با پخش'));
    fireEvent.click(view.getByText('دو'));
    fireEvent.click(view.getByText('ذخیره متن'));
    await waitFor(()=>expect(patch).toHaveBeenCalledWith('/files/35',{lyrics:'یک\n[00:05.25]دو'}));
});

it('follows forward and backward playback and seeks by line, including zero',()=>{
    const seek=vi.fn();
    const text='[00:00.00]یک\n\n[00:05.25]دو';
    const view=render(<SyncedText text={text} time={8} seek={seek}/>);
    expect(view.getByText('دو')).toHaveAttribute('aria-current','true');
    fireEvent.click(view.getByText('یک'));
    expect(seek).toHaveBeenCalledWith(0);
    view.rerender(<SyncedText text={text} time={0} seek={seek}/>);
    expect(view.getByText('یک')).toHaveAttribute('aria-current','true');
    expect(activeLine(parseLines(text),5.24)).toBe(0);
    expect(stamp(59.999)).toBe('[01:00.00]');
});

it('lets the user edit a caption and import timed text without a transcription service',async()=>{
    vi.spyOn(api,'get').mockResolvedValue({data:[]});
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <LyricsEditor file={file} caption="نمونه" info={{artist:null,lyrics:null}}/>
    </QueryClientProvider>);
    fireEvent.click(view.getByText('افزودن متن آهنگ'));
    fireEvent.click(view.getByText('استفاده از کپشن'));
    const field=view.getByLabelText('متن آهنگ');
    expect(field).toHaveValue('نمونه');
    const input=view.container.querySelector('input[type=file]')!;
    fireEvent.change(input,{target:{files:[{size:24,text:async()=>'[00:01.20]نمونه'}]}});
    await waitFor(()=>expect(field).toHaveValue('[00:01.20]نمونه'));
    fireEvent.change(field,{target:{value:'ویرایش'}});
    expect(field).toHaveValue('ویرایش');
});
