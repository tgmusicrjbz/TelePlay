import { toPersianDigits } from '../lib/uiText';
import CustomSelect from './CustomSelect';
import { useFilterSlide } from './useFilterSlide';
import { useRtlTabSwipe } from './useTouchSwipe';
import ModalShell from './ModalShell';
import { useAppStore } from '../lib/store';
import { Check } from './Checks';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, AudioLines, Download, DownloadCloud, FileAudio, Link2, Pause, Play, RefreshCw, Search, Square, Trash2, Upload, X } from 'lucide-react';
import { api } from '../lib/api';
import { EmptyState } from './StatePanel';
import { cancelOfflineJob, moveQueuedOfflineJob, toggleOfflineJobPause } from '../lib/offline';
import { clearFinishedLocalTransfers, listLocalTransfers, LocalTransfer, TRANSFERS_CHANGED_EVENT } from '../lib/transfers';
import { clearResolvedOfflineMutations, listOfflineMutations, OFFLINE_MUTATIONS_CHANGED, syncOfflineMutations } from '../lib/offlineMutations';
import { isEffectivelyOnline } from '../lib/connectivity';
import { cancelAllDeviceDownloads, cancelDeviceDownload } from '../lib/deviceDownload';

type VisibleState='queued'|'downloading'|'saving'|'paused'|'cancelled'|'done'|'error';
type LinkJob={id:string;url:string;title?:string;source?:'link'|'drive';state:string;message:string;saved:number;progress?:number;quality?:string};
type SpeechJob={id:string;title?:string;state:string;message:string;progress?:number};
type Row={id:string;kind:'offline'|'upload'|'download'|'link'|'drive'|'sync'|'tts'|'stt';title:string;state:VisibleState;detail:string;percent:number};
type Filter='all'|'offline'|'upload'|'download'|'link'|'speech'|'sync';
const types: {value:Filter;label:string}[] = [
 {value:'all',label:'همهٔ انتقال‌ها'}, {value:'download',label:'دانلود دستگاه'},
 {value:'offline',label:'آفلاین'}, {value:'upload',label:'آپلود'},
 {value:'link',label:'لینک و درایو'}, {value:'speech',label:'متن و صدا'}, {value:'sync',label:'همگام‌سازی'},
];
const statuses = {all:'همه', active:'فعال', error:'ناموفق', finished:'پایان‌یافته'};
type Status = keyof typeof statuses;
const statusOf = (row:Row) => row.state==='error'?'error':row.state==='done'||row.state==='cancelled'?'finished':'active';
const kindLabel = {download:'دانلود',offline:'آفلاین',upload:'آپلود',link:'لینک',drive:'درایو',tts:'متن به صدا',stt:'صدا به متن',sync:'همگام‌سازی'};


const visibleState=(state:string):VisibleState=>{
 if(state==='synthesizing'||state==='transcribing')return'downloading';
 if(state==='merging'||state==='uploading')return'saving';
 return(['queued','downloading','saving','paused','cancelled','done','error'].includes(state)?state:'queued') as VisibleState;
};

