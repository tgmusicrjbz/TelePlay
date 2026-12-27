import SheetPresence from './SheetPresence';
import { Check } from './Checks';
import { useQuery } from '@tanstack/react-query';
import { toPersianDigits } from '../lib/uiText';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Folder as DrawerIcon, KeyRound, ChevronDown, AudioLines, ChevronLeft, ChevronRight, ClipboardCopy, Coins, FileAudio, Film, FolderOpen, Grid3X3, Home, LayoutGrid, List, Loader2, Maximize2, Pause, Play, Plus, Redo2, RotateCcw, Save, Sparkles, Square, Trash2, Undo2, Upload, Volume2, Wand2, X } from 'lucide-react';
import { AIModelOption, api, Folder, formatFileSize, STTJobStatus, TelegramFile, useAllFiles, useCancelSTTJob, useClearFinishedSTTJobs, useClearFinishedTTSJobs, useControlTTSJob, useCreateSTTJob, useCreateTTSJob, useDeleteGeminiKeys, useDismissSTTJob, useDismissTTSJob, useFolderTree, useGeminiKeys, useRefineSTTText, useSTTJobs, useTestGeminiKeys, useTTSJobs, useTTSSettings, useUpdateGeminiKeys, useUpdateTTSSettings, useUploadFile } from '../lib/api';
import CustomSelect from './CustomSelect';
import ModalShell from './ModalShell';
import { folderTreeLabel } from '../lib/folderTreeLabel';
import SpeechJobProgress from './SpeechJobProgress';
import { buildSTTJobPayloads, isFinishedSpeechJob } from '../lib/speechJobs';
import { useAppStore } from '../lib/store';

const STATES:Record<string,string>={queued:'در صف',paused:'متوقف',synthesizing:'در حال ساخت',merging:'در حال یکپارچه‌سازی',uploading:'در حال ذخیره',done:'آماده',error:'خطا',cancelled:'لغوشده'};
const GENDERS=[{value:'all',label:'همه صداها'},{value:'female',label:'صدای زن'},{value:'male',label:'صدای مرد'}] as const;
const PITCHES=[{value:'all',label:'همه زیر و بمی‌ها'},{value:'high',label:'زیر و روشن'},{value:'medium',label:'متعادل'},{value:'low',label:'بم و عمیق'}] as const;
const USE_CASES=[{value:'general',label:'کاربرد عمومی'},{value:'audiobook',label:'کتاب صوتی'},{value:'podcast',label:'پادکست'},{value:'story',label:'داستان'},{value:'education',label:'آموزش'},{value:'news',label:'خبر و گزارش'},{value:'advertising',label:'معرفی و تبلیغ'},{value:'accessibility',label:'خوانش دسترس‌پذیر'}] as const;
const CUES=[
    {label:'مکث کوتاه',tag:'[short pause]'},{label:'مکث بلند',tag:'[long pause]'},{label:'آه',tag:'[sigh]'},
    {label:'خنده',tag:'[chuckle]'},{label:'قهقهه',tag:'[laughs]'},{label:'نفس',tag:'[breath]'},
    {label:'سرفه',tag:'[cough]'},{label:'نفس راحت',tag:'[relieved sigh]'},{label:'تعجب',tag:'[gasp]'},
];
const SCOPED_CUES=[
    {label:'نجوا',tag:'[whispering]'},{label:'آرام',tag:'[soft]'},{label:'هیجان',tag:'[excited]'},{label:'غمگین',tag:'[sad]'},
    {label:'عصبانی',tag:'[angry]'},{label:'رسمی',tag:'[formal]'},{label:'داستانی',tag:'[storytelling]'},
];
const TAG_LABELS:Record<string,string>={
    '[short pause]':'مکث کوتاه','[long pause]':'مکث بلند','[sigh]':'آه','[chuckle]':'خنده','[laughs]':'قهقهه',
    '[breath]':'نفس','[cough]':'سرفه','[relieved sigh]':'نفس راحت','[gasp]':'تعجب',
    '[whispering]':'نجوا','[soft]':'آرام','[excited]':'هیجان','[sad]':'غمگین','[angry]':'عصبانی',
    '[formal]':'رسمی','[storytelling]':'داستانی','[resumes normal speech]':'بازگشت به لحن عادی',
};

const LEGACY_TAGS:Record<string,string>={
    'short pause':'short pause','long pause':'long pause',sigh:'sigh',phew:'relieved sigh',laugh:'chuckle',laughter:'laughs',
    breath:'breath',cough:'cough',gasp:'gasp',whisper:'whispering',soft:'soft',excited:'excited',sad:'sad',angry:'angry',formal:'formal',story:'storytelling',
};
function normalizeDirectorNotes(value:string){
    return value.replace(/<\s*(\/?)\s*([^<>]+?)\s*>/g,(_match,closing:string,raw:string)=>{
        const key=raw.trim().toLowerCase();
        if(closing&&['whisper','soft','excited','sad','angry','formal','story'].includes(key))return '[resumes normal speech]';
        return `[${LEGACY_TAGS[key]||key}]`;
    }).replace(/[<>]/g,'');
}

function TaggedTextPreview({text,fullscreen=false}:{text:string;fullscreen?:boolean}){
    const normalized=normalizeDirectorNotes(text);
    const pieces=normalized.split(/(\[[^\]\n]+\])/g).filter(Boolean);
    return <div className={`mt-2 min-w-0 whitespace-pre-wrap overflow-x-hidden overflow-y-auto rounded-xl [overflow-wrap:anywhere] border border-white/[.07] bg-dark-950/35 p-3 text-xs leading-7 text-dark-300 ${fullscreen?'min-h-0 flex-1':'min-h-24 max-h-32'}`} dir="auto">{pieces.length?pieces.map((piece,index)=>/^\[[^\]\n]+\]$/.test(piece)?<span key={index} className="mx-1 inline-block max-w-full rounded-full border border-primary-400/15 bg-primary-500/15 px-2 py-0.5 text-[10px] font-medium text-primary-200">{TAG_LABELS[piece.toLowerCase()]||piece.slice(1,-1)}</span>:<span key={index}>{piece}</span>):<span className="text-dark-600">پیش‌نمایش متن و تگ‌ها اینجا دیده می‌شود.</span>}</div>;
}

const formatAudioTime=(value:number)=>{const safe=Number.isFinite(value)&&value>0?Math.floor(value):0;return toPersianDigits(`${Math.floor(safe/60)}:${String(safe%60).padStart(2,'0')}`)};
function useDebouncedValue<T>(value:T,delay=280){const [debounced,setDebounced]=useState(value);useEffect(()=>{const timer=window.setTimeout(()=>setDebounced(value),delay);return()=>window.clearTimeout(timer)},[delay,value]);return debounced}

