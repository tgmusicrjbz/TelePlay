import { usePickerFiles } from '../lib/usePickerFiles';
import './playlist-browser.css';
import { AutoTextarea } from './AutoTextarea';
import {chatUrl} from './ChatThumbnail';
import SheetPresence from './SheetPresence';
import { useSheetDrag } from './useSheetDrag';
import { Check } from './Checks';
import CoverImage from './CoverImage';
import CabinetPopover from './CabinetPopover';
import HeaderBreadcrumb from './HeaderBreadcrumb';
import { useEffect, useMemo, useRef, useState } from 'react';
import PlaylistCollage, { PlaylistCoverTile } from './PlaylistCollage';
import { createPortal } from 'react-dom';
import { DndContext, DragEndEvent, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, rectSortingStrategy, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, Settings2, ArrowDownUp, ChevronDown, ChevronRight, DownloadCloud, Film, GripVertical, Grid3X3, AudioLines, Loader2, LayoutGrid, List, ListMusic, MoreVertical, Music, Pencil, Play, Plus, Save, Search, Share2, Shuffle, Trash2, Upload, X } from 'lucide-react';
import { api, playlistQuery, formatDuration, formatFileSize, Playlist, PlaylistItem, PlaylistSummary, useAddPlaylistItems, useCreatePlaylist, useDeleteFiles, useDeletePlaylist, useFiles, useFolderTree, Folder, usePlaylist, usePlaylists, useRemovePlaylistItem, useReorderPlaylist, useReorderPlaylistCatalog, useUpdatePlaylist, useUploadFile } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import { useAppStore } from '../lib/store';
import { shuffleItems } from '../lib/playerQueue';
import CustomSelect from './CustomSelect';
import { estimateOfflineStorage, saveFileOffline, savePlaylistOffline } from '../lib/offline';
import { EmptyState, LoadingState } from './StatePanel';
import ModalShell from './ModalShell';

type Kind = 'all' | 'audio' | 'video';
type PlaylistEditorSave = (name:string, description:string, coverFileId?:number|null, coverMediaIds?:number[]|null)=>Promise<void>;
const telegram = () => (window as Window & { Telegram?: { WebApp?: any } }).Telegram?.WebApp;
const openPath = (path: string) => { if (location.pathname !== path) history.pushState({}, '', path); window.dispatchEvent(new PopStateEvent('popstate')); };

export default function PlaylistBrowser({ headerTarget }: { headerTarget?: HTMLElement | null }) {
    const [path, setPath] = useState(location.pathname);
    const selectedId = Number(path.match(/^\/playlist\/(\d+)/)?.[1]) || null;
    useEffect(() => { const sync = () => setPath(location.pathname); addEventListener('popstate', sync); return () => removeEventListener('popstate', sync); }, []);
    useEffect(() => {
        const back = telegram()?.BackButton;
        if (!back || !selectedId) return;
        const handler = () => openPath('/playlists');
        back.show(); back.onClick(handler);
        return () => { back.offClick(handler); back.hide(); };
    }, [selectedId]);
    return selectedId
        ? <PlaylistDetail id={selectedId} headerTarget={headerTarget} onBack={() => openPath('/playlists')} />
        : <><HeaderBreadcrumb target={headerTarget} root="پلی‌لیست‌ها" /><PlaylistIndex /></>;
}

const queueFiles = (id: number, items: PlaylistItem[]) =>
    items.map(item => ({ ...item.file, _playlistId: id, _playlistItemId: item.id }));

function PlaylistStats({ playlist }: { playlist: PlaylistSummary }) {
    const kind = playlist.audio_count === playlist.item_count ? 'آهنگ' : playlist.video_count === playlist.item_count ? 'ویدیو' : 'مورد';
    return <span className="playlist-stats">
        <span>{playlist.item_count.toLocaleString('fa-IR')} {playlist.item_count ? kind : 'مورد'}</span>
        {playlist.total_duration > 0 && <><span aria-hidden="true">·</span><bdi dir="ltr">{formatDuration(playlist.total_duration)}</bdi></>}
    </span>;
}

type QuickPlay = (id: number, shuffle?: boolean) => void;

function RecentPlaylists({ playlists, play, pending }: { playlists: PlaylistSummary[]; play: QuickPlay; pending: number | null }) {
    return <section aria-label="تازه‌ترین پلی‌لیست‌ها" className="playlist-recent">
        {playlists.map(playlist => (
            <article key={playlist.id} className="playlist-feature">
                <div className="min-w-0 flex-1">
                    <button className="block w-full truncate text-right text-xl font-black after:absolute after:inset-0" onClick={() => openPath(`/playlist/${playlist.id}`)}>
                        <bdi dir="auto">{playlist.name}</bdi>
                    </button>
                    <PlaylistStats playlist={playlist} />
                    <div className="relative mt-4 flex items-center gap-2">
                        <button className="playlist-play" aria-label={`پخش ${playlist.name}`} aria-busy={pending === playlist.id} onClick={() => play(playlist.id)}>
                            {pending === playlist.id ? <Loader2 className="motion-safe:animate-spin"/> : <Play className="fill-current"/>}پخش
                        </button>
                        {playlist.item_count > 1 && <button className="playlist-shuffle" aria-label={`پخش تصادفی ${playlist.name}`} onClick={() => play(playlist.id, true)}><Shuffle/></button>}
                    </div>
                </div>
                <span className="playlist-sleeve" aria-hidden="true">
                    <PlaylistCollage urls={playlist.cover_urls} customUrl={playlist.cover_file_id ? playlist.cover_url : null} square/>
                </span>
            </article>
        ))}
    </section>;
}

