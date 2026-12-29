import { usePickerFiles } from '../lib/usePickerFiles';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, useAskFileQuestion, useUpdateFile, TelegramFile, useAllFiles, useCurrentUser, useFiles, useFolders, useFolderTree, usePacks } from '../lib/api';
import { useAppStore } from '../lib/store';
import { collectFileIds } from '../lib/librarySelection';
import { LibraryCards } from './FileCard';
import ContentPreview from './ContentPreview';

const item = (id:number):TelegramFile => ({
    user_id:1, folder_id:null, file_id:String(id), file_unique_id:String(id),
    description:null, mime_type:'audio/mpeg', duration:180, width:null, height:null,
    updated_at:'2026-01-01', thumbnail_url:null,
    id, file_name:'track-'+id, file_type:'audio', file_size:1234,
    stream_url:'/api/stream/'+id, created_at:'2026-01-01', tags:[],
});

afterEach(()=>{
    useAppStore.setState({contentPreviewFile:null});
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it('fetches ordered IDs in batches with the same filters on every page',async()=>{
    const filters = {file_type:'audio', favorite_only:true, all_levels:true, search:'track'};
    const signal = new AbortController().signal;
    const get = vi.spyOn(api,'get')
        .mockResolvedValueOnce({data:{ids:[9,4],has_more:true}})
        .mockResolvedValueOnce({data:{ids:[4,3],has_more:false}});
    expect(await collectFileIds(filters, 3, signal)).toEqual([9,4,3]);
    expect(get.mock.calls).toEqual([1,2].map(page=>['/files/ids',{params:{...filters,page},signal}]));
});

it('does not re-read the stored account when loaded library queries re-render',()=>{
    const client = new QueryClient();
    client.setQueryData(['currentUser'],{id:1});
    client.setQueryData(['files',null,undefined,undefined,1,'',false,false,false,false,false],{files:[]});
    client.setQueryData(['folders',null,'',false,false],[]);
    client.setQueryData(['folderTree',false],[]);
    client.setQueryData(['packs',null],[]);
    const get = vi.spyOn(api,'get').mockResolvedValue({data:[]});
    const reads = vi.spyOn(Storage.prototype,'getItem');
    const view = renderHook(()=>{
        useCurrentUser(false);
        useFiles(null);
        useFolders(null);
        useFolderTree();
        usePacks(null);
    },{wrapper:({children})=><QueryClientProvider client={client}>{children}</QueryClientProvider>});
    reads.mockClear();
    view.rerender();
    expect(get).not.toHaveBeenCalled();
    expect(reads).not.toHaveBeenCalledWith('user');
    view.unmount();
    client.clear();
});

it('uses the previous paginated API only for servers missing the ID route',async()=>{
    const signal = new AbortController().signal;
    const get = vi.spyOn(api,'get')
        .mockRejectedValueOnce({response:{status:422}})
        .mockResolvedValueOnce({data:{files:[item(5)]}})
        .mockResolvedValueOnce({data:{files:[item(8)]}});
    expect(await collectFileIds({folder_id:9},101,signal)).toEqual([5,8]);
    expect(get).toHaveBeenLastCalledWith('/files',{params:{folder_id:9,page:2,per_page:100,after_id:5},signal});
    get.mockRejectedValueOnce({response:{status:403}});
    await expect(collectFileIds({include_hidden:true},120,signal)).rejects.toMatchObject({response:{status:403}});
    expect(get).toHaveBeenCalledTimes(4);
});

it('skips page comparisons on callback-only updates and still uses the latest handler',()=>{
    const client = new QueryClient();
    const files = [item(1),item(2)];
    const selected = new Set<number>();
    const transcripts = new Set<number>();
    const has = vi.spyOn(transcripts,'has');
    const grid = (onPlay:()=>void) => <QueryClientProvider client={client}>
        <LibraryCards files={files} selected={selected} transcripts={transcripts}
            viewMode="grid" onSelect={vi.fn()} onPlay={onPlay}/>
    </QueryClientProvider>;
    const view = render(grid(vi.fn()));
    has.mockClear();
    const play = vi.fn();
    view.rerender(grid(play));
    expect(has).not.toHaveBeenCalled();
    fireEvent.click(view.container.querySelector('[data-file-id="1"]')!);
    expect(play).toHaveBeenCalledWith(files[0]);
    view.unmount();
    client.clear();
});

it('fetches only the requested picker pages and scopes the root separately',async()=>{
    const client=new QueryClient();
    const get=vi.spyOn(api,'get').mockImplementation(async (_,config)=>{
        const {page}=config?.params as {page:number};
        return {data:{page,per_page:100,total:10000,files:[item(page)]}};
    });
    const {result,rerender,unmount}=renderHook(
        (folder:number|null|undefined)=>useAllFiles('audio,video',undefined,'created:desc',true,folder),
        {initialProps:undefined as number|null|undefined,wrapper:({children})=><QueryClientProvider client={client}>{children}</QueryClientProvider>},
    );
    await waitFor(()=>expect(result.current.hasNextPage).toBe(true));
    expect(get).toHaveBeenCalledTimes(1);
    await act(async()=>{await result.current.fetchNextPage()});
    await waitFor(()=>expect(result.current.data?.files.map(file=>file.id)).toEqual([1,2]));
    expect(get.mock.calls[1][1]?.params).toMatchObject({page:2,after_id:1});
    rerender(null);
    await waitFor(()=>expect(get).toHaveBeenCalledTimes(3));
    expect(get.mock.calls[2][1]?.params).toMatchObject({page:1,root_only:true});
    rerender(42);
    await waitFor(()=>expect(get).toHaveBeenCalledTimes(4));
    expect(get.mock.calls[3][1]?.params).toMatchObject({page:1,folder_id:42});
    unmount();
    client.clear();
});

it('keeps measured selection slots and restores cards with current handlers',()=>{
    const nodes=new Set<Element>();
    let deliver:IntersectionObserverCallback;
    vi.stubGlobal('IntersectionObserver',class{
        constructor(cb:IntersectionObserverCallback){deliver=cb}
        observe(node:Element){nodes.add(node)}
        unobserve(node:Element){nodes.delete(node)}
    });
    const client=new QueryClient();
    const list=Array.from({length:120},(_,i)=>item(i+1));
    const grid=(play:()=>void,files=list,selected=new Set<number>())=><QueryClientProvider client={client}>
        <LibraryCards files={files} selected={selected} transcripts={new Set()} viewMode="grid"
            onPlay={play} onSelect={()=>{}}/>
    </QueryClientProvider>;
    const original=vi.fn(),latest=vi.fn();
    const {container,rerender,unmount}=render(grid(original));
    const show=(start:number)=>act(()=>deliver([...nodes].map(target=>{
        const id=Number(target.getAttribute('data-file-id'));
        return {target,isIntersecting:id>=start&&id<start+12,boundingClientRect:{height:146}} as IntersectionObserverEntry;
    }),{} as IntersectionObserver));
    show(1);
    expect(container.querySelectorAll('.library-card')).toHaveLength(12);
    expect(container.querySelectorAll('[data-file-id]')).toHaveLength(120);
    expect(container.querySelector('[data-file-id="120"]')).toHaveStyle({height:'146px'});
    show(109);
    rerender(grid(latest));
    fireEvent.click(container.querySelector('.library-card[data-file-id="120"]')!);
    expect(latest).toHaveBeenCalledOnce();
    expect(original).not.toHaveBeenCalled();
    const first=container.querySelector('[data-file-id="1"]');
    rerender(grid(latest,[...list,item(121)],new Set([1])));
    expect(container.querySelector('[data-file-id="1"]')).toBe(first);
    expect(first).toHaveAttribute('data-selected','true');
    expect(container.querySelectorAll('[data-file-id]')).toHaveLength(121);
    show(1);
    expect(container.querySelector('.library-card[data-file-id="1"]')).toBeTruthy();
    unmount();
    expect(nodes.size).toBe(0);
    client.clear();
});

it('releases offline image URLs through twenty open and close cycles',()=>{
    const client=new QueryClient();
    vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
    const get=vi.spyOn(api,'get').mockResolvedValue({data:{files:[]}});
    const create=vi.fn(()=> 'blob:preview-'+Math.random());
    const revoke=vi.fn();
    vi.stubGlobal('URL',class extends URL{static createObjectURL=create;static revokeObjectURL=revoke});
    vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){} unobserve(){}});
    vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){},removeEventListener(){}}));
    const {unmount}=render(<QueryClientProvider client={client}><ContentPreview/></QueryClientProvider>);
    for(let id=1;id<=20;id++){
        act(()=>useAppStore.setState({contentPreviewFile:{...item(id),file_type:'image',offlineBlob:new Blob(['preview'])}}));
        act(()=>useAppStore.setState({contentPreviewFile:null}));
    }
    unmount();
    expect(get).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(20);
    expect(revoke.mock.calls.map(([url])=>url)).toEqual(create.mock.results.map(result=>result.value));
    client.clear();
});