type STTPickerView='grid'|'compact'|'list';
function STTFilePicker({currentFolderId,setCurrentFolderId,files,folders,selected,isFetching,searching,onSelectedChange,onActiveChange}:{currentFolderId:number|null;setCurrentFolderId:(id:number|null)=>void;files:TelegramFile[];folders:Folder[];selected:Set<number>;isFetching:boolean;searching:boolean;onSelectedChange:(next:Set<number>)=>void;onActiveChange:(id:number)=>void}){
    const [view,setView]=useState<STTPickerView>(()=>{const saved=localStorage.getItem('komod-stt-picker-view');return saved==='compact'||saved==='list'||saved==='grid'?saved:'grid'});
    const folderData=useMemo(()=>{
        const byId=new Map<number,Folder>();
        const paths=new Map<number,Folder[]>();
        const walk=(items:Folder[],parents:Folder[]=[])=>items.forEach(folder=>{byId.set(folder.id,folder);const path=[...parents,folder];paths.set(folder.id,path);if(folder.children?.length)walk(folder.children,path)});
        walk(folders);
        return {byId,paths};
    },[folders]);
    useEffect(()=>{if(folderData.byId.size&&currentFolderId!==null&&!folderData.byId.has(currentFolderId))setCurrentFolderId(null)},[currentFolderId,folderData.byId,setCurrentFolderId]);
    useEffect(()=>{if(currentFolderId===null)localStorage.removeItem('komod-stt-picker-folder');else localStorage.setItem('komod-stt-picker-folder',String(currentFolderId))},[currentFolderId]);
    const currentFolder=currentFolderId===null?null:folderData.byId.get(currentFolderId)||null;
    const childFolders=searching?[]:(currentFolder?currentFolder.children||[]:folders);
    const shownFiles=searching?files:files.filter(file=>(file.folder_id??null)===currentFolderId);
    const currentPath=currentFolderId===null?[]:folderData.paths.get(currentFolderId)||[];
    const toggle=(file:TelegramFile)=>{const next=new Set(selected);next.has(file.id)?next.delete(file.id):next.add(file.id);onSelectedChange(next);onActiveChange(file.id)};
    const allShownSelected=shownFiles.length>0&&shownFiles.every(file=>selected.has(file.id));
    const toggleAll=()=>{const next=new Set(selected);if(allShownSelected)shownFiles.forEach(file=>next.delete(file.id));else shownFiles.forEach(file=>next.add(file.id));onSelectedChange(next)};
    const chooseView=(next:STTPickerView)=>{setView(next);localStorage.setItem('komod-stt-picker-view',next)};
    const gridClass=view==='list'?'grid grid-cols-1 gap-1.5':view==='compact'?'grid grid-cols-[repeat(auto-fit,minmax(min(6.5rem,100%),1fr))] gap-1.5':'grid grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))] gap-2';
    const fileCard=(file:TelegramFile)=>{
        const checked=selected.has(file.id);
        const path=file.folder_id?folderData.paths.get(file.folder_id)?.map(item=>item.name).join(' / '):'ریشه کمد';
        return <button type="button" key={file.id} onClick={()=>toggle(file)} className={`min-w-0 overflow-hidden rounded-xl border text-right transition ${view==='compact'?'p-2':'p-2.5'} ${view==='list'?'flex min-h-14 items-center gap-2.5':'flex min-h-[6rem] flex-col gap-1.5'} ${checked?'border-primary-400/40 bg-primary-500/12 shadow-sm shadow-primary-950/20':'border-white/[.05] bg-white/[.02] hover:border-white/10 hover:bg-white/[.04]'}`}>
            <span className={`flex shrink-0 items-center ${view==='list'?'gap-2.5':'w-full justify-between'}`}><span className={`flex shrink-0 items-center justify-center rounded-md border ${view==='compact'?'h-5 w-5':'h-6 w-6'} ${checked?'border-primary-400 bg-primary-500 text-white':'border-white/20'}`}>{checked&&<Check className={view==='compact'?'h-3 w-3':'h-4 w-4'}/>}</span><span className={view==='compact'?'text-base':'text-lg'}>{file.file_type==='video' ? <Film aria-hidden="true" className="h-4 w-4"/> : <FileAudio aria-hidden="true" className="h-4 w-4"/>}</span></span>
            <span className={`min-w-0 ${view==='list'?'flex-1':'w-full'}`}><strong dir="auto" className={`block truncate font-medium text-dark-100 ${view==='compact'?'text-[11px]':'text-xs'}`}>{file.file_name}</strong>{searching&&<small dir="auto" className="mt-0.5 block truncate text-[9px] text-primary-300/70">{path}</small>}<small dir="ltr" className="mt-1 block truncate text-left text-[10px] text-dark-500">{file.duration?`${formatAudioTime(file.duration)} · `:''}{formatFileSize(file.file_size)}</small></span>
        </button>;
    };
    return <div className="mt-2 overflow-hidden rounded-2xl border border-white/[.06] bg-black/10">
        <div className="flex min-w-0 items-center gap-1.5 bg-dark-950/45 p-1.5">
            {!searching&&currentFolderId!==null&&<button type="button" onClick={()=>setCurrentFolderId(currentFolder?.parent_id??null)} className="btn-icon h-9 w-9 shrink-0" title="یک کشو بالاتر"><ChevronRight className="h-4 w-4"/></button>}
            <span className="min-w-0 flex-1"/>
            <button type="button" disabled={!shownFiles.length} onClick={toggleAll} className="flex h-9 w-9 shrink-0 items-center justify-center gap-1 rounded-lg text-primary-300 hover:bg-primary-500/10 disabled:opacity-30 lg:w-auto lg:px-2" aria-label={allShownSelected?'لغو انتخاب فایل‌های این صفحه':'انتخاب همه فایل‌های این صفحه'} aria-pressed={allShownSelected} title={allShownSelected?'لغو انتخاب فایل‌های این صفحه':'انتخاب فایل‌های این صفحه'}>{allShownSelected?<Check className="h-4 w-4"/>:<Square className="h-4 w-4"/>}<span className="hidden whitespace-nowrap text-xs lg:inline">{allShownSelected ? 'لغو همه' : 'انتخاب همه'}</span></button>
            <div className="flex shrink-0 rounded-xl border border-white/[.06] bg-dark-900/70 p-0.5"><button type="button" onClick={()=>chooseView('grid')} className={`flex h-8 w-8 items-center justify-center rounded-lg ${view==='grid'?'bg-primary-500 text-white':'text-dark-500'}`} title="کاشی بزرگ" aria-label="کاشی بزرگ"><LayoutGrid className="h-3.5 w-3.5"/></button><button type="button" onClick={()=>chooseView('compact')} className={`flex h-8 w-8 items-center justify-center rounded-lg ${view==='compact'?'bg-primary-500 text-white':'text-dark-500'}`} title="کاشی متوسط" aria-label="کاشی متوسط"><Grid3X3 className="h-3.5 w-3.5"/></button><button type="button" onClick={()=>chooseView('list')} className={`flex h-8 w-8 items-center justify-center rounded-lg ${view==='list'?'bg-primary-500 text-white':'text-dark-500'}`} title="نمای فهرست" aria-label="نمای فهرست"><List className="h-3.5 w-3.5"/></button></div>
        </div>
        <div aria-label="مسیر کشو" className="flex min-w-0 items-center gap-1 overflow-x-auto border-b border-white/[.06] bg-dark-950/25 px-2 py-1.5 text-[10px] text-dark-400">
            {searching?<span className="px-2 text-primary-200">نتایج جست‌وجو در همه کمد</span>:<><button type="button" onClick={()=>setCurrentFolderId(null)} className={`flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 ${currentFolderId===null?'bg-primary-500/12 text-primary-200':'hover:bg-white/[.05]'}`}><Home className="h-3.5 w-3.5"/>کمد من</button>{currentPath.map(folder=><span key={folder.id} className="flex shrink-0 items-center"><ChevronLeft className="h-3 w-3 text-dark-600"/><button type="button" onClick={()=>setCurrentFolderId(folder.id)} className={`max-w-32 truncate rounded-lg px-2 py-1.5 ${folder.id===currentFolderId?'bg-primary-500/12 text-primary-200':'hover:bg-white/[.05]'}`}>{folder.name}</button></span>)}</>}
        </div>
        <div className="max-h-[32rem] overflow-y-auto p-2">
            {isFetching&&<div className="sticky top-0 z-10 mb-2 flex items-center justify-center gap-2 rounded-xl border border-primary-400/15 bg-dark-900/95 px-3 py-2 text-xs text-primary-200 shadow-lg backdrop-blur"><Loader2 className="h-4 w-4 animate-spin"/>در حال بارگذاری فایل‌های کمد…</div>}
            {!searching&&childFolders.length>0&&<div className={`${gridClass} mb-2`}>{childFolders.map(folder=><button type="button" key={folder.id} onClick={()=>setCurrentFolderId(folder.id)} className={`group min-w-0 rounded-xl border border-white/[.06] bg-dark-950/35 text-right transition hover:border-primary-400/20 hover:bg-primary-500/[.05] ${view==='compact'?'p-2':'p-3'} ${view==='list'?'flex min-h-14 items-center gap-3':'min-h-[4.5rem]'}`}><span className={`flex shrink-0 items-center justify-center rounded-xl bg-primary-500/10 text-primary-300 ${view==='compact'?'h-8 w-8':'h-10 w-10'} ${view==='list'?'':'mb-2'}`}><FolderOpen className={view==='compact'?'h-4 w-4':'h-5 w-5'}/></span><span className="min-w-0 flex-1"><strong dir="auto" className={`block truncate text-dark-100 ${view==='compact'?'text-[11px]':'text-xs'}`}>{folder.name}</strong><small className="mt-1 block text-[9px] text-dark-500">{(folder.file_count||0).toLocaleString('fa-IR')} فایل</small></span></button>)}</div>}
            {shownFiles.length>0&&<div className={gridClass}>{shownFiles.map(fileCard)}</div>}
            {!isFetching&&!childFolders.length&&!shownFiles.length&&<div className="py-10 text-center"><FolderOpen className="mx-auto h-8 w-8 text-dark-700"/><p className="mt-3 text-sm text-dark-500">{searching?'فایل صوتی یا ویدیویی پیدا نشد.':'این کشو فایل صوتی یا ویدیویی ندارد.'}</p>{!searching&&currentFolderId!==null&&<button type="button" onClick={()=>setCurrentFolderId(currentFolder?.parent_id??null)} className="mt-3 rounded-xl bg-white/[.05] px-4 py-2 text-xs text-primary-200">بازگشت به کشو قبل</button>}</div>}
        </div>
    </div>;
}
const authenticatedMediaUrl=(source:string)=>{
    if(!source||source.startsWith('blob:')||source.startsWith('data:'))return source;
    try{
        const url=new URL(source,window.location.origin);
        const token=localStorage.getItem('access_token');
        const vaultToken=sessionStorage.getItem('komod-vault-token');
        if(token&&!url.searchParams.has('token'))url.searchParams.set('token',token);
        if(vaultToken&&!url.searchParams.has('vault_token'))url.searchParams.set('vault_token',vaultToken);
        return url.toString();
    }catch{return source}
};

function InlineAudioPlayer({src,label,autoPlay=false}:{src:string;label:string;autoPlay?:boolean}){
    const audioRef=useRef<HTMLAudioElement|null>(null);
    const [playing,setPlaying]=useState(false);
    const [current,setCurrent]=useState(0);
    const [duration,setDuration]=useState(0);
    const [loading,setLoading]=useState(true);
    const [failed,setFailed]=useState(false);
    const resolvedSrc=useMemo(()=>authenticatedMediaUrl(src),[src]);
    useEffect(()=>{setPlaying(false);setCurrent(0);setDuration(0);setLoading(true);setFailed(false)},[resolvedSrc]);
    const toggle=async()=>{const audio=audioRef.current;if(!audio)return;try{if(audio.paused)await audio.play();else audio.pause()}catch{setFailed(true)}};
    const restart=async()=>{const audio=audioRef.current;if(!audio)return;audio.currentTime=0;try{await audio.play()}catch{setFailed(true)}};
    return <div className="overflow-hidden rounded-2xl border border-primary-400/15 bg-gradient-to-l from-primary-500/[.09] to-dark-800/70 p-3 shadow-inner">
        <audio ref={audioRef} src={resolvedSrc} preload="metadata" autoPlay={autoPlay} onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>{setPlaying(false);setCurrent(duration)}} onLoadStart={()=>setLoading(true)} onCanPlay={()=>setLoading(false)} onLoadedMetadata={event=>{setDuration(event.currentTarget.duration||0);setLoading(false)}} onTimeUpdate={event=>setCurrent(event.currentTarget.currentTime)} onError={()=>{setFailed(true);setLoading(false)}}/>
        <div className="flex items-center gap-3">
            <button type="button" onClick={()=>void toggle()} disabled={failed} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary-500 text-white shadow-lg shadow-primary-950/30 transition active:scale-95 disabled:opacity-40" aria-label={playing?'توقف':'پخش'}>{loading&&!failed?<span className="h-4 w-4 animate-spin rounded-full border-2 border-white/35 border-t-white"/>:playing?<Pause className="h-5 w-5 fill-current"/>:<Play className="mr-0.5 h-5 w-5 fill-current"/>}</button>
            <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><Volume2 className="h-4 w-4 shrink-0 text-primary-300"/><strong className="min-w-0 flex-1 truncate text-xs text-dark-100">{label}</strong><button type="button" onClick={()=>void restart()} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-dark-400 hover:bg-white/[.06] hover:text-white" title="پخش از ابتدا"><RotateCcw className="h-3.5 w-3.5"/></button></div>
                <div dir="ltr" className="mt-2 flex items-center gap-2"><span className="w-9 text-left font-player text-[10px] tabular-nums text-dark-400">{formatAudioTime(current)}</span><input dir="ltr" type="range" min="0" max={duration||0} step="0.1" value={Math.min(current,duration||0)} onChange={event=>{const audio=audioRef.current;if(audio)audio.currentTime=Number(event.target.value)}} className="h-1.5 min-w-0 flex-1 cursor-pointer accent-primary-500 [direction:ltr]"/><span className="w-9 text-right font-player text-[10px] tabular-nums text-dark-400">{formatAudioTime(duration)}</span></div>
            </div>
        </div>
        {failed&&<p className="mt-2 rounded-lg bg-red-500/10 px-2 py-1.5 text-[11px] text-red-300">پخش صدا انجام نشد. دوباره نمونه را بساز یا صفحه را تازه کن.</p>}
    </div>;
}

function ModelUsageCard({title,modelLabel,modelId,cost=1,quota}:{title:string;modelLabel:string;modelId:string;cost?:number;quota?:{limit:number;used:number;remaining:number|null}}){
    const remainingAfter=quota?.remaining===null?null:Math.max(0,(quota?.remaining||0)-cost);
    const progress=quota?.limit?Math.min(100,Math.round((quota.used/quota.limit)*100)):0;
    return <div className="mt-4 overflow-hidden rounded-2xl border border-primary-400/15 bg-dark-800/55 p-3">
        <div className="flex min-w-0 items-center gap-2"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-500/15 text-primary-200"><Coins className="h-5 w-5"/></span><div className="min-w-0 flex-1"><p className="text-[10px] text-dark-400">{title}</p><strong className="mt-0.5 block truncate text-sm text-dark-100">{modelLabel}</strong><code dir="ltr" className="mt-0.5 block truncate text-[9px] text-dark-500">{modelId}</code></div><span className="shrink-0 rounded-xl border border-primary-400/15 bg-primary-500/10 px-3 py-2 text-center"><strong className="block text-sm text-primary-100">×{cost.toLocaleString('fa-IR')}</strong><small className="text-[9px] text-primary-300">هزینه</small></span></div>
        {quota&&<><div className="mt-3 flex items-center justify-between gap-3 text-[10px] text-dark-400"><span>{quota.remaining===null?'سهمیه نامحدود':`${quota.remaining.toLocaleString('fa-IR')} واحد مانده`}</span><span>{remainingAfter !== null && `بعد از اجرا: ${remainingAfter.toLocaleString('fa-IR')}`}</span></div>{quota.limit>0&&<div className="mt-2 h-1.5 overflow-hidden rounded-full bg-dark-950/60"><div className="h-full rounded-full bg-gradient-to-l from-primary-400 to-fuchsia-400 transition-all" style={{width:`${progress}%`}}/></div>}</>}
    </div>;
}

const REFINE_PRESETS = [
    ['خلاصه', 'این متن را خلاصه کن؛ نکته‌های اصلی و اطلاعات مهم را نگه دار.'],
    ['روان‌تر', 'متن را روان، طبیعی و خوش‌خوان بازنویسی کن، بدون تغییر معنی.'],
    ['نکته‌های کلیدی', 'نکته‌های کلیدی متن را به‌صورت فهرست بولت‌دار و منظم استخراج کن.'],
    ['عنوان‌بندی', 'متن را با عنوان‌ها و زیرعنوان‌های مناسب در قالب Markdown ساختاربندی کن.'],
    ['پاک‌سازی', 'خطاهای گفتاری، تکرارهای بی‌فایده و کلمات پرکننده را حذف و متن را ویرایش کن.'],
] as const;

