import OpenModeActions from './OpenModeActions';
import CabinetPopover from './CabinetPopover';
import { ChatThumbnail, chatUrl } from './ChatThumbnail';
import { SlidersHorizontal } from 'lucide-react';
import SheetPresence, {motionEnabled} from './SheetPresence';
import {collapsePlayer} from '../lib/playerMotion';
import PackChat from './PackChat';
import { useVisibleCaption } from './TagChips';
import { FileText, File as FileIcon, Music, Film, Image, MessageSquareText, MoreVertical } from 'lucide-react';
import { Check, CheckSquare } from './Checks';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Folder as DrawerIcon, AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowLeft, ArrowRight, Bold, BookOpen, Boxes, ChevronLeft, ChevronRight, Code2, DownloadCloud, Eye, EyeOff, Grid3X3, Heading2, Italic, Link2, List, ListChecks, Loader2, Maximize2, Minimize2, Minus, PanelBottomClose, Pencil, PencilLine, Plus, Quote, Save, Search, Send, Square, Table2, Trash2, Upload, X } from 'lucide-react';
import { api, canPreviewText, Folder, Pack, PackSummary, sendFilesToTelegram, TelegramFile, useAddPackItems, useCreatePack, useDeleteFiles, useDeletePack, useFiles, useFolderTree, usePack, usePacks, useRemovePackItem, useRemovePackItems, useReorderPack, useUpdatePack, useUploadFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import CustomSelect from './CustomSelect';
import ZoomableImage from './ZoomableImage';
import { getMarkdownSettings, getMarkdownThemeOptions, markdownFonts } from '../lib/markdownSettings';
import { folderTreeLabel } from '../lib/folderTreeLabel';
import { saveFileOffline } from '../lib/offline';

const MarkdownContent=lazy(()=>import('./MarkdownContent'));
const InlineMediaPlayer=lazy(()=>import('./MediaPlayer').then(module=>({default:module.InlineMediaPlayer})));
const InternalFileLinkPicker=lazy(()=>import('./InternalFileLinkPicker'));

const packTextPreviewCache = new Map<number,string>();
const packReaderFonts=markdownFonts;

function flattenFolders(items:Folder[],depth=0):Array<{value:number|null;label:string;icon?:React.ReactNode}>{return items.flatMap(folder=>[{value:folder.id,label:folderTreeLabel(folder.name,depth),icon:<DrawerIcon aria-hidden="true" className="h-4 w-4 shrink-0"/>},...flattenFolders(folder.children||[],depth+1)])}

function FilePlaceholder({type,className=''}:{type:string;className?:string}) {
    const Icon = type==='audio'?Music:type==='video'?Film:type==='image'?Image:type==='text'?FileText:FileIcon;
    return <span className={'flex items-center justify-center bg-primary-500/10 text-primary-200 '+className}><Icon size={22}/></span>;
}

function SafeThumbnail({src,type,className='',alt=''}:{src?:string|null;type:string;className?:string;alt?:string}) {
    const [failed,setFailed]=useState(false);
    useEffect(()=>setFailed(false),[src]);
    return !src||failed?<FilePlaceholder type={type} className={className}/>:<img loading="lazy" decoding="async" src={authenticatedUrl(src)} alt={alt} onError={()=>setFailed(true)} className={className}/>;
}

function PackImage({file}:{file:TelegramFile}) {
    const high=authenticatedUrl(file.stream_url);
    const preview=authenticatedUrl(`/api/stream/${file.id}/thumbnail?quality=best`);
    const [scale,setScale]=useState(1);
    useEffect(()=>setScale(1),[file.id]);
    return <div className="relative h-full w-full">
        <ZoomableImage src={high} previewSrc={preview} alt={file.file_name} scale={scale} onScaleChange={setScale}/>
        {scale>1&&<button type="button" className="photo-zoom absolute bottom-3 right-3 rounded-full dark-media-overlay bg-black/65 px-4 py-2 text-sm tabular-nums backdrop-blur" title="بازنشانی زوم" onClick={()=>setScale(1)}><bdi dir="ltr">{scale.toLocaleString('fa-IR',{style:'percent'})}</bdi></button>}
    </div>;
}

function authenticatedUrl(url:string) {
    if(!url||url.startsWith('blob:')||url.startsWith('data:')) return url;
    if(/[?&]token=/.test(url)) return url;
    const token=localStorage.getItem('access_token')||'';
    return `${url}${url.includes('?')?'&':'?'}token=${encodeURIComponent(token)}`;
}

function friendlyError(error:unknown) {
    const candidate=error as {code?:string;response?:{data?:{detail?:string}};message?:string};
    if(candidate?.code==='ECONNABORTED'||/timeout|15\s*seconds?/i.test(candidate?.message||'')) return 'پاسخ سرور دیر رسید. اتصال را بررسی کن و دوباره تلاش کن.';
    return candidate?.response?.data?.detail||candidate?.message||'عملیات انجام نشد. دوباره تلاش کن.';
}

function VisibilitySwitch({checked,onChange}:{checked:boolean;onChange:(value:boolean)=>void}) {
    return <button type="button" onClick={()=>onChange(!checked)} className="mt-4 flex w-full items-center gap-3 rounded-2xl border border-white/[.07] bg-white/[.035] p-3 text-right">
        <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${checked?'bg-primary-500/15 text-primary-200':'bg-white/[.05] text-dark-400'}`}>{checked?<EyeOff className="h-4 w-4"/>:<Eye className="h-4 w-4"/>}</span>
        <span className="min-w-0 flex-1"><strong className="block text-sm">فایل‌ها فقط داخل جعبه باشند</strong><small className="mt-0.5 block text-xs text-dark-500">{checked?'نسخه جداگانه‌شان در کشو پنهان است.':'فایل‌ها داخل جعبه و جداگانه در کشو دیده می‌شوند.'}</small></span>
        <span className={`relative h-7 w-12 shrink-0 rounded-full p-1 transition ${checked?'bg-primary-500':'bg-dark-700'}`}><span className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${checked?'-translate-x-5':'translate-x-0'}`}/></span>
    </button>;
}

function PackConfirmDialog({title,description,confirmLabel,onConfirm,onClose,secondaryLabel,onSecondary}:{title:string;description:string;confirmLabel:string;onConfirm:()=>void;onClose:()=>void;pending?:boolean;secondaryLabel?:string;onSecondary?:()=>void}) {
    return <div className="fixed inset-0 z-[260] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={onClose}><section data-mobile-sheet dir="rtl" className="w-full max-w-sm rounded-3xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl" onClick={event=>event.stopPropagation()}><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-500/10 text-red-300"><Trash2 className="h-5 w-5"/></span><h3 className="mt-4 text-lg font-bold">{title}</h3><p dir="auto" className="mt-2 break-words text-sm leading-7 text-dark-400">{description}</p><div className="mt-5 grid gap-2"><button className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-red-600 text-sm font-semibold text-white" onClick={onConfirm}><Trash2 className="h-4 w-4"/>{confirmLabel}</button>{secondaryLabel&&onSecondary&&<button className="btn-secondary min-h-11" onClick={onSecondary}>{secondaryLabel}</button>}<button className="min-h-10 text-sm text-dark-400" onClick={onClose}>بی‌خیال</button></div></section></div>;
}