it('seeks from the previous library page only for matching filters',async()=>{
    const client=new QueryClient();
    const get=vi.spyOn(api,'get').mockImplementation(async (_,config)=>{
        const {page}=config?.params as {page:number};
        return {data:{page,per_page:50,total:500,files:Array.from({length:50},(_,i)=>item((page-1)*50+i+1))}};
    });
    const {result,rerender,unmount}=renderHook(
        ({page,folder})=>useFiles(folder,undefined,undefined,page,'name:asc'),
        {initialProps:{page:1,folder:14},wrapper:({children})=><QueryClientProvider client={client}>{children}</QueryClientProvider>},
    );
    await waitFor(()=>expect(result.current.data?.page).toBe(1));
    rerender({page:2,folder:14});
    await waitFor(()=>expect(result.current.data?.page).toBe(2));
    expect(get.mock.calls[1][1]?.params).toMatchObject({page:2,after_id:50});
    rerender({page:3,folder:29});
    await waitFor(()=>expect(result.current.data?.page).toBe(3));
    expect(get.mock.calls[2][1]?.params).not.toHaveProperty('after_id');
    await act(async()=>{await client.invalidateQueries({queryKey:['files'],refetchType:'none'})});
    rerender({page:3,folder:14});
    await waitFor(()=>expect(get).toHaveBeenCalledTimes(4));
    expect(get.mock.calls[3][1]?.params).not.toHaveProperty('after_id');
    unmount();
    client.clear();
});

