import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act,render,fireEvent,waitFor,within } from '@testing-library/react';
import { afterEach,expect,it,vi } from 'vitest';
import { api, Pack } from '../lib/api';
import { openChatMedia,stepChatMedia,useChatMedia } from '../lib/chatMedia';
import { useAppStore } from '../lib/store';
import PackChat from './PackChat';

const pack = { id:7, parent_folder_id:null, items:[
    {id:1,file:{id:42,file_type:'text',file_name:'یادداشت.md'}},
    {id:2,file:{id:43,file_type:'image',file_name:'book.jpg',description:'كتاب خوب',prefer_text_view:true}},
]} as Pack;

function show(toggle=vi.fn(),menu=vi.fn()) {
    vi.spyOn(api,'get').mockResolvedValue({data:{content:'برنامهٔ سفر'}});
    return render(<QueryClientProvider client={new QueryClient()}>
        <PackChat pack={pack} menu={menu} toggle={toggle} thumbnail={()=>null}/>
    </QueryClientProvider>);
}
afterEach(()=>{
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useAppStore.getState().setPreviewFile(null);
    useChatMedia.setState({files:[],dock:null});
    useAppStore.getState().setContentPreviewFile(null);
});

it('searches note bodies and Persian captions, then opens the original image',async()=>{
    const view=show();
    await view.findByText('برنامهٔ سفر');
    const search=view.getByRole('searchbox');
    fireEvent.change(search,{target:{value:'سفر'}});
    expect(view.queryByText('book.jpg')).toBeNull();
    fireEvent.change(search,{target:{value:'کتاب'}});
    expect(view.queryByText('برنامهٔ سفر')).toBeNull();
    fireEvent.click(view.getByText('دیدن عکس'));
    expect(useAppStore.getState().contentPreviewFile).toMatchObject({id:43,prefer_text_view:false});
    view.unmount();
});

it('retries adding a captioned attachment without duplicating the upload',async()=>{
    const post=vi.spyOn(api,'post').mockResolvedValueOnce({data:{id:54}})
        .mockRejectedValueOnce(new Error()).mockResolvedValueOnce({data:pack});
    const put=vi.spyOn(api,'put').mockResolvedValue({data:{id:54,description:'عکس سفر'}});
    const view=show();
    const file=new File(['test'],'test.png',{type:'image/png'});
    fireEvent.change(view.container.querySelector('input[type=file]')!,{target:{files:[file]}});
    fireEvent.change(view.getByLabelText('متن پیام'),{target:{value:'عکس سفر'}});
    const save=view.getByLabelText('ذخیره در جعبه');
    fireEvent.click(save);
    await view.findByRole('alert');
    fireEvent.click(save);
    await waitFor(()=>expect(view.getByLabelText('متن پیام')).toHaveValue(''));
    expect(post.mock.calls.map(call=>call[0])).toEqual(['/files/upload','/packs/7/items','/packs/7/items']);
    expect(put).toHaveBeenCalledWith('/files/54/description',{description:'عکس سفر'},{libraryManaged:true});
    view.unmount();
});

it('updates a note in place while preserving an unsent draft',async()=>{
    const patch=vi.spyOn(api,'patch').mockResolvedValue({data:{content:'متن تازه'}});
    const view=show();
    await view.findByText('برنامهٔ سفر');
    const input=view.getByLabelText('متن پیام');
    fireEvent.change(input,{target:{value:'پیش‌نویس'}});
    fireEvent.click(view.getByTitle('ویرایش متن'));
    expect(input).toHaveValue('برنامهٔ سفر');
    fireEvent.change(input,{target:{value:'متن تازه'}});
    fireEvent.click(view.getByLabelText('ذخیره تغییرات'));
    await view.findByText('متن تازه');
    expect(patch).toHaveBeenCalledWith('/files/42/text',{content:'متن تازه'});
    expect(input).toHaveValue('پیش‌نویس');
    view.unmount();
});

