import { usePacks } from '../lib/api';
import OpenModeActions from './OpenModeActions';
import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { saveFileOffline } from '../lib/offline';
import { Camera, CheckSquare, DownloadCloud, Send, Trash2, X, Loader2 } from 'lucide-react';
import { api, sendFilesToTelegram, useDeleteFiles, FileListResponse, Folder, TelegramFile, useUpdateFolder, useUploadFile, useFiles } from '../lib/api';
import { useAppStore } from '../lib/store';
import ModalShell from './ModalShell';
import PackChat from './PackChat';
import { ChatThumbnail, chatUrl } from './ChatThumbnail';

function DrawerEditor({folder,files,close}:{folder:Folder;files:TelegramFile[];close:()=>void}){
    const [name,setName]=useState(folder.name);
    const [description,setDescription]=useState(folder.description||'');
    const [cover,setCover]=useState(folder.cover_file_id??null);
    const [local,setLocal]=useState<File>();
    const [preview,setPreview]=useState('');
    const [picker,setPicker]=useState(false);
    const [search,setSearch]=useState('');
    const [page,setPage]=useState(1);
    const [error,setError]=useState('');
    const update=useUpdateFolder();
    const upload=useUploadFile();
    const toast=useAppStore(s=>s.addToast);
    const busy=upload.isPending||update.isPending;
    const library=useFiles(undefined,'image',search,page,'created:desc',false,false,false,false,true,picker);
    const images=files.filter(f=>f.file_type==='image');
    const chosen=images.find(f=>f.id===cover)??library.data?.files.find(f=>f.id===cover);
    const src=preview||(cover===folder.cover_file_id?chatUrl(folder.cover_url):null);
    useEffect(()=>{
        if(!local){setPreview('');return}
        const url=URL.createObjectURL(local);
        setPreview(url);
        return ()=>URL.revokeObjectURL(url);
    },[local]);
    async function save(){
        if(!name.trim()||busy)return;
        setError('');
        try{
            let id=cover;
            if(local){
                const uploaded=await upload.mutateAsync({file:local,folderId:folder.id,embedded:true});
                id=uploaded.id;
                setCover(id);
                setLocal(undefined);
            }
            await update.mutateAsync({id:folder.id,name:name.trim(),description:description.trim(),cover_file_id:id});
            toast('مشخصات کشو ذخیره شد.');
            close();
        }catch{setError('ذخیره نشد. نام کشو، عکس و اتصال را بررسی کن.')}
    }
    return <ModalShell title="ویرایش مشخصات کشو" back fitVisualViewport onClose={()=>{if(!busy)close()}} zIndex={250}
        footer={<button form="chat-drawer-editor" className="btn-primary w-full" disabled={!name.trim()||busy}>{busy?'در حال ذخیره…':'ذخیره تغییرات'}</button>}>
        <form id="chat-drawer-editor" className="text-sm" onSubmit={e=>{e.preventDefault();void save()}}>
            <fieldset className="min-w-0 space-y-5" disabled={busy}>
                <div className="flex items-center gap-4">
                    <span className="grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-full bg-primary-500/15 text-2xl text-primary-200">
                        {src?<img alt="" src={src} className="h-full w-full object-cover"/>:chosen?<ChatThumbnail key={chosen.id} file={chosen}/>:name[0]}
                    </span>
                    <div className="flex flex-wrap items-center gap-x-3">
                        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-primary-200 focus-within:ring-2">
                            <Camera size={18}/>انتخاب کاور از دستگاه
                            <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{
                                const file=e.target.files?.[0];e.target.value='';
                                if(file){setLocal(file);setPicker(false)}
                            }}/>
                        </label>
                        <button type="button" className="min-h-10 text-primary-200" aria-expanded={picker} onClick={()=>setPicker(!picker)}>عکس‌های کمد</button>
                        {(cover||local)&&<button type="button" className="min-h-10 text-red-300" onClick={()=>{setLocal(undefined);setCover(null)}}>حذف کاور</button>}
                    </div>
                </div>
                {picker&&<div>
                    <input type="search" value={search} placeholder="جست‌وجوی عکس" className="input w-full" onChange={e=>{setSearch(e.target.value);setPage(1)}}/>
                    {library.isFetching&&<p role="status" className="my-3">در حال دریافت عکس‌ها…</p>}
                    {library.isError&&<button type="button" className="my-3 text-red-300" onClick={()=>void library.refetch()}>دریافت نشد. تلاش دوباره</button>}
                    {library.data&&!library.data.files.length&&<p className="my-3">عکسی پیدا نشد.</p>}
                    <div className="mt-2 grid max-h-52 grid-cols-4 gap-2 overflow-y-auto p-1">
                        {library.data?.files.map(f=><button key={f.id} type="button" aria-label={f.file_name} aria-pressed={!local&&f.id===cover}
                            className="aspect-square overflow-hidden rounded-xl aria-pressed:ring-2 aria-pressed:ring-primary-400"
                            onClick={()=>{setCover(f.id);setLocal(undefined);setPicker(false)}}><ChatThumbnail file={f}/></button>)}
                    </div>
                    <div className="flex justify-between">
                        {page>1&&<button type="button" className="min-h-11" onClick={()=>setPage(page-1)}>قبلی</button>}
                        {library.data&&page*library.data.per_page<library.data.total&&<button type="button" className="min-h-11" onClick={()=>setPage(page+1)}>بعدی</button>}
                    </div>
                </div>}
                <label className="block">نام کشو<input dir="auto" className="input mt-2 w-full text-right" required maxLength={255} value={name} onChange={e=>setName(e.target.value)}/></label>
                <label className="block">توضیحات کشو
                    <textarea dir="auto" rows={5} maxLength={1024} placeholder="این کشو برای چیست؟" className="input mt-2 block !h-auto w-full resize-y text-right leading-7" value={description} onChange={e=>setDescription(e.target.value)}/>
                    <span dir="ltr" className="mt-1 block text-left text-xs tabular-nums text-dark-300">{description.length.toLocaleString('fa-IR')} / ۱٬۰۲۴</span>
                </label>
                {error&&<p role="alert" className="text-red-300">{error}</p>}
            </fieldset>
        </form>
    </ModalShell>;
}