it('debounces server search in pickers and restores the unfiltered page on clear',async()=>{
    const client=new QueryClient();
    const get=vi.spyOn(api,'get').mockResolvedValue({data:{files:[],page:1,total:0,per_page:50}});
    const view=renderHook((q:string)=>usePickerFiles(undefined,'image',q),{
        initialProps:'', wrapper:({children})=><QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(()=>expect(view.result.current.isLoading).toBe(false));
    view.rerender('a');
    view.rerender('abc');
    expect(view.result.current.data).toBeUndefined();
    expect(get).toHaveBeenCalledOnce();
    await waitFor(()=>expect(get).toHaveBeenCalledTimes(2));
    expect(get.mock.calls[1][1]?.params).toMatchObject({search:'abc'});
    view.rerender('');
    expect(view.result.current.data?.page).toBe(1);
    view.unmount();
    client.clear();
});

it('shows complete answer frames progressively and rejects an interrupted response', async()=>{
    const client=new QueryClient();
    const preview=vi.fn();
    const view=renderHook(()=>useAskFileQuestion(),{
        wrapper:({children})=><QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    const first=JSON.stringify({delta:'one '})+'\n';
    const second=JSON.stringify({delta:'two'})+'\n';
    const args={id:1,question:'test',history:[],onText:preview};
    vi.spyOn(api,'post').mockImplementationOnce(async(_,__,config)=>{
        const report=(responseText:string)=>config!.onDownloadProgress!({event:{target:{responseText}}} as any);
        report(first+second.slice(0,4));
        report(first+second);
        return {data:first+second+JSON.stringify({answer:'one two'})+'\n'} as any;
    }).mockResolvedValueOnce({data:first}).mockResolvedValueOnce({data:{answer:'cached'}});
    expect(await view.result.current.mutateAsync(args)).toEqual({answer:'one two'});
    expect(preview.mock.calls).toEqual([['one '],['one two']]);
    await expect(view.result.current.mutateAsync(args)).rejects.toThrow();
    expect(await view.result.current.mutateAsync(args)).toEqual({answer:'cached'});
    view.unmount();
    client.clear();
});

it('keeps a successful star when an overlapping file edit fails',async()=>{
    const client=new QueryClient();
    const key=['files',null];
    client.setQueryData(key,{files:[1,2].map(id=>({...item(id),is_favorite:false}))});
    const view=renderHook(()=>useUpdateFile(),{
        wrapper:({children})=><QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    let fail!:()=>void;
    vi.spyOn(api,'patch').mockImplementationOnce(()=>new Promise((_,reject)=>{
        fail=()=>reject({response:{status:400}});
    })).mockResolvedValueOnce({data:{...item(2),is_favorite:true}});
    const first=view.result.current.mutateAsync({id:1,is_favorite:true}).catch(()=>false);
    await waitFor(()=>expect(fail).toBeDefined());
    await view.result.current.mutateAsync({id:2,is_favorite:true});
    fail();
    expect(await first).toBe(false);
    expect(client.getQueryData(key)).toMatchObject({files:[{is_favorite:false},{is_favorite:true}]});
    view.unmount();
    client.clear();
});

it('paints the first mobile grid rows before mounting the rest of the page',async()=>{
    vi.stubGlobal('innerWidth',390);
    const client=new QueryClient();
    const files=Array.from({length:50},(_,i)=>item(i+1));
    const view=render(<QueryClientProvider client={client}>
        <LibraryCards files={files} selected={new Set()} transcripts={new Set()} viewMode="grid"
            onPlay={()=>{}} onSelect={()=>{}}/>
    </QueryClientProvider>);
    const count=()=>view.container.querySelectorAll('[data-file-id]').length;
    expect(count()).toBe(20);
    const first=view.container.querySelector('[data-file-id]');
    await waitFor(()=>expect(count()).toBe(50));
    expect(view.container.querySelector('[data-file-id]')).toBe(first);
    view.unmount();
    client.clear();
});