it('filters tags and posts directly to the drawer without creating a pack', async()=>{
    const post=vi.spyOn(api,'post').mockResolvedValue({data:{id:50}});
    const room={...pack,parent_folder_id:7,items:[{...pack.items[1],file:{...pack.items[1].file,tags:['کتاب']}}, {...pack.items[1],id:8,file:{...pack.items[1].file,id:99,file_name:'سفر.jpg'}}]};
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <PackChat drawer pack={room} menu={vi.fn()} toggle={vi.fn()} thumbnail={()=>null}/>
    </QueryClientProvider>);
    fireEvent.click(view.getAllByText('#کتاب')[0]);
    expect(view.queryByText('سفر.jpg')).toBeNull();
    fireEvent.change(view.getByLabelText('متن پیام'),{target:{value:'سلام'}});
    fireEvent.click(view.getByLabelText('ذخیره در کشو'));
    await waitFor(()=>expect(view.getByLabelText('متن پیام')).toHaveValue(''));
    expect(post).toHaveBeenCalledTimes(1);
    expect((post.mock.calls[0][1] as FormData).get('folder_id')).toBe('7');
    view.unmount();
});

it('keeps mixed swipe order independent from continuous video playback',()=>{
    const files=['video','image','audio','video'].map((file_type,id)=>({...pack.items[1].file,id:id+1,file_type} as typeof pack.items[1]['file']));
    openChatMedia(files[0],files);
    expect(useAppStore.getState().playQueue.map(f=>f.id)).toEqual([1,4]);
    stepChatMedia(1,1);
    expect(useAppStore.getState().contentPreviewFile?.id).toBe(2);
    expect(useAppStore.getState().previewFile).toBeNull();
    stepChatMedia(2,1);
    expect(useAppStore.getState().contentPreviewFile).toBeNull();
    expect(useAppStore.getState().playQueue.map(f=>f.id)).toEqual([3]);
});

it('selects on hold, ignores scroll and goes directly to file actions',async()=>{
    const toggle=vi.fn();
    const menu=vi.fn();
    const view=show(toggle,menu);
    await view.findByText('برنامهٔ سفر');
    const bubble=view.getByText('دیدن عکس').closest('article')!;
    const button=view.getByText('دیدن عکس');
    const pointer=(x:number)=>({button:0,clientX:x,clientY:12,isPrimary:true});
    vi.useFakeTimers();
    try{
        fireEvent.pointerDown(button,pointer(12));
        fireEvent.pointerCancel(button);
        vi.advanceTimersByTime(600);
        expect(toggle).not.toHaveBeenCalled();
        fireEvent.pointerDown(button,pointer(12));
        vi.advanceTimersByTime(500);
        fireEvent.pointerUp(button);
        fireEvent.click(button);
        expect(toggle).toHaveBeenCalledTimes(1);
        expect(toggle).toHaveBeenCalledWith(2);
        expect(useAppStore.getState().contentPreviewFile).toBeNull();
    }finally{vi.useRealTimers()}
    vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
    const anchor=bubble.querySelector('button[aria-haspopup]')!;
    vi.spyOn(anchor,'getBoundingClientRect').mockReturnValue(new DOMRect(24,80,32,32));
    fireEvent.click(bubble.parentElement!,{clientX:80,clientY:82});
    expect(menu).toHaveBeenCalledWith(pack.items[1],80,82);
    fireEvent.click(bubble.querySelector('footer')!);
    expect(menu).toHaveBeenCalledWith(pack.items[1],0,0);
    fireEvent.click(anchor);
    expect(menu).toHaveBeenCalledWith(pack.items[1],24,112);
    expect(view.queryByText('انتخاب پیام')).toBeNull();
    expect(bubble.querySelector('[aria-label="کپی متن"]')).toBeVisible();
    expect(bubble.querySelector('[aria-label="ویرایش تگ‌ها"]')).toBeVisible();
    view.unmount();
});