function PlaylistIndex() {
    const queryClient = useQueryClient();
    const [pending, setPending] = useState<number | null>(null);
    const playRequest = useRef(0);
    useEffect(() => () => { playRequest.current++; }, []);
    const readOnlyWorkspace = Boolean(localStorage.getItem('komod-active-workspace')) && localStorage.getItem('komod-active-workspace-permission') === 'read';
    const { data: playlists = [], isLoading } = usePlaylists();
    const [kind, setKind] = useState<Kind>('all');
    const [query, setQuery] = useState('');
    const [sort, setSort] = useState<'manual' | 'updated' | 'name' | 'count'>('manual');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
    const [view, setView] = useState<'grid' | 'dense' | 'list'>(()=>{const saved=localStorage.getItem('komod-playlist-view');return saved==='dense'||saved==='grid'?saved:'list'});
    const [showSort, setShowSort] = useState(false);
    const [reorderMode, setReorderMode] = useState(false);
    const [creating, setCreating] = useState(false);
    const [editing, setEditing] = useState<PlaylistSummary | null>(null);
    const [menuPlaylist, setMenuPlaylist] = useState<PlaylistSummary | null>(null);
    const [menuPosition,setMenuPosition]=useState<{x:number;y:number}|null>(null);
    const playlistSheet = useRef<HTMLDivElement>(null);
    useSheetDrag(playlistSheet, Boolean(menuPlaylist && !menuPosition), () => setMenuPlaylist(null));
    const [pendingDelete,setPendingDelete]=useState<PlaylistSummary|null>(null);
    const [offlinePlaylist,setOfflinePlaylist]=useState<Playlist|null>(null);
    const create = useCreatePlaylist();
    const update = useUpdatePlaylist();
    const removePlaylist = useDeletePlaylist();
    const reorderCatalog = useReorderPlaylistCatalog();
    const { addToast, startQueue } = useAppStore();
    const quickPlay: QuickPlay = async (id, shuffle = false) => {
        const request = ++playRequest.current;
        setPending(id);
        try {
            const playlist = await queryClient.fetchQuery({ ...playlistQuery(id), networkMode: 'always' });
            if (request !== playRequest.current) return;
            const files = queueFiles(id, playlist.items);
            if (!files.length) return addToast('این پلی‌لیست هنوز خالی است.', 'info');
            startQueue(files, 0, 'playlist', false, shuffle);
        } catch {
            if (request === playRequest.current) addToast('پلی‌لیست بارگذاری نشد. دوباره تلاش کن.', 'error');
        } finally {
            if (request === playRequest.current) setPending(null);
        }
    };
    const featuredKey=['komod-playlist-covers',localStorage.getItem('komod-current-account'),localStorage.getItem('komod-active-workspace')].join(':');
    const [featured,setFeatured]=useState<number[]|null>(()=>{
        try{
            const ids=JSON.parse(localStorage.getItem(featuredKey)||'null');
            return Array.isArray(ids)?ids.filter(Number.isSafeInteger).slice(0,3):null;
        }catch{return null}
    });
    const [picking,setPicking]=useState(false);
    const automatic=useMemo(()=>playlists.filter(p=>p.item_count>0)
        .sort((a,b)=>b.updated_at.localeCompare(a.updated_at)).slice(0,3),[playlists]);
    const recent=featured?featured.flatMap(id=>playlists.filter(p=>p.id===id&&p.item_count>0)):automatic;
    const showRecent = !reorderMode && kind === 'all' && !query.trim() && recent.length > 0;
    const visible = useMemo(() => playlists.filter(p => {
        if (kind !== 'all' && (kind === 'audio' ? p.audio_count <= 0 : p.video_count <= 0)) return false;
        const needle=query.trim().toLocaleLowerCase('fa');
        return !needle||[p.name,p.description||'',...(p.preview_names||[])].some(value=>value.toLocaleLowerCase('fa').includes(needle));
    }).sort((a, b) => {
        if (sort === 'manual') return (a.position || 0) - (b.position || 0);
        const value = sort === 'name' ? a.name.localeCompare(b.name, 'fa') : sort === 'count' ? a.item_count - b.item_count || a.updated_at.localeCompare(b.updated_at) : a.updated_at.localeCompare(b.updated_at);
        return sortDirection === 'asc' ? value : -value;
    }), [playlists, kind, query, sort, sortDirection]);
    const sortLabel = sort === 'manual' ? 'ترتیب دستی' : `${sort === 'updated' ? 'تاریخ تغییر' : sort === 'name' ? 'نام' : 'تعداد ترک'} ${sortDirection === 'asc' ? '↑' : '↓'}`;
    const chooseView=(next:'grid'|'dense'|'list')=>{setView(next);localStorage.setItem('komod-playlist-view',next)};
    const desktopMenuStyle = menuPosition ? (() => {
        const edge = 8;
        const railClearance = window.innerWidth >= 768 ? 112 : edge;
        const width = Math.min(256, window.innerWidth - edge - railClearance);
        const estimatedHeight = Math.min(310, window.innerHeight - edge * 2);
        return {
            left: Math.max(edge, Math.min(menuPosition.x - 20, window.innerWidth - width - railClearance)),
            top: Math.max(edge, Math.min(menuPosition.y - 16, window.innerHeight - estimatedHeight - edge)),
            width,
            maxHeight: window.innerHeight - edge * 2,
        };
    })() : undefined;
    const sensors = useSensors(useSensor(KeyboardSensor, {coordinateGetter: sortableKeyboardCoordinates}), useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { distance: 6 } }));
    const reorderCards = async ({ active, over }: DragEndEvent) => {
        if (readOnlyWorkspace || !reorderMode || sort !== 'manual' || !over || active.id === over.id) return;
        const oldIndex = visible.findIndex(item => item.id === active.id);
        const newIndex = visible.findIndex(item => item.id === over.id);
        const ordered = arrayMove(visible, oldIndex, newIndex);
        const visibleIds = new Set(visible.map(item => item.id));
        let cursor = 0;
        const merged = playlists.slice().sort((a,b)=>(a.position||0)-(b.position||0)).map(item => visibleIds.has(item.id) ? ordered[cursor++] : item);
        try { await reorderCatalog.mutateAsync(merged.map(item => item.id)); }
        catch { addToast('ذخیره ترتیب پلی‌لیست‌ها انجام نشد.', 'error'); }
    };
    const deleteFromMenu = (playlist: PlaylistSummary) => { setMenuPlaylist(null); setPendingDelete(playlist); };
    const confirmPlaylistDelete = async () => { if(!pendingDelete)return;const target=pendingDelete;setPendingDelete(null);try{await removePlaylist.mutateAsync(target.id);addToast('پلی‌لیست حذف شد');}catch(error:any){addToast(error?.response?.data?.detail||'حذف پلی‌لیست انجام نشد؛ دوباره تلاش کن.','error')} };
    const downloadFromMenu = async (playlist: PlaylistSummary) => {
        setMenuPlaylist(null);
        try { const { data } = await api.get<Playlist>(`/playlists/${playlist.id}`); setOfflinePlaylist(data); }
        catch { addToast('شروع دانلود پلی‌لیست انجام نشد.', 'error'); }
    };
    const shareFromMenu=async(playlist:PlaylistSummary)=>{setMenuPlaylist(null);try{const {data}=await api.post<{url:string}>(`/shares/playlist/${playlist.id}`,{expires_in_hours:168,allow_download:true});await navigator.clipboard.writeText(`${window.location.origin}${data.url}`);addToast('پیوند عمومی پلی‌لیست ساخته و کپی شد.')}catch(error:any){addToast(error?.response?.data?.detail||'ساخت پیوند عمومی انجام نشد.','error')}};
    const revokeShareFromMenu=async(playlist:PlaylistSummary)=>{setMenuPlaylist(null);try{const {data}=await api.delete<{revoked:boolean}>(`/shares/playlist/${playlist.id}`);addToast(data.revoked?'پیوند عمومی پلی‌لیست لغو شد.':'پیوند فعالی برای این پلی‌لیست نبود.','info')}catch(error:any){addToast(error?.response?.data?.detail||'لغو پیوند انجام نشد.','error')}};
    return <div className="app-section playlist-redesigned playlist-typography mx-auto w-full max-w-7xl p-4 pb-28 sm:p-6 md:pb-8 lg:p-8">
        <header className="mb-3 flex min-h-11 items-center justify-between gap-2">
            <h1 className="text-xl font-black sm:text-2xl">{showRecent ? featured?'منتخب‌ها':'تازه‌ها' : 'پلی‌لیست‌ها'}</h1>
            {playlists.length>0&&<button className="btn-icon ml-auto" aria-label="انتخاب و ترتیب کاورها" title="انتخاب و ترتیب کاورها" onClick={()=>setPicking(true)}><Settings2 size={19}/></button>}
            {!readOnlyWorkspace && <button data-guide="create-playlist" type="button" onClick={() => setCreating(true)} className="flex min-h-11 items-center gap-1.5 rounded-full bg-primary-500/15 px-4 text-sm font-bold text-primary-200 hover:bg-primary-500/25">
                <Plus aria-hidden="true" className="h-4 w-4"/>ساخت پلی‌لیست
            </button>}
        </header>
        {picking&&<FeaturedPicker playlists={playlists} initial={recent.map(item=>item.id)} close={()=>setPicking(false)} save={ids=>{
            if(ids)localStorage.setItem(featuredKey,JSON.stringify(ids));else localStorage.removeItem(featuredKey);
            setFeatured(ids);setPicking(false);
        }}/>}
        {showRecent && <RecentPlaylists playlists={recent} play={quickPlay} pending={pending}/>}
        <section>
            <div className="playlist-filter-pills mb-4 flex flex-wrap gap-2" role="group" aria-label="نوع پلی‌لیست">{([['all','همه'],['audio','آهنگ'],['video','ویدیو']] as [Kind,string][]).map(([id,label]) => <button key={id} onClick={() => setKind(id)} aria-pressed={kind === id} className={`flex min-h-9 items-center justify-center gap-2 rounded-full border border-white/[.08] px-4 text-sm font-semibold transition ${kind === id ? 'app-control-selected' : 'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}>{id==='all'?<ListMusic className="h-4 w-4"/>:id==='audio'?<Music className="h-4 w-4"/>:<Film className="h-4 w-4"/>}{label}</button>)}</div>
            <div className="playlist-catalog-toolbar relative mb-4 flex w-full flex-wrap items-center gap-1.5">
                <label className="relative min-w-[12rem] flex-1"><Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dark-400"/><input type="search" aria-label="جست‌وجوی پلی‌لیست" value={query} onChange={event=>setQuery(event.target.value)} className="h-10 w-full rounded-xl border-0 bg-dark-800/55 pr-9 pl-3 text-sm outline-none placeholder:text-dark-400 focus:ring-1 focus:ring-primary-400/40" placeholder="جست‌وجوی پلی‌لیست…"/></label>
                <div className="playlist-sort-control relative min-w-[9rem] flex-1 sm:max-w-52">
                    <button onClick={() => setShowSort(value => !value)} aria-label="مرتب‌سازی پلی‌لیست‌ها" title={sortLabel} className={`flex h-10 w-full items-center justify-center gap-2 rounded-xl px-3 text-xs font-semibold transition ${showSort?'app-control-selected':'text-dark-300 hover:bg-white/[.05] hover:text-white'}`}><ArrowDownUp className="h-4 w-4"/><span>{sortLabel}</span><ChevronDown className={`h-3.5 w-3.5 transition ${showSort?'rotate-180':''}`}/></button>
                    {showSort && <div className="absolute inset-x-0 top-full z-40 mt-2 rounded-2xl border border-white/10 bg-dark-900 p-1.5 shadow-2xl">{([['manual','ترتیب دستی'],['updated','تاریخ تغییر'],['name','نام'],['count','تعداد ترک']] as const).map(([value,label]) => <button key={value} onClick={() => { setReorderMode(false); if (sort === value && value !== 'manual') setSortDirection(direction => direction === 'asc' ? 'desc' : 'asc'); else { setSort(value); setSortDirection(value === 'updated' || value === 'count' ? 'desc' : 'asc'); } setShowSort(false); }} className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-right text-xs ${sort === value ? 'bg-primary-500/15 text-primary-200' : 'text-dark-300 hover:bg-white/[.05]'}`}><span>{label}</span>{sort===value&&value!=='manual'&&<span>{sortDirection==='asc'?'↑':'↓'}</span>}</button>)}{!readOnlyWorkspace && <button type="button" className="flex min-h-11 w-full items-center gap-2 rounded-xl border-t border-white/10 px-3 text-right text-xs text-primary-200" onClick={() => {setSort('manual');setReorderMode(true);setShowSort(false)}}><GripVertical className="h-4 w-4"/>ویرایش ترتیب</button>}</div>}
                </div>
                <div className="flex shrink-0 gap-0.5" role="group" aria-label="نمای پلی‌لیست‌ها">{([['grid','نمای کارتی',LayoutGrid],['dense','نمای کاشی کوچک',Grid3X3],['list','نمای لیستی',List]] as const).map(([value,label,Icon])=><button key={value} type="button" title={label} aria-label={label} aria-pressed={view===value} onClick={()=>chooseView(value)} className={`flex h-10 w-8 items-center justify-center rounded-xl ${view===value?'bg-primary-500/20 text-primary-200':'text-dark-400'}`}><Icon className="h-4 w-4"/></button>)}</div>
            </div>
            {reorderMode && <div className="mb-4 flex items-center gap-3 rounded-2xl border border-primary-400/20 bg-primary-500/10 p-3"><p className="min-w-0 flex-1 text-xs leading-6 text-dark-300">برای تغییر ترتیب، کارت‌ها را از دستگیره بکش.</p><button type="button" onClick={() => setReorderMode(false)} className="btn-primary flex min-h-11 shrink-0 items-center gap-2 px-4 text-xs"><Check className="h-4 w-4"/>پایان ویرایش</button></div>}
            {isLoading ? <LoadingState label="در حال آماده‌کردن پلی‌لیست‌ها…"/> : visible.length ? <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={reorderCards}><SortableContext items={visible.map(item => item.id)} strategy={rectSortingStrategy}><div className={view === 'grid' ? 'playlist-catalog-grid grid gap-4' : view === 'dense' ? 'playlist-catalog-dense grid gap-3' : 'playlist-catalog-list grid gap-3'}>{visible.map(p => <PlaylistCard key={p.id} play={quickPlay} pending={pending === p.id} playlist={p} view={view} manual={!readOnlyWorkspace && reorderMode && sort === 'manual'} onLongPress={() => {setMenuPosition(null);setMenuPlaylist(p)}} onContextMenu={(x,y)=>{setMenuPosition({x,y});setMenuPlaylist(p)}} />)}</div></SortableContext></DndContext> : <EmptyState icon={kind === 'video' ? <Film/> : kind === 'audio' ? <Music/> : <ListMusic/>} title={query ? 'پلی‌لیستی پیدا نشد' : kind === 'video' ? 'پلی‌لیست ویدیویی نداری' : kind === 'audio' ? 'پلی‌لیست صوتی نداری' : 'هنوز پلی‌لیستی اینجا نیست'} description={query?'نام یا فیلتر را تغییر بده و دوباره امتحان کن.':'یک پلی‌لیست بساز و فایل‌های صوتی یا ویدیویی دلخواهت را مرتب کن.'} action={!query&&!readOnlyWorkspace ? <button onClick={() => setCreating(true)} className="btn-primary flex items-center gap-2"><Plus className="h-4 w-4"/>ساخت پلی‌لیست</button> : undefined}/>}
        </section>
        {creating && <PlaylistEditor title="پلی‌لیست تازه" onClose={() => setCreating(false)} onSave={async (name, description) => { setCreating(false); addToast('ساخت پلی‌لیست در پس‌زمینه شروع شد.','info'); try { const p = await create.mutateAsync({ name, description }); addToast('پلی‌لیست ساخته شد 🎶'); openPath(`/playlist/${p.id}`); } catch(error:any) { addToast(error?.response?.data?.detail||'ساخت پلی‌لیست انجام نشد.','error'); } }} />}
        {editing && <PlaylistEditor title="ویرایش پلی‌لیست" initialName={editing.name} initialDescription={editing.description || ''} playlist={editing} onClose={() => setEditing(null)} onSave={async (name, description, cover_file_id, cover_media_ids) => { const id=editing.id; setEditing(null); addToast('ذخیره تغییرات در پس‌زمینه شروع شد.','info'); try { await update.mutateAsync({ id, name, description, cover_file_id, cover_media_ids }); addToast('تغییرات پلی‌لیست ذخیره شد.'); } catch(error:any) { addToast(error?.response?.data?.detail||'ویرایش پلی‌لیست انجام نشد.','error'); } }} />}
        {createPortal(<SheetPresence>{menuPlaylist && <div className={`fixed inset-0 z-[320] ${menuPosition?'':'flex items-end bg-black/65 backdrop-blur-sm'}`} style={{zIndex:2147483000}} onClick={() => {setMenuPlaylist(null);setMenuPosition(null)}}><div ref={playlistSheet} className={menuPosition?"playlist-menu fixed overscroll-contain rounded-2xl p-2 shadow-2xl":"playlist-menu action-sheet max-h-[80dvh] w-full overflow-y-auto overscroll-contain rounded-t-3xl p-3 pb-[calc(.75rem+env(safe-area-inset-bottom))]"} style={menuPosition?desktopMenuStyle:undefined} onClick={event => event.stopPropagation()}><div className={`flex items-center gap-2 ${menuPosition?'sticky top-0 z-10 mb-1 rounded-xl bg-dark-900 p-2':'mb-3 px-2'}`}><h2 dir="auto" className="min-w-0 flex-1 truncate font-bold">{menuPlaylist.name}</h2>{menuPosition&&<button type="button" onClick={()=>{setMenuPlaylist(null);setMenuPosition(null)}} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-dark-400 transition hover:bg-white/[.07] hover:text-white" aria-label="بستن منو"><X className="h-4 w-4"/></button>}</div><div className={menuPosition?'max-h-[calc(100dvh-5rem)] overflow-y-auto overscroll-contain pr-0.5':''}>{!readOnlyWorkspace && <><button className="context-menu-item min-h-12 w-full" onClick={() => { setEditing(menuPlaylist); setMenuPlaylist(null); }}><Pencil className="h-5 w-5"/> ویرایش</button><button className="context-menu-item min-h-12 w-full" onClick={() => openPath(`/playlist/${menuPlaylist.id}?manage=1`)}><Check className="h-5 w-5"/> انتخاب چندتایی</button><button className="context-menu-item min-h-12 w-full" onClick={()=>void shareFromMenu(menuPlaylist)}><Share2 className="h-5 w-5"/> پیوند عمومی</button></>}<button className="context-menu-item min-h-12 w-full" onClick={() => void downloadFromMenu(menuPlaylist)}><DownloadCloud className="h-5 w-5"/> دانلود و ذخیره آفلاین</button>{!readOnlyWorkspace && <div className="mt-1 border-t border-white/[.08] pt-1">
            <button className="context-menu-item min-h-12 w-full text-red-300 hover:bg-red-500/10 hover:text-red-200" onClick={()=>void revokeShareFromMenu(menuPlaylist)}><X className="h-5 w-5"/>لغو پیوند عمومی</button>
            <button className="context-menu-item min-h-12 w-full text-red-300 hover:bg-red-500/10 hover:text-red-200" onClick={() => void deleteFromMenu(menuPlaylist)}><Trash2 className="h-5 w-5"/>حذف پلی‌لیست</button>
        </div>}</div></div></div>}</SheetPresence>,document.body)}
        <SheetPresence>{pendingDelete&&<PlaylistDeleteConfirm name={pendingDelete.name} pending={removePlaylist.isPending} onClose={()=>setPendingDelete(null)} onConfirm={()=>void confirmPlaylistDelete()}/>}</SheetPresence>
        <SheetPresence>{offlinePlaylist&&<OfflinePlaylistPicker playlist={offlinePlaylist} onClose={()=>setOfflinePlaylist(null)} onStart={ids=>{void savePlaylistOffline(offlinePlaylist,undefined,ids);setOfflinePlaylist(null);addToast('فایل‌های انتخاب‌شده به صف ذخیره آفلاین رفتند 📥')}}/>}</SheetPresence>
    </div>;
}

