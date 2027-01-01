import { motionEnabled } from './SheetPresence';
import { useProfileGestures } from './useProfileGestures';
import { selectionRange } from './selectionRange';
import CabinetPopover from './CabinetPopover';
import { saveFileOffline } from '../lib/offline';
import { useAppStore } from '../lib/store';
import { useMemo, useState, useRef, useLayoutEffect } from 'react';
import { Boxes, Check, CheckSquare, Copy, DownloadCloud, Eye, ListChecks, MessageSquare, MoreVertical, Send, ZoomIn, ZoomOut, FileText, Palette, Pencil, Play, Upload } from 'lucide-react';
import { sendFilesToTelegram, formatDuration, formatFileSize, type Pack, type PackSummary, type PackItem } from '../lib/api';
import { useChatTexts } from '../lib/useChatTexts';
import { useCaptionFilter } from './TagChips';
import ModalShell from './ModalShell';
import { PaperChoices } from './ChatAppearance';
import { ChatThumbnail } from './ChatThumbnail';

export type ChatRoom=Pick<Pack,'id'|'name'|'description'|'items'|'parent_folder_id'|'cover_url'>;
type Props={
    boxes?:PackSummary[];openBox?:(id:number)=>void;
    locate:(id:number,box:boolean)=>void;selectInChat:(ids:Set<number>)=>void;
    room:ChatRoom;drawer:boolean;close:()=>void;edit?:()=>void;
    wallpaper:string|null;choose:(paper:string|null)=>void;open:(item:PackItem)=>void;loading?:boolean;
};

const sections=[
    ['media','رسانه'],['image','عکس'],['video','ویدیو'],['audio','صدا'],['document','فایل‌ها'],['text','متن‌ها'],['box','جعبه‌ها'],
] as const;

