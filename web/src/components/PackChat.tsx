import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, BookOpen, Copy, FileText, Image, MoreVertical, Paperclip, Play, Search, Send, X } from 'lucide-react';
import { api, canPreviewText, Pack, PackItem, TelegramFile, useAddPackItems, useUpdateFile, useUploadFile } from '../lib/api';
import { getOfflineText } from '../lib/offline';
import { useAppStore } from '../lib/store';
import { useCaptionFilter } from './TagChips';
import { MarkdownInline } from './MarkdownContent';

const day = new Intl.DateTimeFormat('fa-IR', {year:'numeric',month:'long',day:'numeric'});
const clock = new Intl.DateTimeFormat('fa-IR', {hour:'2-digit',minute:'2-digit'});
const normalize = (s:string) => s.toLowerCase().replace(/[يى]/g,'ی').replace(/ك/g,'ک')
    .replace(/[\u064b-\u065f]/g,'').replace(/[\s\u200c]+/g,' ').trim();

async function loadText(file:TelegramFile, signal:AbortSignal) {
    if (!navigator.onLine) {
        const cached = await getOfflineText(file.id);
        if (cached) return cached.content;
        throw new Error('offline');
    }
    return (await api.get<{content:string}>(`/files/${file.id}/text`, {signal})).data.content;
}

function Composer({pack,onSaved}:{pack:Pack;onSaved:()=>void}) {
    const [draft,setDraft] = useState('');
    const [attachment,setAttachment] = useState<File>();
    const [busy,setBusy] = useState(false);
    const [error,setError] = useState('');
    const uploaded = useRef<TelegramFile>();
    const picker = useRef<HTMLInputElement>(null);
    const upload = useUploadFile();
    const update = useUpdateFile();
    const add = useAddPackItems();
    const text = draft.trim();
    async function save() {
        if (busy || (!text && !attachment)) return;
        setBusy(true);
        setError('');
        try {
            // Keep a successful upload across retries if captioning or adding fails.
            const file = attachment ?? new File([text], 'یادداشت-' + Date.now() + '.md', {type:'text/markdown;charset=utf-8'});
            uploaded.current ??= await upload.mutateAsync({file,folderId:pack.parent_folder_id});
            const id = uploaded.current.id;
            if (attachment && text !== (uploaded.current.description || '')) {
                uploaded.current = await update.mutateAsync({id,description:text});
            }
            await add.mutateAsync({id:pack.id,fileIds:[id]});
            uploaded.current = undefined;
            setAttachment(undefined);
            setDraft('');
            onSaved();
        } catch {
            setError(uploaded.current ? 'فایل در کمد ذخیره شد. برای تکمیل پیام دوباره تلاش کن.' : 'ذخیره نشد. اتصال را بررسی کن و دوباره تلاش کن.');
        } finally { setBusy(false); }
    }
    return <form className="shrink-0 border-t border-white/10 bg-dark-900 px-3 py-2 pb-[max(.5rem,env(safe-area-inset-bottom))]"
        onSubmit={e=>{e.preventDefault();void save()}}>
        {error && <p role="alert" className="mb-2 text-xs text-red-300">{error}</p>}
        {attachment && <div className="mx-auto flex max-w-3xl items-center gap-2 text-xs text-primary-200">
            <Paperclip size={15}/><bdi className="min-w-0 flex-1 truncate">{attachment.name}</bdi>
            <button type="button" disabled={busy} aria-label="برداشتن پیوست" className="btn-icon" onClick={()=>{setAttachment(undefined);uploaded.current=undefined;setError('')}}><X size={16}/></button>
        </div>}
        <div className="mx-auto flex max-w-3xl items-end gap-2">
            <div className="flex min-h-11 min-w-0 flex-1 items-end rounded-3xl bg-dark-800 px-1 focus-within:ring-1 focus-within:ring-primary-400">
                <input hidden ref={picker} type="file" accept="image/*,video/*,audio/*" onChange={e=>{
                    const picked=e.target.files?.[0];
                    if (picked) {setAttachment(picked);uploaded.current=undefined;setError('')}
                    e.target.value='';
                }}/>
                <button type="button" disabled={busy} aria-label="افزودن پیوست" className="btn-icon h-11 w-11 shrink-0" onClick={()=>picker.current?.click()}><Paperclip size={19}/></button>
                <textarea dir="auto" rows={Math.min(4,draft.split('\n').length)} maxLength={20000} disabled={busy}
                    aria-label="متن پیام" placeholder={attachment?'کپشن پیوست':'پیام تازه در جعبه'} value={draft}
                    className="min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2 py-2.5 text-right text-sm leading-6 outline-none"
                    onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey))void save()}}
                    onChange={e=>{setDraft(e.target.value);if(!attachment)uploaded.current=undefined;setError('')}}/>
            </div>
            <button type="submit" aria-label="ذخیره در جعبه" disabled={busy||(!text&&!attachment)}
                className="btn-primary flex h-11 w-11 shrink-0 items-center justify-center !rounded-full !p-0 disabled:opacity-40">
                <Send className="-scale-x-100" size={19}/>
            </button>
        </div>
    </form>;
}

