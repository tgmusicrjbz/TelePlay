import { useEffect, useRef, useState } from 'react';
import { Check, FilePlus, Image, Mic, Paperclip, Pencil, Send, Square, Sticker, Trash2, X } from 'lucide-react';
import { api, formatDuration, Pack, PackItem, TelegramFile, useAddPackItems, useUpdateFile, useUploadFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import CabinetPopover from './CabinetPopover';
import { useQueryClient } from '@tanstack/react-query';

export type ChatEdit = {item:PackItem; field:'body'|'caption'|'tags'; value:string};
type Props = {
    pack: Pick<Pack,'id'|'parent_folder_id'>;
    drawer:boolean;
    edit?:ChatEdit;
    selecting?:boolean;
    onCancel:()=>void;
    onSaved:(edit?:ChatEdit,value?:string)=>void;
};

function Voice({attach,fail}:{attach:(file:File)=>void;fail:(message:string)=>void}) {
    const [recording,setRecording]=useState(false);
    const [seconds,setSeconds]=useState(0);
    const [waiting,setWaiting]=useState(false);
    const active=useRef<MediaRecorder>();
    const mounted=useRef(true);
    const fallback=useRef<HTMLInputElement>(null);
    useEffect(()=>{
        mounted.current=true;
        return ()=>{
            mounted.current=false;
            const recorder=active.current;
            active.current=undefined;
            recorder?.stream.getTracks().forEach(track=>track.stop());
        };
    },[]);
    useEffect(()=>{
        if(!recording)return;
        const timer=setInterval(()=>setSeconds(n=>n+1),1000);
        return ()=>clearInterval(timer);
    },[recording]);
    async function start(){
        if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return fallback.current?.click();
        setWaiting(true);
        let stream:MediaStream|undefined;
        try {
            stream=await navigator.mediaDevices.getUserMedia({audio:true});
            if(!mounted.current){stream.getTracks().forEach(t=>t.stop());return}
            const recorder=new MediaRecorder(stream);
            const chunks:Blob[]=[];
            recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
            recorder.onstop=()=>{
                recorder.stream.getTracks().forEach(t=>t.stop());
                if(active.current!==recorder)return;
                active.current=undefined;
                setRecording(false);
                const type=recorder.mimeType.split(';')[0]||'audio/webm';
                const ext=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':'webm';
                if(chunks.length)attach(new File(chunks,'صدا-'+Date.now()+'.'+ext,{type}));
                else fail('صدایی ضبط نشد. دوباره امتحان کن.');
            };
            recorder.onerror=()=>{active.current=undefined;recorder.stream.getTracks().forEach(t=>t.stop());setRecording(false);fail('ضبط صدا انجام نشد.')};
            recorder.start(1000);
            active.current=recorder;
            setSeconds(0);
            setRecording(true);
        }catch{
            stream?.getTracks().forEach(t=>t.stop());
            fail('برای ضبط، دسترسی میکروفون را فعال کن یا فایل صوتی پیوست کن.');
        }finally{if(mounted.current)setWaiting(false)}
    }
    return recording?<div className="absolute inset-0 z-10 flex items-center gap-3 rounded-full bg-dark-800 px-2">
        <button type="button" className="btn-icon text-red-300" aria-label="لغو ضبط" onClick={()=>{
            const recorder=active.current;active.current=undefined;recorder?.stop();setRecording(false);
        }}><Trash2 size={18}/></button>
        <span className="flex-1 text-sm">در حال ضبط… <bdi dir="ltr">{formatDuration(seconds)||'۰:۰۰'}</bdi></span>
        <button type="button" className="btn-icon text-primary-200" aria-label="پایان ضبط" onClick={()=>active.current?.stop()}><Square size={18} fill="currentColor"/></button>
    </div>:<>
        <input ref={fallback} type="file" hidden accept="audio/*" capture="user" onChange={e=>{if(e.target.files?.[0])attach(e.target.files[0])}}/>
        <button type="button" disabled={waiting} aria-label="ضبط صدا" className="chat-accent chat-mic btn-icon h-11 w-11 text-primary-200" onClick={()=>void start()}><Mic size={22}/></button>
    </>;
}

export default function ChatComposer({pack,drawer,edit,onCancel,onSaved,selecting}:Props) {
    const [draft,setDraft]=useState('');
    const [edited,setEdited]=useState('');
    const [attachment,setAttachment]=useState<File>();
    const [voiceUrl,setVoiceUrl]=useState('');
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [anchor,setAnchor]=useState<HTMLElement|null>(null);
    const uploaded=useRef<TelegramFile>();
    const picker=useRef<HTMLInputElement>(null);
    const input=useRef<HTMLTextAreaElement>(null);
    const upload=useUploadFile();
    const update=useUpdateFile();
    const add=useAddPackItems();
    const client=useQueryClient();
    const value=edit?edited:draft;
    const text=value.trim();
    const label=edit?.field==='tags'?'تگ‌ها با ویرگول جدا شوند':edit?.field==='body'?'ویرایش متن':'ویرایش کپشن';
    useEffect(()=>{
        setEdited(edit?.value||'');setError('');
        if(edit)input.current?.focus();
    },[edit]);
    useEffect(()=>{
        if(!attachment?.type.startsWith('audio/')){setVoiceUrl('');return}
        const url=URL.createObjectURL(attachment);
        setVoiceUrl(url);
        return ()=>URL.revokeObjectURL(url);
    },[attachment]);
    function attach(file?:File){setAttachment(file);uploaded.current=undefined;setError('')}
    function reportFailure(){
        useAppStore.getState().addToast('تغییرات پیام ذخیره نشد. اتصال و دسترسی را بررسی کن.','error');
    }
    async function save(){
        if(busy||(!edit&&!text&&!attachment))return;
        if(edit?.field==='body'&&!text){setError('متن یادداشت نمی‌تواند خالی باشد.');return}
        setBusy(true);setError('');
        try{
            if(edit){
                const id=edit.item.file.id;
                if(edit.field==='body'){
                    onSaved(edit,edited);
                    return;
                }
                if(edit.field==='tags'){
                    const tags=text.split(/[،,\n]/).map(t=>t.trim().replace(/^#/,'')).filter(Boolean);
                    if(tags.length>20||tags.some(t=>t.length>40)){setError('حداکثر ۲۰ تگ و ۴۰ نویسه برای هر تگ مجاز است.');return}
                    void update.mutateAsync({id,tags}).catch(reportFailure);
                }else if(!drawer && edit.item.caption?.trim()){
                    const key=['packs','detail',pack.id];
                    const patchCaption=(caption:string|null|undefined)=>client.setQueryData<Pack>(key,current=>current&&({
                        ...current,items:current.items.map(item=>item.id===edit.item.id?{...item,caption:caption??null}:item)
                    }));
                    patchCaption(text);
                    void api.put<Pack>('/packs/'+pack.id+'/items/'+edit.item.id+'/caption',{description:text})
                        .then(()=>client.invalidateQueries({queryKey:key}))
                        .catch(()=>{
                            const current=client.getQueryData<Pack>(key)?.items.find(item=>item.id===edit.item.id);
                            if(current?.caption===text)patchCaption(edit.item.caption);
                            reportFailure();
                        });
                }else void update.mutateAsync({id,description:text}).catch(reportFailure);
                onSaved(edit,edited);
                return;
            }
            const file=attachment??new File([text],'یادداشت-'+Date.now()+'.md',{type:'text/markdown;charset=utf-8'});
            uploaded.current??=await upload.mutateAsync({file,folderId:pack.parent_folder_id});
            const id=uploaded.current.id;
            if(attachment&&text!==(uploaded.current.description||''))uploaded.current=await update.mutateAsync({id,description:text});
            if(!drawer)await add.mutateAsync({id:pack.id,fileIds:[id]});
            attach();setDraft('');onSaved();
        }catch{
            setError(!edit&&uploaded.current?'فایل در کمد ذخیره شد. برای تکمیل پیام دوباره تلاش کن.':'ذخیره نشد. اتصال و دسترسی را بررسی کن و دوباره تلاش کن.');
        }finally{setBusy(false)}
    }
    return <form className="chat-composer shrink-0 bg-dark-900 px-3 py-2 pb-[max(.5rem,env(safe-area-inset-bottom))]" onSubmit={e=>{e.preventDefault();void save()}}>
        {error&&<p role="alert" className="mb-2 text-sm text-red-300">{error}</p>}
        {(edit||attachment)&&<div className="mx-auto flex max-w-3xl items-center gap-2 text-sm text-primary-200">
            {edit?<Pencil size={16}/>:<Paperclip size={16}/>}
            <bdi className="min-w-0 flex-1 truncate">{edit?label:attachment?.name}</bdi>
            <button type="button" disabled={busy} aria-label={edit?'لغو ویرایش':'برداشتن پیوست'} className="btn-icon" onClick={()=>edit?onCancel():attach()}><X size={17}/></button>
        </div>}
        {!edit&&voiceUrl&&<audio controls src={voiceUrl} className="mx-auto mb-2 h-10 w-full max-w-3xl"/>}
        <div className="relative mx-auto flex max-w-3xl items-end gap-2">
            <div className="flex min-h-11 min-w-0 flex-1 items-end rounded-3xl bg-dark-800 px-1 focus-within:ring-1 focus-within:ring-primary-400">
                <input hidden ref={picker} type="file" onChange={e=>{const file=e.target.files?.[0];if(file)attach(file);e.target.value=''}}/>
                {!edit&&<button type="button" disabled={busy} aria-label="افزودن پیوست" className="chat-accent btn-icon h-11 w-11 shrink-0" onClick={e=>setAnchor(e.currentTarget)}><Paperclip size={19}/></button>}
                {anchor&&<CabinetPopover anchor={anchor} above compact label="پیوست" onClose={()=>setAnchor(null)}>
                    {([['عکس، فیلم یا صدا','image/*,video/*,audio/*',Image],['استیکر یا گیف','image/webp,image/gif,image/png',Sticker],['فایل','',FilePlus]] as const).map(([name,accept,Icon])=>
                        <button key={name} type="button" className="context-menu-item w-full" onClick={()=>{setAnchor(null);if(picker.current){picker.current.accept=accept;picker.current.click()}}}><Icon size={19}/>{name}</button>)}
                </CabinetPopover>}
                <textarea ref={input} dir={value ? "auto" : "rtl"} rows={Math.min(6,Math.max(edit?3:1,value.split('\n').length))} maxLength={edit?.field==='body'?1000000:20000} disabled={busy}
                    aria-label="متن پیام" placeholder={edit?label:attachment?'کپشن پیوست':'پیام بنویس…'} value={value}
                    className="chat-input min-h-11 min-w-0 flex-1 resize-none px-3 py-2.5 text-right text-sm leading-6"
                    onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey))void save();}}
                    onChange={e=>{if(edit)setEdited(e.target.value);else{setDraft(e.target.value);if(!attachment)uploaded.current=undefined}setError('')}}/>
            </div>
            {edit||text||attachment?<button type="submit" aria-label={edit?'ذخیره تغییرات':drawer?'ذخیره در کشو':'ذخیره در جعبه'} disabled={busy}
                className="btn-primary flex h-11 w-11 shrink-0 items-center justify-center !rounded-full !p-0 disabled:opacity-40">
                {edit?<Check size={20}/>:<Send className="-scale-x-100" size={19}/>}
            </button>:!selecting&&<Voice attach={attach} fail={setError}/>}
        </div>
    </form>;
}
