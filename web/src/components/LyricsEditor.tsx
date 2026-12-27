import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { api, type AudioInfo, type TelegramFile } from '../lib/api';
import { useAppStore } from '../lib/store';

export default function LyricsEditor({file,info,onSaved}:{file:TelegramFile;info?:AudioInfo;onSaved?:()=>void}){
    const [draft,setDraft]=useState<string|null>(null);
    const client=useQueryClient();
    const toast=useAppStore(state=>state.addToast);
    const save=useMutation({
        mutationFn:(lyrics:string|null)=>api.patch('/files/'+file.id,{lyrics}),
        onSuccess:async(_,lyrics)=>{
            const key=['audio-info',localStorage.getItem('komod-current-account'),file.user_id,file.id];
            await client.cancelQueries({queryKey:key});
            client.setQueriesData<AudioInfo>({queryKey:key},old=>({artist:old?.artist||file.artist||null,lyrics,custom:Boolean(lyrics)}));
            void client.invalidateQueries({queryKey:key});
            toast(lyrics?'متن آهنگ ذخیره شد.':'متن دستی حذف شد.');
            setDraft(null);
            onSaved?.();
        },
    });
    if(draft===null)return <button type="button" className="flex min-h-11 w-full items-center gap-2 text-sm text-primary-200"
        onClick={()=>{save.reset();setDraft(info?.lyrics||'')}}>
        <FileText size={17}/>{info?.lyrics?'ویرایش متن آهنگ':'افزودن متن آهنگ'}
    </button>;
    return <form className="space-y-3 py-3" onSubmit={e=>{e.preventDefault();save.mutate(draft.trim()||null)}}>
        <label className="block text-sm">متن آهنگ
            <textarea dir="auto" className="input mt-2 block !h-auto w-full resize-y text-sm leading-7" rows={7} maxLength={50000}
                disabled={save.isPending} autoFocus value={draft} onChange={e=>setDraft(e.target.value)} placeholder="هر بند را در یک خط بنویس…"/>
        </label>
        {info?.custom&&!draft.trim()&&<p className="text-xs leading-6">با حذف متن دستی، اگر فایل متن داخلی داشته باشد دوباره نمایش داده می‌شود.</p>}
        {save.isError&&<p role="alert" className="text-sm text-red-300">ذخیره نشد. اتصال و دسترسی را بررسی کن.</p>}
        <div className="flex gap-2">
            <button type="submit" className="btn-primary flex-1" disabled={save.isPending||(!draft.trim()&&!info?.custom)}>{draft.trim()||!info?.custom?'ذخیره متن':'حذف متن دستی'}</button>
            <button type="button" className="btn-secondary" disabled={save.isPending} onClick={()=>setDraft(null)}>انصراف</button>
        </div>
    </form>;
}
