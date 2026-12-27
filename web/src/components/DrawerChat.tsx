import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { api, FileListResponse, Folder, TelegramFile, useUpdateFolder } from '../lib/api';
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
                if(!data.files.length||files.length>=data.total)break;
            }
            return files.sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id-b.id);
        }
    });
    useEffect(()=>client.getQueryCache().subscribe(event=>{
        if(event.type==='updated'&&event.action.type==='invalidate'&&event.query.queryKey[0]==='files')void refetch({cancelRefetch:false});
    }),[client,refetch]);
    const room=useMemo(()=>({...folder,cover_url:chatUrl(folder.cover_url),parent_folder_id:folder.id,
        items:(data||[]).map((file,position)=>({id:file.id,position,file,added_at:file.created_at,caption:null}))}),[folder,data]);
    return <div dir="rtl" className="fixed inset-0 z-[180] flex flex-col bg-dark-950">
        {isError&&<button className="py-2 text-sm text-red-300" onClick={()=>void refetch()}>دریافت فایل‌ها انجام نشد. تلاش دوباره</button>}
        {!data&&!isError&&<Loader2 className="absolute left-1/2 top-1/2 z-10 motion-safe:animate-spin"/>}
        <PackChat pack={room} drawer close={close} onEditRoom={()=>setEditing(true)} refresh={()=>void refetch()}
            thumbnail={file=><ChatThumbnail file={file}/>} toggle={()=>undefined}
            menu={({file},x,y)=>useAppStore.getState().setActiveContextMenu({type:'file',item:file,x,y})}/>
        {editing&&<DrawerEditor folder={folder} files={data||[]} close={()=>setEditing(false)}/>}
    </div>;
}