it('shows the actual items in each full-screen chat section and opens the chosen attachment',async()=>{
    vi.spyOn(api,'get').mockResolvedValue({data:{content:'برنامهٔ سفر'}});
    const room={...pack,name:'سفرها',items:pack.items.map(item=>({...item,file:{...item.file,file_size:100}}))};
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <PackChat drawer pack={room} menu={vi.fn()} toggle={vi.fn()} close={vi.fn()} thumbnail={()=>null}/>
    </QueryClientProvider>);
    await view.findByText('برنامهٔ سفر');
    fireEvent.click(view.getByText('سفرها'));
    const dialog=view.getByRole('dialog',{name:'مشخصات کشو'});
    expect(dialog).toHaveClass('h-dvh');
    fireEvent.click(view.getByRole('button',{name:/متن‌ها/}));
    await waitFor(()=>expect(dialog).toHaveTextContent('برنامهٔ سفر'));
    fireEvent.click(view.getByRole('button',{name:/رسانه/}));
    fireEvent.click(view.getByRole('button',{name:'book.jpg'}));
    expect(view.queryByRole('dialog',{name:'مشخصات کشو'})).toBeNull();
    expect(useAppStore.getState().contentPreviewFile?.id).toBe(43);
    view.unmount();
});

it('requests embedded artwork for audio without a thumbnail in the chat profile',()=>{
    const room={...pack,name:'صداهای من',items:[
        {id:3,file:{id:45,user_id:8,file_type:'audio',file_name:'music.mp3',file_size:500,thumbnail_url:null}}
    ]} as Pack;
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <PackChat drawer pack={room} menu={vi.fn()} toggle={vi.fn()} close={vi.fn()} thumbnail={()=>null}/>
    </QueryClientProvider>);
    fireEvent.click(view.getByText(room.name));
    const row=within(view.getByRole('dialog')).getByText('music.mp3').closest('button')!;
    const cover=row.querySelector('img')!;
    expect(cover.src).toContain('/api/stream/45/thumbnail?');
    expect(cover.src).toContain('artwork=1');
    fireEvent.error(cover);
    expect(row.querySelector('img')).toBeNull();
    expect(row.querySelector('svg')).not.toBeNull();
});

it('keeps boxes out of file selection, with direct access from search and the profile',async()=>{
    const openBox=vi.fn();
    const box={id:3,name:'خاطرات سفر',item_count:2,created_at:'2026-01-01'} as Pack;
    const room={...pack,name:'کشوی من',items:[]};
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <PackChat drawer pack={room} boxes={[box]} openBox={openBox} menu={vi.fn()} toggle={vi.fn()} close={vi.fn()} thumbnail={()=>null}/>
    </QueryClientProvider>);
    fireEvent.click(view.getByLabelText('جست‌وجو و تگ‌ها'));
    fireEvent.click(view.getByText('جعبه'));
    fireEvent.change(view.getByRole('searchbox'),{target:{value:'سفر'}});
    fireEvent.click(view.getByText(box.name));
    expect(openBox).toHaveBeenCalledWith(3);
    fireEvent.click(view.getByText('کشوی من'));
    expect(view.getByRole('dialog')).toHaveTextContent(box.name);
    expect(view.getByLabelText('پس‌زمینهٔ این چت')).toHaveAttribute('aria-expanded','false');
    fireEvent.click(view.getByLabelText('پس‌زمینهٔ این چت'));
    expect(view.getByLabelText('آپلود پس‌زمینه')).toBeInTheDocument();
});


function mediaRoom(count:number){
    const selectMany=vi.fn();
    const items=Array.from({length:count},(_,index)=>({
        id:1000-index,
        file:{id:index+1,file_type:index%2?'video':'image',file_name:'media-'+index,file_size:10}
    }));
    const room={...pack,name:'آلبوم',items} as Pack;
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <PackChat drawer pack={room} menu={vi.fn()} toggle={vi.fn()} close={vi.fn()} selectMany={selectMany} thumbnail={()=>null}/>
    </QueryClientProvider>);
    fireEvent.click(view.getByText('آلبوم'));
    const dialog=within(view.getByRole('dialog'));
    return {view,dialog,selectMany};
}

function touchPointer(target:HTMLElement,type:string,x:number){
    const event=new MouseEvent(type,{bubbles:true,clientX:x,clientY:110});
    Object.assign(event,{isPrimary:true,pointerType:'touch',pointerId:1});
    fireEvent(target,event);
}

