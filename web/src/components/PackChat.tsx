import './chat.css';
import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { useTouchSwipe } from './useTouchSwipe';
import { chatUrl } from './ChatThumbnail';
import { useAppearance } from '../lib/appearance';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, Boxes, ChevronLeft, Copy, FileText, Image, MoreVertical, Music, Pencil, Play, Search, Tag, X } from 'lucide-react';
import { api, canPreviewText, formatDuration, PackItem, PackSummary, TelegramFile } from '../lib/api';
import { extendChatGallery, openChatMedia, useChatMedia } from '../lib/chatMedia';
import ChatComposer, {type ChatEdit} from './ChatComposer';
import ChatProfile, {type ChatRoom} from './ChatProfile';
import { useVisibleTags } from './TagChips';
import { useChatTexts } from '../lib/useChatTexts';
import { useAppStore } from '../lib/store';
import { useCaptionFilter } from './TagChips';
import ChatBody from './ChatBody';

const day = new Intl.DateTimeFormat('fa-IR', {year:'numeric',month:'long',day:'numeric'});
const clock = new Intl.DateTimeFormat('fa-IR', {hour:'2-digit',minute:'2-digit'});
const normalize = (s:string) => s.toLowerCase().replace(/[يى]/g,'ی').replace(/ك/g,'ک')
    .replace(/[\u064b-\u065f]/g,'').replace(/[\s\u200c]+/g,' ').trim();

const pageSize=24;

interface ChatProps {
    pack:ChatRoom;
    drawer?:boolean;
    boxes?:PackSummary[];
    openBox?:(id:number)=>void;
    suspended?:boolean;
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
    selectMany?:(ids:Set<number>)=>void;
    clearSelection?:()=>void;
}

function matchesWords(query:string, content:string) {
    const normalized = normalize(content);
    return query.split(/[\s،,]+/).every(word=>normalized.includes(word));
}

