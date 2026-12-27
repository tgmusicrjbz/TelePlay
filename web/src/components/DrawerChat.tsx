import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { saveFileOffline } from '../lib/offline';
import { CheckSquare, DownloadCloud, Send, Trash2, X, Loader2 } from 'lucide-react';
import { api, sendFilesToTelegram, useDeleteFiles, FileListResponse, Folder, TelegramFile, useUpdateFolder } from '../lib/api';
import { useAppStore } from '../lib/store';
import ModalShell from './ModalShell';
import PackChat from './PackChat';
import { ChatThumbnail, chatUrl } from './ChatThumbnail';

function DrawerEditor({folder,files,close}:{folder:Folder;files:TelegramFile[];close:()=>void}){
    const [name,setName]=useState(folder.name);
    const [description,setDescription]=useState(folder.description||'');
    const [cover,setCover]=useState(folder.cover_file_id??null);
    const update=useUpdateFolder();
    return <ModalShell title="ویرایش کشو" onClose={close} zIndex={250}>
        <form className="space-y-4 text-sm" onSubmit={e=>{
            e.preventDefault();
            if(name.trim())update.mutate({id:folder.id,name:name.trim(),description:description.trim(),cover_file_id:cover},{onSuccess:close});
        }}>
            <label className="block">نام کشو<input className="input mt-2 w-full" required maxLength={255} value={name} onChange={e=>setName(e.target.value)}/></label>
            <label className="block">توضیحات<textarea rows={3} className="input mt-2 w-full" value={description} onChange={e=>setDescription(e.target.value)}/></label>
            <div className="flex items-center gap-2 overflow-x-auto p-1">
                <button type="button" className="shrink-0 rounded-xl bg-dark-800 p-3 aria-pressed:ring-2 aria-pressed:ring-primary-400" aria-pressed={!cover} onClick={()=>setCover(null)}>بدون کاور</button>
                {files.filter(f=>f.file_type==='image').map(f=><button key={f.id} type="button" aria-label={f.file_name} aria-pressed={f.id===cover} className="h-16 w-16 shrink-0 overflow-hidden rounded-xl aria-pressed:ring-2 aria-pressed:ring-primary-400" onClick={()=>setCover(f.id)}><ChatThumbnail file={f}/></button>)}
            </div>
            {update.isError&&<p role="alert" className="text-red-300">تغییرات ذخیره نشد. دسترسی و نام کشو را بررسی کن.</p>}
            <button className="btn-primary w-full" disabled={!name.trim()||update.isPending}>ذخیره</button>
        </form>
    </ModalShell>;
}

export default function DrawerChat({folder,close}:{folder:Folder;close:()=>void}){
    const [selection,select]=useState(new Set<number>());
    const [confirm,setConfirm]=useState(false);
    const remove=useDeleteFiles();
    const clear=()=>{select(new Set());setConfirm(false)};
    const readOnly=localStorage.getItem('komod-active-workspace')&&localStorage.getItem('komod-active-workspace-permission')==='read';
    const toast=useAppStore(s=>s.addToast);
    const [editing,setEditing]=useState(false);
    const client=useQueryClient();
    const {data,isError,refetch}=useQuery({
        queryKey:['chat-drawer',localStorage.getItem('komod-current-account'),folder.user_id,folder.id],
        gcTime:0,
        queryFn:async({signal})=>{
            const files:TelegramFile[]=[];
            for(let page=1; ;page++){
                const {data}=await api.get<FileListResponse>('/files',{signal,params:{folder_id:folder.id,sort:'created:asc',page,per_page:100}});
                files.push(...data.files);
                if(data.files.length<(data.per_page||100)||files.length>=data.total)break;
            }
            return files.sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id-b.id);
        }
    });
    useEffect(()=>client.getQueryCache().subscribe(event=>{
        if(event.type==='updated'&&event.action.type==='invalidate'&&event.query.queryKey[0]==='files')void refetch({cancelRefetch:false});
    }),[client,refetch]);
    const room=useMemo(()=>({...folder,cover_url:chatUrl(folder.cover_url),parent_folder_id:folder.id,
        items:(data||[]).map((file,position)=>({id:file.id,position,file,added_at:file.created_at,caption:null}))}),[folder,data]);
    const selected=(data||[]).filter(file=>selection.has(file.id));
    const ids=selected.map(f=>f.id);
    async function batch(task:Promise<unknown>){
        try {await task;clear();toast('عملیات گروهی انجام شد.')}
        catch{toast('عملیات گروهی کامل نشد. دوباره تلاش کن.','error')}
    }
    return <div dir="rtl" className="fixed inset-0 z-[180] flex flex-col bg-dark-950">
        {isError&&<button className="py-2 text-sm text-red-300" onClick={()=>void refetch()}>دریافت فایل‌ها انجام نشد. تلاش دوباره</button>}
        {!data&&!isError&&<Loader2 className="absolute left-1/2 top-1/2 z-10 motion-safe:animate-spin"/>}
        {ids.length>0&&<div role="toolbar" aria-label="انتخاب پیام‌ها" className="flex shrink-0 items-center gap-1 overflow-x-auto bg-dark-900 px-3 pt-[env(safe-area-inset-top)]">
            <button title="پایان انتخاب" className="btn-icon" onClick={clear}><X/></button>
            <b className="flex-1 text-sm">{ids.length.toLocaleString('fa-IR')} انتخاب</b>
            <button title="انتخاب همه" className="btn-icon" onClick={()=>select(new Set(data?.map(f=>f.id)))}><CheckSquare/></button>
            <button title="ارسال به تلگرام" className="btn-icon" onClick={()=>void batch(sendFilesToTelegram(ids))}><Send/></button>
            <button title="ذخیره آفلاین" className="btn-icon" onClick={()=>void batch(Promise.all(selected.map(f=>saveFileOffline(f))))}><DownloadCloud/></button>
            {!readOnly&&<button title="حذف فایل‌ها" className="btn-icon text-red-300" onClick={()=>setConfirm(true)}><Trash2/></button>}
        </div>}
        {confirm&&<ModalShell title="حذف فایل‌های انتخابی" onClose={()=>setConfirm(false)} zIndex={250} danger>
            <p>این {ids.length.toLocaleString('fa-IR')} فایل از کمد حذف شوند؟</p>
            <button className="btn-primary mt-4" disabled={remove.isPending} onClick={()=>void batch(remove.mutateAsync(ids))}>حذف فایل‌ها</button>
        </ModalShell>}
        <PackChat pack={room} drawer close={close} onEditRoom={()=>setEditing(true)} refresh={()=>void refetch()}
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
