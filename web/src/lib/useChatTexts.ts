import { useEffect, useMemo, useRef, useState } from 'react';
import { api, canPreviewText, type PackItem, type TelegramFile } from './api';
import { getOfflineText } from './offline';
import { useAppStore } from './store';

async function loadText(id:number, signal:AbortSignal) {
    if (!navigator.onLine) return (await getOfflineText(id))?.content ?? null;
    return (await api.get<{content:string}>(`/files/${id}/text`, {signal})).data.content;
}

type Bodies = Record<number,string|null>;

async function readBatch(files:TelegramFile[], signal:AbortSignal, publish:(values:Bodies)=>void) {
    const ids=files.filter(f=>f.file_type==='text'&&f.file_size<=16384).map(f=>f.id);
    let cached:Bodies={};
    if(navigator.onLine && ids.length){
        try {
            const {data}=await api.get<Bodies>('/files/chat-texts',{params:{ids:ids.join(',')},signal});
            cached=Object.fromEntries(ids.filter(id=>typeof data[id]==='string').map(id=>[id,data[id]]));
            if(!signal.aborted&&Object.keys(cached).length)publish(cached);
        }catch { /* Older servers and failed batches fall back to individual previews. */ }
    }
    const pending=files.filter(file=>cached[file.id]===undefined);
    async function worker(){
        while(pending.length&&!signal.aborted){
            const {id}=pending.shift()!;
            const value=await loadText(id,signal).catch(()=>null);
            if(!signal.aborted)publish({[id]:value});
        }
    }
    await Promise.all(Array.from({length:Math.min(3,pending.length)},worker));
}

export function useChatTexts(items:PackItem[]){
    const [texts,setTexts]=useState<Bodies>({});
    const [retry,setRetry]=useState(0);
    const preview=useAppStore(state=>state.contentPreviewFile);
    const previewId=preview&&canPreviewText(preview)?preview.id:null;
    const loaded=useRef(new Map<number,string>());
    const pending=useRef<TelegramFile[]>([]);
    const active=useRef<AbortController>();
    const files=useMemo(()=>items.map(item=>item.file).filter(canPreviewText),[items]);

    useEffect(()=>()=>{
        active.current?.abort();
        active.current=undefined;
    },[previewId]);

    useEffect(()=>{
        if(previewId!==null){
            loaded.current.delete(previewId);
            return;
        }
        // Older pages can arrive while the newest notes are in flight.
        // Replace only the waiting work, never restart the active requests.
        pending.current=files.slice();
        if(active.current)return;
        const controller=new AbortController();
        active.current=controller;
        async function drain(){
            while(pending.current.length&&!controller.signal.aborted){
                const batch=new Map<number,TelegramFile>();
                while(pending.current.length&&batch.size<24){
                    const file=pending.current.pop()!;
                    if(!loaded.current.has(file.id)||loaded.current.get(file.id)!==file.updated_at)batch.set(file.id,file);
                }
                if(!batch.size)break;
                await readBatch([...batch.values()],controller.signal,values=>{
                    for(const file of batch.values()){
                        if(typeof values[file.id]==='string')loaded.current.set(file.id,file.updated_at);
                    }
                    setTexts(current=>({...current,...values}));
                });
            }
            if(active.current===controller)active.current=undefined;
        }
        void drain();
    },[files,previewId,retry]);

    return {
        texts, loading:files.some(file=>texts[file.id]===undefined),
        failed:files.some(file=>texts[file.id]===null),
        retry:()=>setRetry(n=>n+1),
        save:(id:number,value:string)=>setTexts(current=>({...current,[id]:value})),
    };
}
