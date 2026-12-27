import CabinetPopover from './CabinetPopover';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, CheckSquare, Copy, FileText, Image, MoreVertical, Music, Pencil, Play, Search, Tag, X } from 'lucide-react';
import { api, canPreviewText, formatDuration, PackItem, TelegramFile } from '../lib/api';
import { openChatMedia, useChatMedia } from '../lib/chatMedia';
import ChatComposer, {type ChatEdit} from './ChatComposer';
import ChatProfile, {type ChatRoom} from './ChatProfile';
import { useVisibleTags } from './TagChips';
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

interface ChatProps {
    pack:ChatRoom;
    drawer?:boolean;
    close?:()=>void;
    actions?:React.ReactNode;
    onEditRoom?:()=>void;
    refresh?:(id?:number,body?:string)=>void;
    menu:(item:PackItem,x:number,y:number)=>void;
    thumbnail:(file:TelegramFile)=>React.ReactNode;
    selected?:Set<number>;
    toggle:(id:number)=>void;
    clearSelection?:()=>void;
}

export default function PackChat({pack,menu,thumbnail,selected,toggle,clearSelection,drawer=false,close,actions,onEditRoom,refresh}:ChatProps) {
    const [options,setOptions]=useState<{anchor:HTMLElement;id:number}>();
    const hold=useRef<{timer:number;x:number;y:number}>();
    const held=useRef(false);
    function cancelHold(){
        clearTimeout(hold.current?.timer);
        hold.current=undefined;
    }
    useEffect(()=>cancelHold,[]);
    const [edit,setEdit]=useState<ChatEdit>();
    const [searchOpen,setSearchOpen]=useState(!close);
    const [tag,setTag]=useState('');
    const [kind,setKind]=useState('');
    const [profile,setProfile]=useState(false);
    const wallpaperKey=['komod-wallpaper',localStorage.getItem('komod-current-account'),localStorage.getItem('komod-active-workspace'),drawer?'drawer':'pack',pack.id].join(':');
    const [wallpaper,setWallpaper]=useState(()=>localStorage.getItem(wallpaperKey)||'');
    const visibleTags=useVisibleTags();
    const dock=useRef<HTMLDivElement>(null);
    useLayoutEffect(()=>{
        useChatMedia.setState({dock:dock.current,files:[]});
        return ()=>useChatMedia.setState({dock:null,files:[]});
    },[]);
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
        const tags=visibleTags(file.tags);
        return {item,content,date,time:date?clock.format(time):'',body,tags,search:normalize([file.file_name,content,...tags.map(t=>'#'+t)].join(' '))};
    }),[pack.items,texts,caption,visibleTags]);
    const needle=normalize(query);
    const tags=[...new Set(messages.flatMap(message=>message.tags))];
    const results=messages.filter(m=>(!needle||m.search.includes(needle))&&(!tag||m.tags.includes(tag))&&(!kind||m.item.file.file_type===kind));
    const gallery=results.filter(m=>['image','video','audio'].includes(m.item.file.file_type)).map(({item})=>item.caption?{...item.file,_packCaption:item.caption}:item.file);
    const filtered=Boolean(needle||tag||kind);
    useEffect(()=>{
        // An inline pack player can minimize directly into a newly mounted chat.
        const store=useAppStore.getState();
        if(store.isPlayerMinimized&&!useChatMedia.getState().files.length&&pack.items.some(item=>item.file.id===store.previewFile?.id)){
            useChatMedia.setState({files:pack.items.filter(({file})=>['video','audio','image'].includes(file.file_type)).map(({file,caption})=>caption?{...file,_packCaption:caption}:file)});
        }
    },[pack.items]);
    const reset=()=>{setQuery('');setTag('');setKind('');setSearchOpen(false)};
    useEffect(()=>{
        if(!close)return;
        const onKey=(event:KeyboardEvent)=>{
            const state=useAppStore.getState();
            if(event.defaultPrevented||event.key!=='Escape'||options||profile||state.activeContextMenu||
               (state.previewFile&&!state.isPlayerMinimized)||(state.contentPreviewFile&&!state.isContentPreviewMinimized)||
               document.querySelector('[role="dialog"]'))return;
            if(selected)clearSelection?.();
            else if(edit)setEdit(undefined);
            else if(searchOpen)reset();
            else close();
        };
        window.addEventListener('keydown',onKey);
        return ()=>window.removeEventListener('keydown',onKey);
    },[close,options,edit,profile,searchOpen,selected,clearSelection]);
    const loading = files.some(({file})=>texts[file.id]===undefined);
    const failed = files.some(({file})=>texts[file.id]===null);
    const jump = () => {
        if(list.current) list.current.scrollTop = list.current.scrollHeight;
        bottom.current = true;
        setAway(false);
    };
    useLayoutEffect(()=>{
        if(!list.current||!window.ResizeObserver)return;
        const observer=new ResizeObserver(()=>{if(bottom.current&&!filtered)jump()});
        observer.observe(list.current);
        return ()=>observer.disconnect();
    },[filtered]);
    useLayoutEffect(()=>{
        if (!list.current) return;
        if (filtered) list.current.scrollTop=0;
        else jump();
    },[needle,kind,tag,filtered]);
    useLayoutEffect(()=>{
        if (!filtered && bottom.current) jump();
    },[filtered,messages]);

    function open(file:TelegramFile) {
        if(['image','video','audio'].includes(file.file_type))openChatMedia(gallery.find(f=>f.id===file.id)??file,gallery);
        else useAppStore.getState().setContentPreviewFile({...file,prefer_text_view:false});
    }
    async function copy(text:string) {
        try { await navigator.clipboard.writeText(text);useAppStore.getState().addToast('متن کپی شد.'); }
        catch { useAppStore.getState().addToast('کپی متن انجام نشد.','error'); }
    }
    const readOnly = localStorage.getItem('komod-active-workspace') && localStorage.getItem('komod-active-workspace-permission')==='read';
    const background=wallpaper.startsWith('data:image/jpeg;base64,')?{backgroundImage:'url('+JSON.stringify(wallpaper)+')'}:{};
    return <main dir="rtl" className="relative flex min-h-0 flex-1 flex-col bg-dark-950">
        {close&&<header className="shrink-0 bg-dark-900 pt-[env(safe-area-inset-top)]">
            <div className="mx-auto flex max-w-4xl items-center gap-1 p-2">
                <button className="btn-icon" aria-label="بستن چت" onClick={close}><X size={20}/></button>
                <button className="flex min-w-0 flex-1 items-center gap-2 text-right" onClick={()=>setProfile(true)}>
                    <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-full bg-primary-500/15 font-bold text-primary-200">
                        {pack.cover_url?<img className="h-full w-full object-cover" src={pack.cover_url} alt=""/>:pack.name?.[0]}
                    </span>
                    <span className="min-w-0"><strong dir="auto" className="block truncate text-right">{pack.name}</strong>
                    <small className="block text-xs text-dark-300">{messages.length.toLocaleString('fa-IR')} مورد</small></span>
                </button>
                <button className="btn-icon" aria-label="جست‌وجو و تگ‌ها" aria-expanded={searchOpen} onClick={()=>searchOpen?reset():setSearchOpen(true)}><Search size={20}/></button>
                {actions}
            </div>
        </header>}
        <div ref={dock} className="shrink-0"/>
        {searchOpen&&<div className="shrink-0 bg-dark-900 px-3 pb-2">
            <div className="mx-auto flex min-h-11 max-w-3xl items-center gap-2 rounded-2xl bg-dark-800 px-3 focus-within:ring-1 focus-within:ring-primary-400">
                <Search size={17} className="text-dark-300"/>
                <input autoFocus={Boolean(close)} type="search" aria-label="جست‌وجو در پیام‌ها" placeholder="متن، کپشن، نام فایل یا تگ" value={query}
                    onChange={e=>setQuery(e.target.value)}
                    className="chat-input min-w-0 flex-1 text-sm"/>
                <span role="status" className="text-xs text-dark-300">{loading?'در حال خواندن…':results.length.toLocaleString('fa-IR')+(filtered?' نتیجه':' پیام')}</span>
                <button aria-label="بستن جست‌وجو" onClick={reset} className="btn-icon"><X size={17}/></button>
            </div>
            <div className="mx-auto mt-2 flex max-w-3xl gap-1 overflow-x-auto text-sm">
                {Object.entries({ '':'همه',video:'ویدیو',image:'عکس',audio:'صدا',text:'متن',document:'فایل'}).filter(([k])=>!k||messages.some(m=>m.item.file.file_type===k)).map(([k,name])=>
                    <button key={k} className="shrink-0 rounded-full px-3 py-2 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200" aria-pressed={kind===k} onClick={()=>setKind(k)}>{name}</button>)}
            </div>
            {(tags.length>0||tag)&&<div className="mx-auto mt-1 flex max-w-3xl items-center gap-1 overflow-x-auto text-sm">
                <Tag size={16} className="shrink-0 text-dark-300"/>
                {[...new Set(tag?[tag,...tags]:tags)].map(t=><button className="shrink-0 rounded-full px-3 py-2 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200" key={t} aria-pressed={tag===t} onClick={()=>setTag(tag===t?'':t)}>#{t}</button>)}
            </div>}
        </div>}
        {failed&&<button className="py-1 text-xs text-amber-300" onClick={()=>setRetry(n=>n+1)}>بعضی متن‌ها بارگیری نشدند. تلاش دوباره</button>}
        <div ref={list} role="log" aria-label={drawer?'پیام‌های کشو':'پیام‌های جعبه'} data-paper={wallpaper.length<20?wallpaper:'custom'} style={background}
            className="chat-history min-h-0 flex-1 overflow-y-auto overscroll-contain bg-cover bg-center px-3 py-3"
            onScroll={e=>{const el=e.currentTarget;bottom.current=el.scrollHeight-el.clientHeight-el.scrollTop<56;setAway(!bottom.current)}}>
            {!results.length&&!loading&&<p className="mx-auto mt-10 w-fit rounded-xl bg-dark-900 p-3 text-center text-sm text-dark-200">{filtered?'پیامی با این فیلترها پیدا نشد.':'هنوز پیامی اینجا نیست.'}</p>}
            <div className="mx-auto flex max-w-3xl flex-col gap-2">
                {results.map(({item,content,date,time,body,tags},i)=>{
                    const {file}=item;
                    const playable=file.file_type==='video'||file.file_type==='audio';
                    const isText=canPreviewText(file);
                    const visual=file.file_type==='image'||file.file_type==='video';
                    const Icon=file.file_type==='audio'?Music:visual?Image:FileText;
                    const sticker=/\.webp$/i.test(file.file_name);
                    return <div key={item.id}>
                        {date&&date!==results[i-1]?.date&&<div className="mb-3 mt-2 text-center"><time className="rounded-full bg-dark-800 px-3 py-1 text-xs text-dark-200">{date}</time></div>}
                        <article data-selected={selected?.has(item.id)}
                            className="chat-message relative w-fit min-w-[10rem] max-w-[94%] rounded-2xl rounded-br-sm bg-dark-800 p-1 sm:max-w-[78%]"
                            onPointerDown={e=>{
                                cancelHold();
                                held.current=false;
                                if(!e.currentTarget.contains(e.target as Node)||e.button>0||e.isPrimary===false||
                                    (e.target as Element).closest('footer button,input,a'))return;
                                hold.current={x:e.clientX,y:e.clientY,timer:window.setTimeout(()=>{
                                    held.current=true;
                                    setOptions(undefined);
                                    window.getSelection()?.removeAllRanges();
                                    toggle(item.id);
                                },460)};
                            }}
                            onPointerMove={e=>{
                                const point=hold.current;
                                if(point&&Math.hypot(e.clientX-point.x,e.clientY-point.y)>10)cancelHold();
                            }}
                            onPointerLeave={cancelHold} onPointerUp={cancelHold} onPointerCancel={cancelHold}
                            onContextMenu={e=>{if(held.current||hold.current)e.preventDefault()}}
                            onClickCapture={e=>{
                                const target=e.target as Element;
                                if(!e.currentTarget.contains(target))return;
                                if(held.current||selected){
                                    e.preventDefault();e.stopPropagation();
                                    if(!held.current)toggle(item.id);
                                    held.current=false;
                                }else if(!target.closest('a,button,input')&&!window.getSelection()?.toString()){
                                    const anchor=e.currentTarget.querySelector<HTMLButtonElement>('[aria-haspopup]');
                                    if(anchor)setOptions({anchor,id:item.id});
                                }
                            }}>
                            {(!isText||!body)&&<button type="button" className={visual?'relative block max-w-full overflow-hidden rounded-xl':'flex w-full items-center gap-2 rounded-xl p-1.5 text-right'} onClick={()=>open(file)}>
                                <span className={visual?'relative grid max-w-full place-items-center overflow-hidden bg-dark-950/40 '+(sticker?'h-40 w-40':'h-[clamp(10rem,32dvh,21rem)] w-[min(78vw,26rem)]'):'relative grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-xl bg-primary-500/15 text-primary-100'}>
                                    {visual||playable||file.thumbnail_url?thumbnail(file):<Icon size={22}/>}
                                    {playable&&<Play className="absolute rounded-full bg-black/60 p-2 text-white" size={visual?44:34} fill="currentColor"/>}
                                    {visual&&file.duration?<bdi dir="ltr" className="absolute left-2 top-2 rounded-md bg-black/65 px-2 text-xs text-white">{formatDuration(file.duration)}</bdi>:null}
                                </span>
                                <span className={visual?'sr-only':'min-w-0 flex-1 pl-3'}><bdi className="block truncate text-sm">{file.file_name}</bdi>
                                    <small className="mt-1 block text-primary-200">{playable?file.artist||'پخش پیوست':file.file_type==='image'?'دیدن عکس':'باز کردن فایل'}</small>
                                </span>
                            </button>}
                            {content&&<div dir="auto" className="select-text whitespace-pre-wrap px-3 pt-2 text-[15px] leading-7 [overflow-wrap:anywhere]"><MarkdownInline content={content}/></div>}
                            {tags.length>0&&<div className="flex flex-wrap gap-2 px-3 pt-1">{tags.map(t=><button className="text-sm text-primary-200" key={t} onClick={()=>{setTag(t);setSearchOpen(true)}}>#{t}</button>)}</div>}
                            <footer className="flex items-center gap-0.5 px-1 text-xs text-dark-300">
                                {selected&&<input type="checkbox" className="mx-2 h-5 w-5 accent-primary-500" aria-label={'انتخاب '+file.file_name} checked={selected.has(item.id)} onChange={()=>toggle(item.id)}/>}
                                {!selected&&<button className="btn-icon" aria-haspopup="dialog" title="گزینه‌های پیام" onClick={e=>setOptions({anchor:e.currentTarget,id:item.id})}><MoreVertical size={17}/></button>}
                                {!readOnly&&!selected&&(!isText||typeof body==='string')&&<button className="btn-icon" title={isText?'ویرایش متن':'ویرایش کپشن'} onClick={()=>setEdit({item,field:isText?'body':'caption',value:isText?body||'':item.caption||file.description||''})}><Pencil size={16}/></button>}
                                {options?.id===item.id&&<CabinetPopover compact anchor={options.anchor} label="گزینه‌های پیام" onClose={()=>setOptions(undefined)}>
                                    <div className="[&>button]:w-full" onClick={()=>setOptions(undefined)}>
                                        <button className="context-menu-item" onClick={()=>toggle(item.id)}><CheckSquare size={17}/>انتخاب پیام</button>
                                        {content&&<button className="context-menu-item" onClick={()=>void copy(content)}><Copy size={17}/>کپی متن</button>}
                                        {!readOnly&&!selected&&<>
                                            {isText&&<button className="context-menu-item" onClick={()=>setEdit({item,field:'caption',value:item.caption||file.description||''})}><Pencil size={17}/>ویرایش کپشن</button>}
                                            <button className="context-menu-item" onClick={()=>setEdit({item,field:'tags',value:(file.tags||[]).join('، ')})}><Tag size={17}/>ویرایش تگ‌ها</button>
                                        </>}
                                        <button className="context-menu-item" onClick={e=>menu(item,e.clientX,e.clientY)}><FileText size={17}/>گزینه‌های فایل</button>
                                    </div>
                                </CabinetPopover>}
                                <time dir="ltr" className="mr-auto px-1 tabular-nums">{time}</time>
                            </footer>
                        </article>
                    </div>;
                })}
            </div>
        </div>
        {away&&!filtered&&<div className="relative h-0"><button type="button" className="btn-icon absolute bottom-3 left-4 rounded-full bg-dark-700 shadow-lg" onClick={jump} title="آخرین پیام"><ArrowDown size={18}/></button></div>}
        {!readOnly&&<div hidden={Boolean(selected)} className="shrink-0">
            <ChatComposer selecting={Boolean(selected)} pack={pack} drawer={drawer} edit={edit} onCancel={()=>setEdit(undefined)} onSaved={(changed,value)=>{
                if(changed?.field==='body'){
                    const id=changed.item.file.id;
                    setTexts(current=>({...current,[id]:value||''}));
                    refresh?.(id,value);
                }else refresh?.();
                if(!changed){reset();jump()}
                setEdit(undefined);
            }}/>
        </div>}
        {profile&&<ChatProfile room={pack} drawer={drawer} close={()=>setProfile(false)} edit={readOnly?undefined:onEditRoom}
            wallpaper={wallpaper} choose={value=>{localStorage.setItem(wallpaperKey,value);setWallpaper(value)}}
            filter={key=>{reset();setKind(key);setSearchOpen(true);setProfile(false)}}/>}
    </main>;
}