function PlaylistDeleteConfirm({name,pending,onClose,onConfirm}:{name:string;pending:boolean;onClose:()=>void;onConfirm:()=>void}){
    return <div className="fixed inset-0 z-[220] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={onClose}><section data-mobile-sheet dir="rtl" className="w-full max-w-sm rounded-3xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl" onClick={event=>event.stopPropagation()}><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-500/10 text-red-300"><Trash2 className="h-5 w-5"/></span><h3 className="mt-4 text-lg font-bold">حذف پلی‌لیست؟</h3><p dir="rtl" className="mt-2 text-sm leading-7 text-dark-400">پلی‌لیست «<bdi dir="auto" className="font-medium text-dark-300">{name}</bdi>» حذف می‌شود؛ فایل‌های داخل کمد باقی می‌مانند.</p><div className="mt-5 grid grid-cols-2 gap-2"><button disabled={pending} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-red-600 text-sm font-semibold text-white disabled:opacity-50" onClick={onConfirm}><Trash2 className="h-4 w-4"/>{pending?'در حال حذف…':'حذف'}</button><button disabled={pending} className="btn-secondary min-h-11" onClick={onClose}>بی‌خیال</button></div></section></div>;
}

function OfflinePlaylistPicker({playlist,onClose,onStart}:{playlist:Playlist;onClose:()=>void;onStart:(ids:number[])=>void}){
    const playable=playlist.items.map(item=>item.file).filter(file=>file.file_type==='audio'||file.file_type==='video');
    const [selected,setSelected]=useState<Set<number>>(()=>new Set(playable.map(file=>file.id)));
    const [available,setAvailable]=useState<number|null>(null);
    const all=selected.size===playable.length;
    const selectedBytes=playable.reduce((sum,file)=>sum+(selected.has(file.id)?file.file_size||0:0),0);
    useEffect(()=>{let live=true;void estimateOfflineStorage(selectedBytes).then(value=>{if(live)setAvailable(Number.isFinite(value.available)?value.available:null)});return()=>{live=false}},[selectedBytes]);
    const enough=available===null||available>=selectedBytes;
    return <div className="fixed inset-0 z-[180] flex items-end bg-black/70 backdrop-blur-sm sm:items-center sm:justify-center sm:p-4" onClick={onClose}><section data-mobile-sheet className="flex max-h-[86dvh] w-full max-w-lg flex-col rounded-t-3xl border border-white/10 bg-dark-900 p-4 sm:rounded-3xl" onClick={event=>event.stopPropagation()}><div className="flex items-center gap-3"><div className="min-w-0 flex-1"><h2 className="truncate font-bold">ذخیره آفلاین «{playlist.name}»</h2><p className="mt-1 text-xs text-dark-500">همه یا فقط ترک‌های دلخواهت را انتخاب کن.</p></div><button className="btn-icon" onClick={onClose}><X className="h-4 w-4"/></button></div><button className="mt-4 flex min-h-10 items-center justify-between rounded-xl bg-white/[.04] px-3 text-sm" onClick={()=>setSelected(all?new Set():new Set(playable.map(file=>file.id)))}><span>{all?'لغو انتخاب همه':'انتخاب همه'}</span><span className="item-counter">{selected.size.toLocaleString('fa-IR')} از {playable.length.toLocaleString('fa-IR')}</span></button><div className={`mt-2 flex items-center justify-between rounded-xl px-3 py-2 text-xs ${enough?'bg-primary-500/[.08] text-dark-300':'bg-red-500/10 text-red-200'}`}><span>حجم تقریبی: {formatFileSize(selectedBytes)}</span><span>{available===null?'فضای آزاد نامشخص':`آزاد: ${formatFileSize(available)}`}</span></div><div className="mt-2 min-h-0 flex-1 overflow-y-auto">{playable.map(file=><button key={file.id} onClick={()=>setSelected(previous=>{const next=new Set(previous);next.has(file.id)?next.delete(file.id):next.add(file.id);return next})} className="flex min-h-14 w-full items-center gap-3 border-b border-white/[.05] px-2 text-right"><span className={`flex h-6 w-6 shrink-0 items-center justify-center selection-box border ${selected.has(file.id)?'border-primary-400 bg-primary-500 text-white':'border-white/20'}`}>{selected.has(file.id)&&<Check className="h-4 w-4"/>}</span><span className="min-w-0 flex-1 truncate text-sm">{file.file_name}</span><small className="text-dark-500">{file.file_type==='video'?'ویدیو':'صدا'}</small></button>)}</div><button disabled={!selected.size||!enough} onClick={()=>onStart([...selected])} className="btn-primary mt-4 min-h-11 disabled:opacity-40">{enough?`ذخیره ${selected.size.toLocaleString('fa-IR')} فایل`:'فضای کافی نیست'}</button></section></div>;
}