function PackContent({file,packId,onRead,queue,move,minimize}:{file:TelegramFile;packId:number;onRead:()=>void;queue:TelegramFile[];move:(id:number)=>void;minimize:()=>void}) {
    const {addToast,startQueue,setPlayerMinimized,setContentPreviewFile,setContentPreviewMinimized}=useAppStore();
    useEffect(()=>{
        const store=useAppStore.getState();
        if((file.file_type==='video'||file.file_type==='audio')&&store.previewFile&&store.isPlayerMinimized){
            store.setPreviewFile(null);
        }
    },[file.id,file.file_type]);
    const defaults=useRef(getMarkdownSettings()).current;
    const [text,setText]=useState(()=>packTextPreviewCache.get(file.id)||'');
    const [draft,setDraft]=useState(()=>packTextPreviewCache.get(file.id)||'');
    const [loading,setLoading]=useState(false);
    const [editing,setEditing]=useState(false);
    const [saving,setSaving]=useState(false);
    const [toolsVisible,setToolsVisible]=useState(false);
    const [readerFontSize,setReaderFontSize]=useState(defaults.fontSize);
    const [readerLineHeight,setReaderLineHeight]=useState(defaults.lineHeight);
    const [readerFont,setReaderFont]=useState(defaults.font);
    const [readerTone,setReaderTone]=useState(defaults.theme);
    const [readerAlign,setReaderAlign]=useState<'right'|'left'|'center'|'justify'>(defaults.align);
    const [showInternalLinkPicker,setShowInternalLinkPicker]=useState(false);
    const editorRef=useRef<HTMLTextAreaElement|null>(null);
    const mediaContainerRef=useRef<HTMLDivElement|null>(null);
    const textLoadVersionRef=useRef(0);
    useEffect(()=>{
        const cached=packTextPreviewCache.get(file.id)||'';
        setText(cached); setDraft(cached); setLoading(false); setEditing(false);
        if(!canPreviewText(file)) return;
        if(cached)return;
        let active=true; const loadVersion=++textLoadVersionRef.current; setLoading(true);
        api.get<{content:string}>(`/files/${file.id}/text`).then(({data})=>{packTextPreviewCache.set(file.id,data.content);if(active&&loadVersion===textLoadVersionRef.current){setText(data.content);setDraft(data.content)}}).catch(()=>{if(active&&loadVersion===textLoadVersionRef.current)setText('پیش‌نمایش متن آماده نشد.')}).finally(()=>{if(active&&loadVersion===textLoadVersionRef.current)setLoading(false)});
        return()=>{active=false};
    },[file]);
    useEffect(()=>{localStorage.setItem('komod-reader-font-size',String(readerFontSize));localStorage.setItem('komod-reader-line-height',String(readerLineHeight));localStorage.setItem('komod-reader-font',readerFont);localStorage.setItem('komod-reader-tone',readerTone);localStorage.setItem('komod-reader-align',readerAlign)},[readerAlign,readerFont,readerFontSize,readerLineHeight,readerTone]);
    const rememberPackOrigin=()=>sessionStorage.setItem('komod-pack-preview-origin',JSON.stringify({packId,fileId:file.id}));
    const handoff=useRef<Animation>();
    useEffect(()=>()=>handoff.current?.cancel(),[]);
    const minimizeMedia=async()=>{
        const container=mediaContainerRef.current;
        if(!container||handoff.current)return;
        const media=container.querySelector('video,audio') as HTMLMediaElement|null;
        if(typeof container.animate==='function'&&motionEnabled()){
            const bounds=container.getBoundingClientRect();
            const target=new DOMRect(bounds.x,bounds.y,bounds.width,56);
            const animation=collapsePlayer(container,target);
            handoff.current=animation;
            try{await animation.finished}catch{return}
            if(!container.isConnected)return;
        }
        if(media&&Number.isFinite(media.currentTime)&&media.currentTime>0){
            sessionStorage.setItem(`komod-player-resume-${file.id}`,String(media.currentTime));
        }
        startQueue(queue,queue.findIndex(entry=>entry.id===file.id),'other',Boolean(media?.paused));
        setPlayerMinimized(true);
        minimize();
    };
    const minimizeText=()=>{rememberPackOrigin();setContentPreviewFile(file);setContentPreviewMinimized(true);window.dispatchEvent(new Event('komod-pack-close'))};
    useEffect(()=>{const minimize=()=>{if(file.file_type==='video'||file.file_type==='audio')minimizeMedia();else if(canPreviewText(file))minimizeText()};window.addEventListener('komod-pack-minimize-content',minimize);return()=>window.removeEventListener('komod-pack-minimize-content',minimize)});
    if(file.file_type==='image') return <PackImage file={file}/>;
    if(file.file_type==='video'||file.file_type==='audio') return <div ref={mediaContainerRef} className="relative h-full w-full"><InlineMediaPlayer file={file} queue={queue} move={move} expanded={file.file_type==='video'}/></div>;
    if(canPreviewText(file)) {
        const toneOptions=getMarkdownThemeOptions();
        const save=async()=>{setSaving(true);try{const {data}=await api.patch<{content:string}>(`/files/${file.id}/text`,{content:draft});packTextPreviewCache.set(file.id,data.content);textLoadVersionRef.current+=1;setText(data.content);setDraft(data.content);setEditing(false);addToast('تغییرات متن ذخیره شد.')}catch(error:any){addToast(error?.response?.data?.detail||'ذخیره متن انجام نشد. دوباره تلاش کن.','error')}finally{setSaving(false)}};
        const insert=(before:string,after='',sample='متن')=>{const input=editorRef.current;if(!input)return;const start=input.selectionStart,end=input.selectionEnd,selected=draft.slice(start,end)||sample;const next=`${draft.slice(0,start)}${before}${selected}${after}${draft.slice(end)}`;setDraft(next);requestAnimationFrame(()=>{input.focus();input.setSelectionRange(start+before.length,start+before.length+selected.length)})};
        const tools=[['عنوان',Heading2,()=>insert('## ','','عنوان')],['ضخیم',Bold,()=>insert('**','**')],['کج',Italic,()=>insert('_','_')],['پیوند وب',Link2,()=>insert('[','](https://)')],['فهرست',ListChecks,()=>insert('- ','','مورد')],['نقل‌قول',Quote,()=>insert('> ','','نقل‌قول')],['کد',Code2,()=>insert('```\n','\n```','code')],['جدول',Table2,()=>insert('| عنوان | مقدار |\n| --- | --- |\n| ',' |','متن')]] as const;
        return <><div className="m-3 flex h-[calc(100%_-_1.5rem)] min-h-0 w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/[.07] bg-dark-950/45 sm:m-6 sm:h-[calc(100%_-_3rem)]"><div className="flex shrink-0 items-center justify-between border-b border-white/[.06] p-2"><div className="grid grid-cols-2 rounded-xl bg-white/[.04] p-1"><button type="button" onClick={()=>setEditing(false)} className={`flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs transition ${!editing?'bg-primary-500 text-white':'text-dark-400 hover:text-white'}`}><BookOpen className="h-3.5 w-3.5"/>مطالعه</button><button type="button" onClick={()=>setEditing(true)} className={`flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs transition ${editing?'bg-primary-500 text-white':'text-dark-400 hover:text-white'}`}><PencilLine className="h-3.5 w-3.5"/>ویرایش</button></div>{!editing&&<button className="btn-icon" title="تنظیمات مطالعه" aria-expanded={toolsVisible} onClick={()=>setToolsVisible(v=>!v)}><SlidersHorizontal size={18}/></button>}{editing&&<button disabled={saving} className="flex h-9 items-center gap-1.5 rounded-xl bg-primary-500/15 px-3 text-xs font-semibold text-primary-100" onClick={()=>void save()}>{saving?<Loader2 className="h-3.5 w-3.5 animate-spin"/>:<Check className="h-3.5 w-3.5"/>}ذخیره</button>}</div>{!editing&&toolsVisible&&<div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-white/[.06] p-2"><div className="min-w-36 shrink-0"><CustomSelect value={readerFont} onChange={setReaderFont} options={packReaderFonts}/></div><div className="min-w-32 shrink-0"><CustomSelect value={readerTone} onChange={setReaderTone} options={toneOptions}/></div><div className="flex shrink-0 items-center rounded-xl border border-white/[.07] bg-dark-800/70 p-1"><button className="btn-icon h-8 w-8" disabled={readerFontSize<=13} onClick={()=>setReaderFontSize(value=>Math.max(13,value-1))}><Minus className="h-3.5 w-3.5"/></button><span dir="ltr" className="min-w-10 text-center text-[10px] text-dark-300">{readerFontSize}px</span><button className="btn-icon h-8 w-8" disabled={readerFontSize>=24} onClick={()=>setReaderFontSize(value=>Math.min(24,value+1))}><Plus className="h-3.5 w-3.5"/></button></div><div className="flex shrink-0 items-center rounded-xl border border-white/[.07] bg-dark-800/70 p-1">{([['right',AlignRight],['center',AlignCenter],['left',AlignLeft],['justify',AlignJustify]] as const).map(([value,Icon])=><button key={value} className={`btn-icon h-8 w-8 ${readerAlign===value?'bg-primary-500/15 text-primary-200':''}`} onClick={()=>setReaderAlign(value)}><Icon className="h-3.5 w-3.5"/></button>)}</div><div className="flex shrink-0 items-center rounded-xl border border-white/[.07] bg-dark-800/70 p-1"><button className="btn-icon h-8 w-8" disabled={readerLineHeight<=1.4} onClick={()=>setReaderLineHeight(value=>Math.max(1.4,Number((value-.1).toFixed(1))))}><Minus className="h-3.5 w-3.5"/></button><span dir="ltr" className="min-w-8 text-center text-[10px] text-dark-300">{readerLineHeight.toFixed(1)}</span><button className="btn-icon h-8 w-8" disabled={readerLineHeight>=2.8} onClick={()=>setReaderLineHeight(value=>Math.min(2.8,Number((value+.1).toFixed(1))))}><Plus className="h-3.5 w-3.5"/></button></div></div>}{editing&&<div className="flex shrink-0 gap-1 overflow-x-auto border-b border-white/[.06] p-2">{tools.map(([label,Icon,action])=><button key={label} type="button" title={label} onClick={action} className="btn-icon h-9 w-9 shrink-0"><Icon className="h-4 w-4"/></button>)}<button type="button" title="پیوند به فایل کمد" onClick={()=>setShowInternalLinkPicker(true)} className="btn-icon h-9 w-9 shrink-0"><Link2 className="h-4 w-4"/></button></div>}<div className="min-h-0 flex-1 overflow-auto p-3 sm:p-5">{loading?<span className="flex items-center justify-center gap-2 text-dark-400"><Loader2 className="h-4 w-4 animate-spin"/>در حال خواندن متن…</span>:editing?<textarea ref={editorRef} dir="auto" value={draft} onChange={event=>setDraft(event.target.value)} className="input h-full min-h-[18rem] w-full resize-none text-right leading-8"/>:<MarkdownContent content={text} wide fontSize={readerFontSize} lineHeight={readerLineHeight} theme={readerTone} fontFamily={readerFont} align={readerAlign}/>}</div></div>{showInternalLinkPicker&&<InternalFileLinkPicker onClose={()=>setShowInternalLinkPicker(false)} onSelect={linkedFile=>{insert('[',`](komod://file/${linkedFile.id})`,linkedFile.file_name);setShowInternalLinkPicker(false)}}/>}</>;
    }
    return <button type="button" onClick={onRead} className="max-w-lg p-8 text-center"><FilePlaceholder type={file.file_type} className="mx-auto h-32 w-32 rounded-[2rem]"/><h3 dir="auto" className="mt-5 break-words text-lg font-bold">{file.file_name}</h3></button>;
}

export function CreatePackModal({ fileIds, parentFolderId, packs, onClose, onCreated }: { fileIds: number[]; parentFolderId: number|null; packs:PackSummary[]; onClose:()=>void; onCreated:(pack:Pack)=>void }) {
    const {data:allPacks=[]}=usePacks(null,true); const {data:folderTree=[]}=useFolderTree(); const availablePacks=allPacks.length?allPacks:packs; const folderOptions=[{value:null,label:'صفحه اصلی کمد'},...flattenFolders(folderTree)];
    const [mode,setMode]=useState<'new'|'existing'>(packs.length?'existing':'new'); const [selectedPack,setSelectedPack]=useState<number|null>(packs[0]?.id||null); const [selectedFolder,setSelectedFolder]=useState<number|null>(parentFolderId);
    const [name,setName]=useState(''); const [description,setDescription]=useState(''); const [hideMemberFiles,setHideMemberFiles]=useState(false); const [submitError,setSubmitError]=useState(''); const create=useCreatePack(); const add=useAddPackItems();
    const submit=async()=>{setSubmitError('');try{if(mode==='existing'&&selectedPack){onCreated(await add.mutateAsync({id:selectedPack,fileIds}));return}if(!name.trim())return;onCreated(await create.mutateAsync({name:name.trim(),description:description.trim()||undefined,parent_folder_id:selectedFolder,hide_member_files:hideMemberFiles,file_ids:fileIds}))}catch(error){setSubmitError(friendlyError(error))}};
    const pending=create.isPending||add.isPending;
    return <div className="fixed inset-0 z-[230] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={onClose}><div data-mobile-sheet dir="rtl" className="w-full max-w-md rounded-3xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl" onClick={event=>event.stopPropagation()}><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-500/15 text-primary-200"><Boxes className="h-5 w-5"/></span><div className="flex-1"><h2 className="font-bold">افزودن به جعبه</h2><p className="mt-0.5 text-xs text-dark-400">{fileIds.length.toLocaleString('fa-IR')} فایل انتخاب شده</p></div><button className="btn-icon" onClick={onClose}><X className="h-5 w-5"/></button></div>{availablePacks.length>0&&<div className="mt-4 grid grid-cols-2 rounded-xl bg-dark-800 p-1"><button onClick={()=>{setMode('existing');setSubmitError('')}} className={`rounded-lg py-2 text-xs ${mode==='existing'?'bg-primary-500 text-white':'text-dark-400'}`}>جعبه‌های موجود</button><button onClick={()=>{setMode('new');setSubmitError('')}} className={`rounded-lg py-2 text-xs ${mode==='new'?'bg-primary-500 text-white':'text-dark-400'}`}>جعبه تازه</button></div>}{mode==='existing'?<div className="mt-4 max-h-60 space-y-2 overflow-y-auto">{availablePacks.map(pack=><button key={pack.id} onClick={()=>setSelectedPack(pack.id)} className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-right ${selectedPack===pack.id?'border-primary-400/40 bg-primary-500/10':'border-white/[.07] bg-white/[.025]'}`}><span className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl bg-primary-500/10"><SafeThumbnail src={pack.cover_url} type="file" className="h-full w-full object-cover"/></span><span className="min-w-0 flex-1"><strong dir="auto" className="block truncate text-sm">{pack.name}</strong><small className="text-dark-500">{pack.item_count.toLocaleString('fa-IR')} آیتم · {folderOptions.find(item=>item.value===pack.parent_folder_id)?.label||'کشو'}</small></span></button>)}</div>:<><label className="mt-5 block text-xs text-dark-300">نام جعبه<input autoFocus dir="rtl" value={name} onChange={e=>setName(e.target.value)} className="input mt-2 w-full text-right" placeholder="مثلاً سفر شمال"/></label><label className="mt-4 block text-xs text-dark-300">توضیحات کوتاه<textarea dir="rtl" value={description} onChange={e=>setDescription(e.target.value)} className="input mt-2 min-h-24 w-full resize-none text-right" placeholder="این فایل‌ها درباره چی هستند؟"/></label><CustomSelect className="mt-4" label="محل جعبه" value={selectedFolder} onChange={setSelectedFolder} options={folderOptions}/><VisibilitySwitch checked={hideMemberFiles} onChange={setHideMemberFiles}/></>}{submitError&&<p className="mt-3 rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-300">{submitError}</p>}<div className="mt-5 flex gap-2"><button disabled={pending||(mode==='new'?!name.trim():!selectedPack)} className="btn-primary flex flex-1 items-center justify-center gap-2" onClick={()=>void submit()}>{pending?<Loader2 className="h-4 w-4 animate-spin"/>:<Boxes className="h-4 w-4"/>}{mode==='new'?'ساخت جعبه':'افزودن'}</button><button className="btn-secondary" onClick={onClose}>لغو</button></div></div></div>;
}

export function PackViewer({ packId, editOnOpen=false, initialFileId, onClose, onOpenFile }: { packId:number; editOnOpen?:boolean; initialFileId?:number|null; onClose:()=>void; onOpenFile:(file:TelegramFile)=>void }) {
    const {setActiveContextMenu,addToast}=useAppStore(); const {data:pack,isLoading,isError,refetch}=usePack(packId); const [coverSearch,setCoverSearch]=useState(''); const [coverPage,setCoverPage]=useState(1); const remove=useRemovePackItem(); const removeMany=useRemovePackItems(); const reorder=useReorderPack(); const deleteFiles=useDeleteFiles(); const del=useDeletePack(); const update=useUpdatePack(); const upload=useUploadFile(); const [index,setIndex]=useState(0); const [editing,setEditing]=useState(editOnOpen); const [coverPickerOpen,setCoverPickerOpen]=useState(false); const [editCoverFileId,setEditCoverFileId]=useState<number|null>(null); const [editCoverX,setEditCoverX]=useState(50); const [editCoverY,setEditCoverY]=useState(50); const [editCoverZoom,setEditCoverZoom]=useState(100); const [cleanView,setCleanView]=useState(false); const [trayVisible,setTrayVisible]=useState(false); const [selectionMode,setSelectionMode]=useState(false); const [selectedItemIds,setSelectedItemIds]=useState<Set<number>>(new Set()); const [confirmDelete,setConfirmDelete]=useState<'pack'|'item'|'selected-remove'|'selected-delete'|null>(null); const [viewMode,setViewMode]=useState<'carousel'|'grid'|'list'>(()=>(localStorage.getItem('komod-pack-view') as 'carousel'|'grid'|'list')||'carousel'); const [motionDirection,setMotionDirection]=useState<'next'|'previous'>('next'); const [editName,setEditName]=useState(''); const [editDescription,setEditDescription]=useState(''); const [editHidden,setEditHidden]=useState(false); const longPressRef=useRef<number|null>(null); const trayTimerRef=useRef<number|null>(null); const swipeStartRef=useRef<{x:number;y:number}|null>(null); const coverDragRef=useRef<{x:number;y:number;coverX:number;coverY:number}|null>(null);
    const {data:libraryImages,isFetching:coverImagesLoading}=useFiles(
        undefined,'image',coverSearch,coverPage,'created:desc',false,false,false,false,false,editing&&coverPickerOpen
    );
    const chatKey = 'komod-pack-chat:' + packId;
    const [anchor,setAnchor]=useState<HTMLElement|null>(null);
    const [chat,setChat] = useState(()=>!initialFileId && localStorage.getItem(chatKey)==='1');
    const fileCaption = useVisibleCaption(pack?.items[index]?.caption || pack?.items[index]?.file.description)?.trim();
    const chooseView = (mode: typeof viewMode | 'chat') => {
        setAnchor(null);setCleanView(false);setChat(mode==='chat');
        localStorage.setItem(chatKey, mode==='chat'?'1':'0');
        if(mode!=='chat') setViewMode(mode);
    };
    useEffect(()=>setIndex(value=>Math.min(value,Math.max(0,(pack?.items.length||1)-1))),[pack?.items.length]);
    useEffect(()=>{if(pack){setEditName(pack.name);setEditDescription(pack.description||'');setEditHidden(pack.hide_member_files);setEditCoverFileId(pack.cover_file_id);setEditCoverX(pack.cover_position_x??50);setEditCoverY(pack.cover_position_y??50);setEditCoverZoom(pack.cover_zoom??100)}},[pack]);
    useEffect(()=>{setCoverPage(1)},[coverSearch]);
    useEffect(()=>{if(!pack||chat)return;for(const entry of pack.items.slice(Math.max(0,index-1),index+3)){if(!canPreviewText(entry.file)||packTextPreviewCache.has(entry.file.id))continue;void api.get<{content:string}>(`/files/${entry.file.id}/text`).then(({data})=>packTextPreviewCache.set(entry.file.id,data.content)).catch(()=>undefined)}},[index,pack,chat]);
    useEffect(()=>localStorage.setItem('komod-pack-view',viewMode),[viewMode]);
    useEffect(()=>{if(!initialFileId||!pack?.items.length)return;const restoredIndex=pack.items.findIndex(entry=>entry.file.id===initialFileId);if(restoredIndex>=0)setIndex(restoredIndex)},[initialFileId,pack?.items]);
    useEffect(()=>{const close=()=>onClose();window.addEventListener('komod-pack-close',close);return()=>window.removeEventListener('komod-pack-close',close)},[onClose]);
    useEffect(()=>{const confirm=(event:Event)=>{const detail=(event as CustomEvent<{packId:number;itemId:number}>).detail;if(detail?.packId!==packId)return;const nextIndex=pack?.items.findIndex(entry=>entry.id===detail.itemId)??-1;if(nextIndex>=0)setIndex(nextIndex);setConfirmDelete('item')};window.addEventListener('komod-pack-confirm-remove',confirm);return()=>window.removeEventListener('komod-pack-confirm-remove',confirm)},[pack?.items,packId]);
    useEffect(()=>()=>{if(trayTimerRef.current)window.clearTimeout(trayTimerRef.current)},[]);
    if(isError&&!pack)return <div className="fixed inset-0 z-[180] grid place-content-center gap-3 bg-dark-950 p-4 text-center">
        <p role="alert">دریافت جعبه انجام نشد.</p><button className="btn-secondary" onClick={()=>void refetch()}>تلاش دوباره</button><button onClick={onClose}>بستن</button>
    </div>;
    if(isLoading||!pack)return <div className="fixed inset-0 z-[180] flex items-center justify-center bg-black/80"><Loader2 className="h-8 w-8 animate-spin text-primary-300"/></div>;
    const item=pack.items[index];
    const media=item&&(item.file.file_type==='video'||item.file.file_type==='audio');
    const queue=!chat&&media?pack.items.filter(entry=>entry.file.file_type===item.file.file_type).map(entry=>entry.caption?{...entry.file,_packCaption:entry.caption}:entry.file):[];
    const coverCandidates=editing?Array.from(new Map([
        ...pack.items.map(entry=>entry.file).filter(file=>file.file_type==='image'),...(libraryImages?.files||[])
    ].map(file=>[file.id,file])).values()):[];
    const selectedCover=coverCandidates.find(file=>file.id===editCoverFileId);
    const selectedEntries=pack.items.filter(entry=>selectedItemIds.has(entry.id));
    const clearPackSelection=()=>{setSelectionMode(false);setSelectedItemIds(new Set())};
    const togglePackItem=(itemId:number)=>setSelectedItemIds(current=>{const next=new Set(current);if(next.has(itemId))next.delete(itemId);else next.add(itemId);return next});
    const removeCurrent=()=>{if(!item)return;const target=item;setConfirmDelete(null);addToast('برداشتن فایل در پس‌زمینه شروع شد…','info');void remove.mutateAsync({id:pack.id,itemId:target.id}).then(()=>addToast('فایل از جعبه برداشته شد.')).catch(error=>addToast(friendlyError(error),'error'))};
    const deletePack=(deleteContents=false)=>{setConfirmDelete(null);onClose();addToast('حذف جعبه در پس‌زمینه شروع شد…','info');void del.mutateAsync({id:pack.id,deleteFiles:deleteContents}).then(()=>addToast(deleteContents?'جعبه و محتویاتش حذف شدند.':'جعبه حذف شد.')).catch(error=>addToast(friendlyError(error),'error'))};
    const removeSelected=()=>{const itemIds=selectedEntries.map(entry=>entry.id);if(!itemIds.length)return;setConfirmDelete(null);clearPackSelection();addToast('برداشتن فایل‌ها در پس‌زمینه شروع شد…','info');void removeMany.mutateAsync({id:pack.id,itemIds}).then(()=>addToast(`${itemIds.length.toLocaleString('fa-IR')} فایل از جعبه برداشته شد.`)).catch(error=>addToast(friendlyError(error),'error'))};
    const deleteSelected=()=>{const fileIds=selectedEntries.map(entry=>entry.file.id);if(!fileIds.length)return;setConfirmDelete(null);clearPackSelection();addToast('حذف فایل‌ها در پس‌زمینه شروع شد…','info');void deleteFiles.mutateAsync(fileIds).then(()=>addToast(`${fileIds.length.toLocaleString('fa-IR')} فایل حذف شد.`)).catch(error=>addToast(friendlyError(error),'error'))};
    const sendSelected=()=>{const files=selectedEntries.map(entry=>entry.file);if(!files.length)return;clearPackSelection();addToast('ارسال فایل‌ها شروع شد…','info');void sendFilesToTelegram(files.map(file=>file.id)).then(()=>addToast(`${files.length.toLocaleString('fa-IR')} فایل به تلگرام فرستاده شد.`)).catch(error=>addToast(friendlyError(error),'error'))};
    const saveSelectedOffline=()=>{const files=selectedEntries.map(entry=>entry.file);if(!files.length)return;clearPackSelection();addToast(`${files.length.toLocaleString('fa-IR')} فایل به صف آفلاین اضافه شد.`);files.forEach(file=>void saveFileOffline(file).catch(error=>addToast(friendlyError(error),'error')))};
    const saveEdit=()=>{if(!editName.trim())return;const payload={id:pack.id,name:editName.trim(),description:editDescription.trim(),hide_member_files:editHidden,cover_file_id:editCoverFileId,cover_position_x:editCoverX,cover_position_y:editCoverY,cover_zoom:editCoverZoom};setEditing(false);setCoverPickerOpen(false);addToast('ذخیره تغییرات جعبه در پس‌زمینه شروع شد.','info');void update.mutateAsync(payload).then(()=>addToast('تغییرات جعبه ذخیره شد.')).catch(error=>addToast(friendlyError(error),'error'))};
    const openItemMenu=(candidate:typeof pack.items[number],x:number,y:number)=>setActiveContextMenu({type:'file',item:candidate.file,x,y,packId:pack.id,packItemId:candidate.id});
    const startLongPress=(candidate:typeof pack.items[number],event:React.PointerEvent)=>{if(longPressRef.current)window.clearTimeout(longPressRef.current);longPressRef.current=window.setTimeout(()=>openItemMenu(candidate,event.clientX,event.clientY),520)};
    const cancelLongPress=()=>{if(longPressRef.current)window.clearTimeout(longPressRef.current);longPressRef.current=null};
    const hideTraySoon=(delay=650)=>{if(trayTimerRef.current)window.clearTimeout(trayTimerRef.current);trayTimerRef.current=window.setTimeout(()=>setTrayVisible(false),delay)};
    const showTray=(autoHide=false)=>{setTrayVisible(true);if(trayTimerRef.current)window.clearTimeout(trayTimerRef.current);if(autoHide)hideTraySoon(2600)};
    const chooseUploadedCover=async(file:globalThis.File)=>{try{const uploaded=await upload.mutateAsync({file,folderId:pack.parent_folder_id});setEditCoverFileId(uploaded.id);setEditCoverX(50);setEditCoverY(50);setEditCoverZoom(100);addToast('عکس آماده است؛ برای اعمال، ذخیره را بزن.')}catch(error){addToast(friendlyError(error),'error')}};
    const startCoverDrag=(event:React.PointerEvent<HTMLDivElement>)=>{event.currentTarget.setPointerCapture(event.pointerId);coverDragRef.current={x:event.clientX,y:event.clientY,coverX:editCoverX,coverY:editCoverY}};
    const moveCoverDrag=(event:React.PointerEvent<HTMLDivElement>)=>{const drag=coverDragRef.current;if(!drag)return;const bounds=event.currentTarget.getBoundingClientRect();setEditCoverX(Math.max(0,Math.min(100,drag.coverX-(event.clientX-drag.x)/Math.max(1,bounds.width)*100)));setEditCoverY(Math.max(0,Math.min(100,drag.coverY-(event.clientY-drag.y)/Math.max(1,bounds.height)*100)))};
    const stopCoverDrag=(event:React.PointerEvent<HTMLDivElement>)=>{coverDragRef.current=null;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId)};
    const moveTo=(next:number)=>{setMotionDirection(next>=index?'next':'previous');setIndex(Math.max(0,Math.min(pack.items.length-1,next)))};
    const moveBy=(delta:number)=>moveTo(index+delta);
    const reorderCurrent=async(delta:number)=>{
        const nextIndex=index+delta;
        if(!item||nextIndex<0||nextIndex>=pack.items.length||reorder.isPending)return;
        const itemIds=pack.items.map(entry=>entry.id);
        const [moved]=itemIds.splice(index,1); itemIds.splice(nextIndex,0,moved);
        setIndex(nextIndex);
        try{await reorder.mutateAsync({id:pack.id,itemIds});addToast('ترتیب فایل‌های جعبه ذخیره شد.')}catch(error){setIndex(index);addToast(friendlyError(error),'error')}
    };
    const openText=(edit=false)=>{if(!item)return;onOpenFile(item.file);if(edit)window.setTimeout(()=>window.dispatchEvent(new CustomEvent('komod-preview-edit',{detail:{fileId:item.file.id}})),60)};
    const handleTouchStart=(event:React.TouchEvent)=>{
        const target=event.target as HTMLElement;
        const zoomable=target.closest<HTMLElement>('[data-zoomable-image="true"]');
        if(event.touches.length>1||zoomable?.dataset.zoomed==='true'){swipeStartRef.current=null;return}
        if(target.closest('button,input,textarea,select,a,.portrait-video,[data-player-cover]')){swipeStartRef.current=null;return}
        const touch=event.touches[0];if(touch)swipeStartRef.current={x:touch.clientX,y:touch.clientY}
    };
    const handleTouchEnd=(event:React.TouchEvent)=>{const target=event.target as HTMLElement;if(target.closest<HTMLElement>('[data-zoomed="true"]')){swipeStartRef.current=null;return false}const touch=event.changedTouches[0],start=swipeStartRef.current;swipeStartRef.current=null;if(!touch||!start)return false;const dx=touch.clientX-start.x,dy=touch.clientY-start.y;if(Math.abs(dx)>52&&Math.abs(dx)>Math.abs(dy)*1.25){moveBy(dx>0?1:-1);return true}return false};
    const thumbnails=!chat&&viewMode==='carousel'&&<div className="flex gap-2 overflow-x-auto p-1 [scrollbar-width:thin] [&>button:first-child]:ms-auto [&>button:last-child]:me-auto">{pack.items.map((candidate,i)=><button key={candidate.id} title={candidate.file.file_name} aria-current={i===index} onClick={()=>selectionMode?togglePackItem(candidate.id):moveTo(i)} onContextMenu={event=>{event.preventDefault();if(!selectionMode)openItemMenu(candidate,event.clientX,event.clientY)}} onPointerDown={event=>{if(!selectionMode)startLongPress(candidate,event)}} onPointerUp={cancelLongPress} onPointerCancel={cancelLongPress} onPointerMove={cancelLongPress} className={`relative h-12 w-12 shrink-0 overflow-hidden rounded-xl border ${selectedItemIds.has(candidate.id)?'border-primary-300 ring-2 ring-primary-500/30':i===index?'border-primary-400 ring-2 ring-primary-500/20':'border-white/10'}`}><SafeThumbnail src={candidate.file.thumbnail_url} type={candidate.file.file_type} className="h-full w-full object-cover"/>{selectionMode&&<span className={`absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-md ${selectedItemIds.has(candidate.id)?'bg-primary-500 text-white':'dark-media-overlay bg-black/70 text-white'}`}>{selectedItemIds.has(candidate.id)?<Check className="h-3 w-3"/>:<Square className="h-3 w-3"/>}</span>}</button>)}</div>;
    const itemBrowser=chat?null:viewMode==='carousel'?thumbnails:<div className={`${viewMode==='grid'?'grid max-h-[min(25dvh,10rem)] grid-cols-3 gap-1.5 overflow-y-auto sm:grid-cols-5':'max-h-[min(25dvh,10rem)] space-y-1 overflow-y-auto'} rounded-2xl border border-white/[.07] bg-dark-900/85 p-2`}>{pack.items.map((candidate,i)=><button key={candidate.id} title={candidate.file.file_name} aria-current={i===index} onClick={()=>selectionMode?togglePackItem(candidate.id):moveTo(i)} onContextMenu={event=>{event.preventDefault();if(!selectionMode)openItemMenu(candidate,event.clientX,event.clientY)}} className={`relative overflow-hidden border text-right transition ${selectedItemIds.has(candidate.id)?'border-primary-300 bg-primary-500/15':i===index?'border-primary-400 bg-primary-500/10':'border-white/[.06] bg-white/[.025]'} ${viewMode==='grid'?'rounded-xl':'flex w-full items-center gap-2 rounded-xl p-1.5'}`}><SafeThumbnail src={candidate.file.thumbnail_url} type={candidate.file.file_type} className={`${viewMode==='grid'?'aspect-square w-full':'h-9 w-9 shrink-0 rounded-lg'} object-cover`}/>{selectionMode&&<span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-md dark-media-overlay bg-black/70 text-white">{selectedItemIds.has(candidate.id)?<Check className="h-3 w-3"/>:<Square className="h-3 w-3"/>}</span>}<strong dir="auto" className={`block min-w-0 truncate ${viewMode==='grid'?'px-2 pb-2 pt-1 text-xs':'flex-1 text-sm'}`}>{candidate.file.file_name}</strong></button>)}</div>;
    const modes = [['carousel','ورقی',Boxes],['grid','کاشی',Grid3X3],['list','فهرست',List],['chat','چت',MessageSquareText]] as const;
    const ActiveView=modes.find(([mode])=>mode===(chat?'chat':viewMode))?.[2]??Boxes;
    const actions=<>
        {selectionMode&&<button title="پایان انتخاب" className="btn-icon" onClick={clearPackSelection}><Check size={18}/></button>}
        <button className="btn-icon text-primary-200" title="نمای جعبه" aria-expanded={anchor?.dataset.menu==='views'} data-menu="views" onClick={e=>setAnchor(e.currentTarget)}><ActiveView size={20}/></button>
        <button className="btn-icon" title="گزینه‌های جعبه" aria-expanded={anchor?.dataset.menu==='options'} data-menu="options" onClick={e=>setAnchor(e.currentTarget)}><MoreVertical size={20}/></button>
        {anchor&&<CabinetPopover compact anchor={anchor} label="گزینه‌های جعبه" onClose={()=>setAnchor(null)}>
            {anchor.dataset.menu==='views'?<nav aria-label="نمای جعبه" className="flex justify-around gap-1">
                {modes.map(([mode,title,Icon])=><button key={mode} type="button" title={'نمایش '+title} aria-label={'نمایش '+title}
                    aria-pressed={chat?mode==='chat':viewMode===mode} onClick={()=>chooseView(mode)}
                    className="grid h-11 w-11 place-items-center rounded-xl text-dark-200 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200">
                    <Icon size={20}/>
                </button>)}
            </nav>:<div onClick={()=>setAnchor(null)} className="[&>button]:w-full [&_svg]:h-5 [&_svg]:w-5">
                {!chat&&item&&<>
                    <button className="context-menu-item" onClick={e=>openItemMenu(item,e.clientX,e.clientY)}><FileIcon/>گزینه‌های فایل</button>
                    <button className="context-menu-item" disabled={index===0||reorder.isPending} onClick={()=>void reorderCurrent(-1)}><ArrowRight/>انتقال به قبل</button>
                    <button className="context-menu-item" disabled={index===pack.items.length-1||reorder.isPending} onClick={()=>void reorderCurrent(1)}><ArrowLeft/>انتقال به بعد</button>
                    <button className="context-menu-item" onClick={()=>{setCleanView(true);setTrayVisible(false)}}><Maximize2/>نمایش بدون مزاحمت</button>
                </>}
                <button className="context-menu-item" onClick={()=>selectionMode?clearPackSelection():setSelectionMode(true)}><CheckSquare/>{selectionMode?'پایان انتخاب':'انتخاب چندتایی'}</button>
                <button className="context-menu-item" onClick={()=>setEditing(true)}><Pencil/>ویرایش جعبه</button>
                <hr className="my-1 border-white/10"/>
                {!chat&&item&&<button className="context-menu-item text-red-300" onClick={()=>setConfirmDelete('item')}><X/>برداشتن از جعبه</button>}
                <button className="context-menu-item text-red-300" onClick={()=>setConfirmDelete('pack')}><Trash2/>حذف جعبه</button>
            </div>}
        </CabinetPopover>}
    </>;
    return <div dir="rtl" className="fixed inset-0 z-[180] flex flex-col bg-dark-950 text-white">
        {!cleanView&&!chat&&<header className="shrink-0 bg-dark-900 pt-[env(safe-area-inset-top)]">
            <div className="mx-auto flex max-w-5xl items-center gap-1 px-2 py-2 sm:px-5">
                <button className="btn-icon shrink-0" title="بستن جعبه" onClick={onClose}><X size={19}/></button>
                <button className="min-w-0 flex-1 px-1 text-right" onClick={()=>setEditing(true)}>
                    <strong dir="auto" className="block truncate text-right">{pack.name}</strong>
                    <small className="block truncate text-xs text-dark-300">{item?(index+1).toLocaleString('fa-IR')+' از ':''}{pack.items.length.toLocaleString('fa-IR')}{item&&!media?' · '+item.file.file_name:''}</small>
                </button>
                {item&&(media||canPreviewText(item.file))&&<button title="کوچک‌نمایی" className="btn-icon" onClick={()=>window.dispatchEvent(new Event('komod-pack-minimize-content'))}><PanelBottomClose size={19}/></button>}
                {actions}
            </div>
        </header>}{selectionMode&&!cleanView&&<div role="toolbar" aria-label="انتخاب پیام‌ها" dir="rtl" className="mx-3 mt-2 flex min-h-12 shrink-0 items-center gap-1 overflow-x-auto rounded-2xl border border-primary-400/20 bg-dark-900/95 p-1.5 shadow-xl sm:mx-auto sm:w-[min(100%-2rem,64rem)]"><span className="shrink-0 px-2 text-xs font-semibold text-primary-200">{selectedItemIds.size.toLocaleString('fa-IR')} انتخاب</span><button className="btn-icon shrink-0" title={selectedItemIds.size===pack.items.length?'لغو انتخاب همه':'انتخاب همه'} onClick={()=>setSelectedItemIds(selectedItemIds.size===pack.items.length?new Set():new Set(pack.items.map(entry=>entry.id)))}>{selectedItemIds.size===pack.items.length?<CheckSquare className="h-4 w-4"/>:<Square className="h-4 w-4"/>}</button><button disabled={!selectedItemIds.size} className="btn-icon shrink-0 text-sky-300 disabled:opacity-30" title="ارسال به تلگرام" onClick={sendSelected}><Send className="h-4 w-4"/></button><button disabled={!selectedItemIds.size} className="btn-icon shrink-0 text-primary-200 disabled:opacity-30" title="ذخیره آفلاین" onClick={saveSelectedOffline}><DownloadCloud className="h-4 w-4"/></button>{localStorage.getItem('komod-active-workspace-permission')!=='read'&&<OpenModeActions files={selectedEntries.map(entry=>entry.file)} layout="icons" close={clearPackSelection}/>}<button disabled={!selectedItemIds.size} className="btn-icon shrink-0 text-amber-200 disabled:opacity-30" title="برداشتن از جعبه" onClick={()=>setConfirmDelete('selected-remove')}><X className="h-4 w-4"/></button><button disabled={!selectedItemIds.size} className="btn-icon shrink-0 text-red-300 disabled:opacity-30" title="حذف فایل‌ها" onClick={()=>setConfirmDelete('selected-delete')}><Trash2 className="h-4 w-4"/></button></div>}{cleanView&&<div className="fixed left-3 top-3 z-30 flex gap-2"><button className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 dark-media-overlay bg-black/55 backdrop-blur" onClick={()=>setCleanView(false)} title="خروج از نمایش بدون مزاحمت"><Minimize2 className="h-4 w-4"/></button>{item&&(item.file.file_type==='video'||item.file.file_type==='audio'||canPreviewText(item.file))&&<button className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary-400/20 dark-media-overlay bg-black/55 text-primary-200 backdrop-blur" onClick={()=>window.dispatchEvent(new Event('komod-pack-minimize-content'))} title="کوچک‌نمایی"><PanelBottomClose className="h-4 w-4"/></button>}</div>}
        {chat ? <PackChat key={packId} pack={{...pack,cover_url:chatUrl(pack.cover_url)}} menu={openItemMenu}
            close={onClose} actions={actions} onEditRoom={()=>setEditing(true)}
            refresh={(id,body)=>{if(id&&body!==undefined)packTextPreviewCache.set(id,body)}}
            selected={selectionMode?selectedItemIds:undefined} clearSelection={clearPackSelection}
            toggle={id=>{
                if(selectedItemIds.size===1&&selectedItemIds.has(id))clearPackSelection();
                else {setSelectionMode(true);togglePackItem(id)}
            }}
            thumbnail={file=><ChatThumbnail file={file}/>}/>
        : <main onTouchStart={handleTouchStart} onTouchEnd={event=>{const swiped=handleTouchEnd(event);const touch=event.changedTouches[0];if(cleanView&&!swiped&&touch&&touch.clientY>=window.innerHeight-72)showTray(true)}} className={`mx-auto flex min-h-0 w-full max-w-5xl touch-pan-y flex-1 flex-col ${cleanView?'p-0':'p-2 sm:px-5 sm:py-3'}`}>{item?<><section className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black/30 ${cleanView?'rounded-none':'rounded-3xl'}`}><div key={item.id} className={`flex h-full w-full items-center justify-center ${motionDirection==='next'?'animate-pack-swipe-next':'animate-pack-swipe-previous'}`}><Suspense fallback={<Loader2 className="m-auto motion-safe:animate-spin"/>}><PackContent file={item.file} packId={packId} onRead={()=>openText(false)} queue={queue} move={id=>moveTo(pack.items.findIndex(entry=>entry.file.id===id))} minimize={()=>{setCleanView(false);setChat(true)}}/></Suspense></div>{!media&&<><button disabled={index===0} onClick={()=>moveBy(-1)} className="absolute right-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full dark-media-overlay bg-black/55 text-white backdrop-blur disabled:pointer-events-none disabled:opacity-0" aria-label="حرکت به فایل سمت راست"><ChevronRight/></button><button disabled={index===pack.items.length-1} onClick={()=>moveBy(1)} className="absolute left-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full dark-media-overlay bg-black/55 text-white backdrop-blur disabled:pointer-events-none disabled:opacity-0" aria-label="حرکت به فایل سمت چپ"><ChevronLeft/></button></>}</section>
            {!cleanView?<>
            {fileCaption && !media && !canPreviewText(item.file) && <button type="button"
                className="mt-1 flex min-h-10 shrink-0 items-center gap-2 rounded-xl bg-primary-500/[.07] px-3 py-1.5 text-right"
                onClick={()=>onOpenFile({...item.file,description:fileCaption,prefer_text_view:true})}>
                <BookOpen size={16} className="shrink-0 text-primary-200"/>
                <span dir="auto" className="line-clamp-2 min-w-0 flex-1 whitespace-pre-line text-sm leading-6 text-dark-100 [overflow-wrap:anywhere]">{fileCaption}</span>

            </button>}
            <div className="mt-2 shrink-0 border-t border-white/[.07] pt-1">{itemBrowser}</div></>:<><div className="fixed inset-x-0 bottom-0 z-20 h-24" onMouseEnter={()=>showTray(false)}/><div onMouseEnter={()=>showTray(false)} onMouseLeave={()=>hideTraySoon()} className={`fixed inset-x-3 bottom-3 z-30 rounded-2xl border border-white/10 dark-media-overlay bg-black/75 p-1 shadow-2xl backdrop-blur-xl transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none ${trayVisible?'translate-y-0 opacity-100':'pointer-events-none translate-y-5 opacity-0'}`}>{itemBrowser}</div></>}</>:<div className="flex flex-1 flex-col items-center justify-center text-center"><Boxes className="h-14 w-14 text-dark-600"/><h3 className="mt-4 font-bold">این جعبه هنوز خالیه</h3><p className="mt-2 text-sm text-dark-500">از انتخاب گروهی فایل‌ها را به جعبه اضافه کن.</p></div>}</main>}
        <SheetPresence>{confirmDelete&&<PackConfirmDialog title={confirmDelete==='pack'?'حذف جعبه':confirmDelete==='selected-delete'?'حذف فایل‌های انتخابی':confirmDelete==='selected-remove'?'برداشتن فایل‌های انتخابی':'برداشتن از جعبه'} description={confirmDelete==='pack'?`می‌خواهی فایل‌های داخل «${pack.name}» هم از کمد حذف شوند؟`:confirmDelete==='selected-delete'?`${selectedItemIds.size.toLocaleString('fa-IR')} فایل از کمد و همه جعبه‌ها حذف می‌شود.`:confirmDelete==='selected-remove'?`${selectedItemIds.size.toLocaleString('fa-IR')} فایل فقط از این جعبه برداشته می‌شود.`:`«${item?.file.file_name||'این فایل'}» از جعبه برداشته شود؟`} confirmLabel={confirmDelete==='pack'?'حذف جعبه و محتویات':confirmDelete==='selected-delete'?'حذف فایل‌ها':'برداشتن'} secondaryLabel={confirmDelete==='pack'?'فقط حذف جعبه':undefined} onSecondary={confirmDelete==='pack'?()=>deletePack(false):undefined} onClose={()=>setConfirmDelete(null)} onConfirm={()=>{if(confirmDelete==='pack')deletePack(true);else if(confirmDelete==='selected-delete')deleteSelected();else if(confirmDelete==='selected-remove')removeSelected();else removeCurrent()}}/>}</SheetPresence><SheetPresence>{editing&&<div className="fixed inset-0 z-[210] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={()=>setEditing(false)}><section data-mobile-sheet dir="rtl" className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-3xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl" onClick={event=>event.stopPropagation()}><header className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-500/15 text-primary-200"><Pencil className="h-4 w-4"/></span><h3 className="flex-1 font-bold">ویرایش جعبه</h3><button className="btn-icon" onClick={()=>setEditing(false)}><X className="h-4 w-4"/></button></header><label className="mt-5 block text-xs text-dark-300">نام جعبه<input autoFocus dir="rtl" value={editName} onChange={event=>setEditName(event.target.value)} className="input mt-2 w-full text-right"/></label><label className="mt-4 block text-xs text-dark-300">توضیحات<textarea dir="rtl" value={editDescription} onChange={event=>setEditDescription(event.target.value)} className="input mt-2 min-h-24 w-full resize-none text-right"/></label><div className="mt-4"><div className="mb-2 flex items-center justify-between"><p className="text-xs text-dark-300">کاور جعبه</p><button type="button" className="text-xs text-primary-300" onClick={()=>setCoverPickerOpen(value=>!value)}>{coverPickerOpen?'بستن عکس‌ها':'دیدن همه عکس‌ها'}</button></div>{coverPickerOpen&&<div className="mb-2 rounded-2xl border border-white/[.07] bg-black/10 p-2"><label className="flex items-center gap-2 rounded-xl bg-dark-800 px-3"><Search className="h-4 w-4 text-dark-500"/><input value={coverSearch} onChange={event=>setCoverSearch(event.target.value)} className="min-h-10 min-w-0 flex-1 bg-transparent text-right text-sm outline-none" placeholder="جست‌وجوی عکس در همه کشوها"/></label><div className="mt-2 flex items-center justify-between text-xs text-dark-400"><button disabled={coverPage<=1} className="btn-icon h-8 w-8 disabled:opacity-25" onClick={()=>setCoverPage(page=>Math.max(1,page-1))}><ChevronRight className="h-4 w-4"/></button><span>{coverImagesLoading?'در حال بارگذاری…':`صفحه ${coverPage.toLocaleString('fa-IR')} از ${(libraryImages ? Math.max(1, Math.ceil(libraryImages.total / libraryImages.per_page)) : 1).toLocaleString('fa-IR')}`}</span><button disabled={coverPage>=(libraryImages ? Math.max(1, Math.ceil(libraryImages.total / libraryImages.per_page)) : 1)} className="btn-icon h-8 w-8 disabled:opacity-25" onClick={()=>setCoverPage(page=>page+1)}><ChevronLeft className="h-4 w-4"/></button></div></div>}<div className="grid max-h-52 grid-cols-5 gap-2 overflow-y-auto pb-1"><button onClick={()=>setEditCoverFileId(null)} className={`flex aspect-square items-center justify-center rounded-xl border ${editCoverFileId===null?'border-primary-400 text-primary-200':'border-white/10 text-dark-500'}`} title="کاور خودکار"><Boxes className="h-5 w-5"/></button>{coverCandidates.map(file=><button key={file.id} onClick={()=>{setEditCoverFileId(file.id);setEditCoverX(50);setEditCoverY(50);setEditCoverZoom(100)}} className={`aspect-square overflow-hidden rounded-xl border ${editCoverFileId===file.id?'border-primary-400 ring-2 ring-primary-500/20':'border-white/10'}`} title={file.file_name}><SafeThumbnail src={file.thumbnail_url||file.stream_url} type="image" className="h-full w-full object-cover"/></button>)}</div>{editCoverFileId&&<div className="mt-3 rounded-2xl border border-white/[.07] bg-black/20 p-3"><p className="mb-2 text-xs text-dark-300">برش و جای کاور</p><div className="relative aspect-[16/9] touch-none cursor-move overflow-hidden rounded-xl bg-dark-800" onPointerDown={startCoverDrag} onPointerMove={moveCoverDrag} onPointerUp={stopCoverDrag} onPointerCancel={stopCoverDrag}>{(selectedCover||pack.cover_url)&&<img src={selectedCover?authenticatedUrl(selectedCover.thumbnail_url||selectedCover.stream_url):authenticatedUrl(pack.cover_url||'')} className="h-full w-full object-cover" style={{objectPosition:`${editCoverX}% ${editCoverY}%`,transform:`scale(${editCoverZoom/100})`}} alt="پیش‌نمایش کاور"/>}</div><label className="mt-3 block text-[10px] text-dark-400">جابجایی افقی<input dir="ltr" type="range" min="0" max="100" value={editCoverX} onChange={event=>setEditCoverX(Number(event.target.value))} className="mt-1 w-full accent-primary-500"/></label><label className="mt-2 block text-[10px] text-dark-400">جابجایی عمودی<input dir="ltr" type="range" min="0" max="100" value={editCoverY} onChange={event=>setEditCoverY(Number(event.target.value))} className="mt-1 w-full accent-primary-500"/></label><label className="mt-2 block text-[10px] text-dark-400">بزرگ‌نمایی<input dir="ltr" type="range" min="100" max="300" step="5" value={editCoverZoom} onChange={event=>setEditCoverZoom(Number(event.target.value))} className="mt-1 w-full accent-primary-500"/></label></div>}<label className="mt-2 flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-primary-400/15 bg-primary-500/[.08] text-xs text-primary-200"><Upload className="h-4 w-4"/>{upload.isPending?'در حال بارگذاری…':'بارگذاری کاور از دستگاه'}<input type="file" accept="image/*" className="hidden" disabled={upload.isPending} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void chooseUploadedCover(file)}}/></label></div><VisibilitySwitch checked={editHidden} onChange={setEditHidden}/><div className="mt-5 flex gap-2"><button disabled={!editName.trim()||update.isPending} className="btn-primary flex flex-1 items-center justify-center gap-2" onClick={()=>void saveEdit()}>{update.isPending?<Loader2 className="h-4 w-4 animate-spin"/>:<Save className="h-4 w-4"/>}ذخیره</button><button className="btn-secondary" onClick={()=>setEditing(false)}>لغو</button></div></section></div>}</SheetPresence></div>;
}