export default function TransferCenter(){
 const [local,setLocal]=useState<LocalTransfer[]>(listLocalTransfers);
 const [links,setLinks]=useState<LinkJob[]>([]);
 const [speech,setSpeech]=useState<Array<SpeechJob&{kind:'tts'|'stt'}>>([]);
 const [filter,setFilter]=useState<Filter>('all');
 const [query,setQuery]=useState('');
 const [status,setStatus]=useState<Status>('all');
 const filterSlide=useFilterSlide();
 const statusSwipe=useRtlTabSwipe(Object.keys(statuses) as Status[], status, setStatus);
 const [confirm,setConfirm]=useState<'cancel'|'clear'|null>(null);
 const [busy,setBusy]=useState(false);
 const [stale,setStale]=useState(false);
 const [mutations,setMutations]=useState(listOfflineMutations);
 const loadLocal=useCallback(()=>setLocal(listLocalTransfers()),[]);
 const loadServerJobs=useCallback(async()=>{if(document.hidden)return;
  if(!isEffectivelyOnline()){setStale(true);return}
  try{
  const [linkJobs,driveJobs,ttsJobs,sttJobs]=await Promise.all([
   api.get<LinkJob[]>('/files/import-link/status'),api.get<LinkJob[]>('/files/import-drive/status'),
   api.get<SpeechJob[]>('/tts/jobs'),api.get<SpeechJob[]>('/stt/jobs'),
  ]);
  const nextLinks=[...linkJobs.data.map(item=>({...item,source:'link' as const})),...driveJobs.data.map(item=>({...item,source:'drive' as const}))];
  const nextSpeech=[...ttsJobs.data.map(item=>({...item,kind:'tts' as const})),...sttJobs.data.map(item=>({...item,kind:'stt' as const}))];
  setStale(false);
  setLinks(current=>JSON.stringify(current)===JSON.stringify(nextLinks)?current:nextLinks);
  setSpeech(current=>JSON.stringify(current)===JSON.stringify(nextSpeech)?current:nextSpeech);
  return [...nextLinks,...nextSpeech].some(item=>!['done','error','cancelled'].includes(item.state));
 }catch{setStale(true)}},[]);
 useEffect(()=>{loadLocal();const loadMutations=()=>setMutations(listOfflineMutations());window.addEventListener(TRANSFERS_CHANGED_EVENT,loadLocal);window.addEventListener(OFFLINE_MUTATIONS_CHANGED,loadMutations);return()=>{window.removeEventListener(TRANSFERS_CHANGED_EVENT,loadLocal);window.removeEventListener(OFFLINE_MUTATIONS_CHANGED,loadMutations)}},[loadLocal]);
 const hasActiveServerJobs=useMemo(()=>[...links,...speech].some(item=>!['done','error','cancelled'].includes(item.state)),[links,speech]);
 const activeServerJobsRef=useRef(hasActiveServerJobs);useEffect(()=>{activeServerJobsRef.current=hasActiveServerJobs},[hasActiveServerJobs]);
 useEffect(()=>{let stopped=false,timer:number|undefined;const poll=async()=>{if(timer)window.clearTimeout(timer);const active=await loadServerJobs();if(!stopped)timer=window.setTimeout(poll,(active??activeServerJobsRef.current)?2500:15000)};const wake=()=>{if(!document.hidden){if(timer)window.clearTimeout(timer);void poll()}};void poll();document.addEventListener('visibilitychange',wake);window.addEventListener('online',wake);return()=>{stopped=true;if(timer)window.clearTimeout(timer);document.removeEventListener('visibilitychange',wake);window.removeEventListener('online',wake)}},[loadServerJobs]);
 const rows=useMemo<Row[]>(()=>[
  ...local.map(item=>({id:item.id,kind:item.kind,title:item.title,state:visibleState(item.state),detail:item.detail||'',percent:item.percent})),
  ...links.map(item=>({id:item.id,kind:(item.source==='drive'?'drive':'link') as 'drive'|'link',title:item.title||(item.source==='drive'?'گوگل درایو':item.url),state:visibleState(item.state),detail:item.message,percent:item.progress??(item.state==='done'?100:0)})),
  ...speech.map(item=>({id:item.id,kind:item.kind,title:item.title||(item.kind==='tts'?'ساخت صدا':'استخراج متن'),state:visibleState(item.state),detail:item.message,percent:item.progress??0})),
  ...mutations.map(item=>({id:item.id,kind:'sync' as const,title:item.entity==='folder'?'تغییر کشو':item.entity==='playlist'?'تغییر پلی‌لیست':'تغییر تگ',state:(item.state==='queued'?'queued':'error') as VisibleState,detail:item.message||(item.state==='queued'?'منتظر اتصال برای همگام‌سازی':'نیاز به بررسی'),percent:0})),
 ],[local,links,speech,mutations]);
 const filtered=useMemo(()=>{
  const search=query.trim().toLocaleLowerCase('fa');
  return rows.filter(item=>{
   const matchesType=filter==='all'||item.kind===filter||(filter==='link'&&item.kind==='drive')||(filter==='speech'&&(item.kind==='tts'||item.kind==='stt'));
   return matchesType&&`${item.title} ${item.detail}`.toLocaleLowerCase('fa').includes(search);
  });
 },[rows,filter,query]);
 const counts={all:filtered.length,active:0,error:0,finished:0};
 for(const row of filtered)counts[statusOf(row)]++;
 const visible=filtered.filter(row=>status==='all'||statusOf(row)===status);
 const constrained=filter!=='all'||status!=='all'||Boolean(query.trim());
 const reportError=()=>useAppStore.getState().addToast('درخواست کامل نشد. فهرست را تازه کن و دوباره تلاش کن.','error');
 const bulk=async(requests:Promise<unknown>[])=>{
  const results=await Promise.allSettled(requests);
  if(results.some(result=>result.status==='rejected'))reportError();
  await loadServerJobs();
  loadLocal();
 };
 const run=async(action:()=>Promise<unknown>)=>{
  setBusy(true);
  try{await action()}catch{reportError()}finally{setBusy(false)}
 };
 const controlLink=async(id:string,action:'cancel'|'retry',kind:'link'|'drive'='link')=>{await api.post(kind==='drive'?`/files/import-drive/status/${id}/${action}`:`/files/import-link/status/${id}/${action}`);await loadServerJobs()};
 const controlSpeech=async(row:Row,action:'pause'|'cancel')=>{if(row.kind==='tts')await api.post(`/tts/jobs/${row.id}/${action}`);else if(row.kind==='stt'&&action==='cancel')await api.post(`/stt/jobs/${row.id}/cancel`);await loadServerJobs()};
 const cancelAll=async()=>{cancelAllDeviceDownloads();local.filter(item=>!['done','error','cancelled'].includes(item.state)).forEach(item=>item.kind==='upload'?window.dispatchEvent(new Event('komod-cancel-upload')):item.kind==='download'?cancelDeviceDownload(item.id):cancelOfflineJob(item.id));await bulk([api.post('/files/import-link/cancel-all'),api.post('/files/import-drive/cancel-all'),api.post('/tts/jobs/cancel-all'),api.post('/stt/jobs/cancel-all')])};
 const hasActive=hasActiveServerJobs||local.some(item=>!['done','error','cancelled'].includes(item.state));
 const hasFinished=[...local,...links,...speech].some(item=>['done','error','cancelled'].includes(item.state))||mutations.some(item=>item.state!=='queued');
 const clearFinished=async()=>{clearFinishedLocalTransfers();clearResolvedOfflineMutations();await bulk([api.delete('/files/import-link/status'),api.delete('/files/import-drive/status'),api.delete('/tts/jobs'),api.delete('/stt/jobs')])};
 const cancelRow=(row:Row)=>{if(row.kind==='link'||row.kind==='drive')void controlLink(row.id,'cancel',row.kind).catch(reportError);else if(row.kind==='tts'||row.kind==='stt')void controlSpeech(row,'cancel').catch(reportError);else if(row.kind==='upload')window.dispatchEvent(new Event('komod-cancel-upload'));else if(row.kind==='download')cancelDeviceDownload(row.id);else if(row.kind==='offline')cancelOfflineJob(row.id)};
 const bulkLabel=confirm==='cancel'?'لغو همهٔ انتقال‌های فعال':'پاک‌کردن همهٔ موارد پایان‌یافته';
 return <section className="settings-surface settings-panel">
  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_13rem_auto]">
   <label className="relative">
    <Search size={17} aria-hidden className="absolute right-3 top-3.5 text-dark-400"/>
    <input type="search" value={query} onChange={e=>setQuery(e.target.value)} aria-label="جست‌وجوی انتقال" placeholder="جست‌وجوی انتقال" className="input w-full !pr-10 text-sm"/>
   </label>
   <CustomSelect<Filter> ariaLabel="نوع انتقال" className="col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto" options={types} value={filter} onChange={setFilter}/>
   <button className="btn-icon h-11 w-11" title="همگام‌سازی و تازه‌سازی" aria-label="تازه‌سازی" disabled={busy}
    onClick={()=>void run(async()=>{await syncOfflineMutations(config=>api.request(config));loadLocal();await loadServerJobs()})}>
    <RefreshCw size={18} className={busy?'animate-spin':''}/>
   </button>
  </div>
  <div {...filterSlide} className="settings-segments mt-3 grid grid-cols-4" role="group" aria-label="وضعیت انتقال">
   {(Object.keys(statuses) as Status[]).map(key=>
    <button key={key} aria-pressed={status===key} onClick={()=>setStatus(key)}
     className={`flex flex-col items-center justify-center gap-0.5 px-1 py-1 text-xs sm:flex-row sm:gap-2 ${status===key?'app-control-selected':'text-dark-300'}`}>
     {statuses[key]}<strong className="tabular-nums">{counts[key].toLocaleString('fa-IR')}</strong>
    </button>)}
  </div>
  {stale&&<p role="status" className="mt-3 text-xs text-amber-300">وضعیت انتقال‌های سرور به‌روز نیست. اتصال را بررسی کن.</p>}
  <div {...statusSwipe} className="mt-2 divide-y divide-white/[.08]">
   {visible.map(row=><TransferRow key={`${row.kind}-${row.id}`} row={row}
    onPause={()=>row.kind==='tts'?void controlSpeech(row,'pause').catch(reportError):toggleOfflineJobPause(row.id)}
    onCancel={()=>cancelRow(row)}
    onRetry={()=>{if(row.kind==='link'||row.kind==='drive')void controlLink(row.id,'retry',row.kind).catch(reportError)}}
    onMove={direction=>moveQueuedOfflineJob(row.id,direction)}/>)}
  {!visible.length&&<div className="py-6 text-center">
   <EmptyState icon={<DownloadCloud aria-hidden="true"/>} title={constrained?'انتقالی با این فیلترها پیدا نشد.':'انتقالی برای نمایش وجود ندارد.'}/>
   {constrained&&<button className="btn-secondary mt-3 text-xs" onClick={()=>{setQuery('');setFilter('all');setStatus('all')}}>حذف فیلترها</button>}
  </div>}
  </div>
  {(hasActive||hasFinished)&&<footer className="flex flex-wrap justify-end gap-2 border-t border-white/[.08] pt-3">
   {hasFinished&&<button disabled={busy} className="btn-secondary flex items-center gap-2 text-xs hover:text-red-300" onClick={()=>setConfirm('clear')}><Trash2 size={16}/>پاک‌کردن پایان‌یافته‌ها</button>}
   {hasActive&&<button disabled={busy} className="flex min-h-11 items-center gap-2 rounded-xl px-3 text-xs text-red-300 hover:bg-red-500/10" onClick={()=>setConfirm('cancel')}><Square size={15}/>لغو همهٔ فعال‌ها</button>}
  </footer>}
  {confirm&&<ModalShell title={bulkLabel} danger onClose={()=>setConfirm(null)} footer={<>
   <button className="btn-secondary" onClick={()=>setConfirm(null)}>انصراف</button>
   <button className="rounded-xl bg-red-500/10 px-4 py-3 text-sm text-red-300" onClick={()=>{setConfirm(null);void run(confirm==='cancel'?cancelAll:clearFinished)}}>{bulkLabel}</button>
  </>}>
   <p className="text-sm leading-7">{confirm==='cancel'?'همهٔ انتقال‌های فعال حساب و دستگاه، حتی موارد خارج از فیلتر، لغو شوند؟':'سابقهٔ همهٔ انتقال‌های تمام‌شده، ناموفق و لغوشده، حتی موارد خارج از فیلتر، پاک شود؟'}</p>
  </ModalShell>}
 </section>
}

