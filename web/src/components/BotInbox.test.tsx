import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import BotInbox from './BotInbox';
import DeliveryTargetPicker from './DeliveryTargetPicker';
import * as sheetPresence from './SheetPresence';

afterEach(()=>{vi.unstubAllGlobals()});

async function openQueue() {
    const data = {
        destination:'درس‌ها / زبان',review:true,per_type:{},folders:[{id:8,name:'درس‌ها / زبان'}],
        items:[1,2].map(id=>({id,file_name:id+'.txt',file_size:200,file_type:'text',folder_id:8,description:'متن قبلی',tags:['درس']})),
    };
    vi.spyOn(api,'get').mockImplementation(async url=>({data:url.endsWith('/count')?2:data}));
    const post=vi.spyOn(api,'post').mockResolvedValue({data:{count:2,deleted:2,failed:0}});
    render(<QueryClientProvider client={new QueryClient()}><BotInbox close={vi.fn()}/></QueryClientProvider>);
    await screen.findByText('انتخاب همه');
    return post;
}

it('edits only specified fields when reviewing all uploads',async()=>{
    const post=await openQueue();
    fireEvent.click(screen.getByLabelText('انتخاب همه'));
    fireEvent.click(screen.getByText('ویرایش'));
    fireEvent.click(screen.getByText('پاک کردن توضیحات'));
    fireEvent.change(screen.getByLabelText('تگ‌ها'),{target:{value:'جدید، متن'}});
    fireEvent.click(screen.getByText('ذخیره و تأیید'));
    await waitFor(()=>expect(post).toHaveBeenCalledWith('/accounts/bot-inbox',{
        ids:[1,2],action:'approve',description:null,tags:['جدید','متن'],tag_mode:'add',
    }));
});

it('saves a single new name without approving or clearing a caption',async()=>{
    const post=await openQueue();
    fireEvent.click(screen.getByLabelText('گزینه‌های 1.txt'));
    fireEvent.click(screen.getByLabelText('ویرایش 1.txt'));
    fireEvent.change(screen.getByDisplayValue('1'),{target:{value:'new'}});
    fireEvent.click(screen.getByText('فقط ذخیره'));
    await waitFor(()=>expect(post).toHaveBeenCalledWith('/accounts/bot-inbox',{
        ids:[1],action:'edit',file_name:'new.txt',
    }));
});

it('keeps chat cleanup separate from file deletion and asks first',async()=>{
    const post=await openQueue();
    fireEvent.click(screen.getByText('پاک کردن پیام‌های ربات'));
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('پاک کردن پیام‌ها'));
    await waitFor(()=>expect(post).toHaveBeenCalledWith('/accounts/bot-inbox/clear-chat'));
});

it('filters enabled destinations and preserves selected destinations during search',()=>{
    const targets=[1,2,3,4,5,6].map(id=>({id,name:'group'+id,chat_id:-id,chat_type:'group',enabled:id!==6,is_default:id===1}));
    const change=vi.fn();
    render(<DeliveryTargetPicker destinations={targets} value={[2]} onChange={change}/>);
    expect(screen.queryByLabelText('group6')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'),{target:{value:'-4'}});
    fireEvent.click(screen.getByLabelText('group4'));
    expect(change).toHaveBeenCalledWith([2,4]);
});

it('clears every tag only on the selected files after saving',async()=>{
    const post=await openQueue();
    fireEvent.click(screen.getByLabelText('انتخاب همه'));
    fireEvent.click(screen.getByText('ویرایش'));
    fireEvent.click(screen.getByText('حذف همهٔ تگ‌ها'));
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('فقط ذخیره'));
    await waitFor(()=>expect(post).toHaveBeenCalledWith('/accounts/bot-inbox',{
        ids:[1,2],action:'edit',tags:[],tag_mode:'replace',
    }));
});

it('allows editing another file while the first save is pending',async()=>{
    const post=await openQueue();
    let finish!:()=>void;
    post.mockImplementationOnce(()=>new Promise(resolve=>{finish=()=>resolve({data:{count:1}})}));
    fireEvent.click(screen.getByLabelText('گزینه‌های 1.txt'));
    fireEvent.click(screen.getByLabelText('ویرایش 1.txt'));
    fireEvent.change(screen.getByLabelText('نام فایل'),{target:{value:'part.2.txt'}});
    fireEvent.click(screen.getByText('فقط ذخیره'));
    await screen.findByText('در حال ثبت');
    expect(post).toHaveBeenCalledWith('/accounts/bot-inbox',{ids:[1],action:'edit',file_name:'part.2.txt'});
    fireEvent.click(screen.getByLabelText('گزینه‌های 2.txt'));
    fireEvent.click(screen.getByLabelText('ویرایش 2.txt'));
    finish();
    await waitFor(()=>expect(screen.getByDisplayValue('2')).toBeTruthy());
});