function PlaylistCard({ playlist, play, pending, view, manual, onLongPress, onContextMenu }: { playlist: PlaylistSummary; play: QuickPlay; pending: boolean; view: 'grid' | 'dense' | 'list'; manual: boolean; onLongPress: () => void; onContextMenu:(x:number,y:number)=>void }) {
    const grid = view === 'grid';
    const dense = view === 'dense';
    const sortable = useSortable({ id: playlist.id, disabled: !manual });
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const held = useRef(false);
    const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
    const start = () => { held.current = false; timer.current = setTimeout(() => { held.current = true; onLongPress(); }, 550); };
    return <article ref={sortable.setNodeRef} onContextMenu={event=>{event.preventDefault();event.stopPropagation();onContextMenu(event.clientX,event.clientY)}} style={{transform:CSS.Transform.toString(sortable.transform),transition:sortable.transition,'--cover-tone':`${playlist.id*37%180}deg`} as React.CSSProperties} dir="rtl" onPointerDown={manual ? undefined : start} onPointerUp={clear} onPointerCancel={clear} onPointerLeave={clear} data-playlist-id={playlist.id} data-playlist-card={view} data-reordering={manual} className={`group relative flex cursor-pointer overflow-hidden rounded-3xl border border-white/[.07] bg-gradient-to-bl from-dark-800/75 to-dark-950/80 text-right shadow-lg shadow-black/5 transition duration-200 hover:-translate-y-0.5 hover:border-primary-400/25 hover:shadow-xl hover:shadow-black/15 ${sortable.isDragging?'z-20 opacity-60 shadow-2xl':''} ${grid || dense ? 'flex-col items-stretch p-2.5' : 'min-h-24 items-center gap-3 p-2.5 sm:gap-4'}`}>
        <PlaylistCollage urls={playlist.cover_urls} customUrl={playlist.cover_file_id ? playlist.cover_url : null} large={grid || dense} medium={!grid&&!dense}/>
        <div className={`min-w-0 flex-1 ${grid?'px-1 pb-1':dense?'px-0.5 pb-0.5':''}`}>
            <strong dir="auto" className={`block min-w-0 truncate font-bold text-white ${grid ? 'text-lg' : dense ? 'text-sm' : 'text-base sm:text-lg'}`}>{manual ? playlist.name : <a href={`/playlist/${playlist.id}`} className="after:absolute after:inset-0 after:rounded-3xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary-400" onClick={event => {
                if (held.current && event.detail > 0) { held.current = false; event.preventDefault(); return; }
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                openPath(`/playlist/${playlist.id}`);
            }}>{playlist.name}</a>}</strong>
            <PlaylistStats playlist={playlist} />
        </div>
        <div className="z-10 flex shrink-0 items-center gap-0.5 playlist-card-actions">
            {!manual && view === 'list' && playlist.item_count > 0 && <button type="button" className="playlist-quick-play" aria-label={`پخش ${playlist.name}`} aria-busy={pending} onPointerDown={event => event.stopPropagation()} onClick={() => play(playlist.id)}>
                {pending ? <Loader2 className="motion-safe:animate-spin"/> : <Play className="fill-current"/>}
            </button>}
            <button hidden={manual} type="button" aria-label="گزینه‌های پلی‌لیست" title="گزینه‌ها" onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();if(window.matchMedia('(min-width: 640px)').matches)onContextMenu(event.clientX,event.clientY);else onLongPress()}} className={`flex h-10 w-9 shrink-0 items-center justify-center rounded-xl text-white transition hover:bg-black/30 ${!grid&&!dense?'border border-white/[.07] bg-dark-950/45 text-dark-300':''}`}><MoreVertical className="h-4 w-4"/></button>{manual && <button ref={sortable.setActivatorNodeRef} {...sortable.attributes} {...sortable.listeners} onPointerDown={event => {event.stopPropagation();sortable.listeners?.onPointerDown?.(event)}} onClick={event => event.stopPropagation()} className="flex h-10 w-8 shrink-0 touch-none items-center justify-center rounded-xl text-dark-500 hover:bg-white/[.05] hover:text-white" aria-label="جابه‌جایی پلی‌لیست" title="برای تغییر ترتیب بکش"><GripVertical className="h-5 w-5"/></button>}</div>
    </article>;
}

function CoverPreview({ playlist }: { playlist: Playlist }) {
    const token = localStorage.getItem('access_token');
    const [failed, setFailed] = useState(false);
    useEffect(() => setFailed(false), [playlist.cover_url]);
    if (!playlist.cover_file_id || !playlist.cover_url || failed) return <span className="block h-44 w-44 overflow-hidden rounded-3xl border border-white/10 shadow-2xl shadow-black/40 sm:h-52 sm:w-52"><PlaylistCollage urls={playlist.cover_urls} square/></span>;
    return <span className="block h-44 w-44 shrink-0 overflow-hidden rounded-3xl border border-white/10 bg-dark-800 shadow-2xl shadow-black/40 sm:h-52 sm:w-52"><PlaylistCoverTile key={playlist.cover_url} eager fallbackToOriginal src={`${playlist.cover_url}${playlist.cover_url.includes('?')?'&':'?'}token=${encodeURIComponent(token || '')}`} className="h-full w-full" onError={() => setFailed(true)}/></span>;
}