export default function PackChat({pack:room,boxes,openBox,suspended,menu,thumbnail,selected,toggle,selectMany,clearSelection,drawer=false,total,historyLoading=false,requestHistory,close,actions,onEditRoom,refresh}:ChatProps) {
    // Keep edits visible even if older history pages finish loading during a save.
    // Failed mutations drop out of this overlay without overwriting later edits.
    const pending = useMutationState({
        filters:{mutationKey:['edit-file'],status:'pending'},
        select:mutation=>mutation.state.variables as Partial<TelegramFile>,
    });
    const pack=useMemo(()=>{
        if(!pending.length)return room;
        const changes=new Map<number,Partial<TelegramFile>>();
        for(const edit of pending)if(edit.id)changes.set(edit.id,{...changes.get(edit.id),...edit});
        return {...room,items:room.items.map(item=>changes.has(item.file.id)
            ? {...item,file:{...item.file,...changes.get(item.file.id)}} : item)};
    },[room,pending]);
    const hold=useRef<{timer:number;x:number;y:number}>();
    const held=useRef(false);
    function cancelHold(){
        clearTimeout(hold.current?.timer);
        hold.current=undefined;
    }
    useEffect(()=>cancelHold,[]);
    const [edit,setEdit]=useState<ChatEdit>();
    const [searchOpen,setSearchOpen]=useState(!close);
    const [tag,setTag]=useState<string[]>([]);
    const [kind,setKind]=useState<string[]>([]);
    const toggleFilter=(values:string[],value:string)=>values.includes(value)
        ?values.filter(item=>item!==value):[...values,value];
    const [profile,setProfile]=useState(false);
    const messageSwipe = useTouchSwipe({
        left: selected || suspended ? undefined : node => {
            if (held.current) return;
            const item = pack.items.find(entry => entry.id === Number(node.dataset.messageId));
            if (!item) return;
            const button = node.querySelector('footer button[aria-haspopup]');
            const rect = (button ?? node).getBoundingClientRect();
            menu(item, rect.left, rect.bottom);
        },
    }, '[data-message-id]');
    const wallpaperKey=['komod-wallpaper',localStorage.getItem('komod-current-account'),localStorage.getItem('komod-active-workspace'),drawer?'drawer':'pack',pack.id].join(':');
    const {chatPaper,chatStyle,chatColor}=useAppearance(state=>state.prefs);
    const [override,setWallpaper]=useState(()=>localStorage.getItem(wallpaperKey));
    const wallpaper=override===null?chatPaper:override||'plain';
    const visibleTags=useVisibleTags();
    const dock=useRef<HTMLDivElement>(null);
    useLayoutEffect(()=>{
        if(suspended)return;
        useChatMedia.setState({dock:dock.current,files:[],queue:undefined});
        return ()=>useChatMedia.setState({dock:null,files:[],queue:undefined});
    },[suspended]);
    const [query,setQuery] = useState('');
    const [newer,setNewer]=useState(0);
    const locateTarget=useRef<string>();
    const [highlight,setHighlight]=useState('');
    useEffect(()=>{
        if(!highlight)return;
        const timer=setTimeout(()=>setHighlight(''),2300);
        return ()=>clearTimeout(timer);
    },[highlight]);
    const [limit,setLimit]=useState(pageSize);
    const beforePrepend=useRef<{height:number;top:number}>();
    const [away,setAway] = useState(false);
    const bottom = useRef(true);
    const list = useRef<HTMLDivElement>(null);
    const caption = useCaptionFilter();
    const needle=normalize(query);
    const filtered=Boolean(needle||tag.length||kind.length);
    const hasGallery=useChatMedia(state=>state.files.length>0);
    useEffect(()=>{
        // Keep a page ahead of scrolling. Only library-wide actions need all metadata.
        requestHistory?.(searchOpen||filtered||profile||hasGallery?Infinity:limit+pageSize);
    },[requestHistory,searchOpen,filtered,profile,hasGallery,limit]);
    const candidates=useMemo(()=>!kind.length&&!tag.length?pack.items:pack.items.filter(({file})=>
        (!kind.length||kind.includes(file.file_type))&&tag.every(t=>visibleTags(file.tags).includes(t))
    ),[pack.items,kind,tag,visibleTags]);
    // Merge the metadata before paging so a jump into old history only loads nearby notes.
    const history=useMemo(()=>{
        if(!boxes?.length)return pack.items;
        const rows=[...pack.items,...boxes];
        const time=(row:PackItem|PackSummary)=>Date.parse('file' in row?row.added_at||row.file.created_at:row.created_at);
        return rows.sort((a,b)=>time(a)-time(b));
    },[pack.items,boxes]);
    const page=useMemo(()=>history.slice(Math.max(0,history.length-newer-limit),history.length-newer),[history,limit,newer]);
    const requested=useMemo(()=>needle?candidates:filtered?candidates.slice(0,limit):page.filter((row):row is PackItem=>'file' in row),
        [candidates,needle,filtered,limit,page]);
    const {texts:committed,loading:reading,failed,retry,save}=useChatTexts(requested);
    const client=useQueryClient();
    const editNote=useMutation({
        mutationKey:['edit-chat-note'],
        scope:{id:'chat-note-'+(drawer?'drawer':'pack')+pack.id},
        mutationFn:async({id,content}:{id:number;content:string})=>
            (await api.patch<{content:string}>('/files/'+id+'/text',{content})).data.content,
        onSuccess:(content,{id})=>{
            save(id,content);
            refresh?.(id,content);
            void client.invalidateQueries({queryKey:['files']});
            if(!drawer)void client.invalidateQueries({queryKey:['packs','detail',pack.id]});
        },
        onError:()=>useAppStore.getState().addToast('ویرایش متن ذخیره نشد. دوباره تلاش کن.','error'),
    });
    const edits=useMutationState({
        filters:{mutationKey:['edit-chat-note'],status:'pending'},
        select:mutation=>mutation.state.variables as {id:number;content:string},
    });
    const texts=useMemo(()=>edits.length
        ? {...committed,...Object.fromEntries(edits.map(item=>[item.id,item.content]))}
        : committed,[committed,edits]);
    const loading=reading||historyLoading;
    const results=useMemo(()=>!needle?candidates:candidates.filter(({file,caption:custom})=>
        matchesWords(needle,[file.file_name,texts[file.id],caption(custom?.trim()||file.description),
            ...visibleTags(file.tags).map(t=>'#'+t)].join(' '))
    ),[candidates,needle,texts,caption,visibleTags]);
    const matchingBoxes=useMemo(()=>tag.length||(kind.length&&!kind.includes('box'))?[]:(boxes||[]).filter(box=>
        !needle||matchesWords(needle,[box.name,caption(box.description)].join(' '))
    ),[boxes,needle,tag,kind,caption]);
    const count=results.length+matchingBoxes.length;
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
    const timeline=useMemo(()=>{
        const visibleBoxes=filtered?matchingBoxes:page.filter((row):row is PackSummary=>!('file' in row));
        if(!visibleBoxes.length)return messages;
        const cards=visibleBoxes.map(box=>{
            const created=new Date(box.created_at);
            const valid=Number.isFinite(created.getTime());
            return {box,date:valid?day.format(created):'',time:valid?clock.format(created):''};
        });
        const rows=[...messages,...cards];
        const timestamp=(row:typeof rows[number])=>Date.parse('box' in row?row.box.created_at:row.item.added_at||row.item.file.created_at);
        rows.sort((a,b)=>timestamp(a)-timestamp(b));
        return filtered?rows.slice(0,limit):rows.slice(-limit);
    },[matchingBoxes,messages,filtered,limit,page]);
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
    const reset=()=>{setQuery('');setTag([]);setKind([]);setSearchOpen(false)};
    useEffect(()=>{
        if(!close||suspended)return;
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
    },[close,suspended,edit,profile,searchOpen,selected,clearSelection]);
    const expand=()=>{
        const el=list.current;
        if(!el||timeline.length+newer>=count||beforePrepend.current)return;
        if(!filtered){
            bottom.current=false;
            beforePrepend.current={height:el.scrollHeight,top:el.scrollTop};
        }
        setLimit(n=>n+pageSize);
    };
    function locate(id:number,box:boolean){
        const index=history.findIndex(row=>row.id===id&&('file' in row)!==box);
        if(index<0)return;
        const key=(box?'box-':'item-')+id;
        locateTarget.current=key;
        bottom.current=false;
        const end=Math.min(history.length,Math.max(pageSize,index+pageSize/2));
        setNewer(history.length-end);
        setLimit(pageSize);
        setAway(true);
        setProfile(false);
        reset();
    }
    const jump = () => {
        if(newer){setNewer(0);setLimit(pageSize)}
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
        if(locateTarget.current)return;
        setNewer(0);
        setLimit(pageSize);
        if (filtered) list.current.scrollTop=0;
        else jump();
    },[needle,kind,tag,filtered]);
    useLayoutEffect(()=>{
        const key=locateTarget.current;
        const el=list.current;
        if(el&&key){
            const node=el.querySelector<HTMLElement>('[data-chat-entry="'+key+'"]');
            locateTarget.current=undefined;
            if(node){
                const rect=node.getBoundingClientRect();
                el.scrollTop+=rect.top-el.getBoundingClientRect().top-Math.max(8,(el.clientHeight-rect.height)/2);
                setHighlight(key);
                return;
            }
        }
        const before=beforePrepend.current;
        if(list.current&&before){
            list.current.scrollTop=before.top+list.current.scrollHeight-before.height;
            beforePrepend.current=undefined;
        }else if (!filtered && bottom.current) jump();
    },[filtered,timeline,profile]);

    function showNewer(){
        const added=Math.min(pageSize,newer);
        setLimit(n=>n+added);
        setNewer(n=>n-added);
    }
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
        {close&&!selected&&<header className="shrink-0 bg-dark-900 pt-[env(safe-area-inset-top)]">
            <div className="mx-auto flex min-h-[76px] max-w-4xl items-center gap-1 px-2 py-3 sm:gap-3">
                <button className="btn-icon" aria-label="بازگشت از چت" onClick={close}><ArrowRight size={23}/></button>
                <button className="flex min-w-0 flex-1 items-center gap-2 text-right" onClick={()=>setProfile(true)}>
                    <span className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-full bg-primary-500/15 text-xl font-bold text-primary-200">
                        {pack.cover_url?<img className="h-full w-full object-cover" src={pack.cover_url} alt=""/>:pack.name?.[0]}
                    </span>
                    <span className="min-w-0"><strong dir="auto" className="block truncate text-right text-lg">{pack.name}</strong>
                    <small className="block text-xs text-dark-300">{((total??pack.items.length)+(boxes?.length||0)).toLocaleString('fa-IR')} مورد</small></span>
                </button>
                <button className="btn-icon" aria-label="جست‌وجو و تگ‌ها" aria-expanded={searchOpen} onClick={()=>searchOpen?reset():setSearchOpen(true)}><Search size={20}/></button>
                {actions}
            </div>
        </header>}
        <div ref={dock} className="relative shrink-0 bg-dark-900"/>
        {searchOpen&&!selected&&<div className="shrink-0 bg-dark-900 px-3 pb-2">
            <div className="mx-auto flex min-h-11 max-w-3xl items-center gap-2 rounded-2xl bg-dark-800 px-3 focus-within:ring-1 focus-within:ring-primary-400">
                <Search size={17} className="text-dark-300"/>
                <input autoFocus={Boolean(close)} type="search" aria-label="جست‌وجو در پیام‌ها" placeholder="کلمه‌ها، نام فایل یا کپشن" value={query}
                    onChange={e=>setQuery(e.target.value)}
                    className="chat-input min-w-0 flex-1 text-sm"/>
                <span role="status" className="text-xs text-dark-300">{loading?'در حال خواندن…':count.toLocaleString('fa-IR')+(filtered?' نتیجه':' پیام')}</span>
                <button aria-label="بستن جست‌وجو" onClick={reset} className="btn-icon"><X size={17}/></button>
            </div>
            <div className="mx-auto mt-2 flex max-w-3xl gap-1 overflow-x-auto text-sm">
                {Object.entries({ '':'همه',video:'ویدیو',image:'عکس',audio:'صدا',text:'متن',document:'فایل',box:'جعبه'}).filter(([k])=>!k||(k==='box'&&boxes?.length)||pack.items.some(m=>m.file.file_type===k)).map(([k,name])=>
                    <button key={k} className="shrink-0 rounded-full px-3 py-2 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200" aria-pressed={k?kind.includes(k):!kind.length} onClick={()=>setKind(k?toggleFilter(kind,k):[])}>{name}</button>)}
            </div>
            {(tags.length>0||filtered)&&<div className="mx-auto mt-1 flex max-w-3xl items-center gap-1 overflow-x-auto text-sm">
                {filtered&&<button type="button" className="shrink-0 rounded-full px-2 py-2 text-primary-200" onClick={()=>{setKind([]);setTag([]);setQuery('')}}>پاک کردن فیلترها</button>}
                <Tag size={16} className="shrink-0 text-dark-300"/>
                {[...new Set([...tag,...tags])].map(t=><button className="shrink-0 rounded-full px-3 py-2 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200" key={t} aria-pressed={tag.includes(t)} onClick={()=>setTag(toggleFilter(tag,t))}>#{t}</button>)}
            </div>}
        </div>}
        {failed&&<button className="py-1 text-xs text-amber-300" onClick={retry}>بعضی متن‌ها بارگیری نشدند. تلاش دوباره</button>}
        <div ref={list} role="log" aria-label={drawer?'پیام‌های کشو':'پیام‌های جعبه'} data-paper={wallpaper.length<20?wallpaper:'custom'} data-style={chatStyle} style={background}
            className="chat-history min-h-0 flex-1 overflow-y-auto overscroll-contain bg-cover bg-center px-3 py-3"
            onScroll={e=>{
                const el=e.currentTarget;
                const remaining=el.scrollHeight-el.clientHeight-el.scrollTop;
                bottom.current=!newer&&remaining<56;
                setAway(!bottom.current);
                if(!filtered&&newer&&remaining<160)showNewer();
                else if(filtered?remaining<200:el.scrollTop<200&&!bottom.current)expand();
            }}>
            {!filtered&&timeline.length+newer<count&&<button className="mx-auto block min-h-11 text-sm text-primary-200" onClick={expand}>پیام‌های قدیمی‌تر</button>}
            {!count&&!loading&&<p className="mx-auto mt-10 w-fit rounded-xl bg-dark-900 p-3 text-center text-sm text-dark-200">{filtered?'پیامی با این فیلترها پیدا نشد.':'هنوز پیامی اینجا نیست.'}</p>}
            <div {...messageSwipe} className="chat-thread mx-auto flex max-w-3xl flex-col gap-2">
                {timeline.map((row,i)=>{
                    const {date,time}=row;
                    const divider=date&&date!==timeline[i-1]?.date&&<div className="mb-3 mt-2 text-center"><time className="rounded-full bg-dark-800 px-3 py-1 text-xs text-dark-200">{date}</time></div>;
                    if('box' in row){
                        const {box}=row;
                        const cover=chatUrl(box.cover_url);
                        return <div key={'box-'+box.id}>{divider}
                            <button type="button" data-chat-entry={'box-'+box.id} data-located={highlight==='box-'+box.id} disabled={Boolean(selected)} onClick={()=>openBox?.(box.id)}
                                className="chat-message flex min-h-20 w-[22rem] max-w-[97%] items-center gap-3 rounded-2xl rounded-br-sm p-2 text-right disabled:opacity-60">
                                <span className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-xl bg-primary-500/15 text-primary-200">
                                    {cover&&!box.is_blurred?<img loading="lazy" alt="" src={cover} className="h-full w-full object-cover"/>:<Boxes/>}
                                </span>
                                <span className="min-w-0 flex-1">
                                    <bdi className="block truncate text-sm font-bold">{box.name}</bdi>
                                    <span className="mt-1 flex items-center gap-1 text-xs text-primary-200"><Boxes size={15}/>جعبه · {box.item_count.toLocaleString('fa-IR')} مورد</span>
                                </span>
                                <span className="flex flex-col items-end gap-2 text-xs text-dark-300"><ChevronLeft size={17}/><time dir="ltr">{time}</time></span>
                            </button>
                        </div>;
                    }
                    const {item,content,body,tags}=row;
                    const {file}=item;
                    const playable=file.file_type==='video'||file.file_type==='audio';
                    const isText=canPreviewText(file);
                    const video=file.file_type==='video';
                    const visual=file.file_type==='image'||video;
                    const ratio=file.width&&file.height?file.width/file.height:16/9;
                    const Icon=file.file_type==='audio'?Music:visual?Image:FileText;
                    const sticker=/\.webp$/i.test(file.file_name)&&!file.description&&file.width===file.height&&file.width===512;
                    return <div key={item.id}>
                        {divider}
                        <div className={selected?'chat-selection-row':undefined} data-picked={selected?.has(item.id)} onClick={event=>{
                            if(event.target!==event.currentTarget||isText||window.getSelection()?.toString())return;
                            if(selected)toggle(item.id);
                            else menu(item,event.clientX,event.clientY);
                        }}>
                        <article data-message-id={item.id} data-chat-entry={'item-'+item.id} data-located={highlight==='item-'+item.id} data-selected={selected?.has(item.id)}
                            style={visual&&!sticker?{width:`min(86vw, 29rem, ${Math.max(22, ratio * (ratio < 1 ? 57 : 49))}dvh)`}:undefined}
                            className="chat-message relative w-fit min-w-[10rem] max-w-[97%] rounded-2xl rounded-br-sm bg-dark-800 p-1 sm:max-w-[83%]"
                            onPointerDown={e=>{
                                cancelHold();
                                held.current=false;
                                if(!e.currentTarget.contains(e.target as Node)||e.button>0||e.isPrimary===false||
                                    (e.target as Element).closest('button[aria-controls],footer button,input,a'))return;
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
                            {(!isText||!body)&&<button type="button" className={visual?'relative block w-full overflow-hidden rounded-xl':'flex w-fit max-w-full items-center gap-2 rounded-xl p-1.5 text-right'} onClick={()=>open(file)}>
                                <span style={visual&&!sticker?{aspectRatio:ratio}:undefined} className={video?'relative grid max-h-[58dvh] w-full place-items-center overflow-hidden bg-black/60 [&>img]:absolute [&>img]:object-contain':visual?'relative grid max-w-full place-items-center overflow-hidden bg-dark-950/40 '+(sticker?'h-40 w-40':'max-h-[58dvh] w-full [&_img]:absolute [&_img]:inset-0 [&_img]:h-full [&_img]:w-full [&_img]:object-cover'):'relative grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-xl bg-primary-500/15 text-primary-100'}>
                                    {visual||playable||file.thumbnail_url?thumbnail(file):<Icon size={22}/>}
                                    {playable&&<Play className="chat-play absolute rounded-full bg-black/60 p-2 text-white" size={visual?44:34} fill="currentColor"/>}
                                    {visual&&file.duration?<bdi dir="ltr" className="dark-media-overlay absolute left-2 top-2 rounded-md bg-black/65 px-2 text-xs text-white">{formatDuration(file.duration)}</bdi>:null}
                                </span>
                                <span className={visual?'sr-only':'min-w-0 flex-1 pl-3'}><bdi className="block truncate text-sm">{file.file_name}</bdi>
                                    <small className="mt-1 block text-primary-200">{playable?file.artist||'پخش پیوست':file.file_type==='image'?'دیدن عکس':'باز کردن فایل'}</small>
                                </span>
                            </button>}
                            {content&&<ChatBody content={content}/>}
                            {tags.length>0&&<div className="flex flex-wrap gap-2 px-3 pt-1">{tags.map(t=><button className="min-w-0 text-sm text-primary-200 [overflow-wrap:anywhere]" key={t} onClick={()=>{setTag(current=>current.includes(t)?current:[...current,t]);setSearchOpen(true)}}>#{t}</button>)}</div>}
                            <footer data-swipe-ignore className="flex flex-wrap items-center gap-0.5 px-1 text-xs text-dark-300">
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
                        {selected&&<label className="grid h-11 w-10 shrink-0 cursor-pointer place-items-center">
                            <input type="checkbox" className="h-5 w-5 accent-emerald-600" aria-label={'انتخاب '+file.file_name} checked={selected.has(item.id)} onChange={()=>toggle(item.id)}/>
                        </label>}
                        </div>
                    </div>;
                })}
                {!filtered&&newer>0&&<button className="mx-auto min-h-11 text-sm text-primary-200" onClick={showNewer}>پیام‌های جدیدتر</button>}
                {filtered&&timeline.length<count&&<button className="mx-auto min-h-11 text-sm text-primary-200" onClick={expand}>نتایج بیشتر</button>}
            </div>
        </div>
        {away&&!filtered&&<div className="relative h-0"><button type="button" className="btn-icon absolute bottom-3 left-4 rounded-full bg-dark-700 shadow-lg" onClick={jump} title="آخرین پیام"><ArrowDown size={18}/></button></div>}
        {!readOnly&&<div hidden={Boolean(selected)} className="shrink-0">
            <ChatComposer selecting={Boolean(selected)} pack={pack} drawer={drawer} edit={edit} onCancel={()=>setEdit(undefined)} onSaved={(changed,value)=>{
                if(changed?.field==='body'){
                    editNote.mutate({id:changed.item.file.id,content:value||''});
                }else if(!changed){refresh?.();reset();jump()}
                setEdit(undefined);
            }}/>
        </div>}
        {profile&&<ChatProfile locate={locate} selectInChat={ids=>{setProfile(false);reset();if(selectMany)selectMany(ids);else ids.forEach(toggle)}} room={pack} boxes={boxes} openBox={openBox} drawer={drawer} close={()=>setProfile(false)} edit={readOnly?undefined:onEditRoom}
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