it('approves just one row and saves app-only review independently',async()=>{
    const put=vi.spyOn(api,'put').mockResolvedValue({data:{app_only:true}});
    const post=await openQueue();
    fireEvent.click(screen.getByLabelText('ذخیره 2.txt'));
    await waitFor(()=>expect(post).toHaveBeenCalledWith('/accounts/bot-inbox',{ids:[2],action:'approve'}));
    fireEvent.click(screen.getByText('مقصد و تأیید'));
    fireEvent.click(screen.getByText('تأیید و ویرایش فقط در اپ'));
    await waitFor(()=>expect(put).toHaveBeenCalledWith('/accounts/bot-inbox/preference',{app_only:true}));
});

it('previews a note and hides row actions while selecting',async()=>{
    await openQueue();
    expect(screen.queryByText('مقصد بعدی')).toBeNull();
    fireEvent.click(screen.getByLabelText('پیش‌نمایش 1.txt'));
    expect(screen.getByLabelText('پیش‌نمایش 1.txt')).toHaveAttribute('aria-expanded','true');
    fireEvent.click(screen.getByLabelText('1.txt'));
    expect(screen.queryByLabelText('ذخیره 2.txt')).toBeNull();
    expect(screen.getByLabelText('حذف انتخاب‌شده‌ها')).toBeTruthy();
});

it('animates late preview content from its visible height and holds the closing frame until unmount',async()=>{
    await openQueue();
    let measure!:()=>void;
    let inner!:HTMLElement;
    const disconnect=vi.fn();
    vi.stubGlobal('ResizeObserver',class {
        constructor(callback:()=>void){measure=callback}
        observe(element:HTMLElement){inner=element}
        disconnect=disconnect;
    });
    const toggle=screen.getByLabelText('پیش‌نمایش 1.txt');
    fireEvent.click(toggle);
    const panel=inner.parentElement!;
    const animate=vi.fn(()=>({cancel:vi.fn(),onfinish:null as (()=>void)|null}));
    Object.assign(panel,{animate});
    let visible=48;
    vi.spyOn(panel,'getBoundingClientRect').mockImplementation(()=>new DOMRect(0,0,320,visible));
    vi.spyOn(inner,'offsetHeight','get').mockReturnValue(304);
    measure();
    expect(animate).toHaveBeenCalledWith([{height:'48px'},{height:'304px'}],expect.anything());
    visible=180;
    fireEvent.click(toggle);
    expect(disconnect).toHaveBeenCalled();
    expect(animate).toHaveBeenLastCalledWith([{height:'180px'},{height:'0px'}],expect.anything());
    const close=animate.mock.results[1].value;
    act(()=>{
        close.onfinish();
        expect(panel.style.height).toBe('0px');
        expect(inner.firstElementChild).toBeTruthy();
    });
    expect(inner.firstElementChild).toBeNull();
    expect(panel.style.height).toBe('');
});

it('reserves the previous preview height until the next image loads',async()=>{
    const items=['text','image'].map((file_type,i)=>({
        id:i+1,file_type,file_name:'file'+i,file_size:200,description:'caption',tags:[],folder_id:null,
    }));
    vi.spyOn(api,'get').mockResolvedValue({data:{items,folders:[],per_type:{}}});
    render(<QueryClientProvider client={new QueryClient()}><BotInbox close={vi.fn()}/></QueryClientProvider>);
    const first=await screen.findByLabelText('پیش‌نمایش file0');
    fireEvent.click(first);
    vi.spyOn(HTMLElement.prototype,'offsetHeight','get').mockReturnValue(304);
    fireEvent.click(screen.getByLabelText('پیش‌نمایش file1'));
    const image=screen.getByAltText('file1');
    expect(first).toHaveAttribute('aria-expanded','false');
    expect(image.parentElement!.style.height).toBe('304px');
    fireEvent.load(image);
    expect(image.parentElement!.style.height).toBe('');
});

it('keeps the next row in place when the previous preview collapses with reduced motion',async()=>{
    await openQueue();
    vi.stubGlobal('matchMedia',()=>({matches:true}));
    fireEvent.click(screen.getByLabelText('پیش‌نمایش 1.txt'));
    const next=screen.getByLabelText('پیش‌نمایش 2.txt');
    const row=next.closest<HTMLElement>('[aria-busy]')!;
    const body=row.closest<HTMLElement>('.modal-scroll-body')!;
    body.scrollTop=500;
    vi.spyOn(body,'getBoundingClientRect').mockReturnValue(new DOMRect(0,100,390,700));
    vi.spyOn(row,'getBoundingClientRect')
        .mockReturnValueOnce(new DOMRect(0,350,360,140))
        .mockReturnValue(new DOMRect(0,50,360,240));
    fireEvent.click(next);
    await waitFor(()=>expect(body.scrollTop).toBe(200));
    expect(next).toHaveAttribute('aria-expanded','true');
});