function PlaylistDetail({ id, onBack, headerTarget }: { id: number; onBack: () => void; headerTarget?: HTMLElement | null }) {
    const readOnlyWorkspace = Boolean(localStorage.getItem('komod-active-workspace')) && localStorage.getItem('komod-active-workspace-permission') === 'read';
    const { data: playlist, isLoading } = usePlaylist(id);
    const [trackToRemove, setTrackToRemove] = useState<PlaylistItem | null>(null);
    const reorder = useReorderPlaylist(); const remove = useRemovePlaylistItem(); const deleteFiles = useDeleteFiles(); const del = useDeletePlaylist();
    const { startQueue, addToast, isPlayerMinimized, previewFile } = useAppStore();
    const currentItemId = previewFile?._playlistId === id ? previewFile._playlistItemId : null;
    const [adding, setAdding] = useState(false); const [confirmDelete,setConfirmDelete]=useState(false); const [deleteScope,setDeleteScope]=useState<'playlist'|'cabinet'|null>(null); const [editing, setEditing] = useState(false); const [menu, setMenu] = useState(false); const detailMenuButtonRef=useRef<HTMLButtonElement>(null); const [managing, setManaging] = useState(() => new URLSearchParams(location.search).get('manage') === '1'); const [selected, setSelected] = useState<Set<number>>(new Set()); const [activeItem, setActiveItem] = useState<number | null>(null); const [orderedItems, setOrderedItems] = useState<PlaylistItem[]>([]); const [trackQuery,setTrackQuery]=useState('');
    const detailSheet = useRef<HTMLDivElement>(null);
    useSheetDrag(detailSheet, menu, () => setMenu(false));
    useEffect(() => { if (playlist) setOrderedItems(playlist.items); }, [playlist?.id, playlist?.items]);
    const visibleItems=useMemo(()=>{const needle=trackQuery.trim().toLocaleLowerCase('fa');return needle?orderedItems.filter(item=>[item.file.file_name,item.file.description||'',...(item.file.tags||[])].some(value=>value.toLocaleLowerCase('fa').includes(needle))):orderedItems},[orderedItems,trackQuery]);
    const sensors = useSensors(useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }), useSensor(MouseSensor, { activationConstraint: { distance: 4 } }), useSensor(TouchSensor, { activationConstraint: { distance: 4 } }));
    if (isLoading || !playlist) return <>
        <HeaderBreadcrumb target={headerTarget} root="پلی‌لیست‌ها" />
        <div className="m-6 h-52 animate-pulse rounded-3xl bg-dark-800" />
    </>;
    const play = (index = 0) => startQueue(queueFiles(id, orderedItems), index, 'playlist');
    const playShuffled = () => { if (orderedItems.length) startQueue(queueFiles(id, orderedItems), 0, 'playlist', false, true); };
    const toggleSelected = (itemId: number) => setSelected(previous => { const next = new Set(previous); next.has(itemId) ? next.delete(itemId) : next.add(itemId); return next; });
    const allVisibleSelected=visibleItems.length>0&&visibleItems.every(item=>selected.has(item.id));
    const selectAll = () => setSelected(previous => {const next=new Set(previous);if(allVisibleSelected)visibleItems.forEach(item=>next.delete(item.id));else visibleItems.forEach(item=>next.add(item.id));return next});
    const playSelected = () => { const files = queueFiles(id, orderedItems.filter(item => selected.has(item.id))); if (files.length) startQueue(files, 0, 'playlist'); };
    const saveSelectedOffline = async () => { const files = orderedItems.filter(item => selected.has(item.id)).map(item => item.file); if (!files.length) return; try { await Promise.all(files.map(file => saveFileOffline(file))); addToast(`${files.length.toLocaleString('fa-IR')} فایل برای پخش آفلاین ذخیره شد 📥`); } catch { addToast('ذخیره آفلاین بعضی فایل‌ها انجام نشد', 'error'); } };
    const deleteSelected = async () => { if(!deleteScope)return;const scope=deleteScope;const itemIds=[...selected];setDeleteScope(null);try{if(scope==='cabinet'){const fileIds=[...new Set(orderedItems.filter(item=>selected.has(item.id)).map(item=>item.file.id))];await deleteFiles.mutateAsync(fileIds);addToast('فایل‌های انتخاب‌شده از کمد حذف شدند.')}else{for(const itemId of itemIds)await remove.mutateAsync({id,itemId});addToast('موارد انتخاب‌شده از پلی‌لیست حذف شدند.')}setSelected(new Set());setManaging(false)}catch(error:any){addToast(error?.response?.data?.detail||'حذف انجام نشد؛ دوباره تلاش کن.','error')}};
    const shuffleOrder = async () => { const previous=orderedItems;const next=shuffleItems(previous);if(next.length>1&&next.every((item,index)=>item.id===previous[index].id))next.reverse();setOrderedItems(next);try{await reorder.mutateAsync({id,itemIds:next.map(item=>item.id)});addToast('ترتیب پلی‌لیست تصادفی و ذخیره شد.')}catch{setOrderedItems(previous);addToast('ذخیرهٔ ترتیب انجام نشد','error')} };
    const dragEnd = async ({ active, over }: DragEndEvent) => {
        setActiveItem(null);
        if (readOnlyWorkspace || !over || active.id === over.id) return;
        const oldIndex = visibleItems.findIndex(item => String(item.id) === String(active.id));
        const newIndex = visibleItems.findIndex(item => String(item.id) === String(over.id));
        if (oldIndex < 0 || newIndex < 0) return;
        const previousItems = orderedItems;
        const reorderedVisible=arrayMove(visibleItems,oldIndex,newIndex);
        const visibleIds=new Set(visibleItems.map(item=>item.id));
        let visibleCursor=0;
        const nextItems=previousItems.map(item=>visibleIds.has(item.id)?reorderedVisible[visibleCursor++]:item).map((item,position)=>({...item,position}));
        setOrderedItems(nextItems);
        try {
            const saved = await reorder.mutateAsync({ id, itemIds: nextItems.map(item => item.id) });
            setOrderedItems(saved.items);
        } catch {
            setOrderedItems(previousItems);
            addToast('ذخیرهٔ ترتیب انجام نشد', 'error');
        }
    };
    const requestDelete=()=>setConfirmDelete(true); const confirmDetailDelete=async()=>{setConfirmDelete(false);try{await del.mutateAsync(id);addToast('پلی‌لیست حذف شد');onBack()}catch(error:any){addToast(error?.response?.data?.detail||'حذف پلی‌لیست انجام نشد؛ دوباره تلاش کن.','error')}};
    const detailMenuActions=<><button className="context-menu-item min-h-12 w-full" onClick={() => { setEditing(true); setMenu(false); }}><Pencil className="h-5 w-5"/> ویرایش نام، توضیحات و کاور</button><button className="context-menu-item min-h-12 w-full" onClick={() => { setAdding(true); setMenu(false); }}><Plus className="h-5 w-5"/> افزودن فایل</button><button className="context-menu-item min-h-12 w-full" onClick={() => { setManaging(true); setMenu(false); }}><Check className="h-5 w-5"/> انتخاب چندتایی</button><button className="context-menu-item min-h-12 w-full" disabled={orderedItems.length<2||reorder.isPending} onClick={() => { setMenu(false); void shuffleOrder(); }}><Shuffle className="h-5 w-5"/> تصادفی‌کردن ترتیب</button><button className="context-menu-item mt-1 min-h-12 w-full rounded-t-none border-t border-white/[.08] text-red-300 hover:bg-red-500/10 hover:text-red-200" onClick={() => { setMenu(false); requestDelete(); }}><Trash2 className="h-5 w-5"/> حذف پلی‌لیست</button></>;
    return <><HeaderBreadcrumb target={headerTarget} root="پلی‌لیست‌ها" current={playlist.name} onRootClick={onBack} /><div className="app-section playlist-redesigned playlist-typography mx-auto w-full max-w-5xl p-4 pb-28 sm:p-6 md:pb-8 lg:p-8">
        {managing ? <div className="mb-4 flex items-center gap-3 rounded-2xl border border-primary-400/15 bg-dark-900/90 p-2.5 shadow-lg"><button className="btn-icon" onClick={() => { setManaging(false); setSelected(new Set()); }} aria-label="پایان مدیریت"><X className="h-5 w-5"/></button><div className="min-w-0 flex-1"><strong className="block text-sm sm:text-base">مدیریت و جابه‌جایی فایل‌ها</strong><span className="text-[10px] text-dark-500">{selected.size.toLocaleString('fa-IR')} مورد انتخاب شده</span></div><button className="rounded-xl border border-white/10 px-3 py-2 text-xs text-dark-200 transition hover:bg-white/[.05]" onClick={selectAll}>{allVisibleSelected ? 'لغو همه' : 'انتخاب همه'}</button></div> : (
            <header data-playlist-detail-header className="playlist-detail">
                <div className="playlist-detail-nav">
                    <button onClick={onBack} aria-label="بازگشت به پلی‌لیست‌ها"><ChevronRight/></button>
                    {!readOnlyWorkspace && <button ref={detailMenuButtonRef} onClick={() => setMenu(true)} aria-label="گزینه‌های پلی‌لیست"><MoreVertical/></button>}
                </div>
                <CoverPreview playlist={playlist}/>
                <div className="min-w-0">
                    <h1 className="line-clamp-2 break-words text-xl font-black sm:text-3xl"><bdi dir="auto">{playlist.name}</bdi></h1>
                    <PlaylistStats playlist={playlist}/>
                    {playlist.description && <details className="group mt-2 text-xs text-dark-300">
                        <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2">توضیحات<ChevronDown aria-hidden="true" className="h-4 w-4 transition-transform group-open:rotate-180"/></summary>
                        <p className="whitespace-pre-wrap break-words leading-6"><bdi dir="auto">{playlist.description}</bdi></p>
                    </details>}
                </div>
                <div className="playlist-detail-actions">
                    <button disabled={!orderedItems.length} className="playlist-play" onClick={() => play()}><Play className="fill-current"/>پخش از ابتدا</button>
                    <button disabled={orderedItems.length < 2} className="playlist-shuffle" onClick={playShuffled}><Shuffle/>پخش تصادفی</button>
                    {!readOnlyWorkspace && <button className="playlist-shuffle" aria-label="افزودن فایل" onClick={() => setAdding(true)}><Plus/></button>}
                </div>
            </header>
        )}
        <section className="mt-5">
        {orderedItems.length>0&&<div className="mb-3 flex min-w-0 items-center gap-2"><label className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dark-500"/><input type="search" aria-label="جست‌وجو در این پلی‌لیست" value={trackQuery} onChange={event=>setTrackQuery(event.target.value)} className="h-10 w-full rounded-xl border-0 bg-dark-800/55 pr-9 pl-3 text-sm outline-none placeholder:text-dark-400 focus:ring-1 focus:ring-primary-400/40" placeholder="جست‌وجو در این پلی‌لیست…"/></label>{!readOnlyWorkspace&&<button type="button" onClick={()=>{setManaging(value=>!value);setSelected(new Set())}} className={`flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition ${managing?'app-control-selected':'bg-white/[.05] text-dark-200 hover:bg-white/[.09]'}`} title="جابه‌جایی ترتیب فایل‌ها"><GripVertical className="h-4 w-4"/><span className="hidden sm:inline">{managing?'پایان':'مرتب‌سازی'}</span></button>}</div>}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={({ active }) => setActiveItem(Number(active.id))} onDragCancel={() => setActiveItem(null)} onDragEnd={dragEnd}><SortableContext items={visibleItems.map(x => x.id)} strategy={verticalListSortingStrategy}><div className="grid min-w-0 gap-1">{visibleItems.map(item => {const index=orderedItems.findIndex(candidate=>candidate.id===item.id);return <TrackRow key={item.id} current={currentItemId === item.id} item={item} index={index} manage={managing} selected={selected.has(item.id)} reorderDisabled={reorder.isPending || readOnlyWorkspace || !managing} onToggle={() => toggleSelected(item.id)} onPlay={() => play(index)} onRequestRemove={readOnlyWorkspace ? undefined : () => setTrackToRemove(item)} onLongPress={() => { if (!readOnlyWorkspace) { setManaging(true); setSelected(new Set([item.id])); } }}/>})}</div></SortableContext><DragOverlay>{activeItem ? <div className="max-w-[calc(100vw-2rem)] truncate rounded-2xl border border-primary-500/40 bg-dark-800 px-4 py-3 shadow-2xl">{orderedItems.find(item => item.id === activeItem)?.file.file_name}</div> : null}</DragOverlay></DndContext>
        {orderedItems.length>0&&!visibleItems.length&&<div className="rounded-3xl border border-dashed border-white/10 bg-dark-900/35 px-4 py-12 text-center"><Search className="mx-auto h-7 w-7 text-dark-600"/><p className="mt-3 text-sm text-dark-400">فایلی با این عبارت پیدا نشد.</p></div>}
        {!orderedItems.length && <button disabled={readOnlyWorkspace} onClick={() => setAdding(true)} className="flex w-full flex-col items-center rounded-3xl border border-dashed border-white/10 bg-dark-900/35 px-4 py-14 text-dark-300 transition hover:border-primary-400/25 hover:bg-primary-500/[.04] disabled:cursor-default"><span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-500/10 text-primary-200"><ListMusic className="h-7 w-7"/></span><strong className="mt-4 text-sm text-dark-200">این پلی‌لیست هنوز خالی است</strong>{!readOnlyWorkspace && <span className="mt-1 text-xs text-primary-300">اولین آهنگ یا ویدیو را اضافه کن</span>}</button>}</section>
        {managing && <div className={`fixed inset-x-2 z-[130] mx-auto flex max-w-3xl items-center justify-around rounded-2xl md:w-max md:justify-center md:gap-4 border border-white/10 bg-dark-900/95 px-2 py-2.5 shadow-2xl backdrop-blur-xl md:inset-x-0 ${isPlayerMinimized && previewFile && (previewFile.file_type === 'audio' || previewFile.file_type === 'video') ? 'bottom-[calc(10rem+env(safe-area-inset-bottom))] md:bottom-20' : 'bottom-[calc(5.5rem+env(safe-area-inset-bottom))] md:bottom-3'}`}><button className="flex min-h-11 flex-col items-center justify-center gap-1 px-2 text-[10px] text-dark-200" onClick={() => setAdding(true)}><Plus className="h-5 w-5"/>افزودن</button><button disabled={!selected.size} className="flex min-h-11 flex-col items-center justify-center gap-1 px-2 text-[10px] text-dark-200 disabled:opacity-30" onClick={playSelected}><Play className="h-5 w-5"/>پخش انتخاب‌ها</button><button disabled={!selected.size} className="flex min-h-11 flex-col items-center justify-center gap-1 px-2 text-[10px] text-dark-200 disabled:opacity-30" onClick={() => void saveSelectedOffline()}><DownloadCloud className="h-5 w-5"/>آفلاین</button><button className="flex min-h-11 flex-col items-center justify-center gap-1 px-2 text-[10px] text-dark-200" onClick={() => { navigator.clipboard?.writeText(window.location.href); addToast('پیوند پلی‌لیست کپی شد'); }}><Share2 className="h-5 w-5"/>اشتراک</button><button disabled={!selected.size} className="flex min-h-11 flex-col items-center justify-center gap-1 px-2 text-[10px] text-red-300 disabled:opacity-30" onClick={() => setDeleteScope('playlist')}><Trash2 className="h-5 w-5"/>حذف</button></div>}
        {createPortal(<SheetPresence>{menu && <div className="fixed inset-0 flex items-end bg-black/60 backdrop-blur-sm md:block md:bg-transparent md:backdrop-blur-0" style={{zIndex:2147483000}} onClick={() => setMenu(false)}><div ref={detailSheet} className="playlist-menu action-sheet max-h-[80dvh] w-full overflow-y-auto overscroll-contain rounded-t-3xl p-3 pb-[calc(.75rem+env(safe-area-inset-bottom))] md:hidden" onClick={event => event.stopPropagation()}>{detailMenuActions}</div><div data-playlist-detail-desktop-menu dir="rtl" className="playlist-menu fixed hidden max-h-[calc(100dvh-1rem)] w-64 overflow-y-auto overscroll-contain rounded-2xl p-1.5 md:block" style={(()=>{const edge=8;const anchor=detailMenuButtonRef.current?.getBoundingClientRect();const width=256;const top=Math.min((anchor?.bottom||64)+8,window.innerHeight-236-edge);const left=Math.max(edge,Math.min(anchor?.left||edge,window.innerWidth-width-112));return{top:Math.max(edge,top),left}})()} onClick={event=>event.stopPropagation()}>{detailMenuActions}</div></div>}</SheetPresence>,document.body)}
        {deleteScope&&<ModalShell title={deleteScope==='cabinet'?'حذف از کمد؟':'حذف از پلی‌لیست؟'} subtitle={deleteScope==='cabinet'?'فایل‌های انتخاب‌شده از کمد و همهٔ پلی‌لیست‌ها حذف می‌شوند.':'فایل‌های انتخاب‌شده در کمد باقی می‌مانند.'} danger onClose={()=>setDeleteScope(null)} zIndex={300}><div className="grid gap-2"><button disabled={deleteFiles.isPending||remove.isPending} onClick={()=>void deleteSelected()} className="btn-primary min-h-11 bg-red-600">تأیید حذف {selected.size.toLocaleString('fa-IR')} مورد</button>{deleteScope==='playlist'&&<button onClick={()=>setDeleteScope('cabinet')} className="btn-secondary min-h-11">حذف از کمد هم</button>}<button onClick={()=>setDeleteScope(null)} className="btn-secondary min-h-11">انصراف</button></div></ModalShell>}
        {trackToRemove && <ModalShell title="برداشتن ترک از پلی‌لیست؟" subtitle="فایل در کمد باقی می‌ماند." danger onClose={() => setTrackToRemove(null)} zIndex={330}
            footer={<><button type="button" className="btn-secondary" onClick={() => setTrackToRemove(null)}>لغو</button><button type="button" className="btn-secondary text-red-300 hover:bg-red-500/10" disabled={remove.isPending} onClick={async () => {
                try {
                    await remove.mutateAsync({ id, itemId: trackToRemove.id });
                    setTrackToRemove(null);
                    addToast('ترک از پلی‌لیست برداشته شد.');
                } catch {
                    addToast('برداشتن ترک انجام نشد. دوباره تلاش کن.','error');
                }
            }}>برداشتن از پلی‌لیست</button></>}>
            <p dir="auto" className="break-words text-right text-sm">{trackToRemove.file.file_name}</p>
        </ModalShell>}
        <SheetPresence>{confirmDelete&&<PlaylistDeleteConfirm name={playlist.name} pending={del.isPending} onClose={()=>setConfirmDelete(false)} onConfirm={()=>void confirmDetailDelete()}/>}</SheetPresence>
        <SheetPresence>{adding && <BulkAdd playlist={playlist} onClose={() => setAdding(false)}/>}</SheetPresence> {editing && <EditPlaylist playlist={playlist} close={() => setEditing(false)}/>}
    </div></>;
}

function TrackRow({ item, index, current, manage, selected, reorderDisabled, onToggle, onPlay, onLongPress, onRequestRemove }: { item: PlaylistItem; index:number; current: boolean; manage: boolean; selected: boolean; reorderDisabled: boolean; onToggle: () => void; onPlay: () => void; onLongPress: () => void; onRequestRemove?: () => void }) {
    const [trackMenu, setTrackMenu] = useState<HTMLButtonElement | null>(null);
    const addToast = useAppStore(state => state.addToast);
    const sortable = useSortable({ id: item.id, disabled: reorderDisabled }); const token = localStorage.getItem('access_token');
    const [thumbnailFailed, setThumbnailFailed] = useState(false);
    const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null); const suppressClick = useRef(false);
    const thumbnail = item.file.thumbnail_url ? `${item.file.thumbnail_url}${item.file.thumbnail_url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token || '')}` : null;
    const title = item.file.file_name.replace(/\.[^/.]+$/, '');
    const clearLongPress = () => { if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; } };
    const startLongPress = (event: React.PointerEvent) => { if (event.pointerType !== 'touch' || manage) return; suppressClick.current = false; longPressTimer.current = setTimeout(() => { suppressClick.current = true; onLongPress(); }, 500); };
    return <div dir="rtl" aria-current={current && !manage ? "true" : undefined} ref={sortable.setNodeRef} style={{ transform: CSS.Transform.toString(sortable.transform), transition: sortable.isDragging ? undefined : sortable.transition }} onContextMenu={event=>{event.preventDefault();if(!manage)onLongPress()}} onPointerDown={startLongPress} onPointerUp={clearLongPress} onPointerCancel={clearLongPress} onPointerLeave={clearLongPress} onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } manage ? onToggle() : onPlay(); }} className={`playlist-track group relative flex w-full max-w-full min-w-0 min-h-[68px] cursor-pointer items-center gap-2.5 overflow-hidden rounded-2xl border p-1.5 transition ${selected ? 'border-primary-400/30 bg-primary-500/[.09]' : 'border-transparent hover:bg-dark-800/60'} ${sortable.isDragging ? 'z-10 opacity-60 shadow-xl' : ''}`}>
        {manage ? <span className={`flex h-7 w-7 shrink-0 items-center justify-center selection-box border ${selected ? 'border-primary-400 bg-primary-500 text-white' : 'border-white/20 text-transparent'}`}><Check className="h-4 w-4"/></span> : <span className="w-6 shrink-0 text-center text-xs tabular-nums text-dark-400">{current ? <AudioLines className="mx-auto h-4 w-4 text-primary-300" aria-label="ترک فعلی"/> : (index+1).toLocaleString('fa-IR')}</span>}
        <span className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-primary-500/20 via-dark-800 to-pink-500/15 text-primary-200">{thumbnail && !thumbnailFailed ? <CoverImage loading="lazy" decoding="async" src={thumbnail} style={{ imageRendering: 'auto' }} alt="" className="h-full w-full object-cover" onError={() => setThumbnailFailed(true)}/> : item.file.file_type === 'video' ? <Film className="h-6 w-6"/> : <Music className="h-6 w-6"/>}{!manage && <span aria-hidden="true" className="pointer-events-none absolute inset-0 hidden place-items-center bg-black/55 text-white opacity-0 transition-opacity motion-reduce:transition-none md:grid md:group-hover:opacity-100 md:group-focus-within:opacity-100"><Play className="h-5 w-5 fill-current"/></span>}</span>
        <span data-playlist-track-info dir="rtl" className="min-w-0 max-w-full flex-1 overflow-hidden text-right"><button type="button" aria-label={manage ? `انتخاب ${title}` : `پخش ${title}`} aria-pressed={manage ? selected : undefined} className="block max-w-full truncate text-right text-sm font-semibold text-white after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary-400"><bdi dir="auto">{title}</bdi></button>{(item.file.duration||0)>0&&<span dir="ltr" className="mt-1 block text-right text-[11px] text-dark-400 md:hidden">{formatDuration(item.file.duration)}</span>}</span>
        <bdi dir="ltr" className="hidden w-16 shrink-0 text-center text-xs tabular-nums text-dark-300 md:inline-block">{formatDuration(item.file.duration) || '—'}</bdi>
        {manage ? <button ref={sortable.setActivatorNodeRef} {...sortable.attributes} {...sortable.listeners} disabled={reorderDisabled} onClick={event => event.stopPropagation()} className="relative z-10 flex h-11 w-9 shrink-0 touch-none items-center justify-center rounded-xl text-dark-500 hover:bg-white/[.05] hover:text-dark-200 disabled:opacity-40" aria-label={`جابه‌جایی ${title}`} title={reorderDisabled ? 'جابه‌جایی در دسترس نیست' : 'جابه‌جایی با کشیدن یا با صفحه‌کلید'}><GripVertical className="h-5 w-5"/></button> : <>
            <button type="button" className="btn-icon relative z-10 flex h-11 w-10 shrink-0" aria-label={`گزینه‌های ${title}`} aria-haspopup="dialog" aria-expanded={Boolean(trackMenu)} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); setTrackMenu(trackMenu ? null : event.currentTarget); }}><MoreVertical className="h-4 w-4"/></button>
        </>}
        {trackMenu && !manage && <CabinetPopover compact anchor={trackMenu} label={`گزینه‌های ${title}`} onClose={() => setTrackMenu(null)}>
            <button type="button" className="context-menu-item w-full" onClick={() => { setTrackMenu(null); onPlay(); }}><Play className="h-4 w-4"/>پخش</button>
            <button type="button" className="context-menu-item w-full" onClick={async () => {
                setTrackMenu(null);
                try { await saveFileOffline(item.file); addToast('ترک برای پخش آفلاین ذخیره شد.'); }
                catch { addToast('ذخیره آفلاین انجام نشد.','error'); }
            }}><DownloadCloud className="h-4 w-4"/>ذخیره آفلاین</button>
            {onRequestRemove && <div className="mt-1 border-t border-white/[.08] pt-1"><button type="button" className="context-menu-item w-full text-red-300 hover:bg-red-500/10 hover:text-red-200" onClick={() => { setTrackMenu(null); onRequestRemove(); }}><Trash2 className="h-4 w-4"/>برداشتن از پلی‌لیست</button></div>}
        </CabinetPopover>}
    </div>;
}