function STTRefinementEditor({job,folderOptions,onClose,onSaved}:{job:STTJobStatus;folderOptions:Array<{value:string;label:string}>;onClose:()=>void;onSaved:(name:string)=>void}) {
    const initial=job.content||'';
    const [versions,setVersions]=useState<string[]>([initial]);
    const [version,setVersion]=useState(0);
    const [draft,setDraft]=useState(initial);
    const [prompt,setPrompt]=useState('');
    const [title,setTitle]=useState(job.title.replace(/\.(md|txt)$/i,''));
    const [folder,setFolder]=useState('default');
    const [error,setError]=useState('');
    const [refineStatus,setRefineStatus]=useState<{message:string;progress:number}|null>(null);
    const refine=useRefineSTTText();
    const upload=useUploadFile();
    const addToast=useAppStore(state=>state.addToast);
    const goTo=(next:number)=>{const bounded=Math.max(0,Math.min(next,versions.length-1));setVersion(bounded);setDraft(versions[bounded]);setError('')};
    const applyInstruction=async()=>{if(!draft.trim()||!prompt.trim())return;setError('');setRefineStatus({message:'درخواست ویرایش در حال ثبت است…',progress:5});try{const result=await refine.mutateAsync({content:draft,prompt:prompt.trim(),onStatus:(message,progress)=>setRefineStatus({message,progress})});const next=[...versions.slice(0,version+1),result.content];setVersions(next);setVersion(next.length-1);setDraft(result.content);setPrompt('');setRefineStatus({message:'نسخه تازه آماده شد.',progress:100});window.setTimeout(()=>setRefineStatus(null),2500)}catch(reason:any){setRefineStatus(null);setError(reason?.response?.data?.detail||reason?.message||'ویرایش متن انجام نشد. دوباره تلاش کن.')}};
    const saveFinal=()=>{const content=draft.trim();if(!content)return;const raw=title.trim()||'متن ویرایش‌شده';const name=/\.md$/i.test(raw)?raw:`${raw}.md`;const folderId=folder==='default'?null:Number(folder);onClose();addToast('ذخیره متن ویرایش‌شده در پس‌زمینه شروع شد…','info');void upload.mutateAsync({file:new File([content],name,{type:'text/markdown;charset=utf-8'}),folderId}).then(()=>{onSaved(name);addToast(`«${name}» در کمد ذخیره شد.`,'success')}).catch((reason:any)=>addToast(reason?.response?.data?.detail||'ذخیره متن نهایی انجام نشد.','error'))};
    return <div className="fixed inset-0 z-[290] flex items-end justify-center bg-black/75 backdrop-blur-md sm:items-center sm:p-5" onClick={onClose}>
        <section data-mobile-sheet dir="rtl" className="flex h-[94dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-dark-900 shadow-2xl sm:h-[88dvh] sm:rounded-3xl" onClick={event=>event.stopPropagation()}>
            <header className="flex items-center gap-3 border-b border-white/[.07] p-4"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-500/15 text-primary-200"><Sparkles className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="truncate font-bold">ویرایش متن با هوش مصنوعی</h2><p className="mt-1 text-[11px] text-dark-400">هر دستور یک نسخه تازه می‌سازد؛ هر وقت آماده بود ذخیره‌اش کن.</p></div><button className="btn-icon" onClick={onClose} aria-label="بستن"><X className="h-5 w-5"/></button></header>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 sm:grid sm:grid-cols-[minmax(0,1.45fr)_minmax(17rem,.75fr)] sm:overflow-hidden sm:p-4">
                <div className="flex min-h-[18rem] flex-col overflow-hidden rounded-2xl border border-white/[.07] bg-dark-950/35"><div className="flex items-center gap-2 border-b border-white/[.06] p-2"><button disabled={version===0} className="btn-icon h-9 w-9 disabled:opacity-30" onClick={()=>goTo(version-1)} title="نسخه قبلی"><Undo2 className="h-4 w-4"/></button><button disabled={version===versions.length-1} className="btn-icon h-9 w-9 disabled:opacity-30" onClick={()=>goTo(version+1)} title="نسخه بعدی"><Redo2 className="h-4 w-4"/></button><span className="mr-auto rounded-lg bg-white/[.05] px-2 py-1 text-[10px] text-dark-400">نسخه {(version+1).toLocaleString('fa-IR')} از {versions.length.toLocaleString('fa-IR')}</span></div><textarea dir="auto" value={draft} onChange={event=>setDraft(event.target.value)} className="min-h-[16rem] flex-1 resize-none bg-transparent p-4 text-sm leading-8 text-dark-100 outline-none [overflow-wrap:anywhere]" aria-label="متن در حال ویرایش"/></div>
                <aside className="space-y-3 sm:min-h-0 sm:overflow-y-auto"><div className="rounded-2xl border border-white/[.07] bg-dark-950/35 p-3"><p className="text-xs font-semibold text-dark-200">چه تغییری بدم؟</p><div className="mt-2 flex flex-wrap gap-1.5">{REFINE_PRESETS.map(([label,value])=><button key={label} type="button" onClick={()=>setPrompt(value)} className="rounded-full border border-primary-400/15 bg-primary-500/[.07] px-2.5 py-1.5 text-[11px] text-primary-200 transition hover:bg-primary-500/15">{label}</button>)}</div><textarea value={prompt} onChange={event=>setPrompt(event.target.value)} className="input mt-3 min-h-28 w-full resize-none text-right leading-6" maxLength={4000} placeholder="مثلاً متن را در سه پاراگراف خلاصه کن و اسم‌ها را دست‌نخورده نگه دار"/><button disabled={!prompt.trim()||!draft.trim()||refine.isPending} onClick={()=>void applyInstruction()} className="btn-primary mt-2 flex min-h-11 w-full items-center justify-center gap-2 disabled:opacity-40"><Wand2 className="h-4 w-4"/>{refine.isPending?(refineStatus?.message||'در حال ویرایش…'):'اعمال روی متن'}</button></div><div className="rounded-2xl border border-white/[.07] bg-dark-950/35 p-3"><p className="text-xs font-semibold text-dark-200">ذخیره نسخه نهایی</p><input value={title} onChange={event=>setTitle(event.target.value)} className="input mt-2 w-full text-right" maxLength={180} placeholder="نام فایل خروجی"/><CustomSelect className="mt-2" value={folder} onChange={setFolder} options={folderOptions}/><button disabled={!draft.trim()||upload.isPending} onClick={()=>void saveFinal()} className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-primary-400/20 bg-primary-500/10 text-xs font-semibold text-primary-100 transition hover:bg-primary-500/15 disabled:opacity-40"><Save className="h-4 w-4"/>{upload.isPending?'در حال ذخیره…':'ذخیره در کمد'}</button><button onClick={()=>void navigator.clipboard.writeText(draft)} className="mt-1.5 flex min-h-10 w-full items-center justify-center gap-2 rounded-xl text-xs text-dark-400 hover:bg-white/[.05] hover:text-white"><ClipboardCopy className="h-4 w-4"/>کپی نسخه فعلی</button></div>{error&&<p className="rounded-xl bg-red-500/10 px-3 py-2 text-xs leading-6 text-red-300">{error}</p>}</aside>
            </div>
        </section>
    </div>;
}

const speechSurface = 'min-w-0 rounded-2xl border border-white/[.07] bg-dark-900/70 p-4 sm:p-5';
const settingsSave = 'btn-primary mt-4 flex min-h-11 w-full items-center justify-center gap-2 disabled:opacity-40 lg:w-auto lg:min-w-36';