it('closes the preview without sliding the mobile inbox out of view',async()=>{
    vi.stubGlobal('innerWidth',390);
    const slide=vi.spyOn(sheetPresence,'slideSheet').mockReturnValue({cancel:vi.fn()} as unknown as Animation);
    await openQueue();
    const toggle=screen.getByLabelText('پیش‌نمایش 1.txt');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByLabelText('بستن پنجره'));
    expect(toggle).toHaveAttribute('aria-expanded','false');
    expect(slide).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog').inert).toBeFalsy();
});

it('keeps the queue interactive during deletion',async()=>{
    const post=await openQueue();
    post.mockImplementationOnce(()=>new Promise(()=>{}));
    fireEvent.click(screen.getByLabelText('لغو 1.txt'));
    fireEvent.click(screen.getByText('حذف از صف'));
    await waitFor(()=>expect(screen.queryByLabelText('1.txt')).toBeNull());
    fireEvent.click(screen.getByLabelText('گزینه‌های 2.txt'));
    fireEvent.click(screen.getByLabelText('ویرایش 2.txt'));
    expect(screen.getByDisplayValue('2')).toBeTruthy();
});

it('loads only media thumbnails, keeps metadata collapsed and falls back on errors',async()=>{
    const items=['image','video','audio','document'].map((file_type,index)=>({
        id:index+1,file_type,file_name:'نمونه '+index,file_size:200,description:'شرح فایل',tags:['کار'],folder_id:null,is_blurred:index===0,
    }));
    vi.spyOn(api,'get').mockResolvedValue({data:{items,folders:[],per_type:{}}});
    render(<QueryClientProvider client={new QueryClient()}><BotInbox close={vi.fn()}/></QueryClientProvider>);
    await screen.findByText('انتخاب همه');
    expect(screen.getAllByText('شرح فایل')).toHaveLength(4);
    expect(screen.queryByText('#کار')).toBeNull();
    const images=document.querySelectorAll('img');
    expect(images).toHaveLength(3);
    images.forEach((img,i)=>{
        expect(img.getAttribute('src')).toContain('/api/stream/'+(i+1)+'/thumbnail?inbox=1&');
        expect(img.getAttribute('loading')).toBe('lazy');
    });
    expect(images[0]).toHaveClass('blur-md');
    fireEvent.error(images[2]);
    expect(document.querySelectorAll('img')).toHaveLength(2);
    fireEvent.click(screen.getByLabelText('پیش‌نمایش نمونه 2'));
    expect(document.querySelector('audio')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('گزینه‌های نمونه 2'));
    expect(document.querySelector('audio')).toBeNull();
    expect(screen.getAllByText('شرح فایل')).toHaveLength(4);
    expect(screen.getAllByText('ریشهٔ کمد')).toHaveLength(4);
    expect(screen.getAllByText('نمونه 2')).toHaveLength(1);
    expect(screen.getByText('#کار')).toBeTruthy();
});

it('shows the channel title only when the destination tab is requested',async()=>{
    const get=vi.spyOn(api,'get').mockImplementation(async url=>({data:url.endsWith('storage-channel')
        ? {title:'آرشیو شخصی',channel_id:-100123}
        : {items:[],folders:[],per_type:{},storage:'-100123'}}));
    render(<QueryClientProvider client={new QueryClient()}><BotInbox close={vi.fn()}/></QueryClientProvider>);
    fireEvent.click(await screen.findByText('مقصد و تأیید'));
    expect(await screen.findByText('آرشیو شخصی')).toBeTruthy();
    expect(screen.queryByText('-100123')).toBeNull();
    expect(get).toHaveBeenCalledWith('/accounts/storage-channel');
});

it('keeps speech decisions separate from uploads and refreshes the source question',async()=>{
    const item={id:'sr_test',title:'درس',source_name:'درس.ogg',deadline:Date.now()/1000+300,auto:false};
    let stage='out';
    vi.spyOn(api,'get').mockImplementation(async()=>({data:{
        items:[],folders:[],per_type:{},speech:stage?[{...item,stage,ask_source:stage==='out'}]:[],
    }}));
    const post=vi.spyOn(api,'post').mockImplementation(async()=>{
        stage=stage==='out'?'src':'';
        return {data:{message:'ثبت شد'}};
    });
    render(<QueryClientProvider client={new QueryClient()}><BotInbox close={vi.fn()}/></QueryClientProvider>);
    expect(await screen.findByText(/ذخیرهٔ متن رونویسی/)).toBeVisible();
    expect(screen.queryByText('انتخاب همه')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('ذخیره در کمد'));
    await screen.findByText('درس.ogg');
    expect(post).toHaveBeenCalledWith('/accounts/bot-inbox/speech/sr_test',{stage:'out',choice:'yes'});
    await waitFor(()=>expect(screen.getByText('فقط در تلگرام')).toBeEnabled());
    fireEvent.click(screen.getByText('فقط در تلگرام'));
    await screen.findByText('موردی برای بررسی نمانده است.');
    expect(post).toHaveBeenCalledWith('/accounts/bot-inbox/speech/sr_test',{stage:'src',choice:'no'});
});
