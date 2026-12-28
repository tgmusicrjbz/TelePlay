import { motionEnabled } from './SheetPresence';
import { useRtlTabSwipe } from './useTouchSwipe';
import { useMemo, useState, useRef, useLayoutEffect } from 'react';
import { Boxes, FileText, Music, Palette, Pencil, Play, Upload } from 'lucide-react';
import { formatDuration, formatFileSize, type Pack, type PackSummary, type PackItem } from '../lib/api';
import { useChatTexts } from '../lib/useChatTexts';
import { useCaptionFilter } from './TagChips';
import ModalShell from './ModalShell';
import { PaperChoices } from './ChatAppearance';
import { ChatThumbnail } from './ChatThumbnail';

export type ChatRoom=Pick<Pack,'id'|'name'|'description'|'items'|'parent_folder_id'|'cover_url'>;
type Props={
    boxes?:PackSummary[];openBox?:(id:number)=>void;
    room:ChatRoom;drawer:boolean;close:()=>void;edit?:()=>void;
    wallpaper:string|null;choose:(paper:string|null)=>void;open:(item:PackItem)=>void;loading?:boolean;
};

const sections=[
    ['media','عکس و ویدیو'],['audio','صدا'],['document','فایل‌ها'],['text','متن‌ها'],['box','جعبه‌ها'],
] as const;

