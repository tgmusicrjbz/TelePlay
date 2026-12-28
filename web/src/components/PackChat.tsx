import { useAppearance } from '../lib/appearance';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, Copy, FileText, Image, MoreVertical, Music, Pencil, Play, Search, Tag, X } from 'lucide-react';
import { canPreviewText, formatDuration, PackItem, TelegramFile } from '../lib/api';
import { extendChatGallery, openChatMedia, useChatMedia } from '../lib/chatMedia';
import ChatComposer, {type ChatEdit} from './ChatComposer';
import ChatProfile, {type ChatRoom} from './ChatProfile';
import { useVisibleTags } from './TagChips';
import { useChatTexts } from '../lib/useChatTexts';
import { useAppStore } from '../lib/store';
import { useCaptionFilter } from './TagChips';
import { MarkdownInline } from './MarkdownInline';

const day = new Intl.DateTimeFormat('fa-IR', {year:'numeric',month:'long',day:'numeric'});
const clock = new Intl.DateTimeFormat('fa-IR', {hour:'2-digit',minute:'2-digit'});
const normalize = (s:string) => s.toLowerCase().replace(/[يى]/g,'ی').replace(/ك/g,'ک')
    .replace(/[\u064b-\u065f]/g,'').replace(/[\s\u200c]+/g,' ').trim();

const pageSize=24;

