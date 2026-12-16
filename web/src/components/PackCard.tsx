import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Boxes, Check, ChevronLeft, DownloadCloud, ExternalLink, Eye, EyeOff, Globe, Loader2, MoreVertical, Pencil, Send, Trash2, X } from 'lucide-react';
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

function DefaultPackCover({className=''}:{className?:string}) {
    return <span className={`relative flex h-full w-full items-center justify-center overflow-hidden bg-gradient-to-br from-primary-500/35 via-[#17213a] to-sky-500/20 ${className}`}><span className="absolute -right-5 -top-7 h-24 w-24 rounded-full bg-white/10 blur-2xl"/><span className="absolute -bottom-8 -left-5 h-24 w-24 rounded-full bg-primary-400/20 blur-2xl"/><span className="relative flex h-14 w-14 rotate-[-6deg] items-center justify-center rounded-2xl border border-white/15 bg-black/25 text-primary-100 shadow-2xl backdrop-blur"><Boxes className="h-7 w-7"/></span></span>;
}

export default function PackCard({ pack, viewMode, onOpen, selected=false, selectionMode=false, onSelect }: { pack: PackSummary; viewMode: 'grid'|'dense'|'compact'|'list'; onOpen: () => void; selected?:boolean; selectionMode?:boolean; onSelect?:(multi:boolean)=>void }) {
    const [menuOpen,setMenuOpen]=useState(false);
    const [saving,setSaving]=useState(false);
    const [sending,setSending]=useState(false);
    const [confirmDelete,setConfirmDelete]=useState(false);
    const [menuAnchor,setMenuAnchor]=useState<{left:number;right:number;top:number;bottom:number}|null>(null);
    const remove=useDeletePack();
    const update=useUpdatePack();
    const addToast=useAppStore(state=>state.addToast);
    const cover=authenticatedMediaUrl(pack.cover_url||pack.cover_urls[0]||'');
    const meta=`${pack.item_count.toLocaleString('fa-IR')} آیتم`;
    const activate=(event?:React.MouseEvent|React.KeyboardEvent)=>{event?.stopPropagation();if(selectionMode)onSelect?.(true);else onOpen()};
    const openContextMenu=(event:React.MouseEvent)=>{if(selectionMode)return;event.preventDefault();event.stopPropagation();setMenuAnchor({left:event.clientX,right:event.clientX,top:event.clientY,bottom:event.clientY});setMenuOpen(true)};
    const openEdit=()=>{setMenuOpen(false);onOpen();window.setTimeout(()=>window.dispatchEvent(new Event('komod-pack-edit')),80)};
    const saveOffline=async()=>{setMenuOpen(false);setSaving(true);try{const {data}=await api.get<Pack>(`/packs/${pack.id}`);await savePackOffline(data);addToast(`جعبه «${pack.name}» آفلاین شد.`)}catch(error){addToast(error instanceof Error?error.message:'ذخیره جعبه انجام نشد.','error')}finally{setSaving(false)}};
    const sendToTelegram=async()=>{setMenuOpen(false);setSending(true);try{const {data}=await api.get<Pack>(`/packs/${pack.id}`);await sendFilesToTelegram(data.items.map(item=>item.file.id));addToast('محتوای جعبه به تلگرام فرستاده شد.')}catch(error:any){addToast(error?.response?.data?.detail||'ارسال جعبه انجام نشد.','error')}finally{setSending(false)}};
    const toggleBlur=async()=>{setMenuOpen(false);try{await update.mutateAsync({id:pack.id,is_blurred:!pack.is_blurred});addToast(pack.is_blurred?'کارت جعبه واضح شد.':'کارت جعبه محو شد.')}catch(error:any){addToast(error?.response?.data?.detail||'تغییر نمایش جعبه انجام نشد.','error')}};
    const sharePublic=async()=>{setMenuOpen(false);try{const {data}=await api.post<{url:string}>(`/shares/pack/${pack.id}`,{expires_in_hours:168,allow_download:true});await navigator.clipboard.writeText(`${window.location.origin}${data.url}`);addToast('پیوند عمومی جعبه ساخته و کپی شد.')}catch(error:any){addToast(error?.response?.data?.detail||'ساخت پیوند عمومی انجام نشد.','error')}};
    const revokePublic=async()=>{setMenuOpen(false);try{const {data}=await api.delete<{revoked:boolean}>(`/shares/pack/${pack.id}`);addToast(data.revoked?'پیوند عمومی جعبه لغو شد.':'پیوند فعالی برای این جعبه نبود.','info')}catch(error:any){addToast(error?.response?.data?.detail||'لغو پیوند انجام نشد.','error')}};
    const deletePack=(deleteFiles:boolean)=>{setConfirmDelete(false);addToast('حذف در پس‌زمینه شروع شد…','info');void remove.mutateAsync({id:pack.id,deleteFiles}).then(()=>addToast(deleteFiles?'جعبه و محتویاتش حذف شدند.':'جعبه حذف شد.')).catch((error:any)=>addToast(error?.response?.data?.detail||'حذف جعبه انجام نشد.','error'))};
    useEffect(()=>{if(!menuOpen&&!confirmDelete)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'){setMenuOpen(false);setConfirmDelete(false)}};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close)},[confirmDelete,menuOpen]);
    const isMobile=window.innerWidth<640;
    const desktopMenuWidth=Math.min(448,window.innerWidth-20);
    const desktopMenuHeight=286;
    const desktopMenuStyle=menuAnchor&&!isMobile?{
        width:desktopMenuWidth,
        left:Math.min(Math.max(10,menuAnchor.left-desktopMenuWidth/2),Math.max(10,window.innerWidth-desktopMenuWidth-10)),
        top:Math.min(Math.max(10,menuAnchor.bottom+8),Math.max(10,window.innerHeight-desktopMenuHeight-10)),
    }:undefined;
    const menuActions=<div data-pack-menu-actions className="grid grid-cols-2 gap-1.5 overflow-y-auto overscroll-contain">
        <button className="context-menu-item min-h-12 w-full rounded-xl bg-white/[.025]" onClick={()=>{setMenuOpen(false);onOpen()}}><ExternalLink className="h-5 w-5"/> بازکردن</button>
        <button className="context-menu-item min-h-12 w-full rounded-xl bg-white/[.025]" onClick={openEdit}><Pencil className="h-5 w-5"/> ویرایش جعبه</button>
        <button className="context-menu-item min-h-12 w-full rounded-xl bg-white/[.025]" disabled={sending} onClick={()=>void sendToTelegram()}>{sending?<Loader2 className="h-5 w-5 animate-spin"/>:<Send className="h-5 w-5"/>} ارسال به تلگرام</button>
        <button className="context-menu-item min-h-12 w-full rounded-xl bg-white/[.025]" onClick={()=>void sharePublic()}><Globe className="h-5 w-5"/> پیوند عمومی</button>
        <button className="context-menu-item min-h-12 w-full rounded-xl bg-white/[.025]" onClick={()=>void revokePublic()}><X className="h-5 w-5"/> لغو پیوند عمومی</button>
        <button className="context-menu-item min-h-12 w-full rounded-xl bg-white/[.025]" disabled={saving} onClick={()=>void saveOffline()}>{saving?<Loader2 className="h-5 w-5 animate-spin"/>:<DownloadCloud className="h-5 w-5"/>} ذخیره آفلاین</button>
        <button className="context-menu-item min-h-12 w-full rounded-xl bg-white/[.025]" disabled={update.isPending} onClick={()=>void toggleBlur()}>{pack.is_blurred?<Eye className="h-5 w-5"/>:<EyeOff className="h-5 w-5"/>} {pack.is_blurred?'واضح کردن':'محو کردن'}</button>
        <button className="context-menu-item min-h-12 w-full rounded-xl bg-red-500/[.06] text-red-300" onClick={()=>{setMenuOpen(false);setConfirmDelete(true)}}><Trash2 className="h-5 w-5"/> حذف جعبه</button>
    </div>;
    const menu=menuOpen&&createPortal(<>
        <button type="button" aria-label="بستن منوی جعبه" className="fixed inset-0 z-[279] bg-black/65 backdrop-blur-sm sm:bg-black/25" onClick={()=>setMenuOpen(false)}/>
        <section dir="rtl" data-pack-context-menu className={`black-glass-menu fixed z-[280] max-h-[calc(100dvh-1.25rem)] overflow-hidden text-right ${isMobile?'inset-x-0 bottom-0 rounded-t-[2rem] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] animate-slide-up':'rounded-2xl p-2 animate-scale-in'}`} style={desktopMenuStyle} onClick={event=>event.stopPropagation()}>
            {isMobile&&<span className="mx-auto mb-3 block h-1 w-11 rounded-full bg-white/20"/>}
            <header className={`flex items-center gap-3 ${isMobile?'mb-4 px-1':'border-b border-white/[.07] px-2 pb-2 pt-1'}`}>
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-500/12 text-primary-200"><Boxes className="h-5 w-5"/></span>
                <span className="min-w-0 flex-1"><strong dir="auto" className="block truncate text-sm">{pack.name}</strong><small className="mt-0.5 block text-[10px] text-dark-500">{meta}</small></span>
                <button type="button" className="btn-icon h-9 w-9" onClick={()=>setMenuOpen(false)} aria-label="بستن"><X className="h-4 w-4"/></button>
            </header>
            <div className={`${isMobile?'':'pt-2'} min-h-0 overflow-y-auto`}>{menuActions}</div>
        </section>
    </>,document.body);
    const deleteDialog=confirmDelete&&createPortal(<div className="fixed inset-0 z-[290] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={()=>setConfirmDelete(false)}><section dir="rtl" className="w-full max-w-sm rounded-3xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl" onClick={event=>event.stopPropagation()}><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-500/10 text-red-300"><Trash2 className="h-5 w-5"/></span><h3 className="flex-1 font-bold">حذف جعبه</h3><button className="btn-icon" onClick={()=>setConfirmDelete(false)}><X className="h-4 w-4"/></button></div><p dir="auto" className="mt-4 break-words text-sm leading-7 text-dark-300">برای فایل‌های داخل «{pack.name}» چه اتفاقی بیفتد؟</p><div className="mt-5 grid gap-2"><button className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-red-600 text-sm font-semibold text-white" onClick={()=>deletePack(true)}><Trash2 className="h-4 w-4"/>حذف جعبه و محتویات</button><button className="btn-secondary min-h-11" onClick={()=>deletePack(false)}>فقط حذف جعبه</button><button className="min-h-10 text-sm text-dark-400" onClick={()=>setConfirmDelete(false)}>بی‌خیال</button></div></section></div>,document.body);
    const more=<button type="button" title="گزینه‌های جعبه" onClick={event=>{event.stopPropagation();const rect=event.currentTarget.getBoundingClientRect();setMenuAnchor({left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom});setMenuOpen(value=>!value)}} className="absolute left-2 top-2 z-30 flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 dark-media-overlay bg-black/60 text-white backdrop-blur hover:bg-primary-500/30"><MoreVertical className="h-4 w-4"/></button>;
    const selectionMark=selectionMode?<span className={`absolute right-2 top-2 z-30 flex h-6 w-6 items-center justify-center rounded-md border ${selected?'border-primary-400 bg-primary-500 text-white':'border-white/30 bg-dark-950/85'}`}>{selected&&<Check className="h-4 w-4"/>}</span>:null;
    if(viewMode==='list')return <><div role="button" tabIndex={0} data-selected={selected} onContextMenu={openContextMenu} onClick={activate} onKeyDown={event=>{if(event.key==='Enter')activate(event)}} className="library-card group relative flex min-h-20 w-full cursor-pointer items-center gap-3 rounded-2xl p-2.5 text-right"><BlurredPreview active={pack.is_blurred} card compact/>{selectionMark}<span className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-primary-500/15 text-primary-200"><span className="absolute inset-0 transition duration-300">{cover?<img src={cover} alt="" className="h-full w-full object-cover" style={{objectPosition:`${pack.cover_position_x??50}% ${pack.cover_position_y??50}%`,transform:`scale(${(pack.cover_zoom??100)/100})`}} loading="lazy"/>:<DefaultPackCover/>}</span><span className="absolute bottom-1 right-1 z-20 rounded-md dark-media-overlay bg-black/65 px-1.5 py-0.5 text-[9px] text-white">جعبه</span></span><span className="min-w-0 flex-1 pl-10"><strong dir="auto" className="block truncate text-sm text-white">{pack.name}</strong><small className="mt-1 block text-dark-400">{meta}</small></span><ChevronLeft className="h-4 w-4 shrink-0 text-dark-500 transition group-hover:text-primary-200"/>{!selectionMode&&more}</div>{menu}{deleteDialog}</>;
    const dense=viewMode==='dense';
    const compact=viewMode==='compact';
    const tight=dense||compact;
    return <><div role="button" tabIndex={0} data-selected={selected} onContextMenu={openContextMenu} onClick={activate} onKeyDown={event=>{if(event.key==='Enter')activate(event)}} className={`library-card group relative min-w-0 max-w-full cursor-pointer overflow-hidden text-right ${tight?'rounded-2xl':'rounded-3xl'}`}><BlurredPreview active={pack.is_blurred} card/>{selectionMark}<span className={`relative flex w-full items-center justify-center overflow-hidden bg-gradient-to-br from-primary-500/20 to-dark-800 ${tight?'aspect-square rounded-t-2xl':'aspect-[4/3] rounded-t-3xl'}`}><span className="absolute inset-0 transition duration-300">{cover?<img src={cover} alt="" className="h-full w-full object-cover transition duration-300 group-hover:scale-105" style={{objectPosition:`${pack.cover_position_x??50}% ${pack.cover_position_y??50}%`,transform:`scale(${(pack.cover_zoom??100)/100})`}} loading="lazy"/>:<DefaultPackCover/>}</span>{!compact&&<span className="absolute right-2 top-2 z-20 rounded-lg dark-media-overlay bg-black/65 px-2 py-1 text-[10px] font-bold text-white backdrop-blur">📦 جعبه</span>}</span><span className={`block min-w-0 ${compact?'p-1':dense?'p-2':'p-3'}`}><strong dir="auto" className={`block truncate text-white ${compact?'text-[10px]':dense?'text-xs':'text-sm'} ${compact?'':'pl-8'}`}>{pack.name}</strong>{!tight&&<small className="mt-1 block truncate text-dark-400">{meta}</small>}</span>{!selectionMode&&more}</div>{menu}{deleteDialog}</>;
}