function FeaturedPicker({playlists,initial,close,save}:{playlists:PlaylistSummary[];initial:number[];close:()=>void;save:(ids:number[]|null)=>void}){
    const [ids,setIds]=useState(initial);
    const ordered=[...ids.flatMap(id=>playlists.filter(item=>item.id===id)),...playlists.filter(item=>!ids.includes(item.id)&&item.item_count)];
    return <ModalShell title="کاورهای بالای پلی‌لیست‌ها" subtitle="تا سه مورد برای این دستگاه انتخاب کن. با برداشتن همه، این بخش پنهان می‌شود." onClose={close} zIndex={320}
        footer={<><button className="btn-primary" onClick={()=>save(ids)}>ذخیره</button><button className="btn-secondary" onClick={()=>save(null)}>تازه‌ترین‌ها</button></>}>
        {ordered.map((item,index)=>{
            const selected=ids.includes(item.id);
            return <div key={item.id} className="flex items-center gap-2 border-b border-white/[.06] py-2">
                <label className="flex min-w-0 flex-1 items-center gap-3">
                    <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary-500" checked={selected} disabled={!selected&&ids.length===3}
                        onChange={()=>setIds(selected?ids.filter(id=>id!==item.id):[...ids,item.id])}/>
                    <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg"><PlaylistCollage square urls={item.cover_urls} customUrl={item.cover_file_id?item.cover_url:null}/></span>
                    <bdi className="truncate text-sm">{item.name}</bdi>
                </label>
                {selected&&<>
                    <button className="btn-icon disabled:opacity-25" aria-label={'بالا بردن '+item.name} disabled={!index} onClick={()=>setIds(arrayMove(ids,index,index-1))}><ArrowUp size={17}/></button>
                    <button className="btn-icon disabled:opacity-25" aria-label={'پایین بردن '+item.name} disabled={index===ids.length-1} onClick={()=>setIds(arrayMove(ids,index,index+1))}><ArrowDown size={17}/></button>
                </>}
            </div>;
        })}
    </ModalShell>;
}