export default function ChatProfile({room,boxes,openBox,drawer,close,edit,wallpaper,choose,open,loading}:Props){
    const [error,setError]=useState('');
    const [active,setActive]=useState<string>();
    const [limit,setLimit]=useState(48);
    const [papers,setPapers]=useState(false);
    const panel=useRef<HTMLDivElement>(null);
    const direction=useRef(0);
    const caption=useCaptionFilter();
    const groups=useMemo(()=>{
        const result:Record<string,PackItem[]>={media:[],audio:[],document:[],text:[]};
        for(const item of room.items){
            const kind=item.file.file_type;
            const key=kind==='image'||kind==='video'?'media':kind==='text'||kind==='audio'?kind:'document';
            result[key].push(item);
        }
        for(const values of Object.values(result))values.reverse();
        return result;
    },[room.items]);
    const size=(key:string)=>key==='box'?boxes?.length||0:groups[key].length;
    const tabs=sections.filter(([key])=>size(key));
    const current=active&&size(active)?active:tabs[0]?.[0];
    const keys=tabs.map(([key])=>key);
    const tabStrip=useRef<HTMLElement>(null);
    function changeTab(key:string, animate=true){
        if(key===current)return;
        direction.current=animate?Math.sign(tabs.findIndex(t=>t[0]===current)-tabs.findIndex(t=>t[0]===key)):0;
        setActive(key);
        setLimit(48);
    }
    const tabSwipe=useRtlTabSwipe<string>(keys,current,changeTab);
    const items=groups[current]||[];
    const visibleNotes=useMemo(()=>current==='text'?groups.text.slice(0,limit):[],[current,groups,limit]);
    const {texts}=useChatTexts(visibleNotes);
    useLayoutEffect(()=>{
        const strip=tabStrip.current;
        const body=strip?.closest('.modal-scroll-body');
        if(active && strip && body && panel.current){
            const offset=panel.current.getBoundingClientRect().top-strip.getBoundingClientRect().bottom;
            if(offset < 0) body.scrollTop+=offset;
            strip.querySelector('[aria-pressed=true]')?.scrollIntoView?.({inline:'nearest',block:'nearest'});
        }
        if(!direction.current)return;
        const start=motionEnabled()?{transform:'translateX('+direction.current*26+'px)',opacity:.78}:{opacity:.78};
        direction.current=0;
        const animation=panel.current?.animate?.([start,{transform:'none',opacity:1}],{
            duration:200,easing:'cubic-bezier(.23,1,.32,1)'
        });
        return ()=>animation?.cancel();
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
    return <ModalShell title={drawer?'مشخصات کشو':'مشخصات جعبه'} width="fullscreen" back zIndex={250} onClose={close} bodyClassName="!p-0"
        headerActions={<button type="button" className="btn-icon h-11 w-11 aria-expanded:bg-primary-500/15 aria-expanded:text-primary-200"
            title="پس‌زمینهٔ این چت" aria-label="پس‌زمینهٔ این چت" aria-expanded={papers} onClick={event=>{
                event.currentTarget.closest('section')?.querySelector('.modal-scroll-body')?.scrollTo?.(0,0);
                setPapers(value=>!value);
            }}><Palette size={21}/></button>}>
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
            <div className="relative flex flex-col items-center px-5 pb-5 pt-6">
                <span className="grid h-28 w-28 place-items-center overflow-hidden rounded-full bg-primary-500/15 text-4xl font-bold text-primary-200 sm:h-36 sm:w-36">
                    {room.cover_url?<img src={room.cover_url} className="h-full w-full object-cover" alt="کاور"/>:room.name?.[0]}
                </span>
                <h2 dir="auto" className="mt-4 max-w-full text-center text-xl font-bold [overflow-wrap:anywhere]">{room.name}</h2>
                <p className="mt-1 text-sm text-dark-300">{(room.items.length+size('box')).toLocaleString('fa-IR')} مورد</p>
                {edit&&<button className="absolute left-4 top-4 flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm text-primary-200" aria-label="ویرایش مشخصات" onClick={()=>{close();edit()}}><Pencil size={17}/>ویرایش</button>}
            </div>
            {room.description&&<p dir="auto" className="mx-5 mb-5 select-text whitespace-pre-wrap text-right text-sm leading-7 [overflow-wrap:anywhere]">{room.description}</p>}
            {loading&&<p role="status" className="px-5 py-2 text-sm text-dark-300">در حال دریافت موارد قدیمی‌تر…</p>}
            {tabs.length>0?<nav ref={tabStrip} aria-label="محتوای چت" className="sticky top-0 z-10 flex overflow-x-auto bg-dark-900 px-2">
                {tabs.map(([key,label])=><button key={key} aria-pressed={current===key} className="min-h-12 shrink-0 grow border-b-2 border-transparent px-3 text-sm text-dark-300 aria-pressed:border-primary-400 aria-pressed:text-primary-200"
                    onClick={event=>changeTab(key,event.detail!==0)}>
                    {label} <span className="mr-1 text-xs">{size(key).toLocaleString('fa-IR')}</span>
                </button>)}
            </nav>:!loading&&<p className="py-6 text-center text-sm text-dark-300">هنوز فایلی در این چت نیست.</p>}
            <div data-chat-tabs {...tabSwipe} ref={panel} className={current==='media'?'grid grid-cols-3 gap-0.5 sm:grid-cols-4':'divide-y divide-white/10 px-4'}>
                {current==='box'&&boxes?.slice(0,limit).map(box=>
                    <button key={'box-'+box.id} className="flex min-h-16 w-full items-center gap-3 text-right" onClick={()=>{close();openBox?.(box.id)}}>
                        <Boxes size={20} className="shrink-0 text-primary-200"/>
                        <bdi className="min-w-0 flex-1 truncate text-sm font-medium">{box.name}</bdi>
                        <span className="text-xs text-dark-300">{box.item_count.toLocaleString('fa-IR')} مورد</span>
                    </button>)}
                {items.slice(0,limit).map(item=>{
                    const file=item.file;
                    const body=current==='text'?texts[file.id]?.trim():null;
                    const detail=body||caption(item.caption||file.description)||file.artist;
                    return current==='media'?<button key={item.id} className="relative grid aspect-square min-w-0 place-items-center overflow-hidden bg-dark-800" aria-label={file.file_name} onClick={()=>open(item)}>
                        <ChatThumbnail file={file}/>
                        {file.file_type==='video'&&<span className="dark-media-overlay absolute bottom-1 left-1 flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-1 text-xs text-white" dir="ltr">
                            <Play size={12} fill="currentColor"/>{!!file.duration&&formatDuration(file.duration)}
                        </span>}
                    </button>:<button key={item.id} className="flex w-full items-center gap-3 py-3 text-right" onClick={()=>open(item)}>
                        <span className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-primary-500/15 text-primary-200">
                            {current==='audio'?(file.thumbnail_url?<ChatThumbnail file={file}/>:<Music size={20}/>):<FileText size={20}/>}
                        </span>
                        <span className="min-w-0 flex-1">
                            <bdi className="block truncate text-sm font-medium">{file.file_name}</bdi>
                            {detail&&<bdi className="line-clamp-2 text-xs leading-6 text-dark-300 [overflow-wrap:anywhere]">{detail}</bdi>}
                        </span>
                        <bdi dir="ltr" className="text-xs text-dark-300">{file.duration?formatDuration(file.duration):formatFileSize(file.file_size)}</bdi>
                    </button>;
                })}
            </div>
            {current&&size(current)>limit&&<button className="btn-secondary my-3 w-full" onClick={()=>setLimit(n=>n+48)}>نمایش بیشتر</button>}
        </div>
    </ModalShell>;
}
