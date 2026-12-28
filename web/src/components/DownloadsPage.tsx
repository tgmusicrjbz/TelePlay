import SheetPresence from './SheetPresence';
import { Check } from './Checks';
import FileTypePill from './FileTypePill';
import { useFilterSlide } from './useFilterSlide';
import { useTouchSwipe } from './useTouchSwipe';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Folder, ArrowDownUp, Eye, File, FileText, Film, FolderInput, FolderPlus, Grid2X2, GripVertical, HardDriveDownload, Image, LayoutGrid, List, ListMusic, MoreVertical, Music, Pencil, Play, Plus, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { formatFileSize, formatPersianDate } from '../lib/api';
import { assignOfflineFolder, createOfflineFolder, createOfflinePlaylist, estimateOfflineStorage, listOfflineFolders, listOfflineMedia, listOfflinePlaylists, listOfflineTexts, OfflineFolder, OfflineMedia, OfflinePlaylist, OfflineStorageEstimate, OfflineText, OFFLINE_CHANGED_EVENT, offlineDeviceSyncEnabled, offlinePlaybackFile, offlinePlaylistFiles, pullOfflineManifest, pushOfflineManifest, removeOfflineFolder, removeOfflineMedia, removeOfflinePlaylist, removeOfflineSelection, removeOfflineText, renameOfflineFolder, requestOfflineStoragePersistence, setOfflineDeviceSyncEnabled, updateOfflinePlaylist } from '../lib/offline';
import { useAppStore } from '../lib/store';
import { useShallow } from 'zustand/react/shallow';
import CustomSelect from './CustomSelect';
import OfflinePlaylistLibrary from './OfflinePlaylistLibrary';
import { EmptyState, LoadingState } from './StatePanel';
import { DndContext, DragEndEvent, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import ModalShell from './ModalShell';
import CabinetPopover from './CabinetPopover';

type Filter = 'all'|'playlist'|'audio'|'video'|'image'|'text'|'document';
type Sort = 'date'|'name'|'size';
type ViewMode = 'list'|'grid'|'dense';
type DeleteTarget = { kind:'playlist'|'media'|'text'; id:number; name:string };
type MoveTarget = DeleteTarget;

export default function DownloadsPage() {
 const [items,setItems]=useState<OfflineMedia[]>([]), [texts,setTexts]=useState<OfflineText[]>([]), [playlists,setPlaylists]=useState<OfflinePlaylist[]>([]), [folders,setFolders]=useState<OfflineFolder[]>([]);
 const [filter,setFilter]=useState<Filter>('all'), [query,setQuery]=useState(''), [sort,setSort]=useState<Sort>('date'), [sortDirection,setSortDirection]=useState<'asc'|'desc'>('desc'), [sortAnchor,setSortAnchor]=useState<HTMLButtonElement|null>(null);
 const [viewMode,setViewMode]=useState<ViewMode>(()=>(localStorage.getItem('komod-download-view') as ViewMode)||'list');
 const [showLibraryTools,setShowLibraryTools]=useState(false);
 const [storageOpen, setStorageOpen] = useState(false);
 const [deleteTarget,setDeleteTarget]=useState<DeleteTarget|null>(null), [clearScopeOpen,setClearScopeOpen]=useState(false), [loading,setLoading]=useState(true);
 const [folderFilter,setFolderFilter]=useState('all'), [showNewFolder,setShowNewFolder]=useState(false), [newFolderName,setNewFolderName]=useState(''), [moveTarget,setMoveTarget]=useState<MoveTarget|null>(null);
 const [folderEdit,setFolderEdit]=useState<OfflineFolder|null>(null), [folderName,setFolderName]=useState('');
 const [moveFolderSelection,setMoveFolderSelection]=useState('root');
 const [playlistEditor,setPlaylistEditor]=useState<OfflinePlaylist|'new'|null>(null);
 const [playlistDetailOpen,setPlaylistDetailOpen]=useState(false);
 const filterSlide=useFilterSlide();
 const [deviceSync,setDeviceSync]=useState(offlineDeviceSyncEnabled),[syncingDevices,setSyncingDevices]=useState(false),[storageEstimate,setStorageEstimate]=useState<OfflineStorageEstimate|null>(null);
 const {setContentPreviewFile,startQueue,setRepeatMode,addToast}=useAppStore(useShallow(
   ({setContentPreviewFile,startQueue,setRepeatMode,addToast})=>({setContentPreviewFile,startQueue,setRepeatMode,addToast})));
 const load=useCallback(async()=>{try{const mediaPromise=listOfflineMedia();const [media,notes,lists,offlineFolders,storage]=await Promise.all([mediaPromise,listOfflineTexts(),mediaPromise.then(listOfflinePlaylists),listOfflineFolders(),estimateOfflineStorage().catch(()=>null)]);setItems(media);setTexts(notes);setPlaylists(lists);setFolders(offlineFolders.sort((a,b)=>a.name.localeCompare(b.name,'fa')));setStorageEstimate(storage);}finally{setLoading(false)}},[]);
 useEffect(()=>{
   void load();
   let timer=0;
   const refresh=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>void load(),100)};
   window.addEventListener(OFFLINE_CHANGED_EVENT,refresh);
   return()=>{window.clearTimeout(timer);window.removeEventListener(OFFLINE_CHANGED_EVENT,refresh)};
 },[load]);
 const counts:Record<Filter,number>={all:playlists.length+items.length+texts.length,playlist:playlists.length,audio:items.filter(x=>x.file.file_type==='audio').length,video:items.filter(x=>x.file.file_type==='video').length,image:items.filter(x=>x.file.file_type==='image').length,text:texts.length,document:items.filter(x=>x.file.file_type==='document').length};
 const filters:Array<[Filter,string,typeof File]>=[['all','همه',HardDriveDownload],['playlist','پلی‌لیست',ListMusic],['audio','صدا',Music],['video','ویدیو',Film],['image','تصویر',Image],['text','متن',FileText],['document','فایل',File]];
 const needle=query.trim().toLocaleLowerCase('fa');
 const compare=(a:{name:string;savedAt:string;size:number},b:{name:string;savedAt:string;size:number})=>{const value=sort==='name'?a.name.localeCompare(b.name,'fa'):sort==='size'?a.size-b.size:a.savedAt.localeCompare(b.savedAt);return sortDirection==='asc'?value:-value};
 const inFolder=(item:{folderId?:string|null})=>folderFilter==='all'||(folderFilter==='root'?!item.folderId:item.folderId===folderFilter);
 const visiblePlaylists=useMemo(()=>(filter==='all'||filter==='playlist'?playlists:[]).filter(inFolder).filter(x=>!needle||x.name.toLocaleLowerCase('fa').includes(needle)).sort((a,b)=>compare({name:a.name,savedAt:a.savedAt,size:0},{name:b.name,savedAt:b.savedAt,size:0})),[playlists,filter,folderFilter,needle,sort,sortDirection]);
 const visibleTexts=useMemo(()=>(filter==='all'||filter==='text'?texts:[]).filter(inFolder).filter(x=>!needle||x.file.file_name.toLocaleLowerCase('fa').includes(needle)).sort((a,b)=>compare({name:a.file.file_name,savedAt:a.savedAt,size:new Blob([a.content]).size},{name:b.file.file_name,savedAt:b.savedAt,size:new Blob([b.content]).size})),[texts,filter,folderFilter,needle,sort,sortDirection]);
 const visibleMedia=useMemo(()=>(filter==='all'?items:items.filter(x=>x.file.file_type===filter)).filter(inFolder).filter(x=>!needle||x.file.file_name.toLocaleLowerCase('fa').includes(needle)).sort((a,b)=>compare({name:a.file.file_name,savedAt:a.savedAt,size:a.blob.size},{name:b.file.file_name,savedAt:b.savedAt,size:b.blob.size})),[items,filter,folderFilter,needle,sort,sortDirection]);
 const scopedCount=visiblePlaylists.length+visibleTexts.length+visibleMedia.length;
 const mediaSizes = useMemo(() => new Map(items.map(item => [item.id, item.blob.size])), [items]);
 const scopedSize = visibleMedia.reduce((sum, item) => sum + item.blob.size, 0) + visibleTexts.reduce((sum, item) => sum + new Blob([item.content]).size, 0);
 const offlineContentSize=items.reduce((s,x)=>s+x.blob.size,0)+texts.reduce((s,x)=>s+new Blob([x.content]).size,0);
 const play=async(item:OfflineMedia)=>{if(['audio','video'].includes(item.file.file_type)){const playable=visibleMedia.filter(x=>['audio','video'].includes(x.file.file_type));setRepeatMode('off');startQueue(await Promise.all(playable.map(offlinePlaybackFile)),Math.max(0,playable.findIndex(x=>x.id===item.id)));}else setContentPreviewFile({...item.file,offlineBlob:item.blob})};
 const playPlaylist=async(p:OfflinePlaylist)=>{const files=await offlinePlaylistFiles(p);if(!files.length)return addToast('هیچ فایل آفلاینی از این پلی‌لیست باقی نمانده.','error');if(files.length<p.totalCount)addToast(`${(p.totalCount-files.length).toLocaleString('fa-IR')} فایل موجود نبود و رد شد.`);setRepeatMode('off');startQueue(files,0,'playlist')};
 const confirmDelete=()=>{if(!deleteTarget)return;const target=deleteTarget;setDeleteTarget(null);addToast('حذف نسخه آفلاین در پس‌زمینه شروع شد…','info');const request=target.kind==='playlist'?removeOfflinePlaylist(target.id):target.kind==='text'?removeOfflineText(target.id):removeOfflineMedia(target.id);void request.then(()=>addToast('نسخه آفلاین از این دستگاه حذف شد.','success')).catch(()=>addToast('حذف نسخه آفلاین انجام نشد.','error'))};
 const clearVisible=()=>{const selection={playlistIds:visiblePlaylists.map(item=>item.id),textIds:visibleTexts.map(item=>item.id),mediaIds:visibleMedia.map(item=>item.id)};setClearScopeOpen(false);if(!scopedCount)return;addToast('پاک‌سازی موارد این نما در پس‌زمینه شروع شد…','info');void removeOfflineSelection(selection).then(()=>addToast('موارد این نما از حافظه آفلاین پاک شدند.','success')).catch(()=>addToast('پاک‌سازی موارد آفلاین انجام نشد؛ دوباره تلاش کن.','error'))};
 const createFolder=async()=>{try{const folder=await createOfflineFolder(newFolderName);setNewFolderName('');setShowNewFolder(false);setFolderFilter(folder.id);addToast('کشو دانلود ساخته شد.');}catch(error){addToast(error instanceof Error?error.message:'ساخت کشو انجام نشد.','error')}};
 const renameFolder=async()=>{if(!folderEdit)return;try{await renameOfflineFolder(folderEdit.id,folderName);setFolderEdit(null);addToast('نام کشو تغییر کرد.')}catch(error){addToast(error instanceof Error?error.message:'تغییر نام انجام نشد.','error')}};
 const deleteFolder=()=>{if(!folderEdit)return;const id=folderEdit.id;if(folderFilter===id)setFolderFilter('all');setFolderEdit(null);addToast('حذف کشو دانلود در پس‌زمینه شروع شد…','info');void removeOfflineFolder(id).then(()=>addToast('کشو حذف شد؛ دانلودهای داخلش باقی ماندند.','success')).catch(()=>addToast('حذف کشو دانلود انجام نشد.','error'))};
 const moveToFolder=(folderId:string|null)=>{if(!moveTarget)return;const target=moveTarget;setMoveTarget(null);addToast('انتقال در پس‌زمینه شروع شد…','info');void assignOfflineFolder(target.kind,target.id,folderId).then(()=>addToast('به کشو دانلود منتقل شد.','success')).catch(()=>addToast('انتقال به کشو انجام نشد.','error'))};
 const toggleDeviceSync=async()=>{const next=!deviceSync;setDeviceSync(next);setOfflineDeviceSyncEnabled(next);if(!next)return;setSyncingDevices(true);try{await pushOfflineManifest();const result=await pullOfflineManifest();addToast(result.downloaded?`${result.downloaded.toLocaleString('fa-IR')} فایل این حساب روی دستگاه ذخیره شد.`:'دانلودهای این حساب همگام‌اند.');}catch(error){addToast(error instanceof Error?error.message:'همگام‌سازی انجام نشد.','error')}finally{setSyncingDevices(false)}};
 const persistStorage=async()=>{const granted=await requestOfflineStoragePersistence();setStorageEstimate(await estimateOfflineStorage().catch(()=>null));addToast(granted?'حافظه آفلاین در این مرورگر پایدار شد.':'مرورگر اجازه حافظه پایدار نداد؛ دانلودها فعلاً باقی می‌مانند.',granted?'success':'info')};
 const layout=viewMode==='list'?'space-y-2':viewMode==='grid'?'grid grid-cols-2 gap-3 md:grid-cols-3':'grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6';
 return <div className="app-section mx-auto w-full max-w-5xl p-4 pb-28 sm:p-6 md:pb-8 lg:p-8">
  {!playlistDetailOpen && <>
      <header className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
              <h1 className="text-xl font-bold sm:text-2xl">دانلودها</h1>
              <p className="text-xs text-dark-400">{scopedCount.toLocaleString('fa-IR')} مورد • {formatFileSize(scopedSize)}</p>
          </div>
          <button type="button" onClick={() => setStorageOpen(true)} title="مدیریت حافظه" aria-label="مدیریت حافظه"
              className="btn-icon shrink-0"><HardDriveDownload className="h-5 w-5"/></button>
          <button data-guide="offline-playlist" type="button" onClick={() => setPlaylistEditor('new')} className="btn-primary flex h-10 shrink-0 items-center gap-1.5 px-3 text-xs">
              <Plus className="h-4 w-4"/>پلی‌لیست آفلاین
          </button>
      </header>
      <div {...filterSlide} role="group" aria-label="دسته دانلودها" className="mt-3 grid grid-cols-7 gap-1 sm:gap-2">
          {filters.map(([value, label, icon]) => <FileTypePill key={value} value={value} label={label}
              icon={icon} count={counts[value]} active={filter === value}
              onClick={() => { setFilter(value); setSortAnchor(null); }}/>)}
      </div>
  {filter !== 'playlist' && <div className="mt-2 rounded-2xl border border-white/[.08] bg-dark-900/80 px-1.5">
      <div className="flex items-center gap-1">
          <div className="flex min-w-0 flex-1 items-center gap-1">
              <label className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute right-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-dark-500"/><input value={query} onChange={e=>setQuery(e.target.value)} className="h-10 w-full rounded-xl bg-transparent !pr-10 pl-3 text-sm outline-none" placeholder="جست‌وجو"/></label>
              <button type="button" aria-label="فیلتر کشوهای دانلود" aria-expanded={showLibraryTools} title="فیلتر کشوها" onClick={() => setShowLibraryTools(value => !value)} className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition md:h-10 md:w-10 ${showLibraryTools || folderFilter !== 'all' ? 'app-control-selected' : 'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}><SlidersHorizontal className="h-4 w-4"/></button>
          </div>
          <div className="flex shrink-0 items-center gap-1">
              <button type="button" title="مرتب‌سازی" aria-label="مرتب‌سازی" aria-haspopup="dialog" aria-expanded={Boolean(sortAnchor)} onClick={event=>setSortAnchor(sortAnchor?null:event.currentTarget)} className={`flex h-11 w-10 items-center justify-center rounded-lg ${sortAnchor?'app-control-selected':'text-dark-300 hover:bg-white/[.05]'}`}>
                  <ArrowDownUp aria-hidden="true" className="h-4 w-4 shrink-0"/>
              </button>
              {sortAnchor&&<CabinetPopover anchor={sortAnchor} label="مرتب‌سازی دانلودها" onClose={()=>setSortAnchor(null)}>
                  {([['date','تاریخ ذخیره'],['name','نام'],['size','حجم']] as const).map(([value,label])=><button key={value} type="button" aria-pressed={sort===value} onClick={()=>{
                      if(sort===value)setSortDirection(direction=>direction==='asc'?'desc':'asc');
                      else {setSort(value);setSortDirection(value==='name'?'asc':'desc')}
                      setSortAnchor(null);
                  }} className={`flex min-h-11 w-full items-center justify-between rounded-xl px-3 py-2 text-right text-sm md:min-h-9 ${sort===value?'app-control-selected':'text-dark-300 hover:bg-white/[.05]'}`}>
                      <span>{label}</span>{sort===value&&<span aria-label={sortDirection==='asc'?'صعودی':'نزولی'}>{sortDirection==='asc'?'↑':'↓'}</span>}
                  </button>)}
              </CabinetPopover>}
              <span aria-hidden="true" className="h-6 w-px bg-white/[.08]"/>
              <div className="md:hidden">
                  <Tool title={`تغییر نما، نمای فعلی ${viewMode === "list" ? "لیستی" : viewMode === "grid" ? "کارتی" : "کاشی کوچک"}`} onClick={() => {
                      const next = viewMode === 'list' ? 'grid' : viewMode === 'grid' ? 'dense' : 'list';
                      setViewMode(next);
                      localStorage.setItem('komod-download-view', next);
                  }}>{viewMode === 'list' ? <List/> : viewMode === 'grid' ? <LayoutGrid/> : <Grid2X2/>}</Tool>
              </div>
              <div role="group" aria-label="نمای دانلودها" className="hidden shrink-0 items-center gap-1 md:flex">
                  {([['list',List],['grid',LayoutGrid],['dense',Grid2X2]] as const).map(([mode,Icon])=><Tool key={mode} active={viewMode===mode} title={mode==='list'?'لیستی':mode==='grid'?'کارتی':'کاشی کوچک'} onClick={()=>{setViewMode(mode);localStorage.setItem('komod-download-view',mode)}}><Icon aria-hidden="true"/></Tool>)}
              </div>
          </div>
      </div>
      {showLibraryTools && <div className="border-t border-white/[.06] py-1.5"><div className="flex min-w-0 items-center gap-2"><CustomSelect className="min-w-0 flex-1" value={folderFilter} onChange={setFolderFilter} options={[{value:'all',label:'همه کشوهای دانلود'},{value:'root',label:'بدون کشو'},...folders.map(folder=>({value:folder.id,label:folder.name,icon:<Folder aria-hidden="true" className="h-4 w-4 shrink-0"/>}))]}/>{!['all','root'].includes(folderFilter)&&<button className="btn-icon h-10 w-10 shrink-0" title="مدیریت کشو" onClick={()=>{const folder=folders.find(item=>item.id===folderFilter);if(folder){setFolderEdit(folder);setFolderName(folder.name)}}}><Pencil className="h-4 w-4"/></button>}<button className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary-400/20 bg-primary-500/15 text-primary-200 transition hover:bg-primary-500/25" title="کشو تازه" onClick={()=>setShowNewFolder(true)}><FolderPlus className="h-4 w-4"/></button></div></div>}
  </div>}
  </>}
  {storageOpen && <ModalShell title="مدیریت حافظه" icon={<HardDriveDownload/>} onClose={() => setStorageOpen(false)}>
      <button type="button" role="switch" aria-checked={deviceSync} disabled={syncingDevices} onClick={()=>void toggleDeviceSync()} className={`mb-2 flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-right text-xs transition ${deviceSync?'bg-primary-500/15 text-primary-100':'bg-white/[.035] text-dark-300'}`}><HardDriveDownload className={`h-4 w-4 shrink-0 ${syncingDevices?'animate-pulse':''}`}/><span className="min-w-0 flex-1"><strong className="block">همگام‌سازی دانلودها بین دستگاه‌ها</strong><small className="mt-0.5 block text-dark-500">{syncingDevices?'در حال هماهنگ‌سازی…':deviceSync?'روشن؛ انتخاب‌ها در حساب نگه‌داری می‌شوند':'خاموش'}</small></span><span className={`h-5 w-9 rounded-full p-0.5 ${deviceSync?'bg-dark-500':'bg-dark-700'}`}><span className={`block h-4 w-4 rounded-full bg-white transition ${deviceSync?'translate-x-0':'-translate-x-4'}`}/></span></button><div className="mb-2 rounded-xl border border-white/[.06] bg-white/[.025] p-3"><div className="flex items-center gap-2 text-xs"><HardDriveDownload className="h-4 w-4 shrink-0 text-primary-300"/><strong className="min-w-0 flex-1">فضای آفلاین این برنامه</strong><span className="font-semibold text-primary-200">{formatFileSize(offlineContentSize)}</span></div>{storageEstimate?.quota?<><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-dark-800"><span className="block h-full rounded-full bg-primary-500 transition-[width]" style={{width:`${Math.min(100,storageEstimate.usage/storageEstimate.quota*100)}%`}}/></div><div className="mt-1.5 flex items-center justify-between gap-3 text-[11px] text-dark-500"><span>مصرف کل سایت: {formatFileSize(storageEstimate.usage)} از {formatFileSize(storageEstimate.quota)}</span><span>{storageEstimate.persistent?'حافظه پایدار':'حافظه معمولی'}</span></div></>:<p className="mt-1.5 text-[11px] text-dark-500">مرورگر میزان فضای کل را گزارش نکرده است.</p>}{storageEstimate&&!storageEstimate.persistent&&typeof navigator.storage?.persist==='function'&&<button type="button" onClick={()=>void persistStorage()} className="mt-2 flex min-h-9 w-full items-center justify-center rounded-lg bg-primary-500/10 px-3 text-xs font-semibold text-primary-200 transition hover:bg-primary-500/15">پایدارسازی حافظه آفلاین</button>}<button type="button" disabled={!scopedCount} onClick={() => { setStorageOpen(false); setClearScopeOpen(true); }} className="mt-2 flex min-h-9 w-full items-center justify-center gap-2 rounded-lg bg-red-500/10 px-3 text-xs font-semibold text-red-300 transition hover:bg-red-500/15 disabled:cursor-not-allowed disabled:opacity-40"><Trash2 className="h-3.5 w-3.5"/>پاک‌کردن موارد همین نما</button></div>
  </ModalShell>}
  {loading?<LoadingState className="mt-7" label="در حال آماده‌کردن دانلودها…"/>:filter==='playlist'?<OfflinePlaylistLibrary playlists={playlists} media={items} onCreate={()=>setPlaylistEditor('new')} onEdit={setPlaylistEditor} onDelete={playlist=>setDeleteTarget({kind:'playlist',id:playlist.id,name:playlist.name})} onDetailChange={setPlaylistDetailOpen}/>:<div className={`mt-3 ${layout}`}>{visiblePlaylists.map(p=><DownloadRow view={viewMode} key={`p-${p.id}`} icon={<ListMusic/>} name={p.name} meta={`${p.fileIds.length.toLocaleString('fa-IR')} فایل آفلاین`} savedAt={p.savedAt} size={p.fileIds.reduce((sum, id) => sum + (mediaSizes.get(id) || 0), 0)} onOpen={()=>void playPlaylist(p)} onEdit={()=>setPlaylistEditor(p)} onMove={()=>setMoveTarget({kind:'playlist',id:p.id,name:p.name})} onDelete={()=>setDeleteTarget({kind:'playlist',id:p.id,name:p.name})}/>)}{visibleTexts.map(x=><DownloadRow view={viewMode} key={`t-${x.id}`} icon={<FileText/>} name={x.file.file_name} meta={x.id<0?'در انتظار همگام‌سازی':'یادداشت آفلاین'} savedAt={x.savedAt} size={new Blob([x.content]).size} openIcon={<Eye/>} onOpen={()=>setContentPreviewFile({...x.file,prefer_text_view:true,description:x.content})} onMove={()=>setMoveTarget({kind:'text',id:x.id,name:x.file.file_name})} onDelete={()=>setDeleteTarget({kind:'text',id:x.id,name:x.file.file_name})}/>)}{visibleMedia.map(x=><DownloadRow view={viewMode} key={`m-${x.id}`} icon={<TypeIcon type={x.file.file_type}/>} media={x} name={x.file.file_name} meta={formatFileSize(x.blob.size)} savedAt={x.savedAt} size={x.blob.size} openIcon={x.file.file_type==='image'?<Eye/>:undefined} onOpen={()=>void play(x)} onMove={()=>setMoveTarget({kind:'media',id:x.id,name:x.file.file_name})} onDelete={()=>setDeleteTarget({kind:'media',id:x.id,name:x.file.file_name})}/>)}{!scopedCount&&<EmptyState icon={<HardDriveDownload/>} title="اینجا فعلاً خالیه" description="از منوی فایل یا پلی‌لیست، «ذخیره آفلاین» را بزن."/>}</div>}
  {showNewFolder&&<ModalShell title="کشو تازه در دانلودها" icon={<FolderPlus/>} width="sm" onClose={()=>setShowNewFolder(false)} footer={<><button disabled={!newFolderName.trim()} className="btn-primary flex-1" onClick={()=>void createFolder()}>ساخت کشو</button><button className="btn-secondary flex-1" onClick={()=>setShowNewFolder(false)}>لغو</button></>}><input autoFocus value={newFolderName} onChange={event=>setNewFolderName(event.target.value)} onKeyDown={event=>{if(event.key==='Enter')void createFolder()}} className="input w-full" placeholder="نام کشو"/></ModalShell>}
  {moveTarget&&<ModalShell title="انتقال به کشو دانلود" subtitle={moveTarget.name} icon={<FolderInput/>} width="sm" onClose={()=>setMoveTarget(null)} footer={<><button className="btn-primary flex-1" onClick={()=>void moveToFolder(moveFolderSelection==='root'?null:moveFolderSelection)}>انتقال</button><button className="btn-secondary flex-1" onClick={()=>setMoveTarget(null)}>لغو</button></>}><CustomSelect className="min-w-0" placement="top" label="کشو مقصد" value={moveFolderSelection} onChange={setMoveFolderSelection} options={[{value:'root',label:'بدون کشو',icon:<HardDriveDownload aria-hidden="true" className="h-4 w-4 shrink-0"/>},...folders.map(folder=>({value:folder.id,label:folder.name,icon:<Folder aria-hidden="true" className="h-4 w-4 shrink-0"/>}))]}/></ModalShell>}
  {folderEdit&&<ModalShell title="مدیریت کشو دانلود" icon={<Pencil/>} width="sm" onClose={()=>setFolderEdit(null)} footer={<><button disabled={!folderName.trim()} className="btn-primary flex-1" onClick={()=>void renameFolder()}>تغییر نام</button><button className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-red-500/10 px-3 text-sm text-red-300" onClick={()=>void deleteFolder()}><Trash2 className="h-4 w-4"/>حذف</button></>}><input autoFocus value={folderName} onChange={event=>setFolderName(event.target.value)} className="input w-full"/><p className="mt-3 text-xs leading-6 text-dark-400">با حذف کشو، فایل‌های آفلاین آن پاک نمی‌شوند و به بخش بدون کشو می‌روند.</p></ModalShell>}
  {deleteTarget&&<ModalShell title="از دانلودها حذف بشه؟" subtitle={deleteTarget.name} icon={<Trash2/>} width="sm" danger onClose={()=>setDeleteTarget(null)} footer={<><button className="min-h-11 flex-1 rounded-xl bg-red-500 px-4 py-2.5 font-semibold" onClick={()=>void confirmDelete()}>حذف</button><button className="btn-secondary flex-1" onClick={()=>setDeleteTarget(null)}>بی‌خیال</button></>}><p className="text-sm leading-7 text-dark-300">نسخه آفلاین پاک می‌شود و فایل اصلی داخل کمد می‌ماند.</p></ModalShell>}
  {clearScopeOpen&&<ModalShell title="موارد این نما پاک شوند؟" subtitle={`${scopedCount.toLocaleString('fa-IR')} مورد • ${formatFileSize(scopedSize)}`} icon={<Trash2/>} width="sm" danger onClose={()=>setClearScopeOpen(false)} footer={<><button className="min-h-11 flex-1 rounded-xl bg-red-500 px-4 py-2.5 font-semibold" onClick={clearVisible}>پاک‌کردن</button><button className="btn-secondary flex-1" onClick={()=>setClearScopeOpen(false)}>بی‌خیال</button></>}><p className="text-sm leading-7 text-dark-300">فقط نسخه‌های آفلاین مطابق فیلتر، کشو و جست‌وجوی فعلی پاک می‌شوند. فایل‌های اصلی داخل کمد باقی می‌مانند.</p></ModalShell>}
  <SheetPresence>{playlistEditor&&<OfflinePlaylistEditor initial={playlistEditor==='new'?null:playlistEditor} media={items.filter(item=>['audio','video'].includes(item.file.file_type))} onClose={()=>setPlaylistEditor(null)} onSave={async(name,description,fileIds)=>{if(playlistEditor==='new')await createOfflinePlaylist(name,fileIds,description);else await updateOfflinePlaylist(playlistEditor.id,{name,description,fileIds});setPlaylistEditor(null);addToast('پلی‌لیست آفلاین ذخیره شد.')}}/>}</SheetPresence>
 </div>
}
function Tool({active,title,onClick,children}:{active?:boolean;title:string;onClick:()=>void;children:React.ReactNode}){return <button type="button" onClick={onClick} title={title} aria-label={title} aria-pressed={active} className={`flex h-11 w-11 items-center justify-center rounded-lg md:[@media(pointer:fine)]:h-9 md:[@media(pointer:fine)]:w-9 [&>svg]:h-4 [&>svg]:w-4 ${active?'app-control-selected':'text-dark-400 hover:bg-white/[.05]'}`}>{children}</button>}
function TypeIcon({type}:{type:string}){const Icon=type==='audio'?Music:type==='video'?Film:type==='image'?Image:File;return <Icon/>}
function DownloadRow({icon,media,name,meta,savedAt,size,openIcon,onOpen,onEdit,onMove,onDelete,view}:{icon:React.ReactNode;media?:OfflineMedia;name:string;meta:string;savedAt:string;size:number;openIcon?:React.ReactNode;onOpen:()=>void;onEdit?:()=>void;onMove:()=>void;onDelete:()=>void;view:ViewMode}){
 const [open,setOpen]=useState(false); const tiled=view!=='list';
 const swipe=useTouchSwipe(open ? {right:()=>setOpen(false)} : {left:()=>setOpen(true)});
 return <article {...swipe} className={`min-w-0 overflow-hidden rounded-2xl border border-white/[.07] bg-dark-900/65 ${view==='dense'?'p-2':'p-3'}`}>
  <div className={`${tiled?'flex flex-col':'flex items-center'} min-w-0 gap-3`}><button onClick={onOpen} aria-label={`باز کردن ${name}`} className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-primary-500/20 to-pink-500/10 text-primary-300 [&>svg]:h-5 [&>svg]:w-5 ${tiled?'h-24 w-full':'h-12 w-12'}`}>{media?<OfflineThumbnail item={media}/>:icon}</button><button onClick={onOpen} className="min-w-0 flex-1 text-right text-inherit"><bdi dir="auto" className="block truncate text-right text-sm font-semibold">{name}</bdi><small className={`mt-1 block truncate text-dark-500 ${!tiled && media ? 'md:hidden' : ''}`}>{meta}</small></button>
  {!tiled && <div className="hidden w-[14rem] shrink-0 grid-cols-[1fr_2fr] items-center gap-2 text-xs tabular-nums text-dark-300 md:grid lg:w-[18rem]">
      <span aria-label="حجم فایل">{formatFileSize(size)}</span>
      <time dateTime={savedAt} className="text-dark-400" title="تاریخ دانلود">{formatPersianDate(savedAt)}</time>
  </div>}
  <div className={`flex shrink-0 ${tiled?'w-full justify-end':'justify-center'}`}><button onClick={onOpen} title="باز کردن" className="btn-icon">{openIcon||<Play/>}</button><button type="button" onClick={()=>setOpen(value=>!value)} title="گزینه‌های بیشتر" aria-label="گزینه‌های بیشتر" aria-expanded={open} className={`btn-icon ${open?'bg-white/[.07] text-primary-200':''}`}><MoreVertical/></button></div></div>
  {open&&<div className={`mt-2 grid gap-1 border-t border-white/[.06] pt-2 ${onEdit?'grid-cols-3':'grid-cols-2'}`}>{onEdit&&<button onClick={onEdit} title="مدیریت پلی‌لیست" aria-label="مدیریت پلی‌لیست" className="btn-secondary flex min-h-9 min-w-0 items-center justify-center px-2"><Pencil className="h-4 w-4"/></button>}<button onClick={onMove} title="انتقال به کشو" aria-label="انتقال به کشو" className="btn-secondary flex min-h-9 min-w-0 items-center justify-center px-2"><FolderInput className="h-4 w-4"/></button><button onClick={onDelete} title="حذف" aria-label="حذف" className="btn-secondary flex min-h-9 min-w-0 items-center justify-center px-2 text-red-300"><Trash2 className="h-4 w-4"/></button></div>}
 </article>
}

function OfflineThumbnail({item}:{item:OfflineMedia}){
 const [localUrl,setLocalUrl]=useState<string>();
 const needsLocal=!item.file.thumbnail_url&&['image','video'].includes(item.file.file_type);
 useEffect(()=>{
   if(!needsLocal)return;
   const url=URL.createObjectURL(item.blob);setLocalUrl(url);
   return()=>URL.revokeObjectURL(url);
 },[item.blob,needsLocal]);
 const token=localStorage.getItem('access_token')||'';
 const remote=item.file.thumbnail_url?`${item.file.thumbnail_url}${item.file.thumbnail_url.includes('?')?'&':'?'}token=${encodeURIComponent(token)}`:'';
 if(remote)return <img src={remote} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" onError={event=>{event.currentTarget.style.display='none'}}/>;
 if(item.file.file_type==='image')return <img src={localUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async"/>;
 if(item.file.file_type==='video')return <video src={localUrl} className="h-full w-full object-cover" muted preload="metadata"/>;
 return <TypeIcon type={item.file.file_type}/>;
}

function OfflinePlaylistEditor({initial,media,onClose,onSave}:{initial:OfflinePlaylist|null;media:OfflineMedia[];onClose:()=>void;onSave:(name:string,description:string,fileIds:number[])=>Promise<void>}){
 const [name,setName]=useState(initial?.name||'');const [description,setDescription]=useState(initial?.description||'');const [ordered,setOrdered]=useState<number[]>(()=>initial?.fileIds.filter(id=>media.some(item=>item.id===id))||[]);const [saving,setSaving]=useState(false);
 const sensors=useSensors(useSensor(PointerSensor,{activationConstraint:{distance:5}}),useSensor(TouchSensor,{activationConstraint:{delay:120,tolerance:6}}));
 const byId=new Map(media.map(item=>[item.id,item]));
 const toggle=(id:number)=>setOrdered(previous=>previous.includes(id)?previous.filter(value=>value!==id):[...previous,id]);
 const dragEnd=({active,over}:DragEndEvent)=>{if(!over||active.id===over.id)return;const from=ordered.indexOf(Number(active.id));const to=ordered.indexOf(Number(over.id));if(from>=0&&to>=0)setOrdered(arrayMove(ordered,from,to))};
 return <div className="fixed inset-0 z-[190] flex items-end bg-black/70 backdrop-blur-sm sm:items-center sm:justify-center sm:p-4" onClick={onClose}><section data-mobile-sheet className="flex max-h-[90dvh] w-full max-w-xl flex-col rounded-t-3xl border border-white/10 bg-dark-900 p-4 sm:rounded-3xl" onClick={event=>event.stopPropagation()}><div className="flex items-center gap-3"><div className="min-w-0 flex-1"><h2 className="font-bold">{initial?'مدیریت پلی‌لیست آفلاین':'پلی‌لیست آفلاین تازه'}</h2><p className="mt-1 text-xs text-dark-500">ترتیب انتخاب‌شده با کشیدن دستگیره ذخیره می‌شود.</p></div><button className="btn-icon" onClick={onClose}><X className="h-4 w-4"/></button></div><div className="mt-4 grid gap-2 sm:grid-cols-2"><input value={name} onChange={event=>setName(event.target.value)} className="input" placeholder="نام پلی‌لیست"/><input value={description} onChange={event=>setDescription(event.target.value)} className="input" placeholder="توضیحات اختیاری"/></div><div className="mt-3 flex items-center justify-between"><span className="text-xs text-dark-400">{ordered.length.toLocaleString('fa-IR')} فایل انتخاب شده</span><button onClick={()=>setOrdered(ordered.length===media.length?[]:media.map(item=>item.id))} className="rounded-lg px-2 py-1 text-xs text-primary-200 hover:bg-primary-500/10">{ordered.length===media.length?'لغو انتخاب همه':'انتخاب همه'}</button></div><DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={dragEnd}><SortableContext items={ordered} strategy={verticalListSortingStrategy}><div className="mt-2 max-h-48 overflow-y-auto rounded-2xl border border-white/[.06] p-1">{ordered.map(id=>{const item=byId.get(id);return item?<OfflineSortableFile key={id} item={item} onRemove={()=>toggle(id)}/>:null})}{!ordered.length&&<p className="p-5 text-center text-xs text-dark-500">هنوز فایلی انتخاب نشده.</p>}</div></SortableContext></DndContext><div className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-2xl border border-white/[.06] p-1">{media.filter(item=>!ordered.includes(item.id)).map(item=><button key={item.id} onClick={()=>toggle(item.id)} className="flex min-h-12 w-full items-center gap-3 rounded-xl px-2 text-right hover:bg-white/[.04]"><span className="flex h-6 w-6 items-center justify-center rounded-md border border-white/20"/><span className="min-w-0 flex-1 truncate text-sm">{item.file.file_name}</span><small className="text-dark-500">{item.file.file_type==='video'?'ویدیو':'صدا'}</small></button>)}</div><button disabled={!name.trim()||saving} onClick={async()=>{setSaving(true);try{await onSave(name,description,ordered)}finally{setSaving(false)}}} className="btn-primary mt-4 min-h-11 disabled:opacity-40">{saving?'در حال ذخیره…':'ذخیره پلی‌لیست'}</button></section></div>;
}

function OfflineSortableFile({item,onRemove}:{item:OfflineMedia;onRemove:()=>void}){const sortable=useSortable({id:item.id});return <div ref={sortable.setNodeRef} style={{transform:CSS.Transform.toString(sortable.transform),transition:sortable.transition}} className={`flex min-h-12 items-center gap-2 rounded-xl px-2 ${sortable.isDragging?'bg-primary-500/10 opacity-70':'hover:bg-white/[.04]'}`}><button {...sortable.attributes} {...sortable.listeners} className="flex h-9 w-8 touch-none items-center justify-center text-dark-400"><GripVertical className="h-4 w-4"/></button><span className="min-w-0 flex-1 truncate text-sm">{item.file.file_name}</span><span className="flex h-6 w-6 items-center justify-center rounded-md bg-primary-500 text-white" onClick={onRemove}><Check className="h-4 w-4"/></span></div>}