function BulkAdd({playlist,onClose}:{playlist:Playlist;onClose:()=>void}){
    const [query,setQuery]=useState('');
    const [folder,setFolder]=useState<number|null>(null);
    const [kind,setKind]=useState<Kind>('all');
    const [page,setPage]=useState(1);
    const [selected,setSelected]=useState<Set<number>>(new Set());
    const {data,isLoading,isError,refetch}=usePickerFiles(folder??undefined,kind==='all'?'audio,video':kind,query.trim()||undefined,page,'name:asc',false,false,false,false,folder===null);
    const {data:folders=[]}=useFolderTree();
    const options=useMemo(()=>{
        const result:Array<{value:number|null;label:string}>=[{value:null,label:'همهٔ کشوها'}];
        function visit(items:Folder[],prefix=''){
            items.forEach(item=>{
                result.push({value:item.id,label:prefix+item.name});
                if(item.children)visit(item.children,prefix+item.name+' / ');
            });
        }
        visit(folders);
        return result;
    },[folders]);
    const add=useAddPlaylistItems();
    const existing=new Set(playlist.items.map(item=>item.file.id));
    const visible=(data?.files||[]).filter(file=>file.file_type==='audio'||file.file_type==='video');
    const available=visible.filter(file=>!existing.has(file.id));
    const all=available.length>0&&available.every(file=>selected.has(file.id));
    const pages=data?Math.ceil(data.total/data.per_page):0;
    const toggle=(ids:number[],remove:boolean)=>setSelected(previous=>{
        const next=new Set(previous);
        ids.forEach(id=>remove?next.delete(id):next.add(id));
        return next;
    });
    return <ModalShell title="افزودن به پلی‌لیست" subtitle={playlist.name} zIndex={320} width="lg" fitVisualViewport onClose={onClose}
        footer={<button className="btn-primary w-full" disabled={!selected.size||add.isPending} onClick={()=>{
            add.mutate({id:playlist.id,fileIds:[...selected],allowDuplicates:false},{onSuccess:()=>{
                useAppStore.getState().addToast('فایل‌ها به پلی‌لیست اضافه شدند.');onClose();
            }});
        }}>{add.isPending?'در حال افزودن…':'افزودن '+selected.size.toLocaleString('fa-IR')+' مورد'}</button>}>
        <div className="flex flex-col gap-2 sm:flex-row">
            <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl bg-dark-800 px-3 focus-within:ring-1 focus-within:ring-primary-400">
                <Search size={17} className="text-dark-300"/>
                <input type="search" className="chat-input min-w-0 flex-1 text-sm" aria-label="جست‌وجوی فایل" placeholder="جست‌وجوی آهنگ یا ویدیو…" value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}}/>
            </label>
            <CustomSelect searchable className="min-w-0 sm:w-52" ariaLabel="کشوی فایل‌ها" value={folder} options={options} onChange={id=>{setFolder(id);setPage(1)}}/>
        </div>
        <div className="mt-3 flex items-center gap-1 border-b border-white/10 pb-2 text-sm">
            {([['all','همه'],['audio','صدا'],['video','ویدیو']] as const).map(([value,label])=>
                <button key={value} aria-pressed={kind===value} className="min-h-10 rounded-xl px-3 aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200" onClick={()=>{setKind(value);setPage(1)}}>{label}</button>)}
            <button className="mr-auto text-xs text-primary-200 disabled:opacity-40" disabled={!available.length} onClick={()=>toggle(available.map(file=>file.id),all)}>{all?'لغو انتخاب صفحه':'انتخاب صفحه'}</button>
        </div>
        {add.isError&&<p role="alert" className="py-2 text-sm text-red-300">افزودن انجام نشد. دوباره تلاش کن.</p>}
        {isLoading?<LoadingState/>:isError?<button className="btn-secondary mt-3" onClick={()=>void refetch()}>تلاش دوباره</button>:!visible.length?<p className="py-8 text-center text-sm text-dark-300">فایلی پیدا نشد.</p>:
            visible.map(file=>{
                const added=existing.has(file.id),checked=selected.has(file.id);
                const Icon=file.file_type==='video'?Film:Music;
                return <label key={file.id} className="flex min-h-16 cursor-pointer items-center gap-3 rounded-xl px-2 has-[:checked]:bg-primary-500/10 has-[:disabled]:opacity-60">
                    <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary-500" disabled={added||add.isPending} checked={checked} onChange={()=>toggle([file.id],checked)}/>
                    <span className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-dark-800 text-primary-200">
                        {file.thumbnail_url?<PlaylistCoverTile className="h-full w-full" src={chatUrl(file.thumbnail_url)!}/>:<Icon size={20}/>}
                    </span>
                    <span className="min-w-0 flex-1"><bdi className="block truncate text-right text-sm">{file.file_name}</bdi>
                        <small className="text-dark-300">{added?'قبلاً افزوده شده':file.artist||formatFileSize(file.file_size)}</small>
                    </span>
                    <bdi dir="ltr" className="text-xs text-dark-300">{formatDuration(file.duration)}</bdi>
                </label>;
            })}
        {pages>1&&<div className="flex items-center justify-center gap-4 py-3 text-sm">
            <button className="btn-secondary" disabled={page===1} onClick={()=>setPage(page-1)}>قبلی</button>
            <span className="item-counter">{page.toLocaleString('fa-IR')} از {pages.toLocaleString('fa-IR')}</span>
            <button className="btn-secondary" disabled={page>=pages} onClick={()=>setPage(page+1)}>بعدی</button>
        </div>}
    </ModalShell>;
}

function PlaylistCoverChoices({ selectedId, onChoose }: { selectedId: number | null; onChoose: (id: number, url: string) => void }) {
    const { data } = useFiles(null, 'image', undefined, 1, 'created:desc', false, true);
    return <div className="mt-3 grid max-h-52 grid-cols-3 gap-2 overflow-y-auto rounded-2xl bg-dark-950/60 p-2 sm:grid-cols-5">{(data?.files || []).map(file => {const url=`${file.stream_url}${file.stream_url.includes('?') ? '&' : '?'}token=${encodeURIComponent(localStorage.getItem('access_token') || '')}`;return <button type="button" key={file.id} onClick={() => onChoose(file.id,url)} className={`overflow-hidden rounded-xl border ${selectedId === file.id ? 'border-primary-400 ring-2 ring-primary-500/30' : 'border-white/10'}`}><img loading="lazy" decoding="async" src={url} className="aspect-square w-full object-cover"/><span className="block truncate px-1 py-1 text-[10px]">{file.file_name}</span></button>})}{!data?.files.length&&<p className="col-span-full py-5 text-center text-xs text-dark-400">هنوز عکسی در کمد نداری.</p>}</div>;
}