export default function ChatProfile({room,boxes,openBox,locate,selectInChat,drawer,close,edit,wallpaper,choose,open,loading}:Props){
    const [error,setError]=useState('');
    const [active,setActive]=useState<string>();
    const [limit,setLimit]=useState(48);
    const [papers,setPapers]=useState(false);
    const [selected,setSelected]=useState(new Set<number>());
    const [anchor,setAnchor]=useState<HTMLElement|null>(null);
    const toast=useAppStore(state=>state.addToast);
    const panel=useRef<HTMLDivElement>(null);
    const direction=useRef(0);
    const entering=useRef<Animation>();
    const caption=useCaptionFilter();
    const groups=useMemo(()=>{
        const result:Record<string,PackItem[]>={media:[],image:[],video:[],audio:[],document:[],text:[]};
        for(const item of room.items){
            const kind=item.file.file_type;
            const key=kind==='image'||kind==='video'?'media':kind==='text'||kind==='audio'?kind:'document';
            result[key].push(item);
            if(kind==='image'||kind==='video')result[kind].push(item);
        }
        for(const values of Object.values(result))values.reverse();
        return result;
    },[room.items]);
    const size=(key:string)=>key==='box'?boxes?.length||0:groups[key].length;
    const tabs=sections.filter(([key])=>size(key));
    const current=active&&size(active)?active:tabs[0]?.[0];
    const keys=tabs.map(([key])=>key);
    const tabStrip=useRef<HTMLElement>(null);
    function changeTab(key:string){
        if(key===current)return;
        direction.current=Math.sign(tabs.findIndex(t=>t[0]===current)-tabs.findIndex(t=>t[0]===key));
        clearSelection();
        setActive(key);
        setLimit(48);
    }
    const grid=current==='media'||current==='image'||current==='video';
    const selecting=selected.size>0;
    function clearSelection(){setAnchor(null);setSelected(new Set())}
    function toggle(id:number){
        setSelected(previous=>{
            const next=current==='box'?new Set<number>():new Set(previous);
            if(previous.has(id))next.delete(id);else next.add(id);
            return next;
        });
    }
    const {events,columns,setColumns}=useProfileGestures(panel,grid,keys,current,changeTab,toggle);
    function mark(id:number){
        if(!selecting)return null;
        const checked=selected.has(id);
        return <span aria-hidden className={'chat-mark '+(grid?'absolute right-1 top-1 ':'')+(checked?'bg-emerald-600':'bg-black/35')}>
            {checked&&<Check size={15} strokeWidth={3}/>}
        </span>;
    }
    const items=groups[current]||[];
    const entries=useMemo(()=>selecting?items.filter(item=>selected.has(item.id)).reverse():[],[items,selected,selecting]);
    async function send(){
        const result=await sendFilesToTelegram(entries.map(item=>item.file.id));
        if(result.failed.length)throw new Error('send');
    }
    async function apply(action:()=>Promise<unknown>,success:string){
        setAnchor(null);
        try{await action();toast(success)}
        catch{toast('عملیات انجام نشد. دوباره تلاش کن.','error')}
    }
    const visibleNotes=useMemo(()=>current==='text'?groups.text.slice(0,limit):[],[current,groups,limit]);
    const {texts}=useChatTexts(visibleNotes);
    useLayoutEffect(()=>{
        const strip=tabStrip.current;
        const body=strip?.closest('.modal-scroll-body');
        if(active && strip && body && panel.current){
            const offset=panel.current.getBoundingClientRect().top-strip.getBoundingClientRect().bottom;
            if(offset < 0) body.scrollTop+=offset;
            const tab=strip.querySelector('[aria-pressed=true]')?.getBoundingClientRect();
            if(tab){
                const rect=strip.getBoundingClientRect();
                if(tab.left<rect.left||tab.right>rect.right)strip.scrollLeft+=tab.left+tab.width/2-rect.left-rect.width/2;
            }
        }
        if(!direction.current||!motionEnabled()){direction.current=0;return}
        const start={translate:direction.current*36+'px 0px',opacity:.7};
        direction.current=0;
        entering.current=panel.current?.animate?.([start,{translate:'0px 0px',opacity:1}],{
            duration:185,easing:'cubic-bezier(.23,1,.32,1)'
        });
        return ()=>entering.current?.cancel();
    },[active,current]);
    function select(value:string|null){
        try{choose(value);setError('')}catch{setError('فضای ذخیرهٔ این دستگاه کافی نیست.')}
    }
    async function upload(file:File){
        const url=URL.createObjectURL(file);
        try{
            const image=new Image();
            image.src=url;
            await image.decode();
            const canvas=document.createElement('canvas');
            const ratio=Math.min(1,1280/Math.max(image.width,image.height));
            canvas.width=image.width*ratio;canvas.height=image.height*ratio;
            canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);
            select(canvas.toDataURL('image/jpeg',.78));
        }catch{setError('تصویر خوانده نشد. عکس دیگری انتخاب کن.')}
        finally{URL.revokeObjectURL(url)}
    }
    const more=<button className="btn-icon" aria-label="کارهای بیشتر" aria-haspopup="dialog" aria-expanded={!!anchor}
        onClick={e=>setAnchor(anchor?null:e.currentTarget)}><MoreVertical size={21}/></button>;
    const actions=<div data-selection-tools className="chat-tools" role="toolbar" aria-label="ابزار محتوای چت">
        {selected.size===1&&<button className="btn-icon" aria-label="نمایش در چت" title="نمایش در چت"
            onClick={()=>locate([...selected][0],current==='box')}><Eye size={21}/></button>}
        {selected.size>=2&&<button className="btn-icon" aria-label="انتخاب فاصله" title="انتخاب فاصله"
            onClick={()=>setSelected(selectionRange(items,selected))}><ListChecks size={21}/></button>}
        {selecting&&current!=='box'&&<>
            <button className="btn-icon" aria-label="ارسال به تلگرام" title="ارسال به تلگرام"
                onClick={()=>void apply(send,'به تلگرام ارسال شد.')}><Send size={20}/></button>
            <button className="btn-icon" aria-label="انتخاب در چت" title="انتخاب در چت"
                onClick={()=>selectInChat(selected)}><MessageSquare size={20}/></button>
        </>}
        {!selecting&&<button type="button" className="btn-icon h-11 w-11 aria-expanded:bg-primary-500/15 aria-expanded:text-primary-200"
            title="پس‌زمینهٔ این چت" aria-label="پس‌زمینهٔ این چت" aria-expanded={papers} onClick={event=>{
                event.currentTarget.closest('section')?.querySelector('.modal-scroll-body')?.scrollTo?.(0,0);
                setPapers(value=>!value);
            }}><Palette size={21}/></button>}
        {current&&current!=='box'&&more}
        {anchor&&<CabinetPopover anchor={anchor} panelClassName="selection-tools" label="کارهای محتوای چت" onClose={()=>setAnchor(null)}>
            {selecting&&<>
                <button className="context-menu-item" onClick={()=>void apply(()=>Promise.all(entries.map(item=>saveFileOffline(item.file))),'برای استفادهٔ آفلاین ذخیره شد.')}><DownloadCloud size={19}/>ذخیره آفلاین</button>
                <button className="context-menu-item" onClick={()=>void apply(()=>navigator.clipboard.writeText(entries.map(item=>item.file.file_name).join('\n')),'نام‌ها کپی شدند.')}><Copy size={19}/>کپی نام فایل‌ها</button>
            </>}
            <button className="context-menu-item" disabled={loading} onClick={()=>{setAnchor(null);setSelected(new Set(items.map(item=>item.id)))}}><CheckSquare size={19}/>انتخاب همه در این بخش</button>
            {grid&&<>
                <button className="context-menu-item" disabled={columns<=2} onClick={()=>setColumns(columns-1)}><ZoomIn size={19}/>بزرگ‌تر کردن رسانه‌ها</button>
                <button className="context-menu-item" disabled={columns>=8} onClick={()=>setColumns(columns+1)}><ZoomOut size={19}/>کوچک‌تر کردن رسانه‌ها</button>
            </>}
        </CabinetPopover>}
    </div>;
    return <ModalShell title={selecting?<span aria-live="polite">{selected.size.toLocaleString('fa-IR')}<span className="sr-only"> انتخاب</span></span>:drawer?'مشخصات کشو':'مشخصات جعبه'}
        width="fullscreen" back zIndex={250} onClose={close} onDismissChild={selecting?clearSelection:undefined}
        bodyClassName="!p-0" headerActions={actions}>
        <div className="mx-auto max-w-3xl pb-[max(2rem,env(safe-area-inset-bottom))]">
            {papers&&<section aria-label="انتخاب پس‌زمینه" className="mx-4 mt-2 border-b border-white/10 pt-3">
                <PaperChoices value={wallpaper===null?'':wallpaper||'plain'} choose={select}/>
                <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                    <button aria-pressed={wallpaper===null} className="min-h-11 rounded-xl px-3 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200" onClick={()=>select(null)}>طبق تنظیمات چت</button>
                    <label className="flex min-h-11 cursor-pointer items-center gap-2 px-2 text-primary-200 focus-within:ring-2">
                        <Upload size={18}/>{wallpaper?.startsWith('data:')?'تغییر عکس شخصی':'انتخاب عکس شخصی'}
                        <input className="sr-only" type="file" accept="image/*" aria-label="آپلود پس‌زمینه" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void upload(file)}}/>
                    </label>
                </div>
                {error&&<p role="alert" className="mb-3 text-sm text-red-300">{error}</p>}
            </section>}
            <div className="mx-3 my-3 flex items-center gap-3 rounded-2xl bg-dark-800/60 p-3">
                <span className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-full bg-primary-500/15 text-2xl font-bold text-primary-200">
                    {room.cover_url?<img src={room.cover_url} className="h-full w-full object-cover" alt="کاور"/>:room.name?.[0]}
                </span>
                <div className="min-w-0 flex-1">
                    <h2 dir="auto" className="text-right text-base font-bold [overflow-wrap:anywhere]">{room.name}</h2>
                    <p className="mt-1 text-sm text-dark-300">{(room.items.length+size('box')).toLocaleString('fa-IR')} مورد</p>
                </div>
                {edit&&!selecting&&<button className="btn-icon h-11 w-11 shrink-0" aria-label="ویرایش مشخصات" title="ویرایش مشخصات" onClick={()=>{close();edit()}}><Pencil size={18}/></button>}
            </div>
            {room.description&&<p dir="auto" className="mx-5 mb-5 select-text whitespace-pre-wrap text-right text-sm leading-7 [overflow-wrap:anywhere]">{room.description}</p>}
            {loading&&<p role="status" className="px-5 py-2 text-sm text-dark-300">در حال دریافت موارد قدیمی‌تر…</p>}
            {tabs.length>0?<nav ref={tabStrip} aria-label="محتوای چت" className="chat-tabs sticky top-0 z-10 mx-2 mb-3 flex overflow-x-auto rounded-full bg-dark-800 p-1">
                {tabs.map(([key,label])=><button key={key} aria-pressed={current===key} className="min-h-11 shrink-0 grow rounded-full px-3 text-sm font-medium text-dark-300 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200"
                    onClick={()=>changeTab(key)}>
                    {label} <span className="mr-1 text-xs">{size(key).toLocaleString('fa-IR')}</span>
                </button>)}
            </nav>:!loading&&<p className="py-6 text-center text-sm text-dark-300">هنوز فایلی در این چت نیست.</p>}
            <div className="overflow-clip">
            <div data-chat-tabs data-grid={grid} data-columns={columns} {...events} onPointerDownCapture={()=>entering.current?.cancel()} ref={panel}
                style={grid?{gridTemplateColumns:'repeat('+columns+',minmax(0,1fr))'}:undefined}
                className={grid?'grid gap-0.5 overflow-hidden rounded-t-2xl':'divide-y divide-white/10 px-4'}>
                {current==='box'&&boxes?.slice(0,limit).map(box=>
                    <button key={'box-'+box.id} data-entry={box.id} aria-pressed={selected.has(box.id)} className="flex min-h-16 w-full items-center gap-3 text-right" onClick={()=>{if(selecting)toggle(box.id);else {close();openBox?.(box.id)}}}>{mark(box.id)}
                        <Boxes size={20} className="shrink-0 text-primary-200"/>
                        <bdi className="min-w-0 flex-1 truncate text-sm font-medium">{box.name}</bdi>
                        <span className="text-xs text-dark-300">{box.item_count.toLocaleString('fa-IR')} مورد</span>
                    </button>)}
                {items.slice(0,limit).map(item=>{
                    const file=item.file;
                    const body=current==='text'?texts[file.id]?.trim():null;
                    const detail=body||caption(item.caption||file.description)||file.artist;
                    const props={'data-entry':item.id,'aria-pressed':selected.has(item.id),onClick:()=>selecting?toggle(item.id):open(item)};
                    return grid?<button key={item.id} {...props} className="relative grid aspect-square min-w-0 place-items-center overflow-hidden bg-dark-800 [&>img]:absolute [&>img]:inset-0" aria-label={file.file_name}>
                        <ChatThumbnail file={file}/>{mark(item.id)}
                        {file.file_type==='video'&&<span className="dark-media-overlay absolute bottom-1 left-1 flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-1 text-xs text-white" dir="ltr">
                            <Play size={12} fill="currentColor"/>{columns<6&&!!file.duration&&formatDuration(file.duration)}
                        </span>}
                    </button>:<button key={item.id} {...props} className="flex w-full items-center gap-3 py-3 text-right">{mark(item.id)}
                        <span className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-primary-500/15 text-primary-200">
                            {current==='audio'?<ChatThumbnail file={file}/>:<FileText size={20}/>}
                        </span>
                        <span className="min-w-0 flex-1">
                            <bdi className="block truncate text-sm font-medium">{file.file_name}</bdi>
                            {detail&&<bdi className="line-clamp-2 text-xs leading-6 text-dark-300 [overflow-wrap:anywhere]">{detail}</bdi>}
                        </span>
                        <bdi dir="ltr" className="text-xs text-dark-300">{file.duration?formatDuration(file.duration):formatFileSize(file.file_size)}</bdi>
                    </button>;
                })}
            </div>
            </div>
            {current&&size(current)>limit&&<button className="btn-secondary my-3 w-full" onClick={()=>setLimit(n=>n+48)}>نمایش بیشتر</button>}
        </div>
    </ModalShell>;
}