function TransferRow({row,onPause,onCancel,onRetry,onMove}:{row:Row;onPause:()=>void;onCancel:()=>void;onRetry:()=>void;onMove:(direction:-1|1)=>void}){
 const active=row.kind!=='sync'&&['queued','downloading','saving','paused'].includes(row.state);
 const Icon=row.kind==='sync'?RefreshCw:row.kind==='link'?Link2:row.kind==='drive'?DownloadCloud:row.kind==='upload'?Upload:row.kind==='download'?Download:row.kind==='tts'?AudioLines:row.kind==='stt'?FileAudio:DownloadCloud;
 const canPause=(row.kind==='tts'||(row.kind==='offline'&&row.id.startsWith('playlist-')))&&active;
 const speechDetail=(row.kind==='tts'||row.kind==='stt')&&row.detail&&row.state!=='error';
 const percent=Math.max(0,Math.min(100,Math.round(row.percent)));
 const retry=(row.kind==='link'||row.kind==='drive')&&['error','cancelled'].includes(row.state);
 const iconTone=row.state==='done'?'bg-emerald-500/12 text-emerald-300':row.state==='error'||row.state==='cancelled'?'bg-red-500/12 text-red-300':row.state==='paused'?'bg-amber-400/10 text-amber-200':'bg-primary-500/10 text-primary-300';
 return <div className="flex flex-wrap items-center gap-x-3 py-4">
  <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${iconTone}`}>
   {row.state==='done'?<Check size={18}/>:<Icon size={18}/>}
  </span>
  <div className="min-w-0 flex-1">
   <strong dir="auto" className="block text-right text-sm leading-6 [overflow-wrap:anywhere]">{row.title}</strong>
   <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-dark-400">
    <span>{kindLabel[row.kind]}</span>
    <span className={row.state==='error'?'text-red-300':row.state==='done'?'text-emerald-300':''}>{speechDetail?toPersianDigits(row.detail):stateLabel(row.state)}</span>
    {active&&row.state!=='queued'&&<span className="text-primary-200">{percent.toLocaleString('fa-IR')}٪</span>}
   </div>
   {!speechDetail&&row.detail&&row.detail!==stateLabel(row.state)&&<p dir="auto" className="mt-1 text-right text-xs leading-5 text-dark-400 [overflow-wrap:anywhere]">{row.detail.replace(/[0-9]+(?=\s*[%٪])/g,digits=>toPersianDigits(digits))}</p>}
  </div>
  {(active||retry)&&<div className="flex w-full items-center justify-end gap-1 sm:w-auto">
   {retry&&<button className="btn-secondary flex items-center gap-2 text-xs" onClick={onRetry}><RefreshCw size={15}/>تلاش دوباره</button>}
   {row.kind==='offline'&&row.state==='queued'&&<>
    <button className="btn-icon h-11 w-11" title="بالاتر در صف" onClick={()=>onMove(-1)}><ArrowUp size={16}/></button>
    <button className="btn-icon h-11 w-11" title="پایین‌تر در صف" onClick={()=>onMove(1)}><ArrowDown size={16}/></button>
   </>}
   {canPause&&<button className="btn-icon h-11 w-11" onClick={onPause} title={row.state==='paused'?'ادامه':'توقف موقت'}>{row.state==='paused'?<Play size={16}/>:<Pause size={16}/>}</button>}
   {active&&<button className="btn-icon h-11 w-11 text-red-300" onClick={onCancel} title="لغو"><X size={18}/></button>}
  </div>}
  {active&&<div role="progressbar" aria-label={row.title} aria-valuenow={percent} className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-dark-950">
   <div className={`h-full rounded-full transition-[width] ${row.state==='paused'?'bg-amber-400':'bg-primary-500'}`} style={{width:`${percent}%`}}/>
  </div>}
 </div>
}
function stateLabel(state:VisibleState){return ({queued:'در صف',downloading:'در حال پردازش',saving:'در حال ذخیره',paused:'متوقف شده',cancelled:'لغو شد',done:'تمام شد',error:'ناموفق'})[state]}