function EditPlaylist({ playlist, close }: { playlist: Playlist; close: () => void }) {
    const update=useUpdatePlaylist(); const {addToast}=useAppStore();
    return <PlaylistEditor title="ویرایش پلی‌لیست" initialName={playlist.name} initialDescription={playlist.description||''} playlist={playlist} onClose={close} onSave={async(name,description,cover_file_id,cover_media_ids)=>{close();addToast('ذخیره تغییرات در پس‌زمینه شروع شد.','info');try{await update.mutateAsync({id:playlist.id,name,description,cover_file_id,cover_media_ids});addToast('تغییرات پلی‌لیست ذخیره شد.')}catch(error:any){addToast(error?.response?.data?.detail||'ویرایش پلی‌لیست انجام نشد.','error')}}}/>;
}
function PlaylistEditor({ title, initialName='', initialDescription='', playlist, onClose, onSave }: { title:string; initialName?:string; initialDescription?:string; playlist?: Playlist | PlaylistSummary; onClose:()=>void; onSave:PlaylistEditorSave }) {
    const [name,setName]=useState(initialName);
    const [description,setDescription]=useState(initialDescription);
    const [saving,setSaving]=useState(false);
    const [coverId,setCoverId]=useState<number|null>(playlist?.cover_file_id??null);
    const [coverPreview,setCoverPreview]=useState(playlist?.cover_file_id?playlist.cover_url||'':'');
    const [showCovers,setShowCovers]=useState(false);
    const [manualCovers,setManualCovers]=useState(Boolean(playlist?.cover_is_manual));
    const [coverMediaIds,setCoverMediaIds]=useState<number[]>(playlist?.cover_media_ids||[]);
    const [coverSelectionTouched,setCoverSelectionTouched]=useState(false);
    const {data:loadedPlaylist}=usePlaylist(playlist?.id??null);
    const fullPlaylist=playlist&&'items' in playlist?playlist:loadedPlaylist;
    const coverItems=useMemo(()=>Array.from(new Map((fullPlaylist?.items||[]).filter(item=>item.file.thumbnail_url).map(item=>[item.file.id,item.file])).values()),[fullPlaylist?.items]);
    const token=localStorage.getItem('access_token')||'';
    const auth=(url:string)=>`${url}${url.includes('?')?'&':'?'}token=${encodeURIComponent(token)}`;
    const selectedCoverUrls=coverMediaIds.map(id=>coverItems.find(file=>file.id===id)?.thumbnail_url).filter((url):url is string=>Boolean(url));
    const collageUrls=selectedCoverUrls.length?selectedCoverUrls:playlist?.cover_urls||[];
    const upload=useUploadFile(); const {addToast}=useAppStore();
    const toggleMediaCover=(id:number)=>{
        setManualCovers(true);setCoverSelectionTouched(true);setCoverId(null);
        setCoverMediaIds(previous=>previous.includes(id)?previous.length>1?previous.filter(value=>value!==id):previous:previous.length<4?[...previous,id]:previous);
    };
    const useAutomaticCovers=()=>{setManualCovers(false);setCoverSelectionTouched(true);setCoverId(null);setCoverMediaIds(coverItems.slice(0,4).map(file=>file.id))};
    const uploadCover=async(event:React.ChangeEvent<HTMLInputElement>)=>{const file=event.target.files?.[0];event.target.value='';if(!file||!file.type.startsWith('image/'))return;try{const result=await upload.mutateAsync({file,folderId:null});setCoverId(result.id);setCoverPreview(auth(result.stream_url));addToast('عکس آپلود شد؛ برای اعمال تغییرات ذخیره کن.')}catch(error:any){addToast(error?.response?.data?.detail||'آپلود عکس انجام نشد.','error')}};
    return <div className="fixed inset-0 z-[170] flex items-center justify-center bg-black/70 p-4" onClick={onClose}><form className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-white/10 bg-dark-900 p-5 shadow-2xl sm:p-6" onClick={e=>e.stopPropagation()} onSubmit={async e=>{e.preventDefault();if(!name.trim()||coverId===null&&manualCovers&&coverSelectionTouched&&!coverMediaIds.length)return;setSaving(true);try{await onSave(name.trim(),description.trim(),playlist&&coverId,playlist&&coverSelectionTouched?(manualCovers?coverMediaIds.length?coverMediaIds:undefined:null):undefined)}finally{setSaving(false)}}}>
        <div className="flex items-center justify-between"><div><h2 className="text-lg font-bold">{title}</h2><p className="mt-1 text-xs text-dark-400">نام و ظاهر این پلی‌لیست را تنظیم کن.</p></div><button type="button" className="btn-icon" onClick={onClose} aria-label="بستن"><X className="h-5 w-5"/></button></div>
        {playlist&&<section className="mt-5 rounded-2xl border border-white/[.07] bg-dark-950/40 p-3 sm:p-4">
            <div className="flex items-center gap-3"><span className="h-20 w-20 shrink-0 overflow-hidden rounded-xl bg-dark-800">{coverId!==null&&coverPreview?<img src={coverPreview} className="h-full w-full object-cover" alt="کاور تکی"/>:<PlaylistCollage urls={collageUrls} square/>}</span><div className="min-w-0 flex-1"><strong className="block text-sm">کاور پلی‌لیست</strong><p className="mt-1 text-xs leading-5 text-dark-400">چهار کاور دلخواه از آهنگ‌ها و ویدیوهای این پلی‌لیست انتخاب کن. ترتیب پخش روی کاور اثر نمی‌گذارد.</p></div></div>
            <div className="mt-4 grid grid-cols-2 gap-2"><button type="button" onClick={useAutomaticCovers} className={`min-h-10 rounded-xl border px-3 text-xs ${!manualCovers&&coverId===null?'border-primary-400/50 bg-primary-500/15 text-primary-200':'border-white/10 text-dark-300'}`}>انتخاب خودکار</button><button type="button" onClick={()=>{setManualCovers(true);setCoverSelectionTouched(true);setCoverId(null);if(!coverMediaIds.length)setCoverMediaIds(coverItems.slice(0,4).map(file=>file.id))}} className={`min-h-10 rounded-xl border px-3 text-xs ${manualCovers&&coverId===null?'border-primary-400/50 bg-primary-500/15 text-primary-200':'border-white/10 text-dark-300'}`}>انتخاب دستی کاورها</button></div>
            {manualCovers&&<div className="mt-3"><p className="mb-2 text-xs text-dark-400">{coverMediaIds.length.toLocaleString('fa-IR')} از ۴ کاور انتخاب شده</p>
                {coverMediaIds.map((id,index)=><div className="flex items-center gap-2 py-1" key={id}>
                    <span className="text-sm text-primary-200">{(index+1).toLocaleString('fa-IR')}</span>
                    <bdi className="min-w-0 flex-1 truncate text-sm">{coverItems.find(f=>f.id===id)?.file_name}</bdi>
                    {([-1,1] as const).map(step=><button key={step} type="button" className="btn-icon disabled:opacity-25" disabled={index+step<0||index+step>=coverMediaIds.length} aria-label={step===1?'کاور بعدی':'کاور قبلی'} onClick={()=>{setCoverSelectionTouched(true);setCoverMediaIds(arrayMove(coverMediaIds,index,index+step))}}>{step===1?<ArrowDown size={16}/>:<ArrowUp size={16}/>}</button>)}
                </div>)}
                <div className="grid max-h-56 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">{coverItems.map(file=>{const number=coverMediaIds.indexOf(file.id);return <button type="button" key={file.id} onClick={()=>toggleMediaCover(file.id)} disabled={number<0&&coverMediaIds.length>=4} className={`relative overflow-hidden rounded-xl border text-right disabled:opacity-40 ${number>=0?'border-primary-400 ring-2 ring-primary-500/25':'border-white/10'}`}><img src={auth(file.thumbnail_url!)} alt="" loading="lazy" className="aspect-square w-full object-cover"/><span dir="auto" className="block truncate px-1.5 py-1 text-[10px]">{file.file_name}</span>{number>=0&&<span className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-primary-500 text-xs font-bold text-white">{(number+1).toLocaleString('fa-IR')}</span>}</button>})}</div>{!coverItems.length&&<p className="py-4 text-center text-xs text-dark-500">کاور فایل‌های پلی‌لیست در حال بارگذاری است یا هنوز فایلی با کاور ندارد.</p>}</div>}
            <div className="mt-4 border-t border-white/[.07] pt-3"><p className="text-xs font-semibold text-dark-300">یا یک عکس تکی بگذار</p><div className="mt-2 flex flex-wrap gap-2"><button type="button" className="btn-secondary px-3 py-2 text-xs" onClick={()=>setShowCovers(value=>!value)}>{showCovers?'بستن عکس‌ها':'انتخاب از کمد'}</button><label className="btn-secondary flex cursor-pointer items-center gap-1 px-3 py-2 text-xs"><Upload className="h-4 w-4"/>{upload.isPending?'در حال آپلود…':'آپلود عکس'}<input type="file" accept="image/*" className="hidden" disabled={upload.isPending} onChange={event=>void uploadCover(event)}/></label>{coverId!==null&&<button type="button" className="rounded-xl px-3 py-2 text-xs text-dark-400 hover:bg-white/[.05]" onClick={()=>{setCoverId(null);setCoverPreview('')}}>حذف عکس تکی</button>}</div>{showCovers&&<PlaylistCoverChoices selectedId={coverId} onChoose={(id,url)=>{setCoverId(id);setCoverPreview(url);setShowCovers(false)}}/>}</div>
        </section>}
        <label className="mt-5 block text-xs font-semibold text-dark-300">نام پلی‌لیست<input autoFocus maxLength={255} className="input mt-2 w-full" placeholder="نام پلی‌لیست" value={name} onChange={e=>setName(e.target.value)}/></label><label className="mt-4 block text-xs font-semibold text-dark-300">توضیحات<AutoTextarea maxLength={1024} className="input mt-2 min-h-24 w-full" placeholder="توضیحات (اختیاری)" value={description} onChange={e=>setDescription(e.target.value)}/></label><button disabled={saving||upload.isPending||!name.trim()||coverId===null&&manualCovers&&coverSelectionTouched&&!coverMediaIds.length} className="btn-primary mt-5 flex w-full items-center justify-center gap-2 disabled:opacity-50"><Save className="h-4 w-4"/>{saving?'در حال ذخیره…':'ذخیره تغییرات'}</button>
    </form></div>;
}
