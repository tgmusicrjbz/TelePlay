import SectionGuide from './SectionGuide';
import ActionTile from './ActionTile';
import SheetPresence from './SheetPresence';
import { Check } from './Checks';
import { useEffect, useRef, useState } from 'react';
import { useSheetDrag } from './useSheetDrag';
import { useCardHold } from './useCardHold';
import { createPortal } from 'react-dom';
import { Boxes, ChevronDown, ChevronUp, ChevronLeft, DownloadCloud, ExternalLink, Eye, EyeOff, Globe, MoreVertical, Pencil, Send, Trash2, X } from 'lucide-react';
import { api, Pack, sendFilesToTelegram, type PackSummary, useDeletePack, useUpdatePack } from '../lib/api';
import { savePackOffline } from '../lib/offline';
import { useAppStore } from '../lib/store';
import BlurredPreview from './BlurredPreview';

function authenticatedMediaUrl(url:string) {
    if(!url||url.startsWith('blob:')||url.startsWith('data:'))return url;
    if(/[?&]token=/.test(url))return url;
    const token=localStorage.getItem('access_token')||'';
    return `${url}${url.includes('?')?'&':'?'}token=${encodeURIComponent(token)}`;
}

import CoverImage from './CoverImage';

function PackCover({ pack }: { pack: PackSummary }) {
    const [failed, setFailed] = useState<Set<string>>(() => new Set());
    const explicit = pack.cover_file_id ? pack.cover_url : null;
    const previews = [...new Set(pack.cover_urls || [])].filter(Boolean).slice(0, 4);
    const icon = <Boxes aria-hidden="true" className="h-1/3 w-1/3 max-w-9 text-primary-200"/>;
    const fallback = <span className="grid h-full w-full place-items-center bg-dark-800 [background-image:radial-gradient(rgb(var(--primary-500)/0.22)_1px,transparent_1px)] [background-size:12px_12px]">{icon}</span>;
    const image = (url: string, custom = false) => <CoverImage src={authenticatedMediaUrl(url)} alt="" loading="lazy" decoding="async"
        className="h-full w-full object-cover" onError={() => setFailed(previous => new Set([...previous, url]))}
        style={custom ? { objectPosition: `${pack.cover_position_x ?? 50}% ${pack.cover_position_y ?? 50}%`, transform: `scale(${(pack.cover_zoom ?? 100) / 100})` } : undefined}/>;
    if (explicit && !failed.has(explicit)) return image(explicit, true);
    if (!previews.some(url => !failed.has(url))) return fallback;
    return <span data-pack-collage className="grid h-full w-full grid-cols-2 grid-rows-2 gap-px bg-dark-900" aria-hidden="true">
        {Array.from({ length: 4 }, (_, index) => {
            const url = previews[index];
            return <span key={index} className="relative min-h-0 overflow-hidden">{url && !failed.has(url) ? image(url) : fallback}</span>;
        })}
    </span>;
}