export default function TTSSettingsPanel(){
    const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
    useEffect(() => {
        const media = window.matchMedia('(min-width: 1024px)');
        const sync = () => setDesktop(media.matches);
        media.addEventListener('change', sync);
        return () => media.removeEventListener('change', sync);
    }, []);
    const [speechMode,setSpeechMode]=useState<'tts'|'stt'>(()=>{
        const requested=localStorage.getItem('komod-speech-mode');
        return requested==='stt'?'stt':'tts';
    });
    const [ttsPanel,setTtsPanel]=useState<'input'|'settings'|'output'|'history'>(()=>{const saved=localStorage.getItem('komod-tts-panel');return ['input','settings','output','history'].includes(saved||'')?saved as 'input'|'settings'|'output'|'history':'input'});
    const [ttsSettingsTab,setTtsSettingsTab]=useState<'voice'|'style'|'model'|'keys'>('voice');
    const [sttSearch,setSttSearch]=useState('');
    const [sttFileId,setSttFileId]=useState(()=>Number(localStorage.getItem('komod-stt-source-file')||0));
    const [sttFileIds,setSttFileIds]=useState<Set<number>>(()=>{try{const many=JSON.parse(localStorage.getItem('komod-stt-source-files')||'[]') as number[];if(many.length)return new Set(many)}catch{/* legacy value below */}const id=Number(localStorage.getItem('komod-stt-source-file')||0);return id?new Set([id]):new Set()});
    const [sttPanel,setSttPanel]=useState<'source'|'settings'|'output'|'history'>(()=>{const saved=localStorage.getItem('komod-stt-panel');return ['source','settings','output','history'].includes(saved||'')?saved as 'source'|'settings'|'output'|'history':sttFileId?'output':'source'});
    const {data:settings,isLoading}=useTTSSettings();
    const {data:jobs=[]}=useTTSJobs(speechMode==='tts');
    const {data:folders=[]}=useFolderTree(false,desktop||speechMode==='stt'||ttsPanel==='output'||ttsPanel==='settings',speechMode==='stt');
    const update=useUpdateTTSSettings();
    const {data:geminiKeys}=useGeminiKeys(speechMode==='tts'&&ttsPanel==='settings'&&ttsSettingsTab==='keys');
    const updateGeminiKeys=useUpdateGeminiKeys();
    const deleteGeminiKeys=useDeleteGeminiKeys();
    const testGeminiKeys=useTestGeminiKeys();
    const [geminiKeyInput,setGeminiKeyInput]=useState('');
    const create=useCreateTTSJob();
    const createSTT=useCreateSTTJob();
    const control=useControlTTSJob();
    const dismiss=useDismissTTSJob();
    const clearFinished=useClearFinishedTTSJobs();
    const {data:sttJobs=[]}=useSTTJobs(speechMode==='stt');
    const [sttSubmitting,setSttSubmitting]=useState(false);
    const uploadSTT=useUploadFile();
    const cancelSTT=useCancelSTTJob();
    const dismissSTT=useDismissSTTJob();
    const clearFinishedSTT=useClearFinishedSTTJobs();
    const [voice,setVoice]=useState('Kore');
    const [gender,setGender]=useState<'all'|'female'|'male'>('all');
    const [pitch,setPitch]=useState<'all'|'low'|'medium'|'high'>('all');
    const [useCase,setUseCase]=useState<'general'|'audiobook'|'podcast'|'story'|'education'|'news'|'advertising'|'accessibility'>('general');
    const [style,setStyle]=useState('طبیعی، گرم و واضح');
    const [speed,setSpeed]=useState(1);
    const [model,setModel]=useState('gemini-3.8-flash-tts');
    const [sttModel,setSttModel]=useState('gemini-4-hydrogen');
    const [sttMode,setSttMode]=useState<'verbatim'|'smart'>('verbatim');
    const [textModel,setTextModel]=useState('gemini-3.8-flash');
    const [aiRoutingMode,setAiRoutingMode]=useState<'auto'|'economy'|'quality'|'manual'>('auto');
    const [autoExpression,setAutoExpression]=useState(true);
    const [title,setTitle]=useState('صدای ساخته‌شده');
    const [text,setText]=useState('');
    const [textFilePickerOpen,setTextFilePickerOpen]=useState(false);
    const [textFileSearch,setTextFileSearch]=useState('');
    const [folder,setFolder]=useState('default');
    const [outputMode,setOutputMode]=useState<'save'|'preview'|'telegram'>('save');
    const [editorFullscreen,setEditorFullscreen]=useState(false);
    const [message,setMessage]=useState<{kind:'ok'|'error';text:string}|null>(null);
    const [previewing,setPreviewing]=useState(false);
    const [previewUrl,setPreviewUrl]=useState('');
    const textAreaRef=useRef<HTMLTextAreaElement|null>(null);
    const sttUploadInputRef=useRef<HTMLInputElement|null>(null);
    const debouncedSTTSearch=useDebouncedValue(sttSearch);
    const [currentFolderId,setCurrentFolderId]=useState<number|null>(()=>{const saved=Number(localStorage.getItem('komod-stt-picker-folder')||0);return saved||null});
    const searchTerm=debouncedSTTSearch.trim();
    const {data:audioPage,isFetching:sttFilesLoading,hasNextPage:moreAudio,fetchNextPage:nextAudio}=
        useAllFiles('audio,video',searchTerm||undefined,'created:desc',speechMode==='stt',searchTerm?undefined:currentFolderId);
    const visibleSTTFiles=audioPage?.files||[];
    // Keep selections across folders and searches. Restore saved ids in small
    // batches using the same authorization filters as a normal library page.
    const [remembered,setRemembered]=useState<Map<number,TelegramFile>>(()=>new Map());
    const missing=useMemo(()=>{
        const loaded=new Set(audioPage?.files.map(file=>file.id));
        return [...sttFileIds].filter(id=>!remembered.has(id)&&!loaded.has(id));
    },[audioPage,remembered,sttFileIds]);
    const {data:restored}=useQuery({
        queryKey:['all-files-picker','selected',missing],
        enabled:speechMode==='stt'&&missing.length>0&&!!audioPage,
        queryFn:async({signal})=>{
            const result:TelegramFile[]=[];
            for(let i=0;i<missing.length;i+=100){
                const {data}=await api.get<{files:TelegramFile[]}>('/files',{signal,params:{
                    selected_ids:missing.slice(i,i+100).join(','),file_type:'audio,video',all_levels:true,per_page:100,
                }});
                result.push(...data.files);
            }
            return result;
        },
        staleTime:30000,
    });
    const sttFiles=useMemo(()=>{
        const byId=new Map<number,TelegramFile>();
        for(const file of [...remembered.values(),...restored||[],...audioPage?.files||[]]){
            if(sttFileIds.has(file.id))byId.set(file.id,file);
        }
        return {files:[...byId.values()]};
    },[audioPage,remembered,restored,sttFileIds]);
    useEffect(()=>{
        if(remembered.size!==sttFiles.files.length||sttFiles.files.some(file=>remembered.get(file.id)!==file)){
            setRemembered(new Map(sttFiles.files.map(file=>[file.id,file])));
        }
    },[sttFiles,remembered]);
    const textTerm=useDebouncedValue(textFileSearch);
    const {data:textFiles,isFetching:textFilesLoading,hasNextPage:moreTexts,fetchNextPage:nextTexts}=useAllFiles('text',textTerm||undefined,'created:desc',speechMode==='tts'&&(desktop||ttsPanel==='input')&&textFilePickerOpen);
    const [sttTitle,setSttTitle]=useState(()=>{const source=localStorage.getItem('komod-stt-source-title');return source?`📝 متن ${source.replace(/\.[^.]+$/,'')}`:'📝 متن صدا'});
    const [sttTitles,setSttTitles]=useState<Record<number,string>>({});
    const [sttPrompt,setSttPrompt]=useState('');
    const [sttPostPrompts,setSttPostPrompts]=useState<string[]>([]);
    const [sttFolder,setSttFolder]=useState('default');
    const [sttOutput,setSttOutput]=useState<'temporary'|'save'>(()=>localStorage.getItem('komod-stt-output-mode')==='temporary'?'temporary':'save');
    const [expandedSTTResults,setExpandedSTTResults]=useState<Set<string>>(()=>new Set());
    const [refineJob,setRefineJob]=useState<STTJobStatus|null>(null);
    const [fullscreenSTTJob,setFullscreenSTTJob]=useState<STTJobStatus|null>(null);

    useEffect(()=>{if(settings){setVoice(settings.voice);setGender(settings.gender);setPitch(settings.pitch);setUseCase(settings.use_case);setStyle(settings.style);setSpeed(settings.speed);setModel(settings.model);setSttModel(settings.stt_model);setSttMode(settings.stt_mode);setTextModel(settings.text_model);setAiRoutingMode(settings.ai_routing_mode);setAutoExpression(settings.auto_expression);setFolder(settings.folder_id?String(settings.folder_id):'default')}},[settings]);
    useEffect(()=>localStorage.setItem('komod-speech-mode',speechMode),[speechMode]);
    useEffect(()=>localStorage.setItem('komod-tts-panel',ttsPanel),[ttsPanel]);
    useEffect(()=>localStorage.setItem('komod-stt-panel',sttPanel),[sttPanel]);
    useEffect(()=>localStorage.setItem('komod-stt-source-files',JSON.stringify([...sttFileIds])),[sttFileIds]);
    useEffect(()=>localStorage.setItem('komod-stt-output-mode',sttOutput),[sttOutput]);
    useEffect(()=>()=>{if(previewUrl.startsWith('blob:'))URL.revokeObjectURL(previewUrl)},[previewUrl]);
    useEffect(()=>{if(message?.kind!=='ok')return;const timer=window.setTimeout(()=>setMessage(null),3500);return()=>window.clearTimeout(timer)},[message]);
    useEffect(()=>{if(!sttFiles?.files.length)return;setSttTitles(current=>{const next={...current};sttFiles.files.forEach(file=>{if(sttFileIds.has(file.id)&&!next[file.id])next[file.id]=`📝 متن ${file.file_name.replace(/\.[^.]+$/,'')}`});return next})},[sttFiles?.files,sttFileIds]);
    const folderOptions=useMemo(()=>{const result=[{value:'default',label:'کشوی پیش‌فرض کمد',icon:<DrawerIcon aria-hidden="true" className="h-4 w-4 shrink-0"/>}];const walk=(items:Folder[],depth=0)=>items.forEach(item=>{result.push({value:String(item.id),label:folderTreeLabel(item.name,depth),icon:<DrawerIcon aria-hidden="true" className="h-4 w-4 shrink-0"/>});if(item.children)walk(item.children,depth+1)});walk(folders);return result},[folders]);
    const availableVoices=useMemo(()=>settings?.voices.filter(item=>(gender==='all'||item.gender===gender)&&(pitch==='all'||item.pitch===pitch))||[],[settings?.voices,gender,pitch]);
    const selectedVoice=settings?.voices?.find(item=>item.value===voice);
    useEffect(()=>{if(availableVoices.length&&!availableVoices.some(item=>item.value===voice))setVoice(availableVoices[0].value)},[availableVoices,voice]);

    const save=async(messageText='تنظیمات و کشوی پیش‌فرض صدا ذخیره شد.')=>{if(!settings)return;setMessage(null);try{await update.mutateAsync({voice,gender,pitch,use_case:useCase,style,speed,auto_expression:autoExpression,model,stt_model:sttModel,stt_mode:sttMode,text_model:textModel,ai_routing_mode:aiRoutingMode,folder_id:folder==='default'?null:Number(folder)});setMessage({kind:'ok',text:messageText})}catch(error:any){setMessage({kind:'error',text:error?.response?.data?.detail||'ذخیره تنظیمات انجام نشد.'})}};
    const saveAI=async()=>{if(!settings)return;setMessage(null);try{await update.mutateAsync({voice,model,stt_model:sttModel,stt_mode:sttMode,text_model:textModel,ai_routing_mode:aiRoutingMode});setMessage({kind:'ok',text:'تنظیمات هوش مصنوعی ذخیره شد.'})}catch(error:any){const detail=error?.response?.data?.detail;setMessage({kind:'error',text:typeof detail==='string'?detail:detail?JSON.stringify(detail):error?.code==='ECONNABORTED'?'پاسخ سرور دیر رسید؛ اتصال را بررسی کن و دوباره تلاش کن.':'ذخیره تنظیمات هوش مصنوعی انجام نشد.'})}};
    const submit=async(modeOverride?:'save'|'preview'|'telegram')=>{const normalized=normalizeDirectorNotes(text).trim();if(!normalized)return;const targetMode=modeOverride||outputMode;setText(normalized);setMessage(null);try{await create.mutateAsync({text:normalized,title:title.trim()||'صدای ساخته‌شده',folder_id:targetMode==='save'?(folder==='default'?null:Number(folder)):null,voice,gender,pitch,use_case:useCase,style,speed,auto_expression:autoExpression,output_mode:targetMode});setMessage({kind:'ok',text:targetMode==='preview'?'صدا در حال آماده‌شدن برای پخش است.':targetMode==='telegram'?'صدا ساخته می‌شود و در تلگرام می‌آید.':'ساخت صدا شروع شد.'});setTtsPanel('history')}catch(error:any){setMessage({kind:'error',text:error?.response?.data?.detail||'ساخت صدا شروع نشد.'})}};
    const insertText=(value:string,cursorOffset=value.length)=>{const target=textAreaRef.current;const start=target?.selectionStart??text.length;const end=target?.selectionEnd??start;setText(`${text.slice(0,start)}${value}${text.slice(end)}`);requestAnimationFrame(()=>{target?.focus();target?.setSelectionRange(start+cursorOffset,start+cursorOffset)})};
    const insertScopedCue=(tag:string)=>{const target=textAreaRef.current;const start=target?.selectionStart??text.length;const end=target?.selectionEnd??start;const selected=text.slice(start,end)||'متن این بخش';const value=`${tag}${selected}[resumes normal speech]`;insertText(value,tag.length+(end>start?selected.length:0))};
    const loadTextFile=async(file:{id:number;file_name:string})=>{setMessage(null);try{const {data}=await api.get<{content:string}>(`/files/${file.id}/text`);setText(normalizeDirectorNotes(data.content));setTitle(file.file_name.replace(/\.[^.]+$/,'')||'صدای ساخته‌شده');setTextFilePickerOpen(false);setMessage({kind:'ok',text:'متن فایل وارد شد.'})}catch(error:any){setMessage({kind:'error',text:error?.response?.data?.detail||'خواندن فایل متنی انجام نشد.'})}};
    const playVoicePreview=async(targetVoice=voice)=>{if(!settings)return;setPreviewing(true);setMessage(null);try{const key=new Request(`${window.location.origin}/__komod_tts_preview_v3__/${encodeURIComponent(settings.model)}/${encodeURIComponent(targetVoice)}`);let cached:Response|undefined;try{await Promise.all(['komod-tts-previews-v1','komod-tts-previews-v2'].map(name=>caches.delete(name)));cached=await (await caches.open('komod-tts-previews-v3')).match(key)}catch{/* Cache API may be unavailable */}let blob:Blob;if(cached)blob=await cached.blob();else{const response=await api.get<ArrayBuffer>(`/tts/preview/${encodeURIComponent(targetVoice)}`,{responseType:'arraybuffer'});blob=new Blob([response.data],{type:'audio/wav'});try{await (await caches.open('komod-tts-previews-v3')).put(key,new Response(blob,{headers:{'Content-Type':'audio/wav'}}))}catch{/* normal playback still works */}}if(previewUrl.startsWith('blob:'))URL.revokeObjectURL(previewUrl);setPreviewUrl(URL.createObjectURL(blob))}catch(error:any){setMessage({kind:'error',text:error?.response?.data?.detail||'پخش نمونه صدا انجام نشد.'})}finally{setPreviewing(false)}};
    const importSTTFiles=async(fileList:FileList|null)=>{const files=[...(fileList||[])].filter(file=>file.type.startsWith('audio/')||file.type.startsWith('video/')||/\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|mp4|mkv|webm|mov|avi)$/i.test(file.name));if(!files.length){setMessage({kind:'error',text:'فایل صوتی یا ویدیویی معتبری انتخاب نشده.'});return}setMessage(null);const uploaded:number[]=[];let failed=0;for(const file of files){try{const result=await uploadSTT.mutateAsync({file,folderId:null});uploaded.push(result.id)}catch{failed+=1}}if(uploaded.length){setSttFileIds(current=>new Set([...current,...uploaded]));setSttFileId(uploaded[0]);setMessage({kind:failed?'error':'ok',text:failed?`${uploaded.length.toLocaleString('fa-IR')} فایل وارد شد و ${failed.toLocaleString('fa-IR')} مورد خطا داشت.`:`${uploaded.length.toLocaleString('fa-IR')} فایل برای تبدیل انتخاب شد.`})}else setMessage({kind:'error',text:'بارگذاری فایل‌ها انجام نشد.'})};
    const submitSTT=async()=>{
        if(!sttFileIds.size||sttSubmitting)return;
        const payloads=buildSTTJobPayloads({selectedFileIds:sttFileIds,files:sttFiles?.files||[],singleTitle:sttTitle,titlesByFileId:sttTitles,prompt:sttPrompt,postPrompts:sttPostPrompts,outputMode:sttOutput,folder:sttFolder});
        setMessage(null);
        setSttSubmitting(true);
        let succeeded=0,failed=0,lastError:any=null;
        setSttPanel('history');
        for(const payload of payloads){try{await createSTT.mutateAsync(payload);succeeded+=1}catch(error){failed+=1;lastError=error}}
        setSttSubmitting(false);
        if(!succeeded){setMessage({kind:'error',text:lastError?.response?.data?.detail||'تبدیل صدا به متن شروع نشد.'});return}
        setSttFileIds(new Set());setSttFileId(0);
        localStorage.removeItem('komod-stt-source-file');localStorage.removeItem('komod-stt-source-title');localStorage.removeItem('komod-stt-source-files');
        setMessage({kind:failed?'error':'ok',text:failed?`${succeeded.toLocaleString('fa-IR')} تبدیل جداگانه شروع شد و ${failed.toLocaleString('fa-IR')} مورد خطا داشت.`:`${succeeded.toLocaleString('fa-IR')} تبدیل به صف اضافه شد.`});
        setSttPanel('history');
    };
    const cueTools=<><p className="mt-3 text-[11px] text-dark-500">رویدادهای کوتاه</p><div className="mt-1.5 flex flex-wrap gap-1.5">{CUES.map(item=><button type="button" key={item.tag} onClick={()=>insertText(item.tag)} className="rounded-lg bg-white/[.05] px-2.5 py-1.5 text-[11px] text-dark-300 hover:bg-primary-500/10 hover:text-primary-200">{item.label}</button>)}</div><p className="mt-3 text-[11px] text-dark-500">لحن یک بخش: متن را انتخاب کن، سپس یکی را بزن</p><div className="mt-1.5 flex flex-wrap gap-1.5">{SCOPED_CUES.map(item=><button type="button" key={item.tag} onClick={()=>insertScopedCue(item.tag)} className="rounded-lg border border-primary-400/15 bg-primary-500/[.07] px-2.5 py-1.5 text-[11px] text-primary-200">{item.label}</button>)}</div></>;
    const routedOption=(items:AIModelOption[],selected:string,workload:number,task:'tts'|'stt',hasInstruction=false)=>{
        if(aiRoutingMode==='manual')return items.find(item=>item.value===selected);
        const simple=task==='tts'?workload<=800&&!hasInstruction:workload<=600&&!hasInstruction;
        const profile=aiRoutingMode==='quality'?'quality':aiRoutingMode==='economy'?'economy':simple?'economy':'quality';
        return items.find(item=>item.profile===profile)||items.find(item=>item.value===selected);
    };
    const selectedSTTFiles=(sttFiles?.files||[]).filter(file=>sttFileIds.has(file.id));
    const selectedSTTFile=selectedSTTFiles[0]||sttFiles?.files.find(file=>file.id===sttFileId);
    const sttWorkload=selectedSTTFiles.reduce((total,file)=>total+(Number(file.duration||0)||Math.ceil(file.file_size/16000)),0)||(Number(selectedSTTFile?.duration||0)||(selectedSTTFile?Math.ceil(selectedSTTFile.file_size/16000):0));
    const ttsOption=settings?routedOption(settings.models || [],model,text.length,'tts'):undefined;
    const sttOption=settings?routedOption(settings.stt_models || [],sttModel,sttWorkload,'stt',Boolean(sttPrompt.trim()||sttPostPrompts.some(item=>item.trim()))):undefined;
    const speechAvailable=Boolean(settings?.available||settings?.personal_key_count);
    const ttsSubmitButton = <button type="button" disabled={!speechAvailable||!normalizeDirectorNotes(text).trim()||create.isPending} onClick={()=>void submit()} className="btn-primary flex !min-h-11 w-full items-center justify-center gap-2 disabled:opacity-40">
        <AudioLines aria-hidden="true" className="h-5 w-5"/>
        {create.isPending?'در حال افزودن…':outputMode==='save'?'ساخت و ذخیره':outputMode==='telegram'?'ساخت و ارسال':'ساخت و پخش'}
    </button>;
    const sttSubmitButton = <button type="button" disabled={!sttFileIds.size||sttSubmitting||!speechAvailable} onClick={()=>void submitSTT()} className="btn-primary flex !min-h-11 w-full items-center justify-center gap-2 disabled:opacity-40">
        <FileAudio aria-hidden="true" className="h-4 w-4"/>
        {sttSubmitting?'در حال افزودن…':sttFileIds.size>1?`شروع تبدیل ${sttFileIds.size.toLocaleString('fa-IR')} فایل`:'شروع تبدیل'}
    </button>;
    const renderTextEditor = (fullscreen: boolean) => <label className={`min-w-0 text-xs text-dark-400 ${fullscreen?'flex min-h-0 flex-col':''}`}>
        متن
        <textarea ref={textAreaRef} value={text} onChange={event=>setText(normalizeDirectorNotes(event.target.value))} className={`input mt-1.5 min-w-0 w-full resize-none leading-8 [overflow-wrap:anywhere] ${fullscreen?'min-h-0 flex-1 overflow-y-auto':'min-h-48'}`} placeholder="متنت را اینجا بنویس یا بچسبان…" maxLength={200000}/>
    </label>;
    const ttsWorkflow = ttsPanel === 'input' || ttsPanel === 'output';
    const sttWorkflow = sttPanel === 'source' || sttPanel === 'output';
    const ttsModelCard = <ModelUsageCard title={aiRoutingMode === 'manual' ? 'مدل انتخابی ساخت صدا' : 'مدل پیشنهادی برای این متن'} modelLabel={ttsOption?.label || model} modelId={ttsOption?.value || model} cost={ttsOption?.cost} quota={settings?.quota?.tts}/>;
    const sttModelCard = <ModelUsageCard title={aiRoutingMode === 'manual' ? 'مدل انتخابی رونویسی' : 'مدل پیشنهادی رونویسی'} modelLabel={sttOption?.label || sttModel} modelId={sttOption?.value || sttModel} cost={sttOption?.cost} quota={settings?.quota?.stt}/>;
    return <div className="space-y-4">
        {isLoading&&!settings&&<div className="flex min-h-10 items-center gap-2 rounded-xl border border-primary-400/10 bg-primary-500/[.05] px-3 text-xs text-dark-400"><span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary-300/25 border-t-primary-300"/>در حال همگام‌سازی تنظیمات…</div>}
        <header className="lg:flex lg:items-center lg:gap-4">
        <h1 className="hidden shrink-0 text-2xl font-bold lg:block">متن و صدا</h1>
        <div className="grid grid-cols-2 gap-1 rounded-2xl border border-white/[.08] bg-dark-900/80 p-1.5 shadow-lg shadow-black/10 lg:inline-flex lg:p-1 lg:shadow-none" role="tablist" aria-label="ابزارهای متن و صدا">
            <button type="button" role="tab" aria-selected={speechMode==='tts'} onClick={()=>{setSpeechMode('tts');setMessage(null)}} className={`flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold transition lg:min-h-9 ${speechMode==='tts'?'app-control-selected':'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}><AudioLines className="h-5 w-5"/>متن به صدا</button>
            <button type="button" role="tab" aria-selected={speechMode==='stt'} onClick={()=>{setSpeechMode('stt');setMessage(null)}} className={`flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold transition lg:min-h-9 ${speechMode==='stt'?'app-control-selected':'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}><FileAudio className="h-5 w-5"/>صدا به متن</button>
        </div></header>
        {!desktop&&settings&&!speechAvailable&&(speechMode==='tts'?ttsPanel==='input':sttWorkflow) && <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-200">برای تبدیل، کلید Gemini را در تنظیمات وارد کن.</p>}
        {!desktop && (speechMode==='tts'?ttsWorkflow:sttWorkflow) && <div data-mobile-speech-action className="sticky top-0 z-20 rounded-2xl border border-white/[.07] bg-dark-900/95 p-1.5 shadow-lg shadow-black/10 backdrop-blur-sm lg:hidden">
            {speechMode==='tts'?ttsSubmitButton:sttSubmitButton}
        </div>}
        {speechMode==='tts'&&<div role="group" aria-label="مسیر کار" className="grid grid-cols-4 gap-1 rounded-2xl border border-white/[.07] bg-dark-950/50 p-1 lg:grid-cols-3">
            {([{
                value:'input',label:desktop ? 'ساخت صدا' : 'متن',
            },{value:'output',label:'خروجی'},{value:'history',label:'تاریخچه'},{value:'settings',label:'تنظیمات'}] as const).filter(item => !desktop || item.value !== 'output').map(item => {
                const active = ttsPanel === item.value || (desktop && item.value === 'input' && ttsPanel === 'output');
                return <button type="button" key={item.value} aria-pressed={active} onClick={() => setTtsPanel(item.value)}
                    className={`flex min-h-10 items-center justify-center gap-1 rounded-xl px-1 text-xs ${active ? 'app-control-selected' : 'text-dark-400 hover:bg-white/[.04]'}`}>
                    {item.label}{item.value === 'history' && jobs.some(job => !isFinishedSpeechJob(job.state)) && <span aria-label="پردازش فعال" className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-400"/>}
                </button>;
            })}
        </div>}
        {speechMode === 'tts' && ttsWorkflow && <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:items-start">
            {(desktop || ttsPanel === 'input') && <section className={speechSurface}>
                <h2 className="flex items-center gap-2 font-bold"><Wand2 className="h-5 w-5 text-primary-300"/>متن ورودی</h2>
                <div className="mt-3 rounded-2xl border border-white/[.06] bg-dark-950/25 p-2.5"><button type="button" onClick={()=>setTextFilePickerOpen(value=>!value)} className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2 text-right text-xs font-semibold text-primary-200"><FileAudio className="h-4 w-4"/><span className="flex-1">انتخاب فایل متنی از کمد</span><span className="text-dark-500">{textFilePickerOpen?'−':'+'}</span></button>{textFilePickerOpen&&<div className="mt-2 border-t border-white/[.06] pt-2"><input value={textFileSearch} onChange={event=>setTextFileSearch(event.target.value)} className="input w-full text-xs" placeholder="جست‌وجوی همه فایل‌های متنی"/><div className="mt-2 max-h-48 space-y-1 overflow-y-auto">{(textFiles?.files||[]).map(file=><button type="button" key={file.id} onClick={()=>void loadTextFile(file)} className="flex min-h-10 w-full min-w-0 items-center gap-2 overflow-hidden rounded-xl px-2 text-right hover:bg-white/[.05]"><FileAudio className="h-4 w-4 shrink-0 text-dark-500"/><span dir="auto" className="min-w-0 flex-1 truncate text-xs">{file.file_name}</span></button>)}{moreTexts&&!textFilesLoading&&<button type="button" className="btn-secondary w-full" onClick={()=>void nextTexts()}>نمایش فایل‌های بیشتر</button>}{textFilesLoading&&<p className="py-3 text-center text-xs text-dark-500">در حال خواندن همه فایل‌ها…</p>}{!textFilesLoading&&!textFiles?.files.length&&<p className="py-3 text-center text-xs text-dark-500">فایل متنی پیدا نشد.</p>}</div></div>}</div>
                <div className="mt-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="text-xs text-dark-400">متن و پیش‌نمایش</span>
                        <button type="button" onClick={()=>setEditorFullscreen(true)} className="btn-icon" title="تمام‌صفحه" aria-label="تمام‌صفحه" aria-haspopup="dialog"><Maximize2 className="h-4 w-4"/></button>
                    </div>
                    {!editorFullscreen&&<>{renderTextEditor(false)}<TaggedTextPreview text={text}/></>}
                </div>
                {editorFullscreen&&<ModalShell title="متن و پیش‌نمایش" width="fullscreen" onClose={()=>setEditorFullscreen(false)} zIndex={280} bodyClassName="flex min-w-0 flex-col gap-3">
                    <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[repeat(2,minmax(0,1fr))] gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] sm:grid-rows-[minmax(0,1fr)] sm:gap-4">
                        {renderTextEditor(true)}
                        <div className="flex min-h-0 min-w-0 flex-col">
                            <span className="text-xs text-dark-400">پیش‌نمایش</span>
                            <TaggedTextPreview text={text} fullscreen/>
                        </div>
                    </div>
                    <div className="max-h-[30dvh] shrink-0 overflow-y-auto rounded-2xl border border-white/[.07] bg-dark-900/70 p-3">{cueTools}</div>
                </ModalShell>}
            {!editorFullscreen&&cueTools}
            <div className="mt-2 flex items-center justify-between gap-3 text-[11px] text-dark-500"><span>{text.length.toLocaleString('fa-IR')} نویسه</span><button type="button" disabled={!text} onClick={()=>setText('')} className="rounded-lg px-2 py-1 text-red-300 transition hover:bg-red-500/10 disabled:opacity-30">پاک‌کردن متن</button></div><button disabled={!text.trim()} onClick={()=>setTtsPanel('output')} className="btn-secondary mt-4 flex lg:hidden min-h-12 w-full items-center justify-center gap-2 disabled:opacity-40"><AudioLines className="h-5 w-5"/>ادامه و تنظیم خروجی</button>
            </section>}
            {(desktop || ttsPanel === 'output') && <section className={speechSurface}>
                <h2 className="flex items-center gap-2 font-bold"><AudioLines className="h-5 w-5 text-primary-300"/>تنظیم خروجی</h2>
                {ttsModelCard}
            {settings&&!speechAvailable&&<p className="mt-4 rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-200">برای فعال‌شدن این بخش، کلید Gemini باید روی سرور تنظیم شود.</p>}
            <div className="mt-5 grid gap-3 sm:grid-cols-2"><label className="text-xs text-dark-400">نام خروجی<input value={title} onChange={event=>setTitle(event.target.value)} className="input mt-1.5 w-full" maxLength={180}/></label>{outputMode==='save'&&<label className="text-xs text-dark-400">کشوی مقصد و پیش‌فرض<CustomSelect className="mt-1.5" value={folder} onChange={setFolder} options={folderOptions}/></label>}</div>
            <div className="mt-3 grid grid-cols-3 gap-1 rounded-2xl border border-white/[.07] bg-dark-950/40 p-1" role="radiogroup" aria-label="محل خروجی صدا">{([{value:'save',label:'ذخیره در کمد'},{value:'preview',label:'فقط پخش'},{value:'telegram',label:'فقط تلگرام'}] as const).map(item=><button type="button" key={item.value} role="radio" aria-checked={outputMode===item.value} onClick={()=>setOutputMode(item.value)} className={`min-h-10 rounded-xl px-2 text-xs transition ${outputMode===item.value?'app-control-selected':'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}>{item.label}</button>)}</div>
                {desktop&&<div className="mt-4">{ttsSubmitButton}</div>}
            </section>}
        </div>}
        {speechMode === 'stt' && <>
            <div role="group" aria-label="مسیر کار" className="grid grid-cols-4 gap-1 rounded-2xl border border-white/[.07] bg-dark-950/50 p-1 lg:grid-cols-3">
            {([{
                value:'source',label:desktop ? 'رونویسی' : 'ورودی',
            },{value:'output',label:'خروجی'},{value:'history',label:'تاریخچه'},{value:'settings',label:'تنظیمات'}] as const).filter(item => !desktop || item.value !== 'output').map(item => {
                const active = sttPanel === item.value || (desktop && item.value === 'source' && sttPanel === 'output');
                return <button type="button" key={item.value} aria-pressed={active} onClick={() => setSttPanel(item.value)}
                    className={`flex min-h-10 items-center justify-center gap-1 rounded-xl px-1 text-xs ${active ? 'app-control-selected' : 'text-dark-400 hover:bg-white/[.04]'}`}>
                    {item.label}{item.value === 'history' && sttJobs.some(job => !isFinishedSpeechJob(job.state)) && <span aria-label="پردازش فعال" className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-400"/>}
                </button>;
            })}
        </div>
            {sttWorkflow && <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:items-start">
                {(desktop || sttPanel === 'source') && <section className={speechSurface}>
                    <h2 className="flex items-center gap-2 font-bold"><FileAudio className="h-5 w-5 text-primary-300"/>فایل ورودی</h2>
                    <div className="mt-3 rounded-2xl border border-white/[.06] bg-dark-950/25 p-3"><div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-1.5 sm:gap-2"><input value={sttSearch} onChange={event=>setSttSearch(event.target.value)} className="input min-w-0 w-full" placeholder={window.matchMedia('(max-width: 639px)').matches?'جستجو':'جست‌وجو فایل'}/><input ref={sttUploadInputRef} type="file" multiple accept="audio/*,video/*,.mkv,.m4a,.flac,.opus" className="hidden" onChange={event=>{void importSTTFiles(event.target.files);event.currentTarget.value=''}}/><button type="button" disabled={uploadSTT.isPending} onClick={()=>sttUploadInputRef.current?.click()} className="flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-primary-400/20 lg:w-auto lg:px-2 bg-primary-500/[.08] text-primary-100 disabled:opacity-50" title={uploadSTT.isPending?'در حال وارد کردن…':'آپلود از دستگاه'} aria-label={uploadSTT.isPending?'در حال وارد کردن…':'آپلود از دستگاه'}>{uploadSTT.isPending?<Loader2 className="h-4 w-4 animate-spin"/>:<Upload className="h-4 w-4"/>}<span className="hidden whitespace-nowrap text-xs lg:inline">آپلود از دستگاه</span></button><span className="flex h-9 shrink-0 items-center rounded-full border border-primary-400/20 bg-primary-500/10 px-2 text-[10px] font-medium text-primary-200 sm:px-3 sm:text-xs" aria-label={`${sttFileIds.size.toLocaleString('fa-IR')} فایل انتخاب شده`}>{sttFileIds.size.toLocaleString('fa-IR')} انتخاب</span><button type="button" disabled={!sttFileIds.size} onClick={()=>setSttFileIds(new Set())} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-red-300 hover:bg-red-500/10 disabled:opacity-30" aria-label="لغو همه انتخاب‌ها" title="لغو همه انتخاب‌ها"><X className="h-4 w-4"/></button></div><STTFilePicker currentFolderId={currentFolderId} setCurrentFolderId={setCurrentFolderId} files={visibleSTTFiles} folders={folders} selected={sttFileIds} isFetching={sttFilesLoading} searching={Boolean(debouncedSTTSearch.trim())} onSelectedChange={setSttFileIds} onActiveChange={setSttFileId}/>{moreAudio&&!sttFilesLoading&&<button type="button" className="btn-secondary w-full" onClick={()=>void nextAudio()}>نمایش فایل‌های بیشتر در کشوها</button>}<button type="button" disabled={!sttFileIds.size} onClick={()=>{if(sttFileIds.size===1){const selected=(sttFiles?.files||[]).find(file=>sttFileIds.has(file.id));if(selected)setSttTitle(`📝 متن ${selected.file_name.replace(/\.[^.]+$/,'')}`)}setSttPanel('output')}} className="btn-secondary mt-3 min-h-11 w-full disabled:opacity-40 lg:hidden">ادامه با {sttFileIds.size.toLocaleString('fa-IR')} فایل</button></div>
                </section>}
                {(desktop || sttPanel === 'output') && <section className={speechSurface}>
                    <h2 className="flex items-center gap-2 font-bold"><Wand2 className="h-5 w-5 text-primary-300"/>تنظیم خروجی</h2>
                    <div className="mb-3">{sttModelCard}</div>
                    <div className="grid grid-cols-2 gap-1 rounded-2xl border border-white/[.07] bg-dark-950/40 p-1"><button type="button" role="radio" aria-checked={sttOutput==='save'} onClick={()=>setSttOutput('save')} className={`flex min-h-10 items-center justify-center gap-1.5 rounded-xl text-xs ${sttOutput==='save'?'app-control-selected':'text-dark-400'}`}>{sttOutput==='save'&&<Check className="h-3.5 w-3.5"/>}ذخیره در کمد</button><button type="button" role="radio" aria-checked={sttOutput==='temporary'} onClick={()=>setSttOutput('temporary')} className={`flex min-h-10 items-center justify-center gap-1.5 rounded-xl text-xs ${sttOutput==='temporary'?'app-control-selected':'text-dark-400'}`}>{sttOutput==='temporary'&&<Check className="h-3.5 w-3.5"/>}فقط نتیجه موقت</button></div>{sttFileIds.size>1&&<details className="group mt-3 rounded-2xl border border-white/[.07] bg-dark-950/30" open={sttFileIds.size<=3}><summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-3 text-xs font-semibold text-primary-200">نام خروجی هر فایل ({sttFileIds.size.toLocaleString('fa-IR')})<ChevronDown aria-hidden="true" className="ms-auto h-4 w-4 shrink-0 text-dark-400 transition-transform group-open:rotate-180"/></summary><div className="max-h-56 space-y-2 overflow-y-auto border-t border-white/[.06] p-3">{selectedSTTFiles.map(file=><label key={file.id} className="block text-[10px] text-dark-500"><span dir="auto" className="mb-1 block truncate">{file.file_name}</span><input value={sttTitles[file.id]||''} onChange={event=>setSttTitles(current=>({...current,[file.id]:event.target.value}))} className="input w-full text-xs" maxLength={180}/></label>)}</div></details>}<div className="mt-3 grid gap-3 sm:grid-cols-2">{sttFileIds.size===1&&<label className="text-xs text-dark-400">نام خروجی<input value={sttTitle} onChange={event=>setSttTitle(event.target.value)} className="input mt-1.5 w-full" maxLength={180}/></label>}{sttOutput==='save'&&<label className="text-xs text-dark-400">کشوی مقصد<CustomSelect className="mt-1.5" value={sttFolder} onChange={setSttFolder} options={folderOptions}/></label>}</div><label className="mt-3 block text-xs text-dark-400">دستور تکمیلی اختیاری<textarea value={sttPrompt} onChange={event=>setSttPrompt(event.target.value)} className="input mt-1.5 min-h-24 w-full resize-none" maxLength={4000} placeholder="مثلاً نام گوینده‌ها را جدا کن؛ اصطلاحات پزشکی را عیناً نگه دار…"/></label><div className="mt-3 rounded-2xl border border-white/[.06] bg-dark-950/30 p-3"><div className="flex items-center justify-between gap-2"><div><p className="text-xs font-semibold text-dark-200">پردازش بعد از رونویسی</p><p className="mt-1 text-[10px] text-dark-500">هر مرحله روی خروجی مرحله قبل اجرا می‌شود.</p></div>{sttPostPrompts.length<5&&<button type="button" onClick={()=>setSttPostPrompts(items=>[...items,''])} className="btn-icon h-9 w-9" title="افزودن مرحله"><Plus className="h-4 w-4"/></button>}</div>{sttPostPrompts.length>0&&<div className="mt-3 space-y-2">{sttPostPrompts.map((item,index)=><div key={index} className="flex items-start gap-2"><span className="mt-2.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary-500/10 text-[10px] text-primary-200">{(index+1).toLocaleString('fa-IR')}</span><textarea value={item} onChange={event=>setSttPostPrompts(items=>items.map((value,itemIndex)=>itemIndex===index?event.target.value:value))} className="input min-h-20 min-w-0 flex-1 resize-none text-right text-xs leading-6" maxLength={4000} placeholder="مثلاً خلاصه کن و نکته‌های مهم را بولت‌بندی کن"/><button type="button" onClick={()=>setSttPostPrompts(items=>items.filter((_,itemIndex)=>itemIndex!==index))} className="btn-icon mt-1 h-8 w-8 text-red-300" title="حذف مرحله"><X className="h-3.5 w-3.5"/></button></div>)}</div>}</div>{desktop&&<div className="mt-4">{sttSubmitButton}</div>}
                </section>}
            </div>}
            {sttPanel === 'settings' && <section className={speechSurface}>
                <h2 className="flex items-center gap-2 font-bold"><Sparkles className="h-5 w-5 text-primary-300"/>تنظیمات</h2>
                <div className="mb-3">{sttModelCard}</div>
                <div className="mb-3 rounded-2xl border border-white/[.06] bg-dark-950/30 p-3"><div className="grid gap-3 sm:grid-cols-2"><CustomSelect label="مدل رونویسی" value={sttModel} onChange={setSttModel} options={(settings?.stt_models||[]).map(item=>({value:item.value,label:item.label}))}/><CustomSelect label="مدل ویرایش متن" value={textModel} onChange={setTextModel} options={(settings?.text_models||[]).map(item=>({value:item.value,label:item.label}))}/></div><p className="mt-2 text-[11px] leading-5 text-dark-500">{settings?.stt_models?.find(item=>item.value===sttModel)?.description}</p>{sttModel==='gemini-3.5-transcribe'&&<div className="mt-3 grid grid-cols-2 gap-1 rounded-xl bg-dark-900/70 p-1"><button type="button" onClick={()=>setSttMode('verbatim')} className={`min-h-9 rounded-lg text-xs ${sttMode==='verbatim'?'app-control-selected':'text-dark-400'}`}>کلمه‌به‌کلمه</button><button type="button" onClick={()=>setSttMode('smart')} className={`min-h-9 rounded-lg text-xs ${sttMode==='smart'?'app-control-selected':'text-dark-400'}`}>تمیز و خوانا</button></div>}<button type="button" disabled={update.isPending} onClick={()=>void saveAI()} className={settingsSave}>ذخیره تنظیمات</button></div>
            </section>}
            {sttPanel === 'history' && <section className={speechSurface}>
            {sttPanel==='history'&&<div className="mt-4 flex items-center justify-between gap-3"><h3 className="flex items-center gap-2 font-bold"><FileAudio className="h-4 w-4 text-primary-300"/>تاریخچه</h3>{sttJobs.some(job=>['done','error','cancelled'].includes(job.state))&&<button type="button" disabled={clearFinishedSTT.isPending} onClick={()=>void clearFinishedSTT.mutateAsync()} className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-dark-400 hover:bg-white/[.05] hover:text-white disabled:opacity-40"><Trash2 className="h-3.5 w-3.5"/>{clearFinishedSTT.isPending?'در حال پاک‌کردن…':'پاک‌کردن همه'}</button>}</div>}
            {sttPanel==='history'&&(sttJobs.length>0?<div className="mt-4 space-y-2">{sttJobs.map(job=>{const finished=isFinishedSpeechJob(job.state);const expanded=expandedSTTResults.has(job.id);return <article key={job.id} className="min-w-0 overflow-hidden rounded-xl bg-dark-800/60 p-3"><div className="flex min-w-0 items-center gap-2"><div className="min-w-0 flex-1"><strong className="block truncate text-sm">{job.title}</strong><span className="block truncate text-xs text-dark-400">{job.message}{job.model?` · ${job.model==='gemini-3.5-transcribe'?'مدل تخصصی':'مدل انعطاف‌پذیر'}`:''}</span></div>{finished?<button title="حذف از تاریخچه" aria-label={`حذف ${job.title} از تاریخچه`} className="btn-icon shrink-0 text-dark-400 hover:text-red-300" onClick={()=>void dismissSTT.mutateAsync(job.id)}><Trash2 className="h-4 w-4"/></button>:<button title="لغو تبدیل" className="btn-icon shrink-0 text-red-300" onClick={()=>void cancelSTT.mutateAsync(job.id)}><Square className="h-4 w-4"/></button>}</div><SpeechJobProgress className="mt-2" progress={job.progress} state={job.state}/>{job.content&&<div className="mt-3 min-w-0 overflow-hidden rounded-xl border border-white/[.06] bg-dark-950/40 p-3"><div dir="auto" className={`min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-sans text-xs leading-7 text-dark-200 ${expanded?'max-h-80 overflow-y-auto':'max-h-[5.25rem] overflow-hidden'}`}>{job.content}</div><div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-white/[.05] pt-2"><button type="button" onClick={()=>setExpandedSTTResults(current=>{const next=new Set(current);if(next.has(job.id))next.delete(job.id);else next.add(job.id);return next})} className="rounded-lg px-2 py-1.5 text-xs text-primary-200 hover:bg-primary-500/10">{expanded?'نمایش کمتر':'مشاهده بیشتر'}</button><button type="button" onClick={()=>setFullscreenSTTJob(job)} className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-primary-200 hover:bg-primary-500/10"><Maximize2 className="h-3.5 w-3.5"/>تمام‌صفحه</button><button type="button" onClick={()=>setRefineJob(job)} className="flex items-center gap-1.5 rounded-lg bg-primary-500/10 px-2 py-1.5 text-xs font-semibold text-primary-100 hover:bg-primary-500/15"><Sparkles className="h-3.5 w-3.5"/>ویرایش با هوش مصنوعی</button><button onClick={()=>void navigator.clipboard.writeText(job.content||'')} className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-primary-200 hover:bg-primary-500/10"><ClipboardCopy className="h-3.5 w-3.5"/>کپی متن</button></div></div>}</article>})}</div>:<div className="mt-4 rounded-2xl border border-dashed border-white/10 bg-dark-950/25 px-4 py-10 text-center"><FileAudio className="mx-auto h-8 w-8 text-dark-600"/><p className="mt-3 text-sm leading-7 text-dark-400">هنوز موردی در تاریخچه نیست؛ درخواست‌های در حال رونویسی و متن‌های آماده اینجا نمایش داده می‌شوند.</p></div>)}
            </section>}
        </>}
        {speechMode==='tts'&&ttsPanel==='settings'&&<section className={speechSurface}>
            <div className="flex w-full items-center gap-2 text-right"><Sparkles className="h-5 w-5 text-primary-300"/><h2 className="min-w-0 flex-1 font-bold">تنظیمات</h2></div>
            {ttsModelCard}
            <div className="mt-4 lg:grid lg:grid-cols-[9rem_minmax(0,1fr)] lg:items-start lg:gap-4">
            <div role="group" aria-label="بخش‌های تنظیمات ساخت صدا" className="grid grid-cols-4 gap-1 lg:grid-cols-1 rounded-2xl border border-white/[.07] bg-dark-950/50 p-1">{([{value:'voice',label:'گوینده'},{value:'style',label:'لحن'},{value:'model',label:'مدل'},{value:'keys',label:'کلیدها'}] as const).map(item=><button type="button" key={item.value} aria-pressed={ttsSettingsTab===item.value} onClick={()=>setTtsSettingsTab(item.value)} className={`min-h-9 rounded-xl px-1 text-[11px] lg:px-3 lg:text-start lg:text-xs ${ttsSettingsTab===item.value?'app-control-selected':'text-dark-400'}`}>{item.label}</button>)}</div>
            <div className="min-w-0">
            <div className="mt-4 border-t border-white/[.06] pt-4 lg:mt-0 lg:border-0 lg:pt-0">
            {ttsSettingsTab==='model'&&<>
            <div className="mb-3 rounded-2xl border border-white/[.06] bg-dark-950/30 p-3"><CustomSelect label="مدل ساخت صدا" value={model} onChange={setModel} options={(settings?.models||[]).map(item=>({value:item.value,label:item.label}))}/><p className="mt-2 text-[11px] leading-5 text-dark-500">{settings?.models?.find(item=>item.value===model)?.description||'مدل مناسب ساخت صدا را انتخاب کن.'}</p></div>
            <div className="mb-3 rounded-2xl border border-primary-400/10 bg-primary-500/[.035] p-3"><CustomSelect label="روش انتخاب مدل" value={aiRoutingMode} onChange={value=>setAiRoutingMode(value as typeof aiRoutingMode)} options={[{value:'auto',label:'خودکار؛ متناسب با حجم کار'},{value:'economy',label:'همیشه اقتصادی'},{value:'quality',label:'همیشه باکیفیت'},{value:'manual',label:'انتخاب دستی'}]}/><p className="mt-2 text-[10px] leading-5 text-dark-500">در حالت خودکار، کارهای سبک با مدل اقتصادی و کارهای سنگین با مدل کیفی اجرا می‌شوند.</p><button type="button" disabled={update.isPending} onClick={()=>void save('روش انتخاب مدل ذخیره شد.')} className="mt-3 min-h-10 w-full rounded-xl bg-primary-500/12 text-xs font-semibold text-primary-100 disabled:opacity-40">ذخیره روش انتخاب مدل</button></div>
            <details className="group mb-3 overflow-hidden rounded-2xl border border-white/[.06] bg-dark-950/30"><summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-3 text-xs font-semibold text-primary-200">مدل‌های در دسترس و ضریب مصرف<ChevronDown aria-hidden="true" className="ms-auto h-4 w-4 shrink-0 text-dark-400 transition-transform group-open:rotate-180"/></summary><div className="grid gap-3 border-t border-white/[.06] p-3 sm:grid-cols-3">{([{title:'ساخت صدا',items:settings?.models||[]},{title:'رونویسی',items:settings?.stt_models||[]},{title:'پردازش متن',items:settings?.text_models||[]}] as const).map(group=><div key={group.title}><p className="mb-2 text-[10px] font-semibold text-dark-400">{group.title}</p><div className="space-y-1.5">{group.items.map(item=><div key={item.value} className="flex min-w-0 items-center gap-2 rounded-xl border border-white/[.05] bg-white/[.025] px-2.5 py-2"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-500/10 text-[10px] font-bold text-primary-200">×{item.cost.toLocaleString('fa-IR')}</span><span className="min-w-0"><strong className="block truncate text-[11px] text-dark-200">{item.label}</strong><code dir="ltr" className="block truncate text-[8px] text-dark-600">{item.value}</code></span></div>)}</div></div>)}</div></details></>}
            {ttsSettingsTab==='voice'&&<>
            <div className="grid gap-3 sm:grid-cols-3"><CustomSelect label="جنس صدا" value={gender} onChange={setGender} options={[...GENDERS]}/><CustomSelect label="زیر و بمی" value={pitch} onChange={setPitch} options={[...PITCHES]}/><CustomSelect label="کاربرد" value={useCase} onChange={setUseCase} options={[...USE_CASES]}/></div>
            <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto]"><CustomSelect label="گوینده" value={voice} onChange={value => { setVoice(value); setPreviewUrl(''); }} options={availableVoices.map(item=>({value:item.value,label:item.label}))}/><button type="button" disabled={previewing || !settings} onClick={() => { setPreviewUrl(''); void playVoicePreview(voice); }} className="btn-secondary flex min-h-11 items-center justify-center gap-2 px-4 text-xs disabled:opacity-40 sm:mt-[1.375rem]"><Play className="h-4 w-4"/>{previewing?'در حال آماده‌سازی نمونه…':'پخش نمونه'}</button></div>
            {selectedVoice&&<p className="mt-2 rounded-xl bg-white/[.035] px-3 py-2 text-xs leading-6 text-dark-400">{selectedVoice.description}</p>}
            {previewUrl&&<div className="mt-3"><InlineAudioPlayer src={previewUrl} label={`نمونهٔ ${selectedVoice?.label||voice}`} autoPlay/></div>}</>}
            {ttsSettingsTab==='style'&&<>
            <label className="mt-3 block text-xs text-dark-400">سرعت خواندن<div className="mt-1.5 flex min-h-11 items-center gap-3 rounded-xl border border-white/10 bg-dark-800 px-3"><input className="min-w-0 flex-1 accent-primary-500" type="range" min="0.5" max="2" step="0.05" value={speed} onChange={event=>setSpeed(Number(event.target.value))}/><span dir="ltr" className="w-12 text-center text-sm tabular-nums">{speed.toLocaleString('fa-IR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}×</span></div></label>
            <label className="mt-3 block text-xs text-dark-400">سبک و دستور خواندن<input value={style} onChange={event=>setStyle(event.target.value)} className="input mt-1.5 w-full" placeholder="مثلاً آرام، صمیمی و داستانی" maxLength={500}/></label>
            <div className="mt-2 flex flex-wrap gap-2">{['آرام و صمیمی','رسمی و شمرده','پرانرژی و هیجان‌انگیز','داستانی و احساسی','نجواگونه و نزدیک','آموزشی و بسیار واضح'].map(item=><button key={item} onClick={()=>setStyle(item)} className="rounded-full border border-white/[.08] bg-dark-800 px-3 py-2 text-xs text-dark-300 hover:border-primary-400/30">{item}</button>)}</div>
            <label className="mt-4 flex min-h-12 items-center gap-3 rounded-xl bg-dark-800/60 px-3"><input type="checkbox" checked={autoExpression} onChange={event=>setAutoExpression(event.target.checked)} className="h-5 w-5 accent-primary-500"/><span className="text-sm">تشخیص خودکار احساس، مکث و لحن از متن</span></label></>}
            {ttsSettingsTab !== 'keys' && <button type="button" onClick={()=>void save()} disabled={update.isPending} className={settingsSave}><Check className="h-4 w-4"/>ذخیره تنظیمات</button>}
            </div>
            {ttsSettingsTab==='keys'&&<div className="mt-5 border-t border-white/[.06] pt-4">
                <div className="flex items-center justify-between gap-3">
                    <div>
                        <h3 className="text-sm font-bold">کلید Gemini خودم</h3>
                        <p className="mt-1 text-[11px] leading-5 text-dark-500">برای استفاده از پروژه Gemini خودت؛ کلیدها رمزگذاری و فقط هنگام درخواست استفاده می‌شوند.</p>
                    </div>
                    {geminiKeys?.count?<span className="rounded-full bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-300">{geminiKeys.count.toLocaleString('fa-IR')} کلید</span>:null}
                </div>
                <textarea dir="rtl" value={geminiKeyInput} onChange={event=>setGeminiKeyInput(event.target.value)} className="input mt-3 min-h-20 w-full resize-none text-right font-mono text-xs" placeholder="هر کلید را در یک خط وارد کن"/>
                <div className="mt-2 grid grid-cols-2 gap-2">
                    <button disabled={!geminiKeyInput.trim()||updateGeminiKeys.isPending} onClick={async()=>{try{await updateGeminiKeys.mutateAsync(geminiKeyInput.split(/[\n,]+/).map(value=>value.trim()).filter(Boolean));testGeminiKeys.reset();setGeminiKeyInput('');setMessage({kind:'ok',text:'کلیدهای Gemini ذخیره شدند.'})}catch(error:any){setMessage({kind:'error',text:error?.response?.data?.detail||'ذخیره کلید انجام نشد.'})}}} className="btn-primary min-h-10 text-xs disabled:opacity-40">ذخیره کلیدها</button>
                    <button disabled={!geminiKeys?.count||deleteGeminiKeys.isPending} onClick={async()=>{await deleteGeminiKeys.mutateAsync();testGeminiKeys.reset()}} className="min-h-10 rounded-xl bg-red-500/10 text-xs text-red-300 disabled:opacity-40">حذف کلیدها</button>
                </div>
                {geminiKeys?.masked?.length?<p dir="ltr" className="mt-2 text-left text-[10px] text-dark-500">{geminiKeys.masked.join(' · ')}</p>:null}
                {geminiKeys?.count?<button type="button" disabled={testGeminiKeys.isPending} onClick={async()=>{try{await testGeminiKeys.mutateAsync()}catch(error:any){setMessage({kind:'error',text:error?.response?.data?.detail||'بررسی کلیدها انجام نشد.'})}}} className="mt-2 min-h-10 w-full rounded-xl border border-primary-400/15 bg-primary-500/[.07] text-xs font-semibold text-primary-200 transition hover:bg-primary-500/15 disabled:opacity-40">{testGeminiKeys.isPending?'در حال بررسی کلیدها…':'بررسی سلامت کلیدها'}</button>:null}
                {testGeminiKeys.data?.length?<div className="mt-2 space-y-1.5">{testGeminiKeys.data.map((item,index)=><div key={`${item.masked}-${index}`} className="flex items-center gap-2 rounded-xl bg-white/[.035] px-3 py-2 text-[11px]"><span className={`h-2.5 w-2.5 shrink-0 rounded-full ${item.status==='healthy'?'bg-emerald-400':item.status==='limited'?'bg-amber-400':'bg-red-400'}`}/><code dir="ltr" className="text-dark-300">{item.masked}</code><span className="min-w-0 flex-1 text-right leading-5 text-dark-400">{item.message}</span></div>)}</div>:null}
                <details className="group mt-3 overflow-hidden rounded-2xl border border-white/[.06] bg-white/[.03] text-xs text-dark-400">
                    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-3 font-medium text-primary-200"><KeyRound aria-hidden="true" className="h-4 w-4 shrink-0"/>چطور کلید Gemini بگیرم؟<ChevronDown aria-hidden="true" className="ms-auto h-4 w-4 shrink-0 text-dark-400 transition-transform group-open:rotate-180"/></summary>
                    <div className="border-t border-white/[.06] px-3 pb-3 pt-2">
                        <div className="space-y-2 leading-6">
                            <p><span className="ml-1 font-bold text-primary-200">۱.</span> وارد <a className="text-primary-300 underline" href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer">Google AI Studio</a> شو و با حساب گوگلت وارد شو.</p>
                            <p><span className="ml-1 font-bold text-primary-200">۲.</span> روی «ساخت کلید API» بزن.</p>
                            <p><span className="ml-1 font-bold text-primary-200">۳.</span> کلید ساخته‌شده را کپی کن.</p>
                            <p><span className="ml-1 font-bold text-primary-200">۴.</span> کلید را در کادر بالا بچسبان و «ذخیره کلیدها» را بزن.</p>
                        </div>
                        <p className="mt-3 rounded-xl bg-emerald-500/[.08] px-3 py-2 leading-6 text-emerald-200"><KeyRound aria-hidden="true" className="me-1 inline h-3.5 w-3.5"/>خیالت راحت؛ کلید به‌صورت رمزگذاری‌شده در دیتابیس نگه‌داری می‌شود، متن خام آن در برنامه نمایش داده نمی‌شود و فقط موقع فرستادن درخواست به Gemini، داخل سرور استفاده می‌شود.</p>
                    </div>
                </details>
            </div>}
            </div></div>
        </section>}
        {fullscreenSTTJob?.content&&<div className="fixed inset-0 z-[285] flex flex-col bg-dark-950 p-3 sm:p-6" dir="rtl"><header className="flex shrink-0 items-center gap-3 border-b border-white/[.07] pb-3"><div className="min-w-0 flex-1"><h2 className="truncate font-bold">{fullscreenSTTJob.title}</h2><p className="mt-1 text-xs text-dark-400">متن استخراج‌شده از صدا</p></div><button className="btn-icon" onClick={()=>setFullscreenSTTJob(null)} aria-label="بستن"><X className="h-5 w-5"/></button></header><article dir="auto" className="mx-auto mt-4 min-h-0 w-full max-w-4xl flex-1 overflow-y-auto whitespace-pre-wrap break-words rounded-2xl border border-white/[.07] bg-dark-900/70 p-5 text-sm leading-8 text-dark-100 [overflow-wrap:anywhere] sm:p-8">{fullscreenSTTJob.content}</article><footer className="mx-auto mt-3 flex w-full max-w-4xl shrink-0 gap-2"><button onClick={()=>void navigator.clipboard.writeText(fullscreenSTTJob.content||'')} className="btn-secondary flex min-h-10 flex-1 items-center justify-center gap-2 text-xs"><ClipboardCopy className="h-4 w-4"/>کپی متن</button><button onClick={()=>{setRefineJob(fullscreenSTTJob);setFullscreenSTTJob(null)}} className="btn-primary flex min-h-10 flex-1 items-center justify-center gap-2 text-xs"><Sparkles className="h-4 w-4"/>ویرایش با هوش مصنوعی</button></footer></div>}
        <SheetPresence>{refineJob?.content&&<STTRefinementEditor job={refineJob} folderOptions={folderOptions} onClose={()=>setRefineJob(null)} onSaved={name=>setMessage({kind:'ok',text:`«${name}» در کمد ذخیره شد.`})}/>}</SheetPresence> 
        {message&&<p className={`rounded-xl px-3 py-2 text-sm ${message.kind==='ok'?'bg-emerald-500/10 text-emerald-300':'bg-red-500/10 text-red-300'}`}>{message.text}</p>}
        {speechMode==='tts'&&ttsPanel==='history'&&<section className="rounded-2xl border border-white/[.07] bg-dark-900/70 p-4 sm:p-5"><div className="flex items-center justify-between gap-3"><h2 className="flex items-center gap-2 font-bold"><AudioLines className="h-4 w-4 text-primary-300"/>تاریخچه</h2>{jobs.some(job=>isFinishedSpeechJob(job.state))&&<button disabled={clearFinished.isPending} onClick={()=>void clearFinished.mutateAsync()} className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-dark-400 hover:bg-white/[.05] hover:text-white disabled:opacity-40"><Trash2 className="h-3.5 w-3.5"/>{clearFinished.isPending?'در حال پاک‌کردن…':'پاک‌کردن همه'}</button>}</div>{jobs.length?<div className="mt-4 space-y-2">{jobs.map(job=>{const finished=isFinishedSpeechJob(job.state);return <article key={job.id} className="rounded-xl bg-dark-800/60 p-3"><div className="flex items-center gap-3"><div className="min-w-0 flex-1"><strong className="block truncate text-sm">{job.title}</strong><span className="mt-1 block text-xs text-dark-400">{STATES[job.state]||job.state} · {job.message}</span></div>{finished?<button title="حذف از تاریخچه" aria-label={`حذف ${job.title} از تاریخچه`} className="btn-icon text-dark-400 hover:text-red-300" onClick={()=>void dismiss.mutateAsync(job.id)}><Trash2 className="h-4 w-4"/></button>:<><button title={job.state==='paused'?'ادامه':'توقف'} className="btn-icon" onClick={()=>void control.mutateAsync({id:job.id,action:'pause'})}>{job.state==='paused'?<Play className="h-4 w-4"/>:<Pause className="h-4 w-4"/>}</button><button title="لغو" className="btn-icon text-red-300" onClick={()=>void control.mutateAsync({id:job.id,action:'cancel'})}><Square className="h-4 w-4"/></button></>}</div><SpeechJobProgress progress={job.progress} state={job.state}/>{job.state==='done'&&job.stream_url&&<div className="mt-3"><InlineAudioPlayer src={job.stream_url} label={job.title}/></div>}</article>})}</div>:<div className="mt-4 rounded-2xl border border-dashed border-white/10 bg-dark-950/25 px-4 py-10 text-center"><AudioLines className="mx-auto h-8 w-8 text-dark-600"/><p className="mt-3 text-sm leading-7 text-dark-400">هنوز موردی در تاریخچه نیست؛ درخواست‌های در حال پردازش و صداهای آماده اینجا نمایش داده می‌شوند.</p></div>}</section>}
    </div>;
}