it('selects on hold and finds an old item without rendering the entire history',()=>{
    const {view,dialog}=mediaRoom(80);
    fireEvent.click(dialog.getByRole('button',{name:/عکس/}));
    const first=dialog.getByLabelText('media-0');
    vi.useFakeTimers();
    try{
        touchPointer(first,'pointerdown',120);
        act(()=>vi.advanceTimersByTime(500));
        touchPointer(first,'pointerup',120);
        fireEvent.click(first,{detail:1});
        expect(first).toHaveAttribute('aria-pressed','true');
        fireEvent.click(dialog.getByLabelText('نمایش در چت'));
        expect(view.queryByRole('dialog')).toBeNull();
        const log=view.getByRole('log');
        expect(log.querySelector('[data-located=true]')).toHaveAttribute('data-message-id','1000');
        expect(log.querySelectorAll('article').length).toBeLessThanOrEqual(24);
        fireEvent.click(view.getByTitle('آخرین پیام'));
        expect(log.querySelector('[data-message-id="921"]')).not.toBeNull();
    }finally{vi.useRealTimers();view.unmount()}
});

it('fills the selected interval only within the active photo tab, preserving entry IDs',()=>{
    const {view,dialog,selectMany}=mediaRoom(7);
    fireEvent.click(dialog.getByRole('button',{name:/ویدیو/}));
    expect(dialog.queryByLabelText('media-0')).toBeNull();
    expect(dialog.getByLabelText('media-1')).toBeVisible();
    fireEvent.click(dialog.getByRole('button',{name:/عکس/}));
    fireEvent.contextMenu(dialog.getByLabelText('media-6'));
    fireEvent.click(dialog.getByLabelText('media-2'));
    fireEvent.click(dialog.getByLabelText('انتخاب فاصله'));
    expect(dialog.getByLabelText('media-4')).toHaveAttribute('aria-pressed','true');
    expect(dialog.getByLabelText('media-0')).toHaveAttribute('aria-pressed','false');
    fireEvent.click(dialog.getByLabelText('انتخاب در چت'));
    expect(selectMany).toHaveBeenCalledWith(new Set([994,996,998]));
    view.unmount();
});

it('resizes the grid on pinch and supports successive RTL swipes without opening media',()=>{
    localStorage.setItem('komod-chat-columns','3');
    const {view,dialog}=mediaRoom(8);
    const panel=dialog.getByLabelText('media-1').parentElement!;
    const touches=(width:number)=>[{clientX:40,clientY:110},{clientX:40+width,clientY:110}];
    fireEvent.touchStart(panel,{touches:touches(120)});
    fireEvent.touchMove(panel,{touches:touches(60)});
    expect(panel).toHaveAttribute('data-columns','6');
    fireEvent.touchMove(panel,{touches:touches(240)});
    expect(panel).toHaveAttribute('data-columns','2');
    fireEvent.touchEnd(panel,{touches:[]});
    for(const name of [/عکس/,/ویدیو/]){
        touchPointer(panel,'pointerdown',120);
        touchPointer(panel,'pointermove',220);
        touchPointer(panel,'pointerup',220);
        expect(dialog.getByRole('button',{name})).toHaveAttribute('aria-pressed','true');
    }
    expect(view.queryByLabelText('نمایش در چت')).toBeNull();
    view.unmount();
    localStorage.removeItem('komod-chat-columns');
});

it('folds rendered text after ten lines and toggles in both directions without opening the menu',async()=>{
    const menu=vi.fn();
    vi.spyOn(HTMLElement.prototype,'scrollHeight','get').mockImplementation(function(this:HTMLElement){
        return this.classList.contains('flow-root')?310:0;
    });
    const original=window.getComputedStyle;
    vi.spyOn(window,'getComputedStyle').mockImplementation((node,pseudo)=>{
        const style=original(node,pseudo);
        if(node.classList.contains('flow-root'))style.lineHeight='28px';
        return style;
    });
    const view=show(vi.fn(),menu);
    const note=await view.findByText('برنامهٔ سفر');
    const more=within(note.closest('article')!).getByRole('button',{name:'بیشتر'});
    expect(more).toHaveAttribute('aria-expanded','false');
    fireEvent.click(more);
    expect(more).toHaveTextContent('کمتر');
    expect(more).toHaveAttribute('aria-expanded','true');
    fireEvent.click(more);
    expect(more).toHaveTextContent('بیشتر');
    expect(menu).not.toHaveBeenCalled();
    view.unmount();
});
