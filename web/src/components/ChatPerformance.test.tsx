import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { api, type Folder, type Pack, type TelegramFile } from '../lib/api';
import { useChatMedia } from '../lib/chatMedia';
import { useAppStore } from '../lib/store';
import DrawerChat from './DrawerChat';
import PackChat from './PackChat';

function file(id:number,type:TelegramFile['file_type']='image'):TelegramFile{
    return {id,user_id:1,file_type:type,file_name:'file-'+id,file_size:12,
        folder_id:7,file_id:String(id),file_unique_id:String(id),description:null,
        mime_type:null,width:null,height:null,duration:null,stream_url:'/api/stream/'+id,thumbnail_url:null,
        created_at:'2026-01-01',updated_at:'2026-01-01',tags:[]};
}

it('opens the newest page, expands locally and fetches older pages for search', async()=>{
    const get=vi.spyOn(api,'get').mockImplementation(async (_,config)=>{
        const {page}=config?.params as {page:number};
        const count=page===1?100:1;
        return {data:{page,per_page:100,total:101,files:Array.from({length:count},(_,i)=>file(count===1?1:101-i))}};
    });
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <DrawerChat folder={{id:7,name:'drawer'} as Folder} close={vi.fn()}/>
    </QueryClientProvider>);
    await view.findByText('file-101');
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][1]?.params).toMatchObject({folder_id:7,page:1,sort:'chat:desc'});
    expect(view.container.querySelectorAll('article')).toHaveLength(24);
    expect(view.queryByText('file-77')).toBeNull();
    fireEvent.click(view.getByText('پیام‌های قدیمی‌تر'));
    expect(view.getByText('file-77')).toBeVisible();
    expect(get).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByLabelText('جست‌وجو و تگ‌ها'));
    fireEvent.change(view.getByRole('searchbox'),{target:{value:'file-1'}});
    await view.findByText('file-1');
    expect(get.mock.calls[1][1]?.params).toMatchObject({page:2,after_id:2});
    expect(get).toHaveBeenCalledTimes(2);
});

it('adds earlier media without restarting the current player',()=>{
    const room=(ids:number[])=>({id:8,items:ids.map(id=>({id,file:file(id,'audio')}))} as Pack);
    const client=new QueryClient();
    const chat=(ids:number[])=><QueryClientProvider client={client}>
        <PackChat drawer pack={room(ids)} menu={vi.fn()} thumbnail={()=>null} toggle={vi.fn()}/>
    </QueryClientProvider>;
    const view=render(chat([2,3]));
    fireEvent.click(view.getByText('file-3'));
    const playing=useAppStore.getState().previewFile;
    view.rerender(chat([1,2,3]));
    expect(useChatMedia.getState().files.map(f=>f.id)).toEqual([1,2,3]);
    expect(useAppStore.getState().playQueue.map(f=>f.id)).toEqual([1,2,3]);
    expect(useAppStore.getState().queueIndex).toBe(2);
    expect(useAppStore.getState().previewFile).toBe(playing);
    view.unmount();
    useAppStore.getState().setPreviewFile(null);
});

it('batches visible notes, falls back for a cache miss and searches offscreen text',async()=>{
    const items=Array.from({length:60},(_,i)=>({id:i+1,position:i,file:file(i+1,'text')}));
    const get=vi.spyOn(api,'get').mockImplementation(async (url,config)=>{
        if(url==='/files/60/text')return {data:{content:'fallback'}};
        const ids=(config?.params as {ids:string}).ids.split(',').filter(id=>id!=='60');
        return {data:Object.fromEntries(ids.map(id=>[id,'note '+id]))};
    });
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <PackChat pack={{id:8,items} as Pack} menu={vi.fn()} thumbnail={()=>null} toggle={vi.fn()}/>
    </QueryClientProvider>);
    await view.findByText('fallback');
    expect(view.getByText('note 59')).toBeVisible();
    expect(get.mock.calls.map(call=>call[0])).toEqual(['/files/chat-texts','/files/60/text']);
    expect((get.mock.calls[0][1]?.params as {ids:string}).ids.split(',')).toHaveLength(24);
    fireEvent.change(view.getByRole('searchbox'),{target:{value:'note 1'}});
    await view.findByText('note 1');
    await waitFor(()=>expect(view.getByRole('status')).not.toHaveTextContent('در حال خواندن'));
    expect(get).toHaveBeenCalledTimes(4);
    expect(view.queryByText('fallback')).toBeNull();
});