export default function PackCard({ pack, viewMode, onOpen, selected=false, selectionMode=false, onSelect }: { pack: PackSummary; viewMode: 'grid'|'dense'|'compact'|'list'; onOpen: (edit?:boolean) => void; selected?:boolean; selectionMode?:boolean; onSelect?:(multi:boolean)=>void }) {
    const [menuOpen,setMenuOpen]=useState(false);
    const [showMore,setShowMore]=useState(false);
    const panel=useRef<HTMLElement>(null);
    const [saving,setSaving]=useState(false);
    const [sending,setSending]=useState(false);
    const [confirmDelete,setConfirmDelete]=useState(false);
    const [menuAnchor,setMenuAnchor]=useState<{left:number;right:number;top:number;bottom:number}|null>(null);
    const remove=useDeletePack();
    const update=useUpdatePack();
    const addToast=useAppStore(state=>state.addToast);
    const meta=`${pack.item_count.toLocaleString('fa-IR')} آیتم`;
    const {held, handlers:hold, cancel:cancelHold} = useCardHold(onSelect);
    const activate=(event?:React.MouseEvent|React.KeyboardEvent)=>{
        event?.stopPropagation();
        if(held.current){held.current=false;return}
        if(selectionMode)onSelect?.(true);else onOpen()
    };
    const openContextMenu=(event:React.MouseEvent)=>{
        event.preventDefault();
        event.stopPropagation();
        cancelHold();
        if(selectionMode || held.current)return;
        setShowMore(false);
        setMenuAnchor({left:event.clientX,right:event.clientX,top:event.clientY,bottom:event.clientY});
        setMenuOpen(true)
    };
    const openEdit=()=>{setMenuOpen(false);onOpen(true)};
    const saveOffline=async()=>{setMenuOpen(false);setSaving(true);try{const {data}=await api.get<Pack>(`/packs/${pack.id}`);await savePackOffline(data);addToast(`جعبه «${pack.name}» آفلاین شد.`)}catch(error){addToast(error instanceof Error?error.message:'ذخیره جعبه انجام نشد.','error')}finally{setSaving(false)}};
    const sendToTelegram=async()=>{setMenuOpen(false);setSending(true);try{const {data}=await api.get<Pack>(`/packs/${pack.id}`);await sendFilesToTelegram(data.items.map(item=>item.file.id));addToast('محتوای جعبه به تلگرام فرستاده شد.')}catch(error:any){addToast(error?.response?.data?.detail||'ارسال جعبه انجام نشد.','error')}finally{setSending(false)}};
    const toggleBlur=async()=>{setMenuOpen(false);try{await update.mutateAsync({id:pack.id,is_blurred:!pack.is_blurred});addToast(pack.is_blurred?'کارت جعبه واضح شد.':'کارت جعبه محو شد.')}catch(error:any){addToast(error?.response?.data?.detail||'تغییر نمایش جعبه انجام نشد.','error')}};
    const sharePublic=async()=>{setMenuOpen(false);try{const {data}=await api.post<{url:string}>(`/shares/pack/${pack.id}`,{expires_in_hours:168,allow_download:true});await navigator.clipboard.writeText(`${window.location.origin}${data.url}`);addToast('پیوند عمومی جعبه ساخته و کپی شد.')}catch(error:any){addToast(error?.response?.data?.detail||'ساخت پیوند عمومی انجام نشد.','error')}};
    const revokePublic=async()=>{setMenuOpen(false);try{const {data}=await api.delete<{revoked:boolean}>(`/shares/pack/${pack.id}`);addToast(data.revoked?'پیوند عمومی جعبه لغو شد.':'پیوند فعالی برای این جعبه نبود.','info')}catch(error:any){addToast(error?.response?.data?.detail||'لغو پیوند انجام نشد.','error')}};
    const deletePack=(deleteFiles:boolean)=>{setConfirmDelete(false);addToast('حذف در پس‌زمینه شروع شد…','info');void remove.mutateAsync({id:pack.id,deleteFiles}).then(()=>addToast(deleteFiles?'جعبه و محتویاتش حذف شدند.':'جعبه حذف شد.')).catch((error:any)=>addToast(error?.response?.data?.detail||'حذف جعبه انجام نشد.','error'))};
    useEffect(()=>{if(!menuOpen&&!confirmDelete)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'){setMenuOpen(false);setConfirmDelete(false)}};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close)},[confirmDelete,menuOpen]);
    const isMobile=window.innerWidth<640;
    const toggleMore=useSheetDrag(panel, menuOpen && isMobile, ()=>setMenuOpen(false),
        {expanded:showMore, change:setShowMore});
    const desktopMenuWidth=Math.min(448,window.innerWidth-20);
    const desktopMenuHeight=324;
    const desktopMenuStyle=menuAnchor&&!isMobile?{
        width:desktopMenuWidth,
        left:Math.min(Math.max(10,menuAnchor.left-desktopMenuWidth/2),Math.max(10,window.innerWidth-desktopMenuWidth-10)),
        top:Math.min(Math.max(10,menuAnchor.bottom+8),Math.max(10,window.innerHeight-desktopMenuHeight-10)),
    }:undefined;
    const menuFooter=<div className="context-footer col-span-2 mt-1 grid shrink-0 grid-cols-2 gap-1 border-t border-white/10 pt-2">
        {isMobile ? <ActionTile icon={showMore?<ChevronUp/>:<ChevronDown/>}
            label={showMore?'بستن گزینه‌های بیشتر':'گزینه‌های بیشتر'} expanded={showMore} onClick={toggleMore}/> :
            <ActionTile icon={<X/>} label="لغو پیوند عمومی" danger onClick={revokePublic}/>}
        <ActionTile icon={<Trash2/>} label="حذف جعبه" danger onClick={()=>{setMenuOpen(false);setConfirmDelete(true)}}/>
    </div>;
    const menuActions=<div data-pack-menu-actions className="grid grid-cols-2 gap-1.5">
        <SectionGuide section="menu-pack"/>
        <ActionTile icon={<ExternalLink/>} label="باز کردن" onClick={()=>{setMenuOpen(false);onOpen()}}/>
        <ActionTile icon={<Pencil/>} label="ویرایش جعبه" onClick={openEdit}/>
        <ActionTile icon={<Send/>} label="ارسال به تلگرام" disabled={sending} onClick={sendToTelegram}/>
        <ActionTile icon={<DownloadCloud/>} label="ذخیره آفلاین" disabled={saving} onClick={saveOffline}/>
        {(!isMobile || showMore) && <>
        <ActionTile icon={<Globe/>} label="پیوند عمومی" onClick={sharePublic}/>
        <ActionTile icon={pack.is_blurred?<Eye/>:<EyeOff/>} label={pack.is_blurred?'واضح کردن':'محو کردن'} disabled={update.isPending} onClick={toggleBlur}/>
        {isMobile && <ActionTile icon={<X/>} label="لغو پیوند عمومی" danger onClick={revokePublic}/>}
        </>}
        {!isMobile && menuFooter}
    </div>;
    const menu=createPortal(<SheetPresence>{menuOpen && <>
        <button type="button" aria-label="بستن منوی جعبه" className="fixed inset-0 z-[279] bg-black/65 backdrop-blur-sm sm:bg-black/25" onClick={()=>setMenuOpen(false)}/>
        <section ref={panel} dir="rtl" data-pack-context-menu role="dialog" aria-label="گزینه‌های جعبه" className={`cabinet-context-menu fixed z-[280] flex flex-col max-h-[calc(100dvh-1.25rem)] overflow-hidden text-right ${isMobile?'action-sheet inset-x-0 bottom-0 rounded-t-[2rem] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]':'rounded-2xl p-2 animate-scale-in'}`} style={desktopMenuStyle} onClick={event=>event.stopPropagation()}>
            <header className={`flex items-center gap-3 ${isMobile?'mb-4 px-1':'border-b border-white/[.07] px-2 pb-2 pt-1'}`}>
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-500/12 text-primary-200"><Boxes className="h-5 w-5"/></span>
                <span className="min-w-0 flex-1"><strong dir="auto" className="block truncate text-sm">{pack.name}</strong><small className="mt-0.5 block text-[10px] text-dark-500">{meta}</small></span>
                <button type="button" className="btn-icon h-9 w-9" onClick={()=>setMenuOpen(false)} aria-label="بستن"><X className="h-4 w-4"/></button>
            </header>
            <div className={`${isMobile?'':'pt-2'} min-h-0 overflow-y-auto overscroll-contain`}>{menuActions}</div>
            {isMobile && menuFooter}
        </section>
    </>}</SheetPresence>,document.body);
    const deleteDialog=createPortal(<SheetPresence>{confirmDelete && <div className="fixed inset-0 z-[290] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={()=>setConfirmDelete(false)}><section data-mobile-sheet dir="rtl" className="w-full max-w-sm rounded-3xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl" onClick={event=>event.stopPropagation()}><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-500/10 text-red-300"><Trash2 className="h-5 w-5"/></span><h3 className="flex-1 font-bold">حذف جعبه</h3><button className="btn-icon" onClick={()=>setConfirmDelete(false)}><X className="h-4 w-4"/></button></div><p dir="auto" className="mt-4 break-words text-sm leading-7 text-dark-300">برای فایل‌های داخل «{pack.name}» چه اتفاقی بیفتد؟</p><div className="mt-5 grid gap-2"><button className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-red-600 text-sm font-semibold text-white" onClick={()=>deletePack(true)}><Trash2 className="h-4 w-4"/>حذف جعبه و محتویات</button><button className="btn-secondary min-h-11" onClick={()=>deletePack(false)}>فقط حذف جعبه</button><button className="min-h-10 text-sm text-dark-400" onClick={()=>setConfirmDelete(false)}>بی‌خیال</button></div></section></div>}</SheetPresence>,document.body);
    const more=(grid=false)=><button type="button" title="گزینه‌های جعبه" aria-haspopup="dialog" aria-expanded={menuOpen} onClick={event=>{event.stopPropagation();const rect=event.currentTarget.getBoundingClientRect();setShowMore(false);setMenuAnchor({left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom});setMenuOpen(value=>!value)}} className={`absolute left-2 top-2 z-30 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 dark-media-overlay bg-black/60 text-white backdrop-blur hover:bg-white/[.10] ${grid ? 'md:static md:border-transparent md:bg-transparent' : ''}`}><MoreVertical className="h-4 w-4"/></button>;
    const selectionMark=selectionMode?<span className={`absolute right-2 top-2 z-30 flex h-6 w-6 items-center justify-center rounded-md border ${selected?'border-primary-400 bg-primary-500 text-white':'border-white/30 bg-dark-950/85'}`}>{selected&&<Check className="h-4 w-4"/>}</span>:null;
    if(viewMode==='list')return <><div role="button" tabIndex={0} data-selected={selected} {...hold} onContextMenu={openContextMenu} onClick={activate} onKeyDown={event=>{if(event.key==='Enter')activate(event)}} className="library-card group relative flex min-h-20 w-full cursor-pointer items-center gap-3 rounded-2xl p-2.5 text-right"><BlurredPreview active={pack.is_blurred} card compact/>{selectionMark}<span className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-primary-500/15 text-primary-200"><span className="absolute inset-0 transition duration-300"><PackCover pack={pack}/></span><span className="absolute bottom-1 right-1 z-20 rounded-md dark-media-overlay bg-black/65 px-1.5 py-0.5 text-[9px] text-white">جعبه</span></span><span className="min-w-0 flex-1 pl-10"><strong dir="auto" className="block truncate text-sm text-white">{pack.name}</strong><small className="mt-1 block text-dark-400">{meta}</small></span><ChevronLeft className="h-4 w-4 shrink-0 text-dark-500 transition group-hover:text-primary-200"/>{!selectionMode&&more()}</div>{menu}{deleteDialog}</>;
    const dense=viewMode==='dense';
    const compact=viewMode==='compact';
    const tight=dense||compact;
    return <><div role="button" tabIndex={0} data-selected={selected} {...hold} onContextMenu={openContextMenu} onClick={activate} onKeyDown={event=>{if(event.key==='Enter')activate(event)}} className={`library-card group relative min-w-0 max-w-full cursor-pointer overflow-hidden text-right ${tight?'rounded-2xl':'rounded-3xl'}`}><BlurredPreview active={pack.is_blurred} card/>{selectionMark}<span className={`relative flex w-full items-center justify-center overflow-hidden bg-gradient-to-br from-primary-500/20 to-dark-800 ${tight?'aspect-square rounded-t-2xl':'aspect-[4/3] rounded-t-3xl'}`}><span className="absolute inset-0 transition duration-300"><PackCover pack={pack}/></span>{!compact&&<span className="absolute right-2 top-2 z-20 rounded-lg dark-media-overlay bg-black/65 px-2 py-1 text-[10px] font-bold text-white backdrop-blur">جعبه</span>}</span><span className={`block min-w-0 md:flex md:items-start md:gap-1 ${compact?'p-1':dense?'p-2':'p-3'}`}><span className="block min-w-0 flex-1"><strong dir="auto" className={`block truncate text-right text-white ${compact?'text-[10px]':dense?'text-xs':'text-sm'} ${compact?'':'pl-8'}`}>{pack.name}</strong>{!tight&&<small className="mt-1 block truncate text-dark-400">{meta}</small>}</span>{!selectionMode&&more(true)}</span></div>{menu}{deleteDialog}</>;
}