interface ChatProps {
    pack:ChatRoom;
    drawer?:boolean;
    total?:number;
    historyLoading?:boolean;
    requestHistory?:(count:number)=>void;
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

export default function PackChat({pack,menu,thumbnail,selected,toggle,clearSelection,drawer=false,total,historyLoading=false,requestHistory,close,actions,onEditRoom,refresh}:ChatProps) {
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
    const {chatPaper,chatStyle,chatColor}=useAppearance(state=>state.prefs);
    const [override,setWallpaper]=useState(()=>localStorage.getItem(wallpaperKey));
    const wallpaper=override===null?chatPaper:override||'plain';
    const visibleTags=useVisibleTags();
    const dock=useRef<HTMLDivElement>(null);
    useLayoutEffect(()=>{
        useChatMedia.setState({dock:dock.current,files:[],queue:undefined});
        return ()=>useChatMedia.setState({dock:null,files:[],queue:undefined});
    },[]);
    const [query,setQuery] = useState('');
    const [limit,setLimit]=useState(pageSize);
    const beforePrepend=useRef<{height:number;top:number}>();
    const [away,setAway] = useState(false);
    const bottom = useRef(true);
    const list = useRef<HTMLDivElement>(null);
    const caption = useCaptionFilter();
    const needle=normalize(query);
    const filtered=Boolean(needle||tag||kind);
    const hasGallery=useChatMedia(state=>state.files.length>0);
    useEffect(()=>{
        // Keep a page ahead of scrolling. Only library-wide actions need all metadata.
        requestHistory?.(searchOpen||filtered||profile||hasGallery?Infinity:limit+pageSize);
    },[requestHistory,searchOpen,filtered,profile,hasGallery,limit]);
    const candidates=useMemo(()=>!kind&&!tag?pack.items:pack.items.filter(({file})=>
        (!kind||file.file_type===kind)&&(!tag||visibleTags(file.tags).includes(tag))
    ),[pack.items,kind,tag,visibleTags]);
    // Only a full-text search needs note bodies outside the displayed range.
    const requested=useMemo(()=>needle?candidates:filtered?candidates.slice(0,limit):candidates.slice(-limit),
        [candidates,needle,filtered,limit]);
    const {texts,loading:reading,failed,retry,save}=useChatTexts(requested);
    const loading=reading||historyLoading;
    const results=useMemo(()=>!needle?candidates:candidates.filter(({file,caption:custom})=>
        normalize([file.file_name,texts[file.id],caption(custom?.trim()||file.description),
            ...visibleTags(file.tags).map(t=>'#'+t)].join(' ')).includes(needle)
    ),[candidates,needle,texts,caption,visibleTags]);
    const visible=needle?results.slice(0,limit):requested;
    const messages=useMemo(()=>visible.map(item=>{
        const {file}=item;
        const time=new Date(item.added_at||file.created_at);
        const date=Number.isFinite(time.getTime())?day.format(time):'';
        const body=canPreviewText(file)?texts[file.id]:'';
        const note=caption(item.caption?.trim()||file.description)?.trim();
        const content=[body,note!==body?note:null].filter(Boolean).join('\n\n');
        return {item,content,date,time:date?clock.format(time):'',body,tags:visibleTags(file.tags)};
    }),[visible,texts,caption,visibleTags]);
    const tags=useMemo(()=>searchOpen?[...new Set(pack.items.flatMap(({file})=>visibleTags(file.tags)))]:[],
        [searchOpen,pack.items,visibleTags]);
    const gallery=useMemo(()=>results.filter(({file})=>['image','video','audio'].includes(file.file_type))
        .map(({file,caption})=>caption?{...file,_packCaption:caption}:file),[results]);
    const openedGallery=useRef<{files:TelegramFile[];type?:string}>();
    useEffect(()=>{
        const opened=openedGallery.current;
        if(!drawer||!opened||opened.files!==useChatMedia.getState().files)return;
        const previous=opened.files;
        const next=opened.type?pack.items.map(item=>item.file).filter(file=>file.file_type===opened.type):gallery;
        if(next.length<=previous.length)return;
        // An open gallery can gain older siblings as drawer pages arrive.
        if(previous.every((file,i)=>file.id===next[next.length-previous.length+i].id)){
            opened.files=next;
            extendChatGallery(next);
        }
    },[drawer,gallery,pack.items]);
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
            if(event.defaultPrevented||event.key!=='Escape'||profile||state.activeContextMenu||
               (state.previewFile&&!state.isPlayerMinimized)||(state.contentPreviewFile&&!state.isContentPreviewMinimized)||
               document.querySelector('[role="dialog"]'))return;
            if(selected)clearSelection?.();
            else if(edit)setEdit(undefined);
            else if(searchOpen)reset();
            else close();
        };
        window.addEventListener('keydown',onKey);
        return ()=>window.removeEventListener('keydown',onKey);
    },[close,edit,profile,searchOpen,selected,clearSelection]);
    const expand=()=>{
        const el=list.current;
        if(!el||visible.length>=results.length||beforePrepend.current)return;
        if(!filtered){
            bottom.current=false;
            beforePrepend.current={height:el.scrollHeight,top:el.scrollTop};
        }
        setLimit(n=>n+pageSize);
    };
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
        beforePrepend.current=undefined;
        setLimit(pageSize);
        if (filtered) list.current.scrollTop=0;
        else jump();
    },[needle,kind,tag,filtered]);
    useLayoutEffect(()=>{
        const before=beforePrepend.current;
        if(list.current&&before){
            list.current.scrollTop=before.top+list.current.scrollHeight-before.height;
            beforePrepend.current=undefined;
        }else if (!filtered && bottom.current) jump();
    },[filtered,messages]);

    function open(file:TelegramFile) {
        if(['image','video','audio'].includes(file.file_type)){
            openedGallery.current={files:gallery};
            openChatMedia(gallery.find(f=>f.id===file.id)??file,gallery);
        }
        else useAppStore.getState().setContentPreviewFile({...file,prefer_text_view:false});
    }
    async function copy(text:string) {
        try { await navigator.clipboard.writeText(text);useAppStore.getState().addToast('متن کپی شد.'); }
        catch { useAppStore.getState().addToast('کپی متن انجام نشد.','error'); }
    }
    const readOnly = localStorage.getItem('komod-active-workspace') && localStorage.getItem('komod-active-workspace-permission')==='read';
    const background=useMemo<React.CSSProperties & {'--bubble'?:string}>(()=>({
        backgroundImage:wallpaper.startsWith('data:image/jpeg;base64,')?'url('+JSON.stringify(wallpaper)+')':undefined,
        '--bubble':chatColor,
    }),[wallpaper,chatColor]);
    return <main dir="rtl" className="relative flex min-h-0 flex-1 flex-col bg-dark-950">
        {close&&<header className="shrink-0 bg-dark-900 pt-[env(safe-area-inset-top)]">
            <div className="mx-auto flex min-h-[76px] max-w-4xl items-center gap-1 px-2 py-3 sm:gap-3">
                <button className="btn-icon" aria-label="بازگشت از چت" onClick={close}><ArrowRight size={23}/></button>
                <button className="flex min-w-0 flex-1 items-center gap-2 text-right" onClick={()=>setProfile(true)}>
                    <span className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-full bg-primary-500/15 text-xl font-bold text-primary-200">
                        {pack.cover_url?<img className="h-full w-full object-cover" src={pack.cover_url} alt=""/>:pack.name?.[0]}
                    </span>
                    <span className="min-w-0"><strong dir="auto" className="block truncate text-right text-lg">{pack.name}</strong>
                    <small className="block text-xs text-dark-300">{(total??pack.items.length).toLocaleString('fa-IR')} مورد</small></span>
                </button>
                <button className="btn-icon" aria-label="جست‌وجو و تگ‌ها" aria-expanded={searchOpen} onClick={()=>searchOpen?reset():setSearchOpen(true)}><Search size={20}/></button>
                {actions}
            </div>
        </header>}
        <div ref={dock} className="relative shrink-0 bg-dark-900"/>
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
                {Object.entries({ '':'همه',video:'ویدیو',image:'عکس',audio:'صدا',text:'متن',document:'فایل'}).filter(([k])=>!k||pack.items.some(m=>m.file.file_type===k)).map(([k,name])=>
                    <button key={k} className="shrink-0 rounded-full px-3 py-2 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200" aria-pressed={kind===k} onClick={()=>setKind(k)}>{name}</button>)}
            </div>
            {(tags.length>0||tag)&&<div className="mx-auto mt-1 flex max-w-3xl items-center gap-1 overflow-x-auto text-sm">
                <Tag size={16} className="shrink-0 text-dark-300"/>
                {[...new Set(tag?[tag,...tags]:tags)].map(t=><button className="shrink-0 rounded-full px-3 py-2 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200" key={t} aria-pressed={tag===t} onClick={()=>setTag(tag===t?'':t)}>#{t}</button>)}
            </div>}
        </div>}
        {failed&&<button className="py-1 text-xs text-amber-300" onClick={retry}>بعضی متن‌ها بارگیری نشدند. تلاش دوباره</button>}
        <div ref={list} role="log" aria-label={drawer?'پیام‌های کشو':'پیام‌های جعبه'} data-paper={wallpaper.length<20?wallpaper:'custom'} data-style={chatStyle} style={background}
            className="chat-history min-h-0 flex-1 overflow-y-auto overscroll-contain bg-cover bg-center px-3 py-3"
            onScroll={e=>{
                const el=e.currentTarget;
                const remaining=el.scrollHeight-el.clientHeight-el.scrollTop;
                bottom.current=remaining<56;
                setAway(!bottom.current);
                if(filtered?remaining<200:el.scrollTop<200&&!bottom.current)expand();
            }}>
            {!filtered&&visible.length<results.length&&<button className="mx-auto block min-h-11 text-sm text-primary-200" onClick={expand}>پیام‌های قدیمی‌تر</button>}
            {!results.length&&!loading&&<p className="mx-auto mt-10 w-fit rounded-xl bg-dark-900 p-3 text-center text-sm text-dark-200">{filtered?'پیامی با این فیلترها پیدا نشد.':'هنوز پیامی اینجا نیست.'}</p>}
            <div className="chat-thread mx-auto flex max-w-3xl flex-col gap-2">
                {messages.map(({item,content,date,time,body,tags},i)=>{
                    const {file}=item;
                    const playable=file.file_type==='video'||file.file_type==='audio';
                    const isText=canPreviewText(file);
                    const visual=file.file_type==='image'||file.file_type==='video';
                    const Icon=file.file_type==='audio'?Music:visual?Image:FileText;
                    const sticker=/\.webp$/i.test(file.file_name);
                    return <div key={item.id}>
                        {date&&date!==messages[i-1]?.date&&<div className="mb-3 mt-2 text-center"><time className="rounded-full bg-dark-800 px-3 py-1 text-xs text-dark-200">{date}</time></div>}
                        <article data-selected={selected?.has(item.id)}
                            className="chat-message relative w-fit min-w-[10rem] max-w-[94%] rounded-2xl rounded-br-sm bg-dark-800 p-1 sm:max-w-[78%]"
                            onPointerDown={e=>{
                                cancelHold();
                                held.current=false;
                                if(!e.currentTarget.contains(e.target as Node)||e.button>0||e.isPrimary===false||
                                    (e.target as Element).closest('footer button,input,a'))return;
                                hold.current={x:e.clientX,y:e.clientY,timer:window.setTimeout(()=>{
                                    held.current=true;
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
                                    menu(item,e.clientX,e.clientY);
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
                            {content&&<div dir="auto" className="chat-body select-text whitespace-pre-wrap px-3 pt-2 text-[15px] leading-7 [overflow-wrap:anywhere]"><MarkdownInline content={content}/></div>}
                            {tags.length>0&&<div className="flex flex-wrap gap-2 px-3 pt-1">{tags.map(t=><button className="text-sm text-primary-200" key={t} onClick={()=>{setTag(t);setSearchOpen(true)}}>#{t}</button>)}</div>}
                            <footer className="flex flex-wrap items-center gap-0.5 px-1 text-xs text-dark-300">
                                {selected&&<input type="checkbox" className="mx-2 h-5 w-5 accent-primary-500" aria-label={'انتخاب '+file.file_name} checked={selected.has(item.id)} onChange={()=>toggle(item.id)}/>}
                                {!selected&&<>
                                    <button type="button" aria-haspopup="dialog" aria-label="گزینه‌های فایل" title="گزینه‌های فایل" onClick={e=>{
                                        const rect=e.currentTarget.getBoundingClientRect();
                                        menu(item,rect.left,rect.bottom);
                                    }}><MoreVertical size={18}/></button>
                                    {content&&<button type="button" title="کپی متن" aria-label="کپی متن" onClick={()=>void copy(content)}><Copy size={16}/></button>}
                                    {!readOnly&&<>
                                        <button type="button" title="ویرایش تگ‌ها" aria-label="ویرایش تگ‌ها" onClick={()=>setEdit({item,field:'tags',value:(file.tags||[]).join('، ')})}><Tag size={16}/></button>
                                        {isText&&typeof body==='string'&&<button type="button" title="ویرایش متن" aria-label="ویرایش متن" onClick={()=>setEdit({item,field:'body',value:body})}><FileText size={16}/></button>}
                                        <button type="button" title="ویرایش کپشن" aria-label="ویرایش کپشن" onClick={()=>setEdit({item,field:'caption',value:item.caption||file.description||''})}><Pencil size={16}/></button>
                                    </>}
                                </>}
                                <time dir="ltr" className="mr-auto px-1 tabular-nums">{time}</time>
                            </footer>
                        </article>
                    </div>;
                })}
                {filtered&&visible.length<results.length&&<button className="mx-auto min-h-11 text-sm text-primary-200" onClick={expand}>نتایج بیشتر</button>}
            </div>
        </div>
        {away&&!filtered&&<div className="relative h-0"><button type="button" className="btn-icon absolute bottom-3 left-4 rounded-full bg-dark-700 shadow-lg" onClick={jump} title="آخرین پیام"><ArrowDown size={18}/></button></div>}
        {!readOnly&&<div hidden={Boolean(selected)} className="shrink-0">
            <ChatComposer selecting={Boolean(selected)} pack={pack} drawer={drawer} edit={edit} onCancel={()=>setEdit(undefined)} onSaved={(changed,value)=>{
                if(changed?.field==='body'){
                    const id=changed.item.file.id;
                    save(id,value||'');
                    refresh?.(id,value);
                }else refresh?.();
                if(!changed){reset();jump()}
                setEdit(undefined);
            }}/>
        </div>}
        {profile&&<ChatProfile room={pack} drawer={drawer} close={()=>setProfile(false)} edit={readOnly?undefined:onEditRoom}
            wallpaper={override} choose={value=>{
                if(value===null)localStorage.removeItem(wallpaperKey);
                else localStorage.setItem(wallpaperKey,value);
                setWallpaper(value);
            }}
            loading={historyLoading} open={item=>{
                setProfile(false);
                const {file}=item;
                if(['image','video','audio'].includes(file.file_type)){
                    const group=pack.items.filter(entry=>entry.file.file_type===file.file_type)
                        .map(entry=>entry.caption?{...entry.file,_packCaption:entry.caption}:entry.file);
                    openedGallery.current={files:group,type:file.file_type};
                    openChatMedia(group.find(f=>f.id===file.id)??file,group);
                }else open(file);
            }}/>}
    </main>;
}