export default function DrawerChat({folder,close,onOpenPack,suspended}:{folder:Folder;close:()=>void;onOpenPack?:(id:number)=>void;suspended?:boolean}){
    const {data:packs}=usePacks(folder.id,false,Boolean(onOpenPack));
    const [selection,select]=useState(new Set<number>());
    const [confirm,setConfirm]=useState(false);
    const remove=useDeleteFiles();
    const clear=()=>{select(new Set());setConfirm(false)};
    const readOnly=localStorage.getItem('komod-active-workspace')&&localStorage.getItem('komod-active-workspace-permission')==='read';
    const toast=useAppStore(s=>s.addToast);
    const [editing,setEditing]=useState(false);
    const [historyLimit,setHistoryLimit]=useState(0);
    const client=useQueryClient();
    const {data:history,isError,isFetching,isFetchingNextPage,isFetchNextPageError,hasNextPage,fetchNextPage,refetch}=useInfiniteQuery({
        queryKey:['chat-drawer',localStorage.getItem('komod-current-account'),localStorage.getItem('komod-active-workspace'),folder.user_id,folder.id],
        gcTime:0,
        initialPageParam:{page:1,after_id:undefined as number|undefined},
        queryFn:async({signal,pageParam})=>(await api.get<FileListResponse>('/files',{
            signal,params:{folder_id:folder.id,sort:'chat:desc',per_page:100,...pageParam}
        })).data,
        getNextPageParam:last=>last.files.length && last.page*last.per_page<last.total
            ? {page:last.page+1,after_id:last.files[last.files.length-1].id} : undefined,
    });
    const data=useMemo(()=>{
        if(!history)return;
        const unique=new Map<number,TelegramFile>();
        for(const page of history.pages)for(const file of page.files)unique.set(file.id,file);
        return Array.from(unique.values()).reverse();
    },[history]);
    useEffect(()=>{
        if(hasNextPage&&!isFetching&&!isError&&data&&
            (selection.size||editing||data.length<historyLimit)){
            void fetchNextPage({cancelRefetch:false});
        }
    },[data,historyLimit,selection.size,editing,hasNextPage,isFetching,isError,fetchNextPage]);
    useEffect(()=>client.getQueryCache().subscribe(event=>{
        if(event.type==='updated'&&event.action.type==='invalidate'&&event.query.queryKey[0]==='files')void refetch({cancelRefetch:isFetchingNextPage});
    }),[client,refetch,isFetchingNextPage]);
    const room=useMemo(()=>({...folder,cover_url:chatUrl(folder.cover_url),parent_folder_id:folder.id,
        items:(data||[]).map((file,position)=>({id:file.id,position,file,added_at:file.created_at,caption:null}))}),[folder,data]);
    const selected=(data||[]).filter(file=>selection.has(file.id));
    const ids=selected.map(f=>f.id);
    async function batch(task:Promise<unknown>){
        try {await task;clear();toast('عملیات گروهی انجام شد.')}
        catch{toast('عملیات گروهی کامل نشد. دوباره تلاش کن.','error')}
    }
    return <div dir="rtl" className="fixed inset-0 z-[180] flex flex-col bg-dark-950">
        {isError&&<button className="py-2 text-sm text-red-300" onClick={()=>void (isFetchNextPageError?fetchNextPage():refetch())}>دریافت فایل‌ها انجام نشد. تلاش دوباره</button>}
        {!data&&!isError&&<Loader2 className="absolute left-1/2 top-1/2 z-10 motion-safe:animate-spin"/>}
        {ids.length>0&&<div role="toolbar" aria-label="انتخاب پیام‌ها" className="flex shrink-0 items-center gap-1 overflow-x-auto bg-dark-900 px-3 pt-[env(safe-area-inset-top)]">
            <button title="پایان انتخاب" className="btn-icon" onClick={clear}><X/></button>
            <b className="flex-1 text-sm">{ids.length.toLocaleString('fa-IR')} انتخاب</b>
            <button title="انتخاب همه" disabled={hasNextPage} className="btn-icon disabled:opacity-50" onClick={()=>select(new Set(data?.map(f=>f.id)))}><CheckSquare/></button>
            <button title="ارسال به تلگرام" className="btn-icon" onClick={()=>void batch(sendFilesToTelegram(ids))}><Send/></button>
            <button title="ذخیره آفلاین" className="btn-icon" onClick={()=>void batch(Promise.all(selected.map(f=>saveFileOffline(f))))}><DownloadCloud/></button>
            {!readOnly&&<OpenModeActions files={selected} layout="icons" close={clear}/>}
            {!readOnly&&<button title="حذف فایل‌ها" className="btn-icon text-red-300" onClick={()=>setConfirm(true)}><Trash2/></button>}
        </div>}
        {confirm&&<ModalShell title="حذف فایل‌های انتخابی" onClose={()=>setConfirm(false)} zIndex={250} danger>
            <p>این {ids.length.toLocaleString('fa-IR')} فایل از کمد حذف شوند؟</p>
            <button className="btn-primary mt-4" disabled={remove.isPending} onClick={()=>void batch(remove.mutateAsync(ids))}>حذف فایل‌ها</button>
        </ModalShell>}
        <PackChat pack={room} drawer boxes={onOpenPack?packs:undefined} openBox={onOpenPack} suspended={suspended} close={close} total={history?.pages[0].total} historyLoading={!data||hasNextPage}
            requestHistory={setHistoryLimit}
            onEditRoom={()=>setEditing(true)} refresh={()=>void refetch({cancelRefetch:false})}
            thumbnail={file=><ChatThumbnail file={file}/>} selected={ids.length?selection:undefined} clearSelection={clear}
            toggle={id=>select(current=>{
                const next=new Set(current);
                if(next.has(id))next.delete(id);else next.add(id);
                return next;
            })}
            menu={({file},x,y)=>useAppStore.getState().setActiveContextMenu({type:'file',item:file,x,y})}/>
        {editing&&<DrawerEditor folder={folder} files={data||[]} close={()=>setEditing(false)}/>}
    </div>;
}