interface ChatProps {
    pack:Pack;
    menu:(item:PackItem,x:number,y:number)=>void;
    thumbnail:(file:TelegramFile)=>React.ReactNode;
    selected?:Set<number>;
    toggle:(id:number)=>void;
}

export default function PackChat({pack,menu,thumbnail,selected,toggle}:ChatProps) {
    const [query,setQuery] = useState('');
    const [texts,setTexts] = useState<Record<number,string|null>>({});
    const [retry,setRetry] = useState(0);
    const [away,setAway] = useState(false);
    const bottom = useRef(true);
    const list = useRef<HTMLDivElement>(null);
    const preview = useAppStore(state=>state.contentPreviewFile);
    const caption = useCaptionFilter();
    const loaded = useRef(new Map<number,string>());
    const files = useMemo(()=>pack.items.filter(item=>canPreviewText(item.file)),[pack.items]);
    useEffect(()=>{
        if(preview && canPreviewText(preview)) {
            loaded.current.delete(preview.id);
            return;
        }
        const controller = new AbortController();
        const pending = files.filter(({file})=>!loaded.current.has(file.id) || loaded.current.get(file.id)!==file.updated_at);
        async function worker() {
            while(pending.length && !controller.signal.aborted){
                const {file} = pending.pop()!;
                const value = await loadText(file,controller.signal).catch(()=>null);
                if (controller.signal.aborted) return;
                if(value!==null) loaded.current.set(file.id,file.updated_at);
                setTexts(current=>({...current,[file.id]:value}));
            }
        }
        for(let n=0;n<Math.min(3,files.length);n++) void worker();
        return ()=>controller.abort();
    },[files,retry,preview]);

    const messages = useMemo(()=>pack.items.map(item=>{
        const {file} = item;
        const time = new Date(item.added_at || file.created_at);
        const date = Number.isFinite(time.getTime()) ? day.format(time) : '';
        const body = canPreviewText(file) ? texts[file.id] : '';
        const note = caption(item.caption?.trim() || file.description)?.trim();
        const content = [body,note!==body?note:null].filter(Boolean).join('\n\n');
        return {item,content,date,time:date?clock.format(time):'',body,search:normalize(file.file_name+' '+content)};
    }),[pack.items,texts,caption]);
    const needle = normalize(query);
    const results = needle ? messages.filter(message=>message.search.includes(needle)) : messages;
    const loading = files.some(({file})=>texts[file.id]===undefined);
    const failed = files.some(({file})=>texts[file.id]===null);
    const jump = () => {
        if(list.current) list.current.scrollTop = list.current.scrollHeight;
        bottom.current = true;
        setAway(false);
    };
    useLayoutEffect(()=>{
        if (!list.current) return;
        if (needle) list.current.scrollTop=0;
        else jump();
    },[needle]);
    useLayoutEffect(()=>{
        if (!needle && bottom.current) jump();
    },[needle,messages]);

    function open(file:TelegramFile,read=false) {
        const store = useAppStore.getState();
        if(!read && (file.file_type==='video'||file.file_type==='audio')) store.startQueue([file]);
        else store.setContentPreviewFile({...file,prefer_text_view:read&&!canPreviewText(file)});
    }
    async function copy(text:string) {
        try { await navigator.clipboard.writeText(text);useAppStore.getState().addToast('متن کپی شد.'); }
        catch { useAppStore.getState().addToast('کپی متن انجام نشد.','error'); }
    }
    const readOnly = localStorage.getItem('komod-active-workspace') && localStorage.getItem('komod-active-workspace-permission')==='read';
    return <main dir="rtl" className="relative flex min-h-0 flex-1 flex-col bg-dark-950">
        <div className="bg-dark-900 px-3 pb-2 pt-2">
            <div className="mx-auto flex min-h-10 max-w-3xl items-center gap-2 rounded-xl bg-dark-800 px-3 focus-within:ring-1 focus-within:ring-primary-400">
                <Search size={17} className="text-dark-400"/>
                <input type="search" aria-label="جست‌وجو در پیام‌ها" placeholder="جست‌وجو در متن، کپشن و نام فایل" value={query}
                    onChange={e=>{setQuery(e.target.value);bottom.current=true}}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none"/>
                <span role="status" className="text-xs text-dark-300">{loading?'در حال خواندن…':results.length.toLocaleString('fa-IR')+(needle?' نتیجه':' پیام')}</span>
            </div>
            {failed&&<button className="mt-1 text-xs text-amber-300" onClick={()=>setRetry(n=>n+1)}>بعضی متن‌ها بارگیری نشدند. تلاش دوباره</button>}
        </div>
        <div ref={list} role="log" aria-label="پیام‌های جعبه" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3"
            onScroll={e=>{const el=e.currentTarget;bottom.current=el.scrollHeight-el.clientHeight-el.scrollTop<56;setAway(!bottom.current)}}>
            {!results.length&&!loading&&<p className="mt-10 text-center text-sm text-dark-300">{needle?'پیامی با این عبارت پیدا نشد.':'هنوز پیامی در این جعبه نیست.'}</p>}
            <div className="mx-auto flex max-w-3xl flex-col gap-2">
                {results.map(({item,content,date,time,body},i)=>{
                    const {file} = item;
                    const playable = file.file_type==='video'||file.file_type==='audio';
                    const isText = canPreviewText(file);
                    const MediaIcon = playable ? Play : file.file_type==='image'?Image:FileText;
                    return <div key={item.id}>
                        {date && date!==results[i-1]?.date && <div className="mb-3 mt-2 text-center"><time className="rounded-full bg-dark-800 px-3 py-1 text-xs text-dark-200">{date}</time></div>}
                        <article className="relative w-fit min-w-[10rem] max-w-[94%] rounded-2xl rounded-br-sm bg-dark-800 p-1 shadow-md sm:max-w-[78%]"
                            style={{backgroundImage:'linear-gradient(rgb(var(--primary-500) / .12),rgb(var(--primary-500) / .12))'}}>
                            {(!isText || !body) && <button type="button" className="flex w-full items-center gap-2 rounded-xl bg-black/15 p-1.5 text-right"
                                onClick={()=>open(file)}>
                                <span className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-primary-500/15 text-primary-100">
                                    {file.thumbnail_url||file.file_type==='image'?thumbnail(file):<MediaIcon size={20}/>}
                                    {playable&&file.thumbnail_url&&<Play className="absolute rounded-full bg-black/60 p-1 text-white" size={26}/>}
                                </span>
                                <span className="min-w-0 flex-1 pl-3"><bdi className="block truncate text-xs">{file.file_name}</bdi>
                                    <small className="mt-1 block text-primary-200">{playable?'پخش پیوست':file.file_type==='image'?'دیدن عکس':'باز کردن فایل'}</small>
                                </span>
                            </button>}
                            {content&&<div dir="auto" className="select-text whitespace-pre-wrap px-3 pt-2 text-[15px] leading-7 [overflow-wrap:anywhere]"><MarkdownInline content={content}/></div>}
                            <footer className="flex items-center gap-1 px-1 text-xs text-dark-300">
                                {selected&&<input type="checkbox" className="mx-2 h-5 w-5 accent-primary-500" aria-label={'انتخاب '+file.file_name} checked={selected.has(item.id)} onChange={()=>toggle(item.id)}/>}
                                <button className="btn-icon" title="گزینه‌های فایل" onClick={e=>menu(item,e.clientX,e.clientY)}><MoreVertical size={17}/></button>
                                {content&&<>
                                    <button className="btn-icon" title="کپی متن" onClick={()=>void copy(content)}><Copy size={15}/></button>
                                    <button className="btn-icon" title="خواندن متن" onClick={()=>open(file,true)}><BookOpen size={16}/></button>
                                </>}
                                <time dir="ltr" className="mr-auto px-1 tabular-nums">{time}</time>
                            </footer>
                        </article>
                    </div>;
                })}
            </div>
        </div>
        {away&&!needle&&<button type="button" className="btn-icon absolute bottom-24 left-4 rounded-full bg-dark-700 shadow-lg" onClick={jump} title="آخرین پیام"><ArrowDown size={18}/></button>}
        {!readOnly&&<div hidden={Boolean(selected)} className="shrink-0">
            <Composer pack={pack} onSaved={()=>{setQuery('');jump()}}/>
        </div>}
    </main>;
}
