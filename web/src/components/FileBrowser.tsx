import { recordTime } from '../lib/timing';
import { collectFileIds } from '../lib/librarySelection';
import { roomsEnabled } from '../lib/features';
import GuideOffer from './GuideOffer';
import SectionGuide from './SectionGuide';
import { AutoTextarea } from './AutoTextarea';
import { constrainedNetwork } from '../lib/networkQuality';
import {rootDefault} from '../lib/visualDefaults';
import OpenModeActions from './OpenModeActions';
import SheetPresence from './SheetPresence';
import { ControlHint } from './ContextualTooltip';
import { Check, CheckSquare } from './Checks';
import { useCardDisplayPreferences } from '../lib/cardDisplay';
import FileTypePill from './FileTypePill';
import { useFilterSlide } from './useFilterSlide';
import DeliveryTargetPicker from './DeliveryTargetPicker';
import KashoobUpload from './KashoobUpload';
import { type PackSummary, useCurrentUser } from '../lib/api';
import { useVisualViewport } from '../lib/useVisualViewport';
import { MessagesSquare as ChatIcon, UsersRound } from 'lucide-react';
import { useAppearance } from '../lib/appearance';
import PasswordInput from './PasswordInput';
import CabinetPopover from './CabinetPopover';
/**
 * Main FileBrowser component - the core of the web interface
 */
import { lazy, Suspense, useLayoutEffect, useEffect, useCallback, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Folder as FolderIcon, Grid, Grid3X3, LayoutGrid, List, Search, ChevronRight, Home, Clipboard, ArrowUp, Film, Music, Image as ImageIcon, FileText, StickyNote, FolderInput, Trash2, Pencil, X, Boxes, ArrowDown, ArrowDownUp, Plus, Square, ListChecks, ListPlus, Upload, Star, RefreshCw, Link2, DownloadCloud, Download, Send, Eye, EyeOff, Minus, Play, Tags, Cloud, FileAudio, Sparkles, Combine, MoreVertical, UploadCloud } from 'lucide-react';
import { api, useFiles, useFolders, useFolderTree, useUpdateFile, useUpdateFolder, useDeleteFolder, useDeleteFiles, useMoveFiles, TelegramFile, Folder, Pack, useActivityFeed, useDeleteFolders, useMoveFolders, canPreviewText, SortCriterion, SortField, serializeSort, useBatchUpdateFiles, BatchFileEdit, useUploadFile, useImportLink, useTagSettings, useUnlockVault, useWorkspaces, sendFilesToTelegram, useTTSJobs, useSTTJobs, SavedFilter, useSavedFilters, useUpdateSavedFilters, usePacks, useExpandSmartSearch, formatFileSize, LibraryChangeDetail, useDeletePack, useUpdatePack, useAccountPreferences } from '../lib/api';
import { useAppStore } from '../lib/store';
import { cacheAllTextNotes, queueOfflineText, saveFileOffline, savePackOffline } from '../lib/offline';
import FileCard, { LibraryCards } from './FileCard';
import EmbeddedImageStrip from './EmbeddedImageStrip';
import FolderCard from './FolderCard';
import NewFolderModal from './NewFolderModal';
import MoveFileModal from './MoveFileModal';
import DeleteConfirmModal from './DeleteConfirmModal';
import RenameModal from './RenameModal';
import BatchEditModal from './BatchEditModal';
import Sidebar from './Sidebar';
import QuickAppearanceMenu from './QuickAppearanceMenu';
import Toasts from './Toasts';
import CustomSelect from './CustomSelect';

import { publishLocalTransfer } from '../lib/transfers';
import { folderTreeLabel } from '../lib/folderTreeLabel';
import PackCard from './PackCard';
import { EmptyState, LoadingState } from './StatePanel';
import { useConnectivity } from '../lib/connectivity';
import { useShallow } from 'zustand/react/shallow';
import { classifyImportUrl, extractImportUrls, mergeImportStatuses, visibleImportStatuses, type ImportMetadata, type ImportPlatform, type ImportQuality, type ImportStatus } from '../lib/importQueue';
import ImportQueuePanel, { type ImportPanelMode } from './ImportQueuePanel';
import UploadProgressPanel, { type UploadPanelMode, type UploadProgress } from './UploadProgressPanel';
import { defaultTransferPanelMode } from '../lib/transferPanelPreference';
import YouTubeQualityPicker from './YouTubeQualityPicker';
import AddToolsMenu from './AddToolsMenu';
import {shortcutAction} from '../lib/keyboardShortcuts';
import { downloadFileToDevice } from '../lib/deviceDownload';

// Heavy sections are downloaded only when the user opens them. Vite still
// precaches the resulting chunks in the service worker, so they remain
// available after the first successful online load.
const SettingsPage = lazy(() => import('./SettingsPage'));
const LazyMarkdownContent = lazy(() => import('./MarkdownContent'));
const PlaylistBrowser = lazy(() => import('./PlaylistBrowser'));
const DownloadsPage = lazy(() => import('./DownloadsPage'));
const RoomsPage = lazy(() => import('./RoomsPage'));
const CreatePackModal = lazy(() => import('./PackModal').then(module => ({ default: module.CreatePackModal })));
const DrawerChat = lazy(()=>import('./DrawerChat'));
const PackViewer = lazy(() => import('./PackModal').then(module => ({ default: module.PackViewer })));
const DescriptionModal = lazy(() => import('./DescriptionModal'));

function SectionFallback() {
    return <LoadingState className="mx-auto mt-6 max-w-5xl" label="در حال باز کردن بخش…" />;
}

function MarkdownContent({content}:{content:string}) {
    return <Suspense fallback={<SectionFallback/>}><LazyMarkdownContent content={content}/></Suspense>;
}
const sortLabels: Record<SortField, string> = {
    name: 'نام', type: 'نوع', size: 'حجم', duration: 'مدت',
    created: 'تاریخ آپلود', updated: 'تاریخ ویرایش', count: 'تعداد فایل‌های کشو',
};

type DriveEntry={id:string;name:string;mimeType:string;size?:string;modifiedTime?:string;thumbnailLink?:string};
type DriveViewMode='list'|'grid'|'dense';
type DriveTypeFilter='all'|'folder'|'image'|'video'|'audio'|'document';
type DriveSort='name'|'modified'|'size'|'type';
const driveEntryKind=(entry:DriveEntry):DriveTypeFilter=>entry.mimeType==='application/vnd.google-apps.folder'?'folder':entry.mimeType.startsWith('image/')?'image':entry.mimeType.startsWith('video/')?'video':entry.mimeType.startsWith('audio/')?'audio':'document';
const driveKindLabel:Record<DriveTypeFilter,string>={all:'همه',folder:'کشو',image:'عکس',video:'ویدیو',audio:'صدا',document:'سند و فایل'};
type DriveAccount={email:string;mode:'full'|'picker'};
type DriveConnection={
    configured:boolean; full_configured:boolean; picker_configured:boolean;
    connected:boolean; can_upload?:boolean; email?:string|null; mode?:'full'|'picker'|null; accounts?:DriveAccount[];
};
let googlePickerLoader:Promise<void>|null=null;
const loadGooglePicker=()=>{
    if((window as any).google?.picker)return Promise.resolve();
    if(googlePickerLoader)return googlePickerLoader;
    googlePickerLoader=new Promise<void>((resolve,reject)=>{
        const ready=()=>{
            const gapi=(window as any).gapi;
            if(!gapi){reject(new Error('Google API unavailable'));return}
            gapi.load('picker',{callback:resolve,onerror:()=>reject(new Error('Google Picker unavailable'))});
        };
        const existing=document.querySelector<HTMLScriptElement>('script[data-komod-google-picker]');
        if(existing){if((window as any).gapi)ready();else existing.addEventListener('load',ready,{once:true});return}
        const script=document.createElement('script');script.src='https://apis.google.com/js/api.js';script.async=true;script.dataset.komodGooglePicker='true';script.onload=ready;script.onerror=()=>reject(new Error('Google API load failed'));document.head.appendChild(script);
    });
    return googlePickerLoader;
};

const emptyPacks: PackSummary[] = [];

function SelectionRectangle() {
    const selectionBox = useAppStore(state=>state.selectionBox);
    if (!selectionBox?.active) return null;
    return (
        <div
            className="absolute bg-primary-500/10 border border-primary-500/30 pointer-events-none rounded sm z-50 backdrop-blur-[1px]"
            style={{
                left: Math.min(selectionBox.x1, selectionBox.x2),
                top: Math.min(selectionBox.y1, selectionBox.y2),
                width: Math.abs(selectionBox.x1 - selectionBox.x2),
                height: Math.abs(selectionBox.y1 - selectionBox.y2),
            }}
        />
    );
}

export default function FileBrowser() {
    const readOnlyWorkspace = Boolean(localStorage.getItem('komod-active-workspace')) && localStorage.getItem('komod-active-workspace-permission') === 'read';
    const activeWorkspaceId = Number(localStorage.getItem('komod-active-workspace') || 0);
    const [backgroundReady, setBackgroundReady] = useState(false);
    useEffect(() => {
        // Let first paint and the visible library requests take priority.
        const timer = window.setTimeout(() => setBackgroundReady(true), constrainedNetwork() ? 6500 : 1200);
        return () => window.clearTimeout(timer);
    }, []);
    const [replay, setReplay] = useState<string | null>(null);
    const {
        currentFolderId,
        setCurrentFolderId,
        breadcrumbs,
        setBreadcrumbs,
        selectedFileIds,
        selectFile,
        selectedFolderIds,
        selectFolder,
        clearSelection,
        selectAll,
        viewMode,
        setViewMode,
        previewFile,
        isPlayerMinimized,
        setPreviewFile,
        setContentPreviewFile,
        showNewFolder,
        setShowNewFolder,
        moveItems,
        setMoveItems,
        deleteConfirm,
        setDeleteConfirm,
        searchQuery,
        setSearchQuery,
        fileTypeFilter,
        setFileTypeFilter,
        renameFile,
        setRenameFile,
        renameFolder,
        setRenameFolder,
        descriptionItem,
        setDescriptionItem,
        clipboard,
        setClipboard,
        setSelectionBox,
        activeSection,
        setActiveSection,
        addToast,
        setSelectedFiles,
        setPlaylistFiles,
        startQueue
    } = useAppStore(useShallow(state=>({
        currentFolderId:state.currentFolderId,setCurrentFolderId:state.setCurrentFolderId,breadcrumbs:state.breadcrumbs,setBreadcrumbs:state.setBreadcrumbs,
        selectedFileIds:state.selectedFileIds,selectFile:state.selectFile,selectedFolderIds:state.selectedFolderIds,selectFolder:state.selectFolder,clearSelection:state.clearSelection,selectAll:state.selectAll,
        viewMode:state.viewMode,setViewMode:state.setViewMode,previewFile:state.previewFile,isPlayerMinimized:state.isPlayerMinimized,setPreviewFile:state.setPreviewFile,setContentPreviewFile:state.setContentPreviewFile,
        showNewFolder:state.showNewFolder,setShowNewFolder:state.setShowNewFolder,moveItems:state.moveItems,setMoveItems:state.setMoveItems,deleteConfirm:state.deleteConfirm,setDeleteConfirm:state.setDeleteConfirm,
        searchQuery:state.searchQuery,setSearchQuery:state.setSearchQuery,fileTypeFilter:state.fileTypeFilter,setFileTypeFilter:state.setFileTypeFilter,renameFile:state.renameFile,setRenameFile:state.setRenameFile,
        renameFolder:state.renameFolder,setRenameFolder:state.setRenameFolder,descriptionItem:state.descriptionItem,setDescriptionItem:state.setDescriptionItem,clipboard:state.clipboard,setClipboard:state.setClipboard,
        setSelectionBox:state.setSelectionBox,activeSection:state.activeSection,setActiveSection:state.setActiveSection,addToast:state.addToast,setSelectedFiles:state.setSelectedFiles,
        setPlaylistFiles:state.setPlaylistFiles,startQueue:state.startQueue,
    })));
    const settingsViewport = useVisualViewport(activeSection==='settings');
    const settingsView = useAppearance(state=>state.settingsView);
    const inTransferCenter = activeSection==='settings' && settingsView==='transfers';
    const {data:workspaces=[]} = useWorkspaces(Boolean(activeWorkspaceId));
    const replayHere = (replay === 'menus' || replay === 'start' ? 'files' : replay) === activeSection ? replay : null;
    useEffect(() => { if (!replayHere) setReplay(null); }, [activeSection, replayHere]);
    const activeSharedWorkspace = activeWorkspaceId ? workspaces.find(space=>space.user_id===activeWorkspaceId) : undefined;
    useEffect(()=>{
        if(localStorage.getItem('komod-open-settings-after-login')!=='1') return;
        localStorage.removeItem('komod-open-settings-after-login');
        setActiveSection('settings');
    },[setActiveSection]);
    useEffect(()=>{
        const path=window.location.pathname;
        const target=activeSection==='settings'?'/settings':activeSection==='activity'?'/activity':null;
        if(target&&path!==target&&!(activeSection==='settings'&&path.startsWith('/studio'))) {
            window.history.replaceState(window.history.state,'',`${target}${activeSection==='settings'?window.location.search:''}`);
        }
    },[activeSection]);
    useEffect(()=>{
        const syncSection=()=>{
            const path=window.location.pathname;
            const section=path.startsWith('/playlist')?'playlists':roomsEnabled&&path.startsWith('/rooms')?'rooms':path.startsWith('/downloads')?'downloads':path.startsWith('/settings')||path.startsWith('/studio')?'settings':path.startsWith('/activity')?'activity':'files';
            if(useAppStore.getState().activeSection!==section)setActiveSection(section);
        };
        window.addEventListener('popstate',syncSection);
        return()=>window.removeEventListener('popstate',syncSection);
    },[setActiveSection]);

    // Pagination state
    const [requestedPage, setPage] = useState(1);
    const [allFiles, setAllFiles] = useState<TelegramFile[]>([]);
    const [mobileSearch,setMobileSearch]=useState(false);
    const searchTrigger=useRef<HTMLButtonElement>(null);
    const searchInput=useRef<HTMLInputElement>(null);
    const closeMobileSearch=()=>{
        setSearchQuery('');
        setActiveSavedFilterId(null);
        setMobileSearch(false);
        requestAnimationFrame(()=>searchTrigger.current?.focus());
    };
    const [showSort, setShowSort] = useState(false);
    const sortButtonRef = useRef<HTMLButtonElement>(null);
    const [desktopMore, setDesktopMore] = useState<HTMLElement | null>(null);
    useEffect(() => { if (activeSection !== 'files') setDesktopMore(null); }, [activeSection]);
    const [showBatchEdit, setShowBatchEdit] = useState(false);
    const [showCreatePack, setShowCreatePack] = useState(false);
    const [showCombineTexts,setShowCombineTexts]=useState(false);
    const [combineTitle,setCombineTitle]=useState('متن ترکیبی');
    const [combineSeparator,setCombineSeparator]=useState<'line'|'blank'|'none'>('line');
    const [combineIncludeNames,setCombineIncludeNames]=useState(true);
    const [packFileIds,setPackFileIds]=useState<number[]>([]);
    const [drawerChat,setDrawerChat]=useState(false);
    const [editOnOpen,setEditOnOpen]=useState(false);
    const [openPackId, setOpenPackId] = useState<number|null>(null);
    const [restorePackFileId,setRestorePackFileId]=useState<number|null>(null);
    const [selectionMode, setSelectionMode] = useState(false);
    const [mobileMore, setMobileMore] = useState<HTMLElement | null>(null);
    const [selectionHint,setSelectionHint]=useState<{text:string;x:number;y:number}|null>(null);
    const selectionHintTimer=useRef<number|null>(null);
    const selectionHintHideTimer=useRef<number|null>(null);
    useEffect(()=>()=>{if(selectionHintTimer.current!==null)window.clearTimeout(selectionHintTimer.current);if(selectionHintHideTimer.current!==null)window.clearTimeout(selectionHintHideTimer.current)},[]);
    const selectionHintWasLongPress=useRef(false);
    const selectionHintStart=useRef<{x:number;y:number}|null>(null);
    const [selectedPackIds,setSelectedPackIds]=useState<Set<number>>(new Set());
    const [showSelectionDelete,setShowSelectionDelete]=useState(false);
    const [pullDistance, setPullDistance] = useState(0);
    const pullStart = useRef<{x:number; y:number}>();
    const [favoriteOnly, setFavoriteOnly] = useState(false);
    const [showTextComposer, setShowTextComposer] = useState(()=>sessionStorage.getItem('komod-note-composer-open')==='1');
    useEffect(()=>{if(showTextComposer)sessionStorage.setItem('komod-note-composer-open','1');else sessionStorage.removeItem('komod-note-composer-open')},[showTextComposer]);
    const [showAddMenu, setShowAddMenu] = useState(false);
    const [showImportLink, setShowImportLink] = useState(false);
    const [showKashoobUpload, setShowKashoobUpload] = useState(false);
    const { data: signedInUser } = useCurrentUser((showAddMenu || showKashoobUpload) && !readOnlyWorkspace);
    const canUploadKashoob = Boolean(signedInUser?.can_attach_kashoob) && !readOnlyWorkspace;
    const [showImportDrive, setShowImportDrive] = useState(false);
    const [showDriveUpload,setShowDriveUpload]=useState(false);
    const [driveUploadFiles,setDriveUploadFiles]=useState<TelegramFile[]>([]);
    const [driveUploadFileIds,setDriveUploadFileIds]=useState<number[]>([]);
    const [driveUploadFolderId,setDriveUploadFolderId]=useState('root');
    const [driveUploadSubmitting,setDriveUploadSubmitting]=useState(false);
    const [importDeliveryMode,setImportDeliveryMode]=useState<'library'|'both'|'telegram'>('library');
    const [importDestinationIds,setImportDestinationIds]=useState<number[]>([]);
    const [driveSendToTelegram,setDriveSendToTelegram]=useState(false);
    const [driveDestinationIds,setDriveDestinationIds]=useState<number[]>([]);
    const [sendReady,setSendReady]=useState(false);
    const [importReady,setImportReady]=useState(false);
    const [driveReady,setDriveReady]=useState(false);
    const [showSendPicker,setShowSendPicker]=useState(false);
    const [sendDestinationIds,setSendDestinationIds]=useState<number[]>([]);
    const [sendingToTelegram,setSendingToTelegram]=useState(false);
    const [driveUrl, setDriveUrl] = useState('');
    const [driveFolder, setDriveFolder] = useState<number | null>(null);
    const [driveSubmitting, setDriveSubmitting] = useState(false);
    const [driveConnection,setDriveConnection]=useState<DriveConnection|null>(null);
    const [driveConnecting,setDriveConnecting]=useState(false);
    const [driveEntries,setDriveEntries]=useState<DriveEntry[]>([]);
    const [driveBrowserVisible,setDriveBrowserVisible]=useState(()=>{
        const saved=localStorage.getItem('komod-drive-browser-visible');
        if(saved!==null)return saved==='1';
        const legacy=localStorage.getItem('komod-drive-folders-visible');
        if(legacy!==null){localStorage.setItem('komod-drive-browser-visible',legacy);localStorage.removeItem('komod-drive-folders-visible')}
        return legacy==='1';
    });
    const [driveViewMode,setDriveViewMode]=useState<DriveViewMode>(()=>{const saved=localStorage.getItem('komod-drive-view');return saved==='grid'||saved==='dense'?saved:'list'});
    const [driveTypeFilter,setDriveTypeFilter]=useState<DriveTypeFilter>('all');
    const [driveQuery,setDriveQuery]=useState('');
    const [driveSort,setDriveSort]=useState<DriveSort>('name');
    const [driveSortDirection,setDriveSortDirection]=useState<'asc'|'desc'>('asc');
    const [drivePath,setDrivePath]=useState<Array<{id:string;name:string}>>([{id:'root',name:'درایو من'}]);
    const [driveSelected,setDriveSelected]=useState<Set<string>>(new Set());
    const [driveSelectedDetails,setDriveSelectedDetails]=useState<Record<string,DriveEntry>>({});
    const [driveLoading,setDriveLoading]=useState(false);
    const [importUrl, setImportUrl] = useState('');
    const [importFolder, setImportFolder] = useState<number | 'new' | null>(null);
    const [importFolderName, setImportFolderName] = useState('');
    const [importQuality, setImportQuality] = useState<ImportQuality>('480');
    const [importQualities,setImportQualities]=useState<Record<string,ImportQuality>>({});
    const [importMetadata,setImportMetadata]=useState<Record<string,ImportMetadata>>({});
    const [importMetadataLoading,setImportMetadataLoading]=useState(false);
    const [uploadProgress, setUploadProgress] = useState<UploadProgress|null>(null);
    const [uploadPanelMode, setUploadPanelMode] = useState<UploadPanelMode>(defaultTransferPanelMode);
    const [isFileDragOver, setIsFileDragOver] = useState(false);
    const [importJobs, setImportJobs] = useState<ImportStatus[]>([]);
    const dismissedImportJobIds = useRef(new Set<string>());
    const completedImportTimers = useRef(new Map<string,number>());
    const hasActiveImportJobs = useMemo(() => importJobs.some(job => ['queued','downloading','saving','paused'].includes(job.state)), [importJobs]);
    const [importPanelMode, setImportPanelMode] = useState<ImportPanelMode>(defaultTransferPanelMode);
    const [forceOffline, setForceOffline] = useState(() => localStorage.getItem('komod-force-offline') === '1');
    useEffect(()=>{const params=new URLSearchParams(window.location.search);const drive=params.get('drive');if(!drive)return;addToast(drive==='connected'?'حساب گوگل با موفقیت متصل شد.':'اتصال حساب گوگل کامل نشد؛ دوباره تلاش کن.',drive==='connected'?'success':'error');if(drive==='connected'){try{const ids=JSON.parse(sessionStorage.getItem('komod-drive-upload-pending')||'[]');if(Array.isArray(ids)&&ids.length){setDriveUploadFileIds(ids.filter(value=>Number.isInteger(value)));setDriveUploadFolderId('root');setShowDriveUpload(true);sessionStorage.removeItem('komod-drive-upload-pending');void (async()=>{const {data}=await api.get<DriveConnection>('/files/drive/status');setDriveConnection(data);if(data.mode==='full'){setDriveLoading(true);try{const entries=await api.get<DriveEntry[]>('/files/drive/browse',{params:{folder_id:'root'}});setDriveEntries(entries.data)}finally{setDriveLoading(false)}}})()}}catch{sessionStorage.removeItem('komod-drive-upload-pending')}}params.delete('drive');const query=params.toString();window.history.replaceState({},'',`${window.location.pathname}${query?`?${query}`:''}${window.location.hash}`)},[addToast]);
    useEffect(()=>{const open=(event:Event)=>{const ids=(event as CustomEvent<{fileIds:number[]}>).detail?.fileIds||[];if(ids.length){setPackFileIds(ids);setShowCreatePack(true)}};window.addEventListener('komod-add-to-pack',open);return()=>window.removeEventListener('komod-add-to-pack',open)},[]);
    useEffect(()=>{const restore=(event:Event)=>{const detail=(event as CustomEvent<{packId:number;fileId:number}>).detail;if(!detail?.packId||!detail.fileId)return;setRestorePackFileId(detail.fileId);setOpenPackId(detail.packId)};window.addEventListener('komod-pack-restore',restore);return()=>window.removeEventListener('komod-pack-restore',restore)},[]);
    useEffect(()=>{const open=(event:Event)=>{const detail=(event as CustomEvent<{fileIds:number[];files?:TelegramFile[]}>).detail;if(!detail?.fileIds?.length)return;setDriveUploadFileIds(detail.fileIds);setDriveUploadFiles(detail.files||[]);setDriveUploadFolderId('root');setDrivePath([{id:'root',name:'درایو من'}]);setShowDriveUpload(true);void (async()=>{try{const {data}=await api.get<DriveConnection>('/files/drive/status');setDriveConnection(data);if(data.connected&&data.mode==='full'){setDriveLoading(true);const entries=await api.get<DriveEntry[]>('/files/drive/browse',{params:{folder_id:'root'}});setDriveEntries(entries.data)}}catch{setDriveConnection(null)}finally{setDriveLoading(false)}})()};window.addEventListener('komod-upload-to-drive',open);return()=>window.removeEventListener('komod-upload-to-drive',open)},[]);
    // Vault views are deliberately ephemeral. Persisting this state used to
    // reopen the app inside an empty hidden-only view after refresh/login.
    const [showHidden, setShowHidden] = useState(false);
    const [hiddenOnly, setHiddenOnly] = useState(false);
    const [showVaultPrompt, setShowVaultPrompt] = useState(false);
    const [vaultPassword, setVaultPassword] = useState('');
    const unlockVault = useUnlockVault();
    useTagSettings(backgroundReady || Boolean(searchQuery));
    const connectivity = useConnectivity();
    const serverOnline = connectivity === 'online';
    const {data:globalTTSJobs=[],isSuccess:ttsJobsReady}=useTTSJobs(serverOnline && backgroundReady);
    const {data:globalSTTJobs,isSuccess:sttJobsReady}=useSTTJobs(serverOnline && backgroundReady);
    const knownSpeechJobs=useRef<Record<string,string>>({});
    const speechJobsInitialized=useRef(false);
    useEffect(()=>{
        if(!ttsJobsReady||!sttJobsReady)return;
        const combined=[...globalTTSJobs.map(job=>({...job,kind:'tts'})),...(globalSTTJobs || []).map(job=>({...job,kind:'stt'}))];
        if(!speechJobsInitialized.current){combined.forEach(job=>{knownSpeechJobs.current[`${job.kind}:${job.id}`]=job.state});speechJobsInitialized.current=true;return}
        combined.forEach(job=>{const key=`${job.kind}:${job.id}`;const previous=knownSpeechJobs.current[key];if(previous&&previous!==job.state&&job.state==='done')addToast(job.kind==='tts'?'صدات آماده شد 🎧':'متنت آماده شد 📝','success');if(previous&&previous!==job.state&&job.state==='error')addToast(job.message||'پردازش صدا انجام نشد.','error');knownSpeechJobs.current[key]=job.state});
    },[globalTTSJobs,globalSTTJobs,ttsJobsReady,sttJobsReady,addToast]);
    const hiddenPressTimer = useRef<number | null>(null);
    const hiddenPressTriggered = useRef(false);
    const uploadAbortRef = useRef<AbortController | null>(null);
    const importUrls = useMemo(() => extractImportUrls(importUrl), [importUrl]);
    const youtubeImportUrls = useMemo(() => importUrls.filter(url => classifyImportUrl(url) === 'youtube'), [importUrls]);
    const metadataImportUrls = useMemo(() => importUrls.filter(url => ['youtube','castbox'].includes(classifyImportUrl(url)||'')), [importUrls]);
    const importPlatform = useMemo<ImportPlatform | null>(() => {
        if (importUrls.length !== 1) return null;
        try {
            return classifyImportUrl(importUrls[0]);
        } catch { /* incomplete URL */ }
        return null;
    }, [importUrls]);
    const visibleDriveEntries=useMemo(()=>{
        const query=driveQuery.trim().toLocaleLowerCase('fa');
        return driveEntries.filter(item=>(driveTypeFilter==='all'||driveEntryKind(item)===driveTypeFilter)&&(!query||item.name.toLocaleLowerCase('fa').includes(query))).sort((a,b)=>{
            const folderOrder=Number(driveEntryKind(b)==='folder')-Number(driveEntryKind(a)==='folder');
            if(folderOrder&&driveTypeFilter==='all')return folderOrder;
            const value=driveSort==='name'?a.name.localeCompare(b.name,'fa'):driveSort==='modified'?String(a.modifiedTime||'').localeCompare(String(b.modifiedTime||'')):driveSort==='size'?Number(a.size||0)-Number(b.size||0):driveEntryKind(a).localeCompare(driveEntryKind(b),'fa')||a.name.localeCompare(b.name,'fa');
            return driveSortDirection==='asc'?value:-value;
        });
    },[driveEntries,driveQuery,driveTypeFilter,driveSort,driveSortDirection]);
    useEffect(() => {
        const syncConnectionMode = () => setForceOffline(localStorage.getItem('komod-force-offline') === '1');
        window.addEventListener('komod-connectivity-mode', syncConnectionMode);
        return () => window.removeEventListener('komod-connectivity-mode', syncConnectionMode);
    }, []);

    useEffect(() => {
        if (!serverOnline || forceOffline || (!backgroundReady && !hasActiveImportJobs)) return;
        let cancelled=false;
        let timer = 0;
        const syncQueue=async()=>{try{
            if (document.visibilityState === 'hidden') return;
            const [links,drives]=await Promise.all([
                api.get<Omit<ImportStatus,'source'>[]>('/files/import-link/status'),
                api.get<Omit<ImportStatus,'source'>[]>('/files/import-drive/status'),
            ]);
            if(!cancelled)setImportJobs(visibleImportStatuses(mergeImportStatuses([], [
                ...links.data.map(job=>({...job,source:'link' as const})),
                ...drives.data.map(job=>({...job,source:'drive' as const})),
            ]), dismissedImportJobIds.current));
        }catch{/* وضعیت محلی حفظ می‌شود */}
        finally {
            if(!cancelled && (hasActiveImportJobs || document.visibilityState==='hidden')){
                timer=window.setTimeout(()=>void syncQueue(),4000);
            }
        }};
        void syncQueue();
        return()=>{cancelled=true;window.clearTimeout(timer)};
    },[forceOffline,serverOnline,hasActiveImportJobs,backgroundReady]);

    const dismissImportJobs = useCallback((jobIds:string[]) => {
        jobIds.forEach(jobId=>dismissedImportJobIds.current.add(jobId));
        setImportJobs(current=>visibleImportStatuses(current, dismissedImportJobIds.current));
    },[]);
    const clearFinishedImportJobsOnServer = useCallback(() => {
        void Promise.allSettled([api.delete('/files/import-link/status'),api.delete('/files/import-drive/status')]);
    },[]);
    useEffect(()=>{
        const completedIds=new Set(importJobs.filter(job=>job.state==='done').map(job=>job.id));
        completedIds.forEach(jobId=>{
            if(completedImportTimers.current.has(jobId))return;
            const timer=window.setTimeout(()=>{
                completedImportTimers.current.delete(jobId);
                dismissImportJobs([jobId]);
                clearFinishedImportJobsOnServer();
            },2200);
            completedImportTimers.current.set(jobId,timer);
        });
        completedImportTimers.current.forEach((timer,jobId)=>{
            if(completedIds.has(jobId))return;
            window.clearTimeout(timer);
            completedImportTimers.current.delete(jobId);
        });
    },[importJobs,dismissImportJobs,clearFinishedImportJobsOnServer]);
    useEffect(()=>()=>{completedImportTimers.current.forEach(timer=>window.clearTimeout(timer));completedImportTimers.current.clear()},[]);

    useEffect(() => {
        sessionStorage.removeItem('komod-show-hidden');
        sessionStorage.removeItem('komod-hidden-only');
    }, []);

    useEffect(() => {
        if(!uploadProgress)return;
        publishLocalTransfer({id:'device-upload',kind:'upload',title:uploadProgress.name,state:'downloading',percent:uploadProgress.percent,detail:uploadProgress.phase==='processing'?'در حال ذخیره نهایی':`فایل ${uploadProgress.index} از ${uploadProgress.total}`});
    },[uploadProgress]);
    useEffect(()=>{const cancel=()=>uploadAbortRef.current?.abort();window.addEventListener('komod-cancel-upload',cancel);return()=>window.removeEventListener('komod-cancel-upload',cancel)},[]);

    useEffect(() => {
        const applyHiddenVisibility = (event: Event) => {
            const explicit = (event as CustomEvent<{visible?:boolean}>).detail?.visible;
            const next = typeof explicit === 'boolean' ? explicit : false;
            setShowHidden(next);
        };
        window.addEventListener('komod-hidden-visibility', applyHiddenVisibility);
        return () => window.removeEventListener('komod-hidden-visibility', applyHiddenVisibility);
    }, []);
    useEffect(() => {
        const lockVault = () => { setShowHidden(false); setHiddenOnly(false); sessionStorage.removeItem('komod-hidden-only'); };
        window.addEventListener('komod-vault-changed', lockVault);
        return () => window.removeEventListener('komod-vault-changed', lockVault);
    }, []);
    const [textFileName, setTextFileName] = useState<string>(()=>{try{return JSON.parse(localStorage.getItem('komod-new-note-draft')||'{}').name||'یادداشت تازه'}catch{return 'یادداشت تازه'}});
    const [textContent, setTextContent] = useState<string>(()=>{try{return JSON.parse(localStorage.getItem('komod-new-note-draft')||'{}').content||''}catch{return ''}});
    const [textFolder, setTextFolder] = useState<number | null>(()=>{try{return JSON.parse(localStorage.getItem('komod-new-note-draft')||'{}').folder??null}catch{return null}});
    const [textEditorPreview, setTextEditorPreview] = useState(false);
    const noteAttachmentInput=useRef<HTMLInputElement>(null);
    const noteEditorRef=useRef<HTMLTextAreaElement>(null);
    useEffect(()=>{try{if(textContent||textFileName!=='یادداشت تازه')localStorage.setItem('komod-new-note-draft',JSON.stringify({name:textFileName,content:textContent,folder:textFolder}));else localStorage.removeItem('komod-new-note-draft')}catch{/* Storage may be full. */}},[textContent,textFileName,textFolder]);
    const [contentScope, setContentScope] = useState<'all' | 'files' | 'folders'>(()=>fileTypeFilter.some(type=>type!=='pack')?'files':'all');
    useEffect(()=>{
        const sync=()=>{
            if(window.location.pathname!=='/')return;
            const allowed=new Set(['video','audio','image','document','text','pack']);
            const types=(new URLSearchParams(window.location.search).get('type')||'').split(',').filter(type=>allowed.has(type));
            setFileTypeFilter(types);
            setContentScope(types.some(type=>type!=='pack')?'files':'all');
        };
        window.addEventListener('popstate',sync);
        return()=>window.removeEventListener('popstate',sync);
    },[setFileTypeFilter]);
    const {data:savedFilters=[]} = useSavedFilters(activeSection==='files');
    const updateSavedFilters = useUpdateSavedFilters();
    const [activeSavedFilterId, setActiveSavedFilterId] = useState<string|null>(null);
    const [showViewDropdown, setShowViewDropdown] = useState(false);
    const [sortCriteria, setSortCriteria] = useState<SortCriterion[]>(() => {
        try { return (JSON.parse(localStorage.getItem('komod-sort') || '') || [{ field: 'created', direction: 'desc' }]).slice(0,1); }
        catch { return [{ field: 'created', direction: 'desc' }]; }
    });
    const sortValue = serializeSort(sortCriteria.filter(item => item.field !== 'count'));
    const folderSortValue = serializeSort(sortCriteria.filter(item => ['name', 'created', 'updated', 'count'].includes(item.field)));
    const [rootFilesMode, setRootFilesMode] = useState(() => rootDefault());
    const [incomingFolderSetting, setIncomingFolderSetting] = useState(() => localStorage.getItem('komod-incoming-folder') || 'default');
    const {data:incomingPreferences}=useAccountPreferences();
    const bootstrap = activeSection==='files' && currentFolderId===null && rootFilesMode==='files'
        && contentScope==='all' && !fileTypeFilter.length && !favoriteOnly && !searchQuery && !showHidden;
    const { data: rootFolders } = useFolders(null, folderSortValue, false, showHidden, activeSection==='files'||showImportDrive||showImportLink,
        bootstrap ? sortValue : undefined);

    const [routeFolderId,setRouteFolderId]=useState<number|null>(()=>{
        const raw=window.location.pathname==='/'?new URLSearchParams(window.location.search).get('folder'):null;
        const id=raw?Number(raw):NaN;
        return Number.isSafeInteger(id)&&id>0?id:null;
    });
    const needTree = Boolean(routeFolderId || currentFolderId || hiddenOnly || showAddMenu || showKashoobUpload || showImportDrive || showImportLink || showTextComposer || moveItems);
    const { data: folderTree, isLoading: folderTreeLoading, error: folderTreeError } = useFolderTree(showHidden, needTree);
    useEffect(()=>{
        const sync=()=>{
            const raw=window.location.pathname==='/'?new URLSearchParams(window.location.search).get('folder'):null;
            const id=raw?Number(raw):NaN;
            setRouteFolderId(Number.isSafeInteger(id)&&id>0?id:null);
        };
        window.addEventListener('popstate',sync);
        return()=>window.removeEventListener('popstate',sync);
    },[]);
    useEffect(()=>{
        if(activeSection!=='files'||window.location.pathname!=='/')return;
        if(routeFolderId===null){
            if(currentFolderId!==null)setCurrentFolderId(null);
            if(breadcrumbs.length!==1)setBreadcrumbs([{id:null,name:'کمد من'}]);
            return;
        }
        if(!folderTree)return;
        const find=(folders:Folder[],trail:Array<{id:number|null;name:string}>):Array<{id:number|null;name:string}>|null=>{
            for(const folder of folders){
                const next=[...trail,{id:folder.id,name:folder.name}];
                if(folder.id===routeFolderId)return next;
                const nested=find(folder.children||[],next);
                if(nested)return nested;
            }
            return null;
        };
        const trail=find(folderTree,[{id:null,name:'کمد من'}]);
        if(currentFolderId!==routeFolderId)setCurrentFolderId(routeFolderId);
        if(trail&&breadcrumbs.map(item=>item.id).join(',')!==trail.map(item=>item.id).join(','))setBreadcrumbs(trail);
    },[activeSection,breadcrumbs,currentFolderId,folderTree,routeFolderId,setBreadcrumbs,setCurrentFolderId]);
    useEffect(()=>{
        const raw=new URLSearchParams(window.location.search).get('preview');
        const id=raw?Number(raw):NaN;
        if(!Number.isSafeInteger(id)||id<=0)return;
        let cancelled=false;
        void api.get<TelegramFile>(`/files/${id}`).then(({data})=>{
            if(!cancelled&&new URLSearchParams(window.location.search).get('preview')===String(id))setContentPreviewFile(data);
        }).catch(()=>{
            if(cancelled)return;
            const url=new URL(window.location.href);
            if(url.searchParams.get('preview')===String(id)){
                url.searchParams.delete('preview');
                window.history.replaceState(window.history.state,'',`${url.pathname}${url.search}${url.hash}`);
            }
        });
        return()=>{cancelled=true};
    },[setContentPreviewFile]);
    const importFolderOptions = useMemo(() => {
        const result: { value: string; label: string; icon?: React.ReactNode }[] = [];
        const walk=(items:Folder[]|undefined,depth=0)=>items?.forEach(folder=>{result.push({value:String(folder.id),label:folderTreeLabel(folder.name,depth),icon:<FolderIcon aria-hidden="true" className="h-4 w-4 shrink-0"/>});walk(folder.children,depth+1)});
        walk(folderTree);
        return result;
    },[folderTree]);
    const currentDrawer=useMemo(()=>{
        const find=(folders:Folder[]):Folder|undefined=>{
            for(const folder of folders){
                if(folder.id===currentFolderId)return folder;
                const nested=find(folder.children||[]);
                if(nested)return nested;
            }
        };
        return currentFolderId?find(folderTree||[]):undefined;
    },[currentFolderId,folderTree]);
    useEffect(()=>setDrawerChat(false),[currentFolderId,activeSection]);
    const hiddenFolderRoots = useMemo(() => {
        const result:Folder[]=[];
        const walk=(items:Folder[]|undefined,parentHidden=false)=>items?.forEach(folder=>{
            const hidden=Boolean(folder.is_hidden);
            if(hidden&&!parentHidden) result.push(folder);
            walk(folder.children,parentHidden||hidden);
        });
        walk(folderTree);
        return result;
    },[folderTree]);
    const defaultFolder = rootFolders?.find(folder => folder.is_default);
    const effectiveFolderId = currentFolderId === null && rootFilesMode === 'files' && defaultFolder ? defaultFolder.id : currentFolderId;
    const incomingFolderId = currentFolderId ?? incomingPreferences?.incoming_folder_id ?? (incomingFolderSetting !== 'default' && Number.isFinite(Number(incomingFolderSetting)) ? Number(incomingFolderSetting) : defaultFolder?.id ?? null);
    const incomingFolderForType = (type:'text'|'video'|'audio'|'image'|'document') => {
        if(currentFolderId!==null)return currentFolderId;
        if(incomingPreferences?.incoming_routing_mode==='type')return incomingPreferences.incoming_type_folders?.[type]??incomingFolderId;
        if(incomingPreferences)return incomingFolderId;
        if(localStorage.getItem('komod-incoming-routing-mode')!=='type')return incomingFolderId;
        try{const value=JSON.parse(localStorage.getItem('komod-incoming-type-folders')||'{}')?.[type];return value==null?incomingFolderId:Number(value)}catch{return incomingFolderId}
    };

    useEffect(() => {
        if (!activeWorkspaceId || activeSection !== 'playlists') return;
        setActiveSection('files');
        window.history.replaceState({}, '', '/');
    }, [activeSection, activeWorkspaceId, setActiveSection]);

    useEffect(() => {
        if (!showImportLink || !importPlatform) return;
        const storageKey=`komod-${importPlatform}-folder`;
        const saved = localStorage.getItem(storageKey) || 'none';
        if (saved === 'none') return;
        const requested=saved==='default'?(defaultFolder?.id??null):Number(saved);
        const valid=requested===null||requested===defaultFolder?.id||importFolderOptions.some(option=>Number(option.value)===requested);
        if(!valid){
            localStorage.setItem(storageKey,'none');
            setImportFolder(null);
            return;
        }
        setImportFolder(requested);
    }, [showImportLink, importPlatform, defaultFolder?.id, importFolderOptions]);

    useEffect(() => {
        if (!showImportLink || !metadataImportUrls.length) { setImportMetadataLoading(false); return; }
        let cancelled = false;
        const controller = new AbortController();
        setImportMetadataLoading(true);
        const timer = window.setTimeout(() => {
            void api.post<{items:Array<{url:string;title?:string|null;author?:string|null}>}>('/files/import-link/metadata', {urls: metadataImportUrls.slice(0,20)}, {signal: controller.signal})
                .then(({data}) => {
                    if (cancelled) return;
                    setImportMetadata(current => ({...current, ...Object.fromEntries(data.items.map(item => [item.url, {title:item.title, author:item.author}]))}));
                })
                .catch(() => undefined)
                .finally(() => { if (!cancelled) setImportMetadataLoading(false); });
        }, 400);
        return () => { cancelled = true; controller.abort(); window.clearTimeout(timer); };
    }, [showImportLink, metadataImportUrls]);

    useEffect(() => {
        const refreshMode = () => setRootFilesMode(rootDefault());
        const refreshIncoming = () => setIncomingFolderSetting(localStorage.getItem('komod-incoming-folder') || 'default');
        window.addEventListener('komod-root-mode-changed', refreshMode);
        window.addEventListener('komod-incoming-folder-changed', refreshIncoming);
        return () => { window.removeEventListener('komod-root-mode-changed', refreshMode); window.removeEventListener('komod-incoming-folder-changed', refreshIncoming); };
    }, []);

    const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(searchQuery.trim());
    const [smartSearchQuery, setSmartSearchQuery] = useState<string | null>(null);
    const [smartSearchTerms, setSmartSearchTerms] = useState<string[]>([]);
    const expandSmartSearch = useExpandSmartSearch();
    useEffect(() => {
        if (!searchQuery.trim()) { setDebouncedSearchQuery(''); return; }
        const timer = window.setTimeout(() => setDebouncedSearchQuery(searchQuery.trim()), 300);
        return () => window.clearTimeout(timer);
    }, [searchQuery]);
    useEffect(() => {
        setSmartSearchQuery(null);
        setSmartSearchTerms(terms => terms.length ? [] : terms);
    }, [searchQuery]);
    const runSmartSearch = async () => {
        const query=searchQuery.trim();
        if(query.length<2){addToast('اول عبارت جست‌وجو را بنویس.','info');return}
        try{
            const expanded=await expandSmartSearch.mutateAsync(query);
            if (useAppStore.getState().searchQuery.trim() !== query) return;
            setSmartSearchQuery(expanded.query);
            setSmartSearchTerms(expanded.terms);
        }catch(error:any){
            addToast(error?.response?.data?.detail||'جست‌وجوی هوشمند آماده نشد؛ جست‌وجوی عادی همچنان فعاله.','error');
        }
    };

    // Data Fetching
    const packFilterActive = fileTypeFilter.includes('pack');
    const apiFileTypeFilter = fileTypeFilter.filter(type => type !== 'pack');
    const packOnlyFilter = packFilterActive && apiFileTypeFilter.length === 0;
    const effectiveSearchQuery=smartSearchQuery||debouncedSearchQuery;
    const browseAllFiles=currentFolderId===null&&contentScope==='files';
    const fileFolder = hiddenOnly || effectiveSearchQuery || activeSavedFilterId || browseAllFiles ? undefined : effectiveFolderId;
    const fileTypes = apiFileTypeFilter.join(',') || undefined;
    const searchPending = !smartSearchQuery && debouncedSearchQuery !== searchQuery.trim();
    const scope = JSON.stringify([activeWorkspaceId, activeSection, currentFolderId, fileFolder, contentScope,
        fileTypeFilter, favoriteOnly, showHidden, hiddenOnly, effectiveSearchQuery, sortValue, activeSavedFilterId]);
    // Reset before useFiles observes the new filters. An effect would first
    // fetch the old page number and could briefly show another drawer's files.
    const [pageScope, setPageScope] = useState(scope);
    const page = pageScope === scope ? requestedPage : 1;
    const { data: filesList, isLoading: filesLoading, isFetching: filesFetching, error: filesError, refetch: refetchFiles } = useFiles(fileFolder, fileTypes, effectiveSearchQuery || undefined, page, sortValue, favoriteOnly, false, showHidden, hiddenOnly, browseAllFiles, activeSection === 'files' && !packOnlyFilter && contentScope !== 'folders' &&
        (browseAllFiles || !!effectiveSearchQuery || currentFolderId!==null || rootFilesMode!=='files' || !!rootFolders));
    if (pageScope !== scope) {
        setPageScope(scope);
        setPage(1);
        setAllFiles(filesList?.files ?? []);
    }
    const { data: activityFeed, isLoading: activityLoading, isError: activityError, refetch: refetchActivity } = useActivityFeed(activeSection === 'activity', 50);


    const hasMore = !filesList || filesList.page * filesList.per_page < filesList.total;
    const searching = activeSection === 'files' && (searchPending || expandSmartSearch.isPending
        || (Boolean(effectiveSearchQuery) && filesFetching && page === 1));
    const firstPageStart=useRef<number>();
    useLayoutEffect(()=>{firstPageStart.current=performance.now();},[scope]);
    useEffect(()=>{
        if (activeSection!=='files' || page!==1 || !filesList || allFiles!==filesList.files || filesFetching) return;
        const start=firstPageStart.current;
        if (start!==undefined) {
            recordTime(effectiveSearchQuery?'search':'library',start);
            firstPageStart.current=undefined;
        }
    },[activeSection,scope,effectiveSearchQuery,page,filesList,filesFetching,allFiles]);

    // For files section, accumulate files from all pages
    useEffect(() => {
        if (filesList && activeSection === 'files') {
            setAllFiles(prev => {
                if (filesList.page === 1) return filesList.files;
                const incoming = new Map(filesList.files.map(file => [file.id, file]));
                const merged = prev.map(file => {
                    const replacement = incoming.get(file.id);
                    if (!replacement) return file;
                    incoming.delete(file.id);
                    return replacement;
                });
                merged.push(...incoming.values());
                return merged;
            });
        }
    }, [filesList, activeSection, scope]);

    const {continueWatchingFiles,recentlyAddedFiles,displayFiles} = useMemo(()=>{
        const query = searchQuery.trim().toLocaleLowerCase('fa');
        const matches = (item: TelegramFile) => !query || item.file_name.toLocaleLowerCase('fa').includes(query)
            || (item.description || '').toLocaleLowerCase('fa').includes(query);
        const continued = (activityFeed?.continue_watching || []).filter(matches);
        const ids = new Set(continued.map(item=>item.id));
        const recent = (activityFeed?.recent || []).filter(item=>!ids.has(item.id)&&matches(item));
        const displayed = activeSection==='activity' ? [...continued,...recent] : allFiles;
        return {continueWatchingFiles:continued,recentlyAddedFiles:recent,
            displayFiles:hiddenOnly ? displayed.filter(item=>item.is_hidden) : displayed};
    },[activeSection,activityFeed,allFiles,hiddenOnly,searchQuery]);
    let isLoading = activeSection==='activity' ? activityLoading : !packOnlyFilter && filesLoading;

    const { data: folders, isLoading: foldersLoading, isFetching: foldersFetching, error: foldersError, refetch: refetchFolders } = useFolders(currentFolderId, folderSortValue, favoriteOnly, showHidden,
        activeSection==='files' && contentScope!=='files' && fileTypeFilter.length===0);
    // When the default drawer is flattened into the root, files and packs must
    // use the same effective location. Otherwise the «pack» filter looks empty.
    const { data: packs = emptyPacks, isLoading: packsLoading, error: packsError, refetch: refetchPacks } = usePacks(effectiveSearchQuery ? null : effectiveFolderId, Boolean(effectiveSearchQuery),
        !activeWorkspaceId && (showCreatePack || (activeSection==='files' && (contentScope!=='folders'||packFilterActive) && (!fileTypeFilter.length||packFilterActive)))
        && (currentFolderId!==null || rootFilesMode!=='files' || !!rootFolders));
    const filterText = searchQuery.trim().toLocaleLowerCase('fa');
    const visibleFolders = useMemo(() => (hiddenOnly ? hiddenFolderRoots : folders)?.filter(folder => {
        if (hiddenOnly && !folder.is_hidden) return false;
        if (currentFolderId === null && rootFilesMode === 'files' && folder.is_default) return false;
        return !filterText || folder.name.toLocaleLowerCase('fa').includes(filterText)
            || (folder.description || '').toLocaleLowerCase('fa').includes(filterText);
    }), [hiddenOnly, hiddenFolderRoots, folders, currentFolderId, rootFilesMode, filterText]);
    const showFolders = activeSection === 'files' && contentScope !== 'files' && fileTypeFilter.length === 0;
    const showPacks = activeSection === 'files' && (contentScope !== 'folders' || packFilterActive) && (fileTypeFilter.length === 0 || packFilterActive);
    const showFiles = (activeSection !== 'files' || contentScope !== 'folders') && !packOnlyFilter;
    const visiblePacks = useMemo(() => hiddenOnly || favoriteOnly ? [] : !filterText ? packs :
        packs.filter(pack => `${pack.name} ${pack.description || ''} ${pack.preview_names.join(' ')}`
            .toLocaleLowerCase('fa').includes(filterText)), [hiddenOnly, favoriteOnly, packs, filterText]);

    // Combined loading state
    isLoading = isLoading || (activeSection === 'files' && ((showFolders && foldersLoading) || (hiddenOnly && folderTreeLoading)));

    // Mutations
    const deleteFilesMutation = useDeleteFiles();
    const deleteFolderMutation = useDeleteFolder();
    const deleteFoldersMutation = useDeleteFolders();
    const updateFileMutation = useUpdateFile();
    const moveFilesMutation = useMoveFiles();
    const moveFoldersMutation = useMoveFolders();
    const updateFolderMutation = useUpdateFolder();
    const batchUpdateFilesMutation = useBatchUpdateFiles();
    const deletePackMutation = useDeletePack();
    const updatePackMutation = useUpdatePack();
    const uploadFileMutation = useUploadFile();
    const importLinkMutation = useImportLink();

    const mainRef = useRef<HTMLElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const sectionKey = activeSection==='settings'?settingsView:activeSection;
    const previousSection = useRef(sectionKey);
    useLayoutEffect(()=>{
        const node=containerRef.current;
        if(!node || previousSection.current===sectionKey)return;
        previousSection.current=sectionKey;
        const offset=Number(node.dataset.enterOffset||0);
        delete node.dataset.enterOffset;
        if(document.activeElement?.matches(':focus-visible')&&!offset)return;
        const start=window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? {opacity:.85} : {opacity:.76,transform:`translate3d(${offset}px,${offset?0:6}px,0)`};
        const animation=node.animate?.([start,{transform:'none',opacity:1}],
            {duration:190,easing:'cubic-bezier(.23,1,.32,1)'});
        return ()=>animation?.cancel();
    },[sectionKey]);
    const uploadInputRef = useRef<HTMLInputElement>(null);
    const [isSelecting, setIsSelecting] = useState(false);
    const selectionStart = useRef({ x: 0, y: 0 });



    useEffect(() => {
        if (!serverOnline) return;
        const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
        if (connection?.saveData || connection?.effectiveType === '2g' || connection?.effectiveType === 'slow-2g') return;
        const owner = localStorage.getItem('komod-active-workspace') || localStorage.getItem('komod-telegram-user-id') || 'default';
        const key = `komod-text-cache-sync:${owner}`;
        if (Date.now() - Number(localStorage.getItem(key) || 0) < 12 * 60 * 60 * 1000) return;
        let cancelled = false;
        const run = () => {
            if (cancelled || document.visibilityState !== 'visible') return;
            void cacheAllTextNotes().then(() => localStorage.setItem(key, String(Date.now()))).catch(() => undefined);
        };
        const timer = window.setTimeout(run, 12_000);
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [serverOnline]);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const driveResult=params.get('drive');
        if(driveResult){addToast(driveResult==='connected'?'حساب گوگل متصل شد ✅':'اتصال حساب گوگل انجام نشد.',driveResult==='connected'?'success':'error');window.history.replaceState({},'',window.location.pathname);return}
        if (params.get('share-target') !== '1') { const pending=sessionStorage.getItem('komod-pending-share'); if(pending){setImportUrl(pending);setShowImportLink(true)} return; }
        const shared = [params.get('url'), params.get('text')].filter(Boolean).join('\n');
        const urls = extractImportUrls(shared);
        if (urls.length) { sessionStorage.setItem('komod-pending-share',urls.join('\n')); setImportUrl(urls.join('\n')); setShowImportLink(true); }
        window.history.replaceState({}, '', window.location.pathname);
    }, []);

    useEffect(() => {
        if (activeSection !== 'files') {
            setSelectionMode(false);
            clearSelection();
            setSelectedPackIds(new Set());
        }
    }, [activeSection, clearSelection]);

    const uploadSelectedFiles = async (selected: globalThis.File[]) => {
        if (!selected.length) return;
        if (uploadAbortRef.current) {
            addToast('یک صف آپلود در حال اجراست؛ کمی صبر کن یا آن را لغو کن.', 'info');
            return;
        }
        const controller = new AbortController();
        uploadAbortRef.current = controller;
        setUploadPanelMode(defaultTransferPanelMode());
        let uploaded = 0;
        let shortcuts = 0;
        try {
            for (const file of selected) {
                setUploadProgress({name:file.name,index:uploaded+1,total:selected.length,percent:0,phase:'uploading'});
                const kind=file.type.startsWith('video/')?'video':file.type.startsWith('audio/')?'audio':file.type.startsWith('image/')?'image':file.type.startsWith('text/')||/\.(md|txt)$/i.test(file.name)?'text':'document';
                const saved = await uploadFileMutation.mutateAsync({ file, folderId: incomingFolderForType(kind), signal: controller.signal, onProgress: percent => setUploadProgress({name:file.name,index:uploaded+1,total:selected.length,percent,phase:percent >= 100 ? 'processing' : 'uploading'}) });
                if (saved.is_shortcut) shortcuts += 1;
                uploaded += 1;
            }
            publishLocalTransfer({id:'device-upload',kind:'upload',title:selected[selected.length-1]?.name||'آپلود از دستگاه',state:'done',percent:100,detail:`${uploaded} فایل ذخیره شد`});
            addToast(shortcuts
                ? `${uploaded.toLocaleString('fa-IR')} مورد اضافه شد؛ ${shortcuts.toLocaleString('fa-IR')} فایل تکراری به‌صورت میانبر ذخیره شد 🔗`
                : `${uploaded.toLocaleString('fa-IR')} فایل با موفقیت به کمد اضافه شد 📥`);
            handleRefresh();
        } catch (error:any) {
            publishLocalTransfer({id:'device-upload',kind:'upload',title:selected[Math.min(uploaded,selected.length-1)]?.name||'آپلود از دستگاه',state:controller.signal.aborted?'cancelled':'error',percent:selected.length?Math.round(uploaded/selected.length*100):0,detail:controller.signal.aborted?'آپلود لغو شد':'آپلود ناموفق بود'});
            if (controller.signal.aborted || error?.code === 'ERR_CANCELED') addToast(uploaded ? `${uploaded.toLocaleString('fa-IR')} فایل ذخیره شد و ادامهٔ آپلود لغو شد.` : 'آپلود لغو شد.', 'info');
            else addToast(uploaded ? `${uploaded.toLocaleString('fa-IR')} فایل ذخیره شد؛ ادامهٔ آپلود متوقف شد.` : 'آپلود فایل انجام نشد. کمی بعد دوباره تلاش کن.', 'error');
        } finally { uploadAbortRef.current = null; setUploadProgress(null); }
    };

    const handleWebUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
        const selected = Array.from(event.target.files || []);
        event.target.value = '';
        void uploadSelectedFiles(selected);
    };

    const handleExternalFileDrop = (event: React.DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setIsFileDragOver(false);
        const selected = Array.from(event.dataTransfer.files || []);
        if (selected.length) void uploadSelectedFiles(selected);
    };

    // handle refresh
    const queryClient = useQueryClient();
    const handleRefresh = useCallback(() => {
        if (activeSection === 'files') {
            // A new upload belongs on page one. Refreshing only the current
            // page leaves the accumulated list showing older results.
            void queryClient.invalidateQueries({queryKey:['files'],refetchType:'none'});
            if (page !== 1) { setAllFiles([]); setPage(1); }
            else void refetchFiles();
            void refetchFolders();
            void refetchPacks();
        } else if (activeSection === 'activity') {
            void refetchActivity();
        } else {
            window.location.reload();
        }
    }, [activeSection, page, queryClient, refetchFiles, refetchFolders, refetchPacks, refetchActivity]);

    useEffect(()=>{
        let refreshTimer: number | undefined;
        const refreshLibrary=(event:Event)=>{
            if(activeSection!=='files')return;
            const detail=(event as CustomEvent<LibraryChangeDetail>).detail;
            if(detail?.updatedFiles?.length){
                const updatedById=new Map(detail.updatedFiles.map(file=>[file.id,file]));
                setAllFiles(current=>current.flatMap(file=>{
                    const updated=updatedById.get(file.id);
                    if(!updated)return [file];
                    const merged={...file,...updated};
                    if(!showHidden&&merged.is_hidden)return [];
                    if(hiddenOnly&&!merged.is_hidden)return [];
                    if(favoriteOnly&&!merged.is_favorite)return [];
                    return [merged];
                }));
            }
            if(detail?.deletedFileIds?.length){
                const deleted=new Set(detail.deletedFileIds);
                setAllFiles(current=>current.filter(file=>!deleted.has(file.id)));
            }
            if(detail?.movedFileIds?.length){
                const moved=new Set(detail.movedFileIds);
                setAllFiles(current=>current.flatMap(file=>{
                    if(!moved.has(file.id))return [file];
                    const updated={...file,folder_id:detail.targetFolderId??null};
                    const scoped=!hiddenOnly&&!effectiveSearchQuery&&!activeSavedFilterId&&!browseAllFiles;
                    return scoped&&updated.folder_id!==effectiveFolderId?[]:[updated];
                }));
            }
            if (detail?.updatedFiles || detail?.deletedFileIds || detail?.movedFileIds) return;
            // Direct edits outside the query hooks still need reconciliation.
            // Let any invalidations from the same mutation run first.
            window.clearTimeout(refreshTimer);
            refreshTimer = window.setTimeout(() => {
                for (const key of ['files','folders','packs'])
                    void queryClient.invalidateQueries({queryKey:[key]});
            }, 50);
        };
        window.addEventListener('komod-library-changed',refreshLibrary);
        return()=>{window.clearTimeout(refreshTimer);window.removeEventListener('komod-library-changed',refreshLibrary)};
    },[activeSection,activeSavedFilterId,browseAllFiles,effectiveFolderId,effectiveSearchQuery,favoriteOnly,hiddenOnly,queryClient,showHidden]);

    const pullEnabled = !(window as Window & { Telegram?: { WebApp?: { initData?: string } } }).Telegram?.WebApp?.initData;
    const handlePullStart = (event: React.TouchEvent<HTMLDivElement>) => {
        pullStart.current = undefined;
        if (!pullEnabled || event.currentTarget.scrollTop > 0 || event.touches.length !== 1) return;
        const point = event.touches[0];
        pullStart.current = {x:point.clientX, y:point.clientY};
    };
    const handlePullMove = (event: React.TouchEvent<HTMLDivElement>) => {
        const start = pullStart.current;
        if (!start || event.currentTarget.scrollTop > 0) return;
        const point = event.touches[0];
        const distance = Math.max(0, point.clientY - start.y);
        if (event.touches.length !== 1 || Math.abs(point.clientX-start.x) > Math.max(10, distance)) {
            pullStart.current = undefined;
            setPullDistance(0);
            return;
        }
        setPullDistance(Math.min(78, distance * 0.55));
    };
    const handlePullEnd = (event: React.TouchEvent<HTMLDivElement>) => {
        if (pullStart.current && event.type === 'touchend' && !event.defaultPrevented && pullDistance >= 52) { handleRefresh(); addToast('کمد تازه شد ✨'); }
        pullStart.current = undefined;
        setPullDistance(0);
    };

    // Handle drag-drop file to folder
    const updateFile = updateFileMutation.mutateAsync;
    const handleFileDrop = useCallback(async (fileId: number, folderId: number) => {
        await updateFile({ id: fileId, folder_id: folderId });
    }, [updateFile]);

    // Handle file rename
    const handleRenameFile = useCallback(async (newName: string) => {
        if (!renameFile) return;
        const id=renameFile.id;
        setRenameFile(null);
        addToast('تغییر نام در پس‌زمینه شروع شد…','info');
        void updateFileMutation.mutateAsync({ id, file_name: newName }).then(()=>addToast('نام فایل تغییر کرد.','success')).catch(()=>addToast('تغییر نام فایل انجام نشد.','error'));
    }, [addToast, renameFile, updateFileMutation, setRenameFile]);

    // Handle folder rename
    const handleRenameFolder = useCallback(async (newName: string) => {
        if (!renameFolder) return;
        const id=renameFolder.id;
        setRenameFolder(null);
        addToast('تغییر نام در پس‌زمینه شروع شد…','info');
        void updateFolderMutation.mutateAsync({ id, name: newName }).then(()=>addToast('نام کشو تغییر کرد.','success')).catch(()=>addToast('تغییر نام کشو انجام نشد.','error'));
    }, [addToast, renameFolder, updateFolderMutation, setRenameFolder]);

    const handleSaveDescription = useCallback(async (description: string) => {
        if (!descriptionItem) return;
        const target=descriptionItem;
        setDescriptionItem(null);
        addToast('ذخیره توضیحات در پس‌زمینه شروع شد…','info');
        const request=target.type==='file'?updateFileMutation.mutateAsync({id:target.item.id,description}):updateFolderMutation.mutateAsync({id:target.item.id,description});
        void request.then(()=>addToast('توضیحات ذخیره شد.','success')).catch(()=>addToast('ذخیره توضیحات انجام نشد.','error'));
    }, [addToast, descriptionItem, updateFileMutation, updateFolderMutation, setDescriptionItem]);

    const handleBatchEdit = useCallback(async (data: Omit<BatchFileEdit, 'ids'>) => {
        const ids=Array.from(selectedFileIds);
        setShowBatchEdit(false);
        clearSelection();
        addToast('ویرایش گروهی در پس‌زمینه شروع شد…','info');
        void batchUpdateFilesMutation.mutateAsync({ids,...data}).then(()=>addToast(`${ids.length.toLocaleString('fa-IR')} فایل با موفقیت ویرایش شد`,'success')).catch(()=>addToast('ویرایش گروهی فایل‌ها انجام نشد.','error'));
    }, [addToast, batchUpdateFilesMutation, clearSelection, selectedFileIds]);

    useEffect(() => {
        localStorage.setItem('komod-sort', JSON.stringify(sortCriteria));
    }, [sortCriteria]);

    // Navigate to folder
    const updateFolderRoute=(id:number|null)=>{
        const url=new URL(window.location.href);
        url.pathname='/';
        if(id===null)url.searchParams.delete('folder');
        else url.searchParams.set('folder',String(id));
        url.searchParams.delete('preview');
        const target=`${url.pathname}${url.search}${url.hash}`;
        if(`${window.location.pathname}${window.location.search}${window.location.hash}`!==target)window.history.pushState({komodFolder:true},'',target);
        setRouteFolderId(id);
    };
    const navigateToFolder = useCallback((folder: Folder | null) => {
        if (folder === null) {
            setCurrentFolderId(null);
            setBreadcrumbs([{ id: null, name: 'کمد من' }]);
            updateFolderRoute(null);
        } else {
            setCurrentFolderId(folder.id);
            setBreadcrumbs([...breadcrumbs, { id: folder.id, name: folder.name }]);
            updateFolderRoute(folder.id);
        }
        clearSelection();
    }, [breadcrumbs, clearSelection, setBreadcrumbs, setCurrentFolderId]);

    // Navigate via breadcrumbs
    const navigateToBreadcrumb = useCallback((index: number) => {
        const target = breadcrumbs[index];
        setCurrentFolderId(target.id);
        setBreadcrumbs(breadcrumbs.slice(0, index + 1));
        updateFolderRoute(target.id);
        clearSelection();
    }, [breadcrumbs, clearSelection, setBreadcrumbs, setCurrentFolderId]);

    const navigateToParentFolder = useCallback(() => {
        if (breadcrumbs.length > 1) navigateToBreadcrumb(breadcrumbs.length - 2);
    }, [breadcrumbs.length, navigateToBreadcrumb]);

    useEffect(() => {
        if (activeSection === 'playlists') return;
        const backButton = (window as Window & { Telegram?: { WebApp?: { BackButton?: { show: () => void; hide: () => void; onClick: (handler: () => void) => void; offClick: (handler: () => void) => void } } } }).Telegram?.WebApp?.BackButton;
        if (!backButton) return;
        const canGoBack = activeSection === 'files' && breadcrumbs.length > 1;
        const goBack = openPackId!==null?()=>{setOpenPackId(null);setEditOnOpen(false);setRestorePackFileId(null)}:drawerChat?()=>setDrawerChat(false):navigateToParentFolder;
        if (canGoBack) {
            backButton.show();
            backButton.onClick(goBack);
        } else {
            backButton.hide();
        }
        return () => {
            if (canGoBack) backButton.offClick(goBack);
        };
    }, [activeSection, breadcrumbs.length, navigateToParentFolder,drawerChat,openPackId]);

    // Handle delete confirmation
    const handleDeleteConfirm = async (deleteContents: boolean) => {
        if (!deleteConfirm) return;
        const { type, items } = deleteConfirm;
        setDeleteConfirm(null);
        clearSelection();
        addToast('حذف در پس‌زمینه شروع شد…', 'info');

        try {
            if (type === 'file') {
                const ids = items.map(i => i.id);
                await deleteFilesMutation.mutateAsync(ids);
            } else if (type === 'folder') {
                const ids = items.map(i => i.id);
                if (ids.length > 1) {
                    await deleteFoldersMutation.mutateAsync({ ids, deleteContents });
                } else {
                    await deleteFolderMutation.mutateAsync({ id: ids[0], deleteContents });
                }
            } else if (type === 'multiple') {
                 // Split into files and folders
                 const fileIds = items.filter(i => 'file_name' in i).map(i => i.id);
                 const folderIds = items.filter(i => 'name' in i && !('file_name' in i)).map(i => i.id);

                 if (folderIds.length > 0) await deleteFoldersMutation.mutateAsync({ ids: folderIds, deleteContents });
                 if (fileIds.length > 0) await deleteFilesMutation.mutateAsync(fileIds);
            }
            addToast('موارد انتخاب‌شده با موفقیت حذف شدند.', 'success');
        } catch (error) {
            console.error('Delete failed:', error);
            addToast('حذف موارد انتخاب‌شده انجام نشد.', 'error');
        }
    };



    // Handle Paste
    const handlePaste = useCallback(() => {
        if (!clipboard) return;
        if (clipboard.mode === 'copy') { addToast('در حال حاضر فقط جابه‌جایی فایل‌ها پشتیبانی می‌شود.','error'); return; }
        const fileIds=clipboard.files.map(file=>file.id), folderIds=clipboard.folders.map(folder=>folder.id), destination=currentFolderId;
        setClipboard(null);
        addToast('جابه‌جایی در پس‌زمینه شروع شد…','info');
        void Promise.all([
            ...(fileIds.length?[moveFilesMutation.mutateAsync({ids:fileIds,folderId:destination})]:[]),
            ...(folderIds.length?[moveFoldersMutation.mutateAsync({ids:folderIds,folderId:destination})]:[]),
        ]).then(()=>addToast(`${(fileIds.length+folderIds.length).toLocaleString('fa-IR')} مورد جابه‌جا شد.`,'success')).catch(error=>{console.error('Paste failed:',error);addToast('جابه‌جایی انجام نشد.','error')});
    }, [addToast, clipboard, currentFolderId, moveFilesMutation, moveFoldersMutation, setClipboard]);


    const dragFrame = useRef(0);
    const dragGeometry = useRef<Array<{file:boolean;id:number;x:number;y:number;width:number;height:number}>>([]);
    const pendingDrag = useRef<null|(()=>void)>(null);
    useEffect(()=>()=>window.cancelAnimationFrame(dragFrame.current), []);
    // Selection Box Logic
    const handleMouseDown = (e: React.MouseEvent) => {
        if (e.button !== 0) return; // Only left click
        // If clicking on a card or button, ignore
        if ((e.target as HTMLElement).closest('[data-file-id], [data-folder-id]') ||
            (e.target as HTMLElement).closest('button') ||
            (e.target as HTMLElement).closest('.sidebar')) return;

        setIsSelecting(true);
        // Determine relative position in the container
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
            const startX = e.clientX - rect.left + containerRef.current!.scrollLeft;
            const startY = e.clientY - rect.top + containerRef.current!.scrollTop;
            const container = containerRef.current!;
            dragGeometry.current = Array.from(container.querySelectorAll<HTMLElement>('[data-file-id],[data-folder-id]'), element=>{
                const {left,top,width,height} = element.getBoundingClientRect();
                return {file:!!element.dataset.fileId,id:Number(element.dataset.fileId||element.dataset.folderId),
                    x:left-rect.left+container.scrollLeft,y:top-rect.top+container.scrollTop,width,height};
            });
            selectionStart.current = { x: startX, y: startY };
            setSelectionBox({ x1: startX, y1: startY, x2: startX, y2: startY, active: true });
        }

        if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
            clearSelection();
        }
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        if (!isSelecting || !containerRef.current) return;

        const {clientX,clientY} = e;
        pendingDrag.current = () => {
            const container = containerRef.current;
            if(!container)return;
            const rect=container.getBoundingClientRect();
            const {x:x1,y:y1}=selectionStart.current;
            const x2=clientX-rect.left+container.scrollLeft, y2=clientY-rect.top+container.scrollTop;
            setSelectionBox({x1,y1,x2,y2,active:true});
            const files:number[]=[], folders:number[]=[];
            for(const item of dragGeometry.current){
                if(item.x < Math.max(x1,x2) && item.x+item.width > Math.min(x1,x2)
                    && item.y < Math.max(y1,y2) && item.y+item.height > Math.min(y1,y2)){
                    (item.file?files:folders).push(item.id);
                }
            }
            const state=useAppStore.getState();
            if(files.length===state.selectedFileIds.size && folders.length===state.selectedFolderIds.size
                && files.every(id=>state.selectedFileIds.has(id)) && folders.every(id=>state.selectedFolderIds.has(id)))return;
            if(files.length||folders.length)selectAll(files,folders);
            else clearSelection();
        };
        if(!dragFrame.current)dragFrame.current=window.requestAnimationFrame(()=>{
            dragFrame.current=0;
            pendingDrag.current?.();
            pendingDrag.current=null;
        });
    };

    const handleMouseUp = () => {
        if (isSelecting) {
            window.cancelAnimationFrame(dragFrame.current);
            dragFrame.current=0;
            pendingDrag.current?.();
            pendingDrag.current=null;
            dragGeometry.current=[];
            setIsSelecting(false);
            setSelectionBox(null);
        }
    };

    // Handle File Open / Play
    const handleFileOpen = (file: TelegramFile) => {
        if (file.prefer_text_view && file.description?.trim()) {
            setContentPreviewFile(file);
        } else if (file.file_type === 'video' || file.file_type === 'audio') {
            const queue = (displayFiles || []).filter(item => item.file_type === file.file_type);
            const index = queue.findIndex(item => item.id === file.id);
            startQueue(index >= 0 ? queue : [file], index >= 0 ? index : 0);
        } else if (file.file_type === 'image' || file.file_type === 'document' || canPreviewText(file)) {
            setContentPreviewFile(file);
        }
    };

    const downloadSelectedFiles = async () => {
        addToast('دانلود شروع شد؛ پیشرفت در مرکز انتقال‌ها نمایش داده می‌شود.', 'info');
        for (const file of selectedFilesForActions) {
            try {
                await downloadFileToDevice(file);
            } catch (error:any) { if(error?.code!=='ERR_CANCELED')addToast(`دانلود «${file.file_name}» انجام نشد.`,'error'); }
        }
        addToast('پردازش دانلود فایل‌های انتخاب‌شده تمام شد.');
    };

    const openImportLink = () => {
        const validIncoming=incomingFolderId===null||incomingFolderId===defaultFolder?.id||importFolderOptions.some(option=>Number(option.value)===incomingFolderId);
        if(!validIncoming){localStorage.setItem('komod-incoming-folder','default');setIncomingFolderSetting('default')}
        setImportFolder(validIncoming?incomingFolderId:(defaultFolder?.id??null));
        setImportDeliveryMode('library'); setImportDestinationIds([]);
        setShowAddMenu(false); setShowImportLink(true);
    };
    const loadDriveFolder=async(id='root',name='درایو من',reset=false)=>{setDriveLoading(true);try{const {data}=await api.get<DriveEntry[]>('/files/drive/browse',{params:{folder_id:id}});setDriveEntries(data);setDrivePath(previous=>{if(reset||id==='root')return[{id:'root',name:'درایو من'}];const existing=previous.findIndex(item=>item.id===id);return existing>=0?previous.slice(0,existing+1):[...previous,{id,name}]})}catch(error:any){addToast(error?.response?.data?.detail||'خواندن فایل‌های گوگل درایو انجام نشد.','error')}finally{setDriveLoading(false)}};
    const fetchDriveConnection=async()=>{const {data}=await api.get<DriveConnection>('/files/drive/status');setDriveConnection(data);return data};
    const openImportDrive = () => { setDriveFolder(incomingFolderId);setDriveSelected(new Set());setDriveSelectedDetails({});setDriveSendToTelegram(false);setDriveDestinationIds([]);setShowAddMenu(false);setShowImportDrive(true);void (async()=>{try{const data=await fetchDriveConnection();if(data.connected&&data.mode==='full'&&driveBrowserVisible)void loadDriveFolder('root','درایو من',true)}catch{setDriveConnection(null)}})() };
    const toggleDriveBrowser=async()=>{const next=!driveBrowserVisible;setDriveBrowserVisible(next);localStorage.setItem('komod-drive-browser-visible',next?'1':'0');if(next&&driveConnection?.mode==='full')await loadDriveFolder('root','درایو من',true)};
    const connectGoogleDrive=async(mode:'full'|'picker'='picker')=>{setDriveConnecting(true);try{const {data}=await api.get<{url:string}>('/files/drive/connect',{params:{mode}});window.location.href=data.url}catch(error:any){setDriveConnecting(false);addToast(error?.response?.data?.detail||'شروع اتصال گوگل انجام نشد.','error')}};
    const connectGoogleDriveForUpload=(mode:'full'|'picker')=>{sessionStorage.setItem('komod-drive-upload-pending',JSON.stringify(driveUploadFileIds));void connectGoogleDrive(mode)};
    const openGoogleDrivePicker=async()=>{
        if(!driveConnection?.picker_configured){addToast('انتخاب‌گر عمومی گوگل هنوز روی سرور تنظیم نشده است.','error');return}
        if(!driveConnection.connected){await connectGoogleDrive('picker');return}
        try{
            setDriveLoading(true);
            if(driveConnection.mode!=='picker'){
                const pickerAccount=(driveConnection.accounts||[]).find(account=>account.mode==='picker');
                if(!pickerAccount){setDriveLoading(false);await connectGoogleDrive('picker');return}
                await api.post('/files/drive/switch',{email:pickerAccount.email,mode:'picker'});
                await fetchDriveConnection();
            }
            const [{data}]=await Promise.all([api.get<{access_token:string;developer_key:string;app_id:string}>('/files/drive/picker-config'),loadGooglePicker()]);
            const google=(window as any).google;
            const view=new google.picker.DocsView(google.picker.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false);
            const picker=new google.picker.PickerBuilder().setOAuthToken(data.access_token).setDeveloperKey(data.developer_key).setAppId(data.app_id).setOrigin(window.location.origin).setLocale('fa').addView(view).enableFeature(google.picker.Feature.MULTISELECT_ENABLED).setCallback((result:any)=>{
                if(result.action!==google.picker.Action.PICKED)return;
                const picked:DriveEntry[]=(result.docs||[]).map((doc:any)=>({id:doc.id||doc[google.picker.Document.ID],name:doc.name||doc[google.picker.Document.NAME],mimeType:doc.mimeType||doc[google.picker.Document.MIME_TYPE]}));
                setDriveSelected(new Set(picked.map(item=>item.id)));
                setDriveSelectedDetails(Object.fromEntries(picked.map(item=>[item.id,item])));
                addToast(`${picked.length.toLocaleString('fa-IR')} فایل انتخاب شد.`);
            }).build();
            picker.setVisible(true);
        }catch(error:any){addToast(error?.response?.data?.detail||'بازکردن انتخاب‌گر گوگل انجام نشد.','error')}finally{setDriveLoading(false)}
    };
    const switchGoogleDrive=async(email:string,mode:'full'|'picker')=>{try{await api.post('/files/drive/switch',{email,mode});const data=await fetchDriveConnection();setDriveSelected(new Set());setDriveSelectedDetails({});setDriveEntries([]);if(data.mode==='full'&&driveBrowserVisible)await loadDriveFolder('root','درایو من',true);addToast('حساب گوگل عوض شد.')}catch(error:any){addToast(error?.response?.data?.detail||'تغییر حساب انجام نشد.','error')}};
    const disconnectGoogleDrive=async()=>{if(!driveConnection?.email||!driveConnection.mode)return;try{await api.delete('/files/drive/disconnect',{params:{email:driveConnection.email,mode:driveConnection.mode}});const data=await fetchDriveConnection();setDriveEntries([]);setDriveSelected(new Set());setDriveSelectedDetails({});if(data.connected&&data.mode==='full'&&driveBrowserVisible)await loadDriveFolder('root','درایو من',true);addToast('حساب گوگل خارج شد.')}catch(error:any){addToast(error?.response?.data?.detail||'خروج از حساب انجام نشد.','error')}};
    const submitDriveUpload=async()=>{if(!driveUploadFileIds.length)return;setDriveUploadSubmitting(true);try{const {data}=await api.post<{job_ids:string[];message:string}>('/files/drive/upload',{file_ids:driveUploadFileIds,folder_id:driveUploadFolderId});const names=new Map(driveUploadFiles.map(item=>[item.id,item.file_name]));setImportJobs(previous=>mergeImportStatuses(previous,data.job_ids.map((id,index)=>({id,source:'drive' as const,url:`cabinet://${driveUploadFileIds[index]}`,title:names.get(driveUploadFileIds[index])||'فایل کمد',state:'queued',message:'در صف ارسال به گوگل درایو',progress:1}))));setImportPanelMode(defaultTransferPanelMode());setShowDriveUpload(false);addToast(data.message,'success')}catch(error:any){addToast(error?.response?.data?.detail||'ثبت ارسال به گوگل درایو انجام نشد.','error')}finally{setDriveUploadSubmitting(false)}};
    const openSpeechTools = (mode:'tts'|'stt') => {
        localStorage.setItem('komod-settings-target','tts');
        localStorage.setItem('komod-speech-mode',mode);
        sessionStorage.setItem('komod-settings-return-section','files');
        setActiveSection('settings');
        window.history.pushState({},'', '/settings');
    };
    const openWatchTogether = () => {
        if(!roomsEnabled)return;
        setShowAddMenu(false);
        setActiveSection('rooms');
        if (window.location.pathname !== '/rooms') window.history.pushState({},'', '/rooms');
        window.dispatchEvent(new PopStateEvent('popstate'));
    };
    const openSelectedSTT = (files:TelegramFile[]) => {
        const eligible=files.filter(file=>file.file_type==='audio'||file.file_type==='video');
        if(!eligible.length)return;
        localStorage.setItem('komod-stt-source-files',JSON.stringify(eligible.map(file=>file.id)));
        if(eligible.length===1){localStorage.setItem('komod-stt-source-file',String(eligible[0].id));localStorage.setItem('komod-stt-source-title',eligible[0].file_name)}
        setMobileMore(null);
        cancelSelection();
        openSpeechTools('stt');
    };
    const submitImportLink = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!importUrls.length || (importDeliveryMode!=='library'&&!importReady)) return;
        if (importUrls.length>100) { addToast('هر بار حداکثر ۱۰۰ لینک را وارد کن.','error'); return; }
        if (importUrls.some(url => !classifyImportUrl(url))) { addToast('یکی از لینک‌ها معتبر نیست؛ فقط یوتیوب، اینستاگرام، پینترست و Castbox پذیرفته می‌شود.', 'error'); return; }
        const queuedUrls=[...importUrls];
        const queuedQualities={...importQualities};
        const queuedMetadata={...importMetadata};
        setShowImportLink(false);sessionStorage.removeItem('komod-pending-share');
        setImportUrl('');
        setImportPanelMode(defaultTransferPanelMode());
        addToast(`${queuedUrls.length.toLocaleString('fa-IR')} لینک در پس‌زمینه در حال ثبت است.`,'info');
        try {
            let lastMessage='';
            const jobs:string[]=[];
            const batchId=Array.from(crypto.getRandomValues(new Uint8Array(16)), byte=>byte.toString(16).padStart(2,'0')).join('');
            const rejected:Array<{url:string;title:string;message:string}>=[];
            for (let index=0; index<queuedUrls.length; index++) {
                const url=queuedUrls[index], platform=classifyImportUrl(url);
                const metadata=queuedMetadata[url];
                try {
                    const result = await importLinkMutation.mutateAsync({ url, folder_id: importFolder === 'new' ? currentFolderId : importFolder, new_folder_name: importFolder === 'new' && index===0 ? importFolderName.trim() : undefined, quality: platform === 'instagram' || platform === 'pinterest' || platform === 'castbox' ? 'auto' : (queuedQualities[url]||importQuality), save_to_library:importDeliveryMode!=='telegram', send_to_telegram:importDeliveryMode!=='library', destination_ids:importDestinationIds, title:metadata?.title||undefined, author:metadata?.author||undefined, batch_id:batchId });
                    lastMessage=result.message;
                    jobs.push(result.job_id);
                    setImportJobs(previous => mergeImportStatuses(previous, [{id:result.job_id,source:'link',url,title:result.title||metadata?.title||undefined,author:metadata?.author||undefined,state:'queued',message:'در صف پردازش',saved:0}]));
                    setImportPanelMode(defaultTransferPanelMode());
                } catch(error:any) {
                    rejected.push({url,title:metadata?.title||url,message:error?.response?.data?.detail||'ثبت لینک انجام نشد.'});
                }
            }
            try { await api.post('/files/import-link/batch/finalize',{batch_id:batchId,job_ids:jobs,rejected}); }
            catch { addToast('ثبت گزارش افزودن لینک انجام نشد؛ وضعیت هر لینک در انتقال‌ها ثبت شده است.','error'); }
            setImportFolderName('');setImportQualities({});
            addToast(queuedUrls.length>1 ? `${jobs.length.toLocaleString('fa-IR')} لینک به صف اضافه شد${rejected.length ? `؛ ${rejected.length.toLocaleString('fa-IR')} مورد ثبت نشد` : ''}.` : (rejected[0]?.message||lastMessage));
            jobs.forEach(jobId => { void (async () => {
                for (let attempt=0; attempt<90; attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 3000));
                    try {
                        const {data}=await api.get<{state:'queued'|'downloading'|'saving'|'paused'|'cancelled'|'done'|'error';message:string;saved:number;progress?:number;title?:string;author?:string}>(`/files/import-link/status/${jobId}`);
                        setImportJobs(previous => previous.map(job => job.id === jobId ? {...job,...data} : job));
                        if(data.state==='done'){ addToast(`${data.saved.toLocaleString('fa-IR')} فایل از لینک به کمد اضافه شد ✅`); handleRefresh(); return; }
                        if(data.state==='error'||data.state==='cancelled'){ if(data.state==='error') addToast(data.message,'error'); else window.setTimeout(()=>dismissImportJobs([jobId]),1200); return; }
                    } catch { return; }
                }
            })(); });
        } catch (error: any) { addToast(error?.response?.data?.detail || 'ثبت لینک انجام نشد.', 'error'); }
    };

    const submitDriveImport = async (event: React.FormEvent) => {
        event.preventDefault();
        const urls=extractImportUrls(driveUrl);
        if((driveSendToTelegram&&!driveReady)||(!urls.length&&!driveSelected.size))return;
        try{
            setDriveSubmitting(true);
            const added:ImportStatus[]=[];
            if(driveSelected.size){const chosen=Object.values(driveSelectedDetails),names=Object.fromEntries(chosen.map(item=>[item.id,item.name])),mimeTypes=Object.fromEntries(chosen.map(item=>[item.id,item.mimeType]));const {data}=await api.post<{job_ids:string[]}>('/files/drive/import-selected',{file_ids:Array.from(driveSelected),file_names:names,mime_types:mimeTypes,folder_id:driveFolder,send_to_telegram:driveSendToTelegram,destination_ids:driveDestinationIds});data.job_ids.forEach((id,index)=>added.push({id,source:'drive',url:`drive://${Array.from(driveSelected)[index]}`,folder_id:driveFolder,state:'queued',message:'در صف دریافت از گوگل درایو',saved:0,progress:1}))}
            for(const url of urls){const {data}=await api.post<{job_id:string}>('/files/import-drive',{url,folder_id:driveFolder,send_to_telegram:driveSendToTelegram,destination_ids:driveDestinationIds});added.push({id:data.job_id,source:'drive',url,folder_id:driveFolder,state:'queued',message:'در صف دریافت از گوگل درایو',saved:0,progress:1})}
            setImportJobs(previous=>mergeImportStatuses(previous,added));
            setImportPanelMode(defaultTransferPanelMode());
            setShowImportDrive(false);
            setDriveUrl('');
            setDriveSelected(new Set());
            setDriveSelectedDetails({});
            addToast(`${added.length.toLocaleString('fa-IR')} فایل گوگل درایو به صف انتقال اضافه شد.`);
        }catch(error:any){
            addToast(error?.response?.data?.detail||'انتقال از گوگل درایو شروع نشد.','error');
        }finally{setDriveSubmitting(false)}
    };

    const controlImportJob = async (jobId:string, action:'pause'|'cancel'|'retry') => {
        try {
            const job=importJobs.find(item=>item.id===jobId);
            if(job?.source==='drive'&&action!=='cancel')return;
            const endpoint=job?.source==='drive'?`/files/import-drive/status/${jobId}/cancel`:`/files/import-link/status/${jobId}/${action}`;
            const {data}=await api.post<any>(endpoint);
            if(action==='retry'&&data.job_id){setImportJobs(previous=>[...previous.filter(job=>job.id!==jobId),{id:data.job_id,source:'link',...data.status}]);addToast('دوباره به صف اضافه شد.');return}
            setImportJobs(previous=>previous.map(job=>job.id===jobId?{...job,...data}:job));
            if (data.state === 'cancelled') window.setTimeout(()=>dismissImportJobs([jobId]),1200);
        } catch (error:any) { addToast(error?.response?.data?.detail || 'تغییر وضعیت انجام نشد.','error'); }
    };

    const handleCreateText = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!textContent.trim()) return;
        const rawName = textFileName.trim() || 'یادداشت تازه';
        const fileName = /\.(md|txt)$/i.test(rawName) ? rawName : `${rawName}.md`;
        const saveToOutbox = async () => {
            await queueOfflineText(fileName, textContent, textFolder);
            setShowTextComposer(false); setTextFileName('یادداشت تازه'); setTextContent('');localStorage.removeItem('komod-new-note-draft');
            addToast('یادداشت روی دستگاه ذخیره شد؛ وقتی آنلاین بشی خودکار به کمد اضافه می‌شه 📝');
        };
        if (!navigator.onLine || localStorage.getItem('komod-force-offline') === '1') { await saveToOutbox(); return; }
        try {
            await uploadFileMutation.mutateAsync({ file: new File([textContent], fileName, { type: 'text/markdown;charset=utf-8' }), folderId: textFolder });
            setShowTextComposer(false);
            setTextFileName('یادداشت تازه');
            setTextContent('');
            localStorage.removeItem('komod-new-note-draft');
            addToast('یادداشت به کمد اضافه شد 📝');
            handleRefresh();
        } catch (error: any) {
            if (!navigator.onLine || !error?.response) await saveToOutbox();
            else addToast('ذخیره یادداشت انجام نشد.', 'error');
        }
    };
    const addNoteAttachment=async(input:File)=>{
        const editor=noteEditorRef.current;
        const start=editor?.selectionStart??textContent.length;
        const end=editor?.selectionEnd??start;
        try{
            const uploaded=await uploadFileMutation.mutateAsync({file:input,folderId:textFolder,embedded:true});
            const label=input.name.replace(/[^\p{L}\p{N} ._-]/gu,'').trim()||'پیوست';
            const markdown=input.type.startsWith('image/')?`![${label}](/api/stream/${uploaded.id})`:`[${label}](komod://file/${uploaded.id})`;
            setTextContent(current=>`${current.slice(0,start)}${current.slice(0,start).endsWith('\n')?'':'\n'}${markdown}\n${current.slice(end)}`);
            addToast('فایل در متن درج شد.');
        }catch{addToast('افزودن پیوست انجام نشد.','error')}
    };
    const pasteNoteImage=(event:React.ClipboardEvent<HTMLTextAreaElement>)=>{
        const image=Array.from(event.clipboardData.files).find(item=>item.type.startsWith('image/'))
            ??Array.from(event.clipboardData.items).find(item=>item.type.startsWith('image/'))?.getAsFile();
        if(image){event.preventDefault();void addNoteAttachment(image)}
    };

    useEffect(()=>{
        const handleConfiguredShortcut=(event:KeyboardEvent)=>{
            if(activeSection!=='files'||drawerChat||openPackId!==null||showTextComposer||showAddMenu||showKashoobUpload||showImportLink||showImportDrive||showNewFolder||previewFile)return;
            const action=shortcutAction(event,'cabinet');if(!action)return;
            event.preventDefault();
            switch(action){
                case 'upload':uploadInputRef.current?.click();break;
                case 'note':setTextFolder(incomingFolderForType('text'));setTextEditorPreview(false);setShowTextComposer(true);break;
                case 'folder':setShowNewFolder(true);break;
                case 'link':openImportLink();break;
                case 'drive':openImportDrive();break;
                case 'tts':openSpeechTools('tts');break;
                case 'stt':openSpeechTools('stt');break;
                case 'watch':openWatchTogether();break;
                case 'search':setMobileSearch(true);requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('input[placeholder="جست‌وجو در کمد…"]')?.focus());break;
                case 'refresh':handleRefresh();break;
            }
        };
        document.addEventListener('keydown',handleConfiguredShortcut);
        return()=>document.removeEventListener('keydown',handleConfiguredShortcut);
    });
    // Keyboard shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Never intercept typing or editing shortcuts.
            const target = e.target as HTMLElement | null;
            if (target && (['INPUT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable)) return;

            // Shortcuts must not act on the library behind the viewer.
            if(drawerChat||openPackId!==null)return;
            // Escape - close modals or clear selection
            if (e.key === 'Escape') {
                if (previewFile) setPreviewFile(null);
                else if (showNewFolder) setShowNewFolder(false);
                else if (moveItems) setMoveItems(null);
                else if (deleteConfirm) setDeleteConfirm(null);
                else clearSelection();
            }

            // Ctrl+A - select all
            if (e.ctrlKey && e.key === 'a' && displayFiles) {
                e.preventDefault();
                const allFileIds = displayFiles.map(f => f.id);
                const allFolderIds = folders?.map(f => f.id) || [];
                selectAll(allFileIds, allFolderIds);
            }

            // Delete - delete selected
            if (e.key === 'Delete' && (selectedFileIds.size > 0 || selectedFolderIds.size > 0)) {
                e.preventDefault();
                const selectedFiles = displayFiles?.filter(f => selectedFileIds.has(f.id)) || [];
                const selectedFolders = folders?.filter(f => selectedFolderIds.has(f.id)) || [];
                if (selectedFiles.length > 0 || selectedFolders.length > 0) {
                    setDeleteConfirm({ type: 'multiple', items: [...selectedFiles, ...selectedFolders] });
                }
            }

            // F2 - rename selected
            if (e.key === 'F2') {
                e.preventDefault();
                if (selectedFileIds.size === 1) {
                    const file = displayFiles?.find(f => selectedFileIds.has(f.id));
                    if (file) setRenameFile(file);
                } else if (selectedFolderIds.size === 1) {
                    const folder = folders?.find(f => selectedFolderIds.has(f.id));
                    if (folder) setRenameFolder(folder);
                }
            }

            // Backspace - go to parent folder
            if (e.key === 'Backspace' && breadcrumbs.length > 1) {
                navigateToBreadcrumb(breadcrumbs.length - 2);
            }

            // Ctrl+C - Copy
            if (e.ctrlKey && e.key === 'c' && (selectedFileIds.size > 0 || selectedFolderIds.size > 0)) {
                e.preventDefault();
                const selectedFiles = displayFiles?.filter(f => selectedFileIds.has(f.id)) || [];
                const selectedFolders = folders?.filter(f => selectedFolderIds.has(f.id)) || [];
                setClipboard({ mode: 'copy', files: selectedFiles, folders: selectedFolders });
            }

            // Ctrl+X - Cut
            if (e.ctrlKey && e.key === 'x' && (selectedFileIds.size > 0 || selectedFolderIds.size > 0)) {
                e.preventDefault();
                const selectedFiles = displayFiles?.filter(f => selectedFileIds.has(f.id)) || [];
                const selectedFolders = folders?.filter(f => selectedFolderIds.has(f.id)) || [];
                setClipboard({ mode: 'cut', files: selectedFiles, folders: selectedFolders });
            }

            // Ctrl+V - Paste
            if (e.ctrlKey && e.key === 'v' && clipboard && (clipboard.files.length > 0 || clipboard.folders.length > 0)) {
                e.preventDefault();
                handlePaste();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [
        previewFile, showNewFolder, moveItems, deleteConfirm, drawerChat, openPackId,
        selectedFileIds, displayFiles, breadcrumbs, clipboard,
        currentFolderId, handlePaste, handleRefresh,
        setPreviewFile, setShowNewFolder, setMoveItems, setDeleteConfirm,
        clearSelection, selectAll, setRenameFile, navigateToBreadcrumb, setClipboard, folders
    ]);

    // Keep selectedFiles in sync with selectedFileIds
    const selectedFilesForActions = useMemo(() => selectedFileIds.size
        ? displayFiles.filter(file => selectedFileIds.has(file.id)) : [], [displayFiles, selectedFileIds]);
    useEffect(() => {
        setSelectedFiles(selectedFilesForActions);
    }, [selectedFilesForActions, setSelectedFiles]);

    // Infinite scrolling
    useEffect(() => {
        const handleScroll = () => {
            if (containerRef.current && showFiles && !searchPending && !isLoading && !filesFetching && hasMore && activeSection === 'files' && filesList?.page === page) {
                const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
                if (scrollTop + clientHeight >= scrollHeight - Math.min(640, clientHeight * 0.75)) {
                    setPage(current => current === page ? current + 1 : current);
                }
            }
        };

        const container = containerRef.current;
        if (container) {
            container.addEventListener('scroll', handleScroll, {passive:true});
            // A fast swipe or a tall window may leave the end in view
            // when the pending response arrives, with no further scroll event.
            const frame = requestAnimationFrame(() => {
                if(container.clientHeight>0 && container.scrollHeight>0)handleScroll();
            });
            return () => {
                cancelAnimationFrame(frame);
                container.removeEventListener('scroll', handleScroll);
            };
        }
    }, [isLoading, filesFetching, filesList?.page, hasMore, activeSection, page, showFiles, searchPending]);

    const selectedSpeechFilesForActions = selectedFilesForActions.filter(file=>file.file_type==='audio'||file.file_type==='video');
    const selectedTextFilesForActions = selectedFilesForActions.filter(file=>canPreviewText(file));
    const selectedPlayableFilesForActions = selectedFilesForActions.filter(file => file.file_type === 'audio' || file.file_type === 'video');
    const selectedFoldersForActions = folders?.filter(folder => selectedFolderIds.has(folder.id)) || [];
    const selectedPacksForActions = visiblePacks.filter(pack=>selectedPackIds.has(pack.id));
    const selectedItems = [...selectedFilesForActions, ...selectedFoldersForActions];
    const hasSelectionActions = selectedItems.length > 0 || selectedPacksForActions.length > 0;
    useEffect(() => {
        if (!mobileMore && !desktopMore) return;
        if (!hasSelectionActions || activeSection !== 'files' || readOnlyWorkspace) {
            setMobileMore(null);
            setDesktopMore(null);
            return;
        }
        const closeHiddenMenu = () => {
            if (mobileMore && !mobileMore.getClientRects().length) setMobileMore(null);
            if (desktopMore && !desktopMore.getClientRects().length) setDesktopMore(null);
        };
        window.addEventListener('resize', closeHiddenMenu);
        return () => window.removeEventListener('resize', closeHiddenMenu);
    }, [mobileMore, desktopMore, hasSelectionActions, activeSection, readOnlyWorkspace]);
    const selectedItemCount=selectedItems.length+selectedPacksForActions.length;
    const combineSelectedTexts=()=>{if(selectedTextFilesForActions.length<2)return;const files=[...selectedTextFilesForActions],separatorMode=combineSeparator,includeNames=combineIncludeNames,rawTitle=combineTitle.trim()||'متن ترکیبی',folderId=effectiveFolderId;setShowCombineTexts(false);cancelSelection();addToast('ترکیب متن‌ها در پس‌زمینه شروع شد.','info');void (async()=>{try{const contents=await Promise.all(files.map(async file=>({file,content:(await api.get<{content:string}>(`/files/${file.id}/text`)).data.content})));const separator=separatorMode==='line'?'\n\n---\n\n':separatorMode==='blank'?'\n\n':'';const merged=contents.map(({file,content})=>`${includeNames?`## ${file.file_name}\n\n`:''}${content.trim()}`).join(separator);const name=/\.md$/i.test(rawTitle)?rawTitle:`${rawTitle}.md`;await uploadFileMutation.mutateAsync({file:new File([merged],name,{type:'text/markdown;charset=utf-8'}),folderId});addToast('فایل ترکیبی ساخته شد.','success')}catch(error:any){addToast(error?.response?.data?.detail||'ترکیب متن‌ها انجام نشد.','error')}})()};
    const selectFileRange=()=>{
        const ordered=(displayFiles||[]).map(file=>file.id);
        const selectedIndexes=ordered.map((id,index)=>selectedFileIds.has(id)?index:-1).filter(index=>index>=0);
        if(selectedIndexes.length<2){addToast('اول فایل ابتدا و انتهای بازه را انتخاب کن.','info');return}
        const first=Math.min(...selectedIndexes),last=Math.max(...selectedIndexes);
        selectAll(ordered.slice(first,last+1),Array.from(selectedFolderIds));
        addToast(`${(last-first+1).toLocaleString('fa-IR')} فایلِ بین دو انتخاب انتخاب شد.`);
    };
    const cancelAllImportJobs=async()=>{
        try{
            await Promise.all([api.post('/files/import-link/cancel-all'),api.post('/files/import-drive/cancel-all')]);
            setImportJobs(previous=>previous.map(job=>['queued','downloading','saving','paused'].includes(job.state)?{...job,state:'cancelled',message:'لغو شد',progress:0}:job));
            const cancelledIds=importJobs.filter(job=>['queued','downloading','saving','paused'].includes(job.state)).map(job=>job.id);
            window.setTimeout(()=>dismissImportJobs(cancelledIds),1200);
        }catch(error:any){addToast(error?.response?.data?.detail||'لغو صف انجام نشد.','error')}
    };
    const [guideTarget, setGuideTarget] = useState<HTMLDivElement | null>(null);
    const [headerTarget, setHeaderTarget] = useState<HTMLDivElement | null>(null);
    const showCounterSkeleton = (showPacks && packsLoading) || (showFolders && (foldersLoading || foldersFetching)) || (showFiles && (isLoading || (filesFetching && page === 1))) || (hiddenOnly && folderTreeLoading);
    const sectionTitle = activeSection === 'activity' ? 'فعالیت' : (breadcrumbs[breadcrumbs.length - 1]?.name || 'کمد من');
    const shownFolderCount = showFolders ? visibleFolders?.length || 0 : 0;
    const shownPackCount = showPacks ? visiblePacks.length : 0;
    const shownFileCount = showFiles ? displayFiles?.length || 0 : 0;
    const libraryError = Boolean((showFiles && filesError) || (showFolders && foldersError)
        || (showPacks && packsError) || (hiddenOnly && folderTreeError));
    const retryLibrary = () => queryClient.refetchQueries({ type:'active', predicate:query=>
        query.state.status==='error' && ['files','folders','folderTree','packs'].includes(String(query.queryKey[0])) },{cancelRefetch:false});
    const transcriptFileIds = useMemo(() => new Set((globalSTTJobs || [])
        .filter(job => job.state === 'done' && (job.content || job.file_id))
        .map(job => job.source_file_id)), [globalSTTJobs]);
    const cabinetItemsLayout = viewMode === 'list' ? 'flex flex-col gap-2' : viewMode === 'compact' ? 'grid grid-cols-4 gap-1.5 sm:grid-cols-6 md:gap-2' : viewMode === 'dense' ? 'grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6' : 'grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5';
    const displayPreferences = useCardDisplayPreferences();
    const splitDrawerContents = displayPreferences.splitDrawerContents && currentFolderId !== null && shownFolderCount > 0 && shownFileCount > 0;
    const filterSlide = useFilterSlide();
    const toggleFileType = (type: string | null) => {
        setActiveSavedFilterId(null);
        const next=type===null?[]:fileTypeFilter.includes(type)?fileTypeFilter.filter(value=>value!==type):[...fileTypeFilter,type];
        setContentScope(next.some(value=>value!=='pack')?'files':'all');
        const url=new URL(window.location.href);
        if(next.length)url.searchParams.set('type',next.join(','));
        else url.searchParams.delete('type');
        window.history.replaceState(window.history.state,'',`${url.pathname}${url.search}${url.hash}`);
        setFileTypeFilter(type);
        clearSelection();
        setSelectedPackIds(new Set());
    };
    const scopeSortFields:SortField[]=contentScope==='files'?['name','type','size','duration','created','updated']:contentScope==='folders'?['name','count','created','updated']:['name','created','updated'];
    const currentSort: SortCriterion = sortCriteria[0] ?? { field: 'created', direction: 'desc' };
    const updateSort = (next: SortCriterion) => { setActiveSavedFilterId(null); setSortCriteria([next]); };
    const applySavedFilter = (filter: SavedFilter) => {
        const [rawField, rawDirection] = (filter.sort || 'created:desc').split(':');
        const fields:SortField[]=['name','type','size','duration','created','updated'];
        const field=fields.includes(rawField as SortField)?rawField as SortField:'created';
        const direction=rawDirection==='asc'?'asc':'desc';
        setCurrentFolderId(null);
        setBreadcrumbs([{id:null,name:'کمد من'}]);
        updateFolderRoute(null);
        const url=new URL(window.location.href);
        if(filter.file_types.length)url.searchParams.set('type',filter.file_types.join(','));
        else url.searchParams.delete('type');
        window.history.replaceState(window.history.state,'',`${url.pathname}${url.search}${url.hash}`);
        setContentScope('files');
        setSearchQuery(filter.query);
        setFileTypeFilter(filter.file_types);
        setFavoriteOnly(filter.favorite_only);
        setSortCriteria([{field,direction}]);
        setActiveSavedFilterId(filter.id);
        setShowSort(false);
        clearSelection();
    };
    const removeSavedFilter = async (id:string) => {
        try{await updateSavedFilters.mutateAsync(savedFilters.filter(item=>item.id!==id));if(activeSavedFilterId===id)setActiveSavedFilterId(null);addToast('کشوی هوشمند حذف شد.');}
        catch{addToast('حذف فیلتر انجام نشد.','error')}
    };
    const visibleFileIds = useMemo(() => showFiles ? displayFiles.map(file => file.id) : [], [showFiles, displayFiles]);
    const visibleFolderIds = showFolders ? visibleFolders?.map(folder => folder.id) || [] : [];
    const totalSelectableFiles = showFiles ? (filesList?.total ?? visibleFileIds.length) : 0;
    const visiblePackIds = showPacks ? visiblePacks.map(pack=>pack.id) : [];
    const visibleItemCount = totalSelectableFiles + visibleFolderIds.length + visiblePackIds.length;
    const allVisibleSelected = visibleItemCount > 0
        && selectedFileIds.size >= totalSelectableFiles
        && visibleFileIds.every(id => selectedFileIds.has(id))
        && visibleFolderIds.every(id => selectedFolderIds.has(id))
        && visiblePackIds.every(id=>selectedPackIds.has(id));
    const someVisibleSelected = !allVisibleSelected && (
        (selectedFileIds.size > 0 && visibleFileIds.some(id=>selectedFileIds.has(id)))
        || visibleFolderIds.some(id=>selectedFolderIds.has(id))
        || visiblePackIds.some(id=>selectedPackIds.has(id))
    );
    const pendingSelection = useRef<AbortController | null>(null);
    const [selectingAll, setSelectingAll] = useState(false);
    useLayoutEffect(() => () => pendingSelection.current?.abort(),
        [scope, searchQuery, selectionMode, selectedFileIds, selectedFolderIds, selectedPackIds]);
    const toggleSelectAll = async () => {
        if (pendingSelection.current) return;
        if (allVisibleSelected) {
            clearSelection();
            setSelectedPackIds(new Set());
            return;
        }
        const controller = new AbortController();
        pendingSelection.current = controller;
        try {
            let fileIds = visibleFileIds;
            if (showFiles && totalSelectableFiles > visibleFileIds.length) {
                setSelectingAll(true);
                fileIds = await collectFileIds({
                    folder_id: fileFolder, file_type: fileTypes, search: effectiveSearchQuery || undefined,
                    sort: sortValue || undefined, favorite_only: favoriteOnly || undefined,
                    include_hidden: showHidden || undefined, hidden_only: hiddenOnly || undefined,
                    all_levels: browseAllFiles || undefined,
                }, totalSelectableFiles, controller.signal);
            }
            if (controller.signal.aborted) return;
            selectAll(fileIds, visibleFolderIds);
            setSelectedPackIds(new Set(visiblePackIds));
        } catch {
            if (!controller.signal.aborted) addToast('انتخاب همهٔ نتایج انجام نشد؛ دوباره تلاش کن.', 'error');
        } finally {
            pendingSelection.current = null;
            setSelectingAll(false);
        }
    };
    const sendSelectedToTelegram = async (destinationIds?:number[]) => {
        if (!selectedFilesForActions.length&&!selectedPacksForActions.length) return;
        if(destinationIds===undefined){setSendDestinationIds([]);setShowSendPicker(true);return}
        setSendingToTelegram(true);
        addToast('دارم فایل‌ها را به تلگرام می‌فرستم…', 'info');
        try {
            const packDetails=await Promise.all(selectedPacksForActions.map(pack=>api.get<Pack>(`/packs/${pack.id}`).then(response=>response.data)));
            const fileIds=Array.from(new Set([...selectedFilesForActions.map(item=>item.id),...packDetails.flatMap(pack=>pack.items.map(item=>item.file.id))]));
            if(!fileIds.length)throw new Error('جعبه‌های انتخاب‌شده خالی هستند.');
            let sent=0;const failed:number[]=[];
            for(let offset=0;offset<fileIds.length;offset+=50){const result=await sendFilesToTelegram(fileIds.slice(offset,offset+50),destinationIds);sent+=result.sent;failed.push(...result.failed)}
            const result={sent,failed};
            addToast(result.failed.length ? `${result.sent.toLocaleString('fa-IR')} فایل فرستاده شد؛ ${result.failed.length.toLocaleString('fa-IR')} مورد ناموفق بود.` : `${result.sent.toLocaleString('fa-IR')} فایل در تلگرام فرستاده شد.`);
            setShowSendPicker(false);
        } catch (error:any) {
            addToast(error?.response?.data?.detail || 'ارسال به تلگرام انجام نشد.', 'error');
        } finally { setSendingToTelegram(false); }
    };
    const clearFinishedImportJobs = () => {
        const finishedIds=importJobs.filter(job=>['done','error','cancelled'].includes(job.state)).map(job=>job.id);
        if(!finishedIds.length){addToast('مورد پایان‌یافته‌ای برای پاک‌کردن نیست.','info');return}
        dismissImportJobs(finishedIds);
        clearFinishedImportJobsOnServer();
        addToast('موارد پایان‌یافته از صف پاک شدند.');
    };
    const cancelSelection = () => {
        setDesktopMore(null);
        setMobileMore(null);
        setShowSelectionDelete(false);
        clearSelection();
        setSelectedPackIds(new Set());
        setSelectionMode(false);
    };
    const requestSelectionDelete = () => {
        setMobileMore(null);
        if (selectedPacksForActions.length) {
            setShowSelectionDelete(true);
            return;
        }
        setDeleteConfirm({
            type: selectedFoldersForActions.length && selectedFilesForActions.length ? 'multiple' : selectedFoldersForActions.length ? 'folder' : 'file',
            items: selectedItems,
        });
    };
    const deleteSelectedKinds = async (deleteContents: boolean) => {
        const files=[...selectedFilesForActions];
        const selectedFolders=[...selectedFoldersForActions];
        const selectedPacks=[...selectedPacksForActions];
        setShowSelectionDelete(false);
        cancelSelection();
        addToast('حذف در پس‌زمینه شروع شد…','info');
        try {
            const packDetails=deleteContents
                ? await Promise.all(selectedPacks.map(pack=>api.get<Pack>(`/packs/${pack.id}`).then(response=>response.data)))
                : [];
            if(selectedFolders.length)await deleteFoldersMutation.mutateAsync({ids:selectedFolders.map(folder=>folder.id),deleteContents});
            const fileIds=[...new Set([
                ...files.map(file=>file.id),
                ...packDetails.flatMap(pack=>pack.items.map(item=>item.file.id)),
            ])];
            if(fileIds.length)await deleteFilesMutation.mutateAsync(fileIds);
            for(const pack of selectedPacks)await deletePackMutation.mutateAsync(pack.id);
            addToast(`${(files.length+selectedFolders.length+selectedPacks.length).toLocaleString('fa-IR')} مورد حذف شد.`,'success');
        } catch(error:any) {
            addToast(error?.response?.data?.detail||'حذف بعضی از موارد انجام نشد.','error');
        }
    };
    const openSelectedPack = (edit=false) => {
        const pack=selectedPacksForActions[0];
        if(!pack)return;
        setMobileMore(null);
        setOpenPackId(pack.id);
        setEditOnOpen(edit);
    };
    const saveSelectedPacks = async () => {
        const selected=[...selectedPacksForActions];
        setMobileMore(null);
        addToast('ذخیرهٔ جعبه‌ها در پس‌زمینه شروع شد…','info');
        try {
            for(const pack of selected){
                const {data}=await api.get<Pack>(`/packs/${pack.id}`);
                await savePackOffline(data);
            }
            addToast(`${selected.length.toLocaleString('fa-IR')} جعبه آفلاین شد.`,'success');
        } catch(error:any) { addToast(error?.message||'ذخیرهٔ آفلاین جعبه‌ها انجام نشد.','error'); }
    };
    const toggleSelectedPackBlur = async () => {
        const selected=[...selectedPacksForActions];
        const blur=selected.some(pack=>!pack.is_blurred);
        setMobileMore(null);
        try {
            for(const pack of selected)await updatePackMutation.mutateAsync({id:pack.id,is_blurred:blur});
            addToast(blur?'جعبه‌های انتخابی محو شدند.':'جعبه‌های انتخابی واضح شدند.','success');
        } catch(error:any) { addToast(error?.response?.data?.detail||'تغییر ظاهر جعبه‌ها انجام نشد.','error'); }
    };
    const hideSelectedItems = async () => {
        if (!sessionStorage.getItem('komod-vault-token')) { addToast('برای مخفی‌کردن، اول گاوصندوق را از تنظیمات باز کن.', 'error'); return; }
        try {
            if (selectedFileIds.size) await batchUpdateFilesMutation.mutateAsync({ids:Array.from(selectedFileIds),is_hidden:true});
            for (const folder of (folders||[]).filter(item=>selectedFolderIds.has(item.id))) await updateFolderMutation.mutateAsync({id:folder.id,is_hidden:true});
            addToast(`${selectedFileIds.size+selectedFolderIds.size} مورد مخفی شد.`,'success'); cancelSelection();
        } catch(error:any) { addToast(error?.response?.data?.detail||'مخفی‌کردن انجام نشد.','error'); }
    };
    const beginHiddenPress = () => {
        hiddenPressTriggered.current=false;
        hiddenPressTimer.current=window.setTimeout(()=>{
            hiddenPressTriggered.current=true;
            setVaultPassword('');
            setShowVaultPrompt(true);
        },650);
    };
    const endHiddenPress=()=>{if(hiddenPressTimer.current!==null){window.clearTimeout(hiddenPressTimer.current);hiddenPressTimer.current=null;}};
    const toggleFavorites=()=>{if(hiddenPressTriggered.current){hiddenPressTriggered.current=false;return;}setActiveSavedFilterId(null);setFavoriteOnly(value=>!value);};
    const showVaultItems = async () => {
        try {
            if(!sessionStorage.getItem('komod-vault-token')) await unlockVault.mutateAsync(vaultPassword);
            setShowHidden(true); setHiddenOnly(false);
            setShowVaultPrompt(false); setVaultPassword('');
            requestAnimationFrame(()=>containerRef.current?.scrollTo({top:0,behavior:'smooth'}));
            addToast('موارد مخفی هم نمایش داده می‌شوند.');
        } catch(error:any) { addToast(error?.response?.data?.detail||'رمز گاوصندوق درست نیست.','error'); }
    };
    const closeVaultItems = useCallback(() => {
        setShowHidden(false);
        setHiddenOnly(false);
        sessionStorage.removeItem('komod-show-hidden');
        sessionStorage.removeItem('komod-hidden-only');
        setShowVaultPrompt(false);
        requestAnimationFrame(()=>containerRef.current?.scrollTo({top:0}));
    }, []);
    const vaultAccessError = hiddenOnly && [filesError, foldersError, folderTreeError].some(error => [401, 403, 423].includes(Number((error as any)?.response?.status)));
    useEffect(() => {
        if (!vaultAccessError) return;
        closeVaultItems();
        sessionStorage.removeItem('komod-vault-token');
        addToast('دسترسی گاوصندوق منقضی شده؛ دوباره رمز را وارد کن.', 'error');
    }, [addToast, closeVaultItems, vaultAccessError]);
    const toggleSelectionMode = () => {
        const nextMode = !selectionMode;
        clearSelection();
        setSelectedPackIds(new Set());
        setSelectionMode(nextMode);
    };
    const clearSelectionHintTimer=()=>{if(selectionHintTimer.current!==null){window.clearTimeout(selectionHintTimer.current);selectionHintTimer.current=null}};
    const selectionButtonLabel=(target:EventTarget)=>{const button=(target as HTMLElement).closest('button');return button?.getAttribute('aria-label')||button?.getAttribute('data-touch-title')||button?.title||button?.textContent?.trim()||''};
    const startSelectionHint=(target:EventTarget,pointerType:string,x:number,y:number)=>{
        clearSelectionHintTimer();selectionHintWasLongPress.current=false;
        if(selectionHintHideTimer.current!==null)window.clearTimeout(selectionHintHideTimer.current);
        setSelectionHint(null);
        if(pointerType!=='touch')return;
        const label=selectionButtonLabel(target);if(!label)return;
        const button=(target as HTMLElement).closest('button[title]');
        if(button){button.setAttribute('data-touch-title',button.getAttribute('title')||'');button.removeAttribute('title')}
        selectionHintStart.current={x,y};
        selectionHintTimer.current=window.setTimeout(()=>{const rect=(target as HTMLElement).closest('button')?.getBoundingClientRect();selectionHintWasLongPress.current=true;setSelectionHint({text:label,x:rect?rect.left+rect.width/2:x,y:(rect?.top??y)-8});selectionHintTimer.current=null},380);
    };
    const stopSelectionHint=()=>{clearSelectionHintTimer();if(selectionHintWasLongPress.current)selectionHintHideTimer.current=window.setTimeout(()=>setSelectionHint(null),450)};
    const moveSelectionHint=(x:number,y:number)=>{const start=selectionHintStart.current;if(start&&Math.hypot(x-start.x,y-start.y)>12){clearSelectionHintTimer();setSelectionHint(null)}};

    const selectionHintEvents: React.HTMLAttributes<HTMLDivElement> = {
        onPointerDownCapture:event=>startSelectionHint(event.target,event.pointerType,event.clientX,event.clientY),
        onPointerUpCapture:stopSelectionHint, onPointerCancelCapture:stopSelectionHint,
        onPointerMoveCapture:event=>{if(event.pointerType==='touch')moveSelectionHint(event.clientX,event.clientY)},
        onClickCapture:event=>{
            if(selectionHintWasLongPress.current){
                event.preventDefault();
                event.stopPropagation();
                selectionHintWasLongPress.current=false;
            }
        },
    };

    const folderCards = useMemo(() => showFolders && visibleFolders?.map(folder => (
        <FolderCard key={folder.id} folder={folder} viewMode={viewMode}
            selected={selectedFolderIds.has(folder.id)} selectionMode={selectionMode}
            onSelect={multi => { if (multi) setSelectionMode(true); selectFolder(folder.id, multi); }}
            onOpen={() => navigateToFolder(folder)} onFileDrop={handleFileDrop}/>
    )), [showFolders, visibleFolders, viewMode, selectedFolderIds, selectionMode, selectFolder, navigateToFolder, handleFileDrop]);
    const packCards = useMemo(() => showPacks && visiblePacks.map(pack => (
        <PackCard key={`pack-${pack.id}`} pack={pack} viewMode={viewMode}
            selected={selectedPackIds.has(pack.id)} selectionMode={selectionMode}
            onSelect={() => {
                setSelectionMode(true);
                setSelectedPackIds(current => {
                    const next = new Set(current);
                    if (next.has(pack.id)) next.delete(pack.id); else next.add(pack.id);
                    return next;
                });
            }}
            onOpen={edit => { setEditOnOpen(Boolean(edit)); setOpenPackId(pack.id); }}/>
    )), [showPacks, visiblePacks, viewMode, selectedPackIds, selectionMode]);

    const renderCabinetFiles = () => showFiles && <LibraryCards
        files={displayFiles} transcripts={transcriptFileIds} selected={selectedFileIds}
        viewMode={viewMode} selectionMode={selectionMode} onPlay={handleFileOpen}
        onSelect={(id,multi)=>{if(multi)setSelectionMode(true);selectFile(id,selectionMode||multi)}}/>;
    const desktopSelectionButton = 'flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-medium text-dark-200 hover:bg-white/[.07] lg:px-3';
    const selectionExtraActions = (desktop: boolean) => <>
                                {selectedPacksForActions.length===1&&selectedItems.length===0&&<button className="context-menu-item rounded-xl" onClick={()=>openSelectedPack(false)}><Boxes className="h-4 w-4"/><span className={desktop?'':'sr-only'}>بازکردن جعبه</span></button>}
                                {selectedPacksForActions.length===1&&selectedItems.length===0&&<button className="context-menu-item rounded-xl" onClick={()=>openSelectedPack(true)}><Pencil className="h-4 w-4"/><span className={desktop?'':'sr-only'}>ویرایش جعبه</span></button>}
                                {selectedPacksForActions.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>void saveSelectedPacks()}><DownloadCloud className="h-4 w-4"/><span className={desktop?'':'sr-only'}>ذخیره آفلاین</span></button>}
                                {selectedPacksForActions.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>void toggleSelectedPackBlur()}>{selectedPacksForActions.every(pack=>pack.is_blurred)?<Eye className="h-4 w-4"/>:<EyeOff className="h-4 w-4"/>}<span className={desktop?'':'sr-only'}>{selectedPacksForActions.every(pack=>pack.is_blurred)?'واضح کردن جعبه‌ها':'محو کردن جعبه‌ها'}</span></button>}
                                {!desktop&&selectedFilesForActions.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>void downloadSelectedFiles()}><Download className="h-4 w-4"/><span className={desktop?'':'sr-only'}>دانلود</span></button>}
                                {selectedPlayableFilesForActions.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>{setPlaylistFiles(selectedPlayableFilesForActions);setMobileMore(null)}}><ListPlus className="h-4 w-4"/><span className={desktop?'':'sr-only'}>افزودن به پلی‌لیست</span></button>}
                                {selectedPlayableFilesForActions.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>{startQueue(selectedPlayableFilesForActions,0);cancelSelection();addToast('صف پخش ساخته شد.')}}><Play className="h-4 w-4"/><span className={desktop?'':'sr-only'}>پخش پشت‌سرهم</span></button>}
                                {!desktop&&selectedFilesForActions.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>{setShowCreatePack(true);setMobileMore(null)}}><Boxes className="h-4 w-4"/><span className={desktop?'':'sr-only'}>افزودن به جعبه</span></button>}
                                {selectedFilesForActions.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>{setShowBatchEdit(true);setMobileMore(null)}}><Tags className="h-4 w-4"/><span className={desktop?'':'sr-only'}>تگ و ویرایش</span></button>}
                                {selectedItems.length === 1&&selectedPacksForActions.length===0&&<button className="context-menu-item rounded-xl" onClick={()=>{selectedFilesForActions[0]?setRenameFile(selectedFilesForActions[0]):setRenameFolder(selectedFoldersForActions[0]);setMobileMore(null)}}><Pencil className="h-4 w-4"/><span className={desktop?'':'sr-only'}>تغییر نام</span></button>}
                                {selectedFileIds.size>=2&&<button className="context-menu-item rounded-xl" onClick={selectFileRange}><ListChecks className="h-4 w-4"/><span className={desktop?'':'sr-only'}>انتخاب فاصله</span></button>}
                                {selectedTextFilesForActions.length>1&&<button className="context-menu-item rounded-xl" onClick={()=>{setShowCombineTexts(true);setMobileMore(null)}}><Combine className="h-4 w-4"/><span className={desktop?'':'sr-only'}>ترکیب متن‌ها</span></button>}
                                {selectedSpeechFilesForActions.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>openSelectedSTT(selectedSpeechFilesForActions)}><FileAudio className="h-4 w-4"/><span className={desktop?'':'sr-only'}>تبدیل جداگانه به متن</span></button>}
                                {selectedFilesForActions.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>{window.dispatchEvent(new CustomEvent('komod-upload-to-drive',{detail:{fileIds:selectedFilesForActions.map(file=>file.id),files:selectedFilesForActions}}));setMobileMore(null)}}><UploadCloud className="h-4 w-4"/><span className={desktop?'':'sr-only'}>ارسال به گوگل درایو</span></button>}
                                {selectedItems.length>0&&<button className="context-menu-item rounded-xl" onClick={()=>void hideSelectedItems()}><EyeOff className="h-4 w-4"/><span className={desktop?'':'sr-only'}>گاوصندوق</span></button>}
        {!readOnlyWorkspace&&<OpenModeActions files={selectedFilesForActions} layout={desktop?"list":"icons"} close={cancelSelection}/>}
    </>;

    return (
        <div dir="rtl" className="app-shell flex h-screen bg-dark-950 text-white selection:bg-primary-500/30 overflow-hidden" style={settingsViewport?{height:settingsViewport.height}:undefined}>
            <a href="#main-content" className="skip-link">رفتن به محتوای اصلی</a>
            {hiddenOnly && createPortal(<div className="fixed inset-x-3 top-[calc(env(safe-area-inset-top)+.75rem)] z-[270] mx-auto flex max-w-xl items-center gap-3 rounded-2xl border border-amber-300/25 bg-dark-950/95 p-2.5 text-amber-100 shadow-2xl backdrop-blur-xl"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-400/10"><EyeOff className="h-4 w-4"/></span><div className="min-w-0 flex-1"><strong className="block text-xs">فقط موارد مخفی</strong><span className="block truncate text-[10px] text-amber-100/60">{filesLoading||foldersLoading||folderTreeLoading?'در حال دریافت…':filesError||foldersError||folderTreeError?'نمایش موارد مخفی با خطا روبه‌رو شد':`${(shownFolderCount+shownFileCount).toLocaleString('fa-IR')} مورد`}</span></div><button type="button" onClick={closeVaultItems} className="flex min-h-9 shrink-0 items-center gap-1 rounded-xl bg-white/[.08] px-3 text-xs font-semibold hover:bg-white/[.13]" aria-label="خروج از نمایش موارد مخفی"><ChevronRight className="h-4 w-4"/>بازگشت</button></div>, document.body)}
            <Sidebar mainRef={mainRef} swipeDisabled={Boolean(drawerChat || openPackId || selectionMode || selectedItemCount || hiddenOnly)} />

            <main ref={mainRef} id="main-content" tabIndex={-1} className="app-main relative flex min-w-0 flex-1 flex-col md:mr-24">
                {/* Header */}
                <header className={`app-header sticky top-0 z-30 flex h-16 items-center justify-between px-4 sm:px-6 ${mobileSearch && (activeSection==='files'||activeSection==='activity')?'max-md:[&>div:last-child]:hidden max-md:[&>div:first-child>button]:hidden max-md:[&_nav]:hidden':''}`}>
                    <div className="flex items-center gap-3 md:gap-6 flex-1 min-w-0">
                        {activeSection === 'files' && breadcrumbs.length > 1 && (
                            <button
                                type="button"
                                onClick={navigateToParentFolder}
                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-dark-800/80 text-white active:scale-95 sm:hidden"
                                aria-label="برگشت به کشوی قبلی"
                                title="کشوی قبلی"
                            >
                                <ChevronRight className="h-5 w-5" />
                            </button>
                        )}
                        {/* Search */}
                        {(activeSection === 'files' || activeSection === 'activity') && <div className="relative min-w-0 flex-1 md:max-w-[24rem]">
                            {!mobileSearch && <button ref={searchTrigger} className="btn-icon h-10 w-10 md:hidden" aria-label="جست‌وجو در کمد"
                                onClick={()=>{setMobileSearch(true);requestAnimationFrame(()=>searchInput.current?.focus())}}>
                                <Search className="h-5 w-5"/>{searchQuery && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary-400"/>}
                            </button>}
                            <div className={mobileSearch?'relative':'relative hidden md:block'}>
                            {mobileSearch && <button className="btn-icon absolute left-0 top-0 z-20 h-10 w-10 md:hidden" aria-label="بستن جست‌وجو" onClick={closeMobileSearch}><X className="h-4 w-4"/></button>}
                            <span className="pointer-events-none absolute inset-y-0 right-0 z-20 flex w-10 items-center justify-center text-dark-500" aria-hidden="true">
                                {searching ? <RefreshCw className="h-4 w-4 motion-safe:animate-spin"/> : <Search className="h-4 w-4 shrink-0"/>}
                            </span>
                            <input
                                type="text"
                                aria-busy={searching}
                                placeholder="جست‌وجو در کمد…" ref={searchInput}
                                value={searchQuery}
                                onChange={(e) => {setActiveSavedFilterId(null);setSearchQuery(e.target.value)}}
                                onKeyDown={event=>{
                                    if(event.key==='Escape' && mobileSearch){event.stopPropagation();closeMobileSearch()}
                                    if(event.key!=='Enter' || event.nativeEvent.isComposing || activeSection!=='files') return;
                                    event.preventDefault();
                                    if(event.shiftKey) void runSmartSearch();
                                    else setDebouncedSearchQuery(searchQuery.trim());
                                }}
                                className="input-search h-10 w-full !pl-10 !pr-10 text-sm"
                            />
                            {activeSection==='files'&&smartSearchQuery&&<div className="absolute inset-x-0 top-[calc(100%+.45rem)] z-50 flex items-center gap-2 rounded-xl border border-primary-400/15 bg-dark-900/95 px-2.5 py-2 text-[11px] text-primary-100 shadow-xl backdrop-blur-xl"><Sparkles className="h-3.5 w-3.5 shrink-0"/><span className="min-w-0 flex-1 truncate">هوشمند: {smartSearchTerms.length?smartSearchTerms.join('، '):'عبارت اصلی'}</span><button type="button" onClick={()=>{setSmartSearchQuery(null);setSmartSearchTerms([])}} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-white/10" aria-label="بازگشت به جست‌وجوی عادی"><X className="h-3.5 w-3.5"/></button></div>}
                            {activeSection === 'files' && searchQuery.trim() === debouncedSearchQuery && filesList?.search_mode === 'fuzzy' && Boolean(filesList.suggestions?.length) && <div className="absolute inset-x-0 top-[calc(100%+.45rem)] z-50 rounded-2xl border border-white/[.09] bg-dark-900/95 p-2 shadow-2xl backdrop-blur-xl">
                                <p className="px-2 pb-1.5 text-[11px] text-dark-400">نتیجهٔ دقیق پیدا نشد؛ شاید منظورت این‌هاست:</p>
                                <div className="flex flex-wrap gap-1.5">{filesList.suggestions!.map(suggestion=><button key={suggestion} type="button" onClick={()=>{setActiveSavedFilterId(null);setSearchQuery(suggestion)}} className="max-w-full truncate rounded-xl bg-primary-500/10 px-2.5 py-1.5 text-xs text-primary-200 transition hover:bg-primary-500/20">{suggestion}</button>)}</div>
                            </div>}
                            </div>
                        </div>}
                        {(activeSection === 'playlists' || activeSection === 'settings') && <div ref={setHeaderTarget} className={activeSection==='settings'?'flex min-w-0 flex-1 items-center justify-between gap-1':'min-w-0'} />}
                        {activeSection === 'downloads' && <span className="truncate text-sm font-semibold text-white">دانلودها</span>}
                        {activeSection === 'rooms' && <span className="truncate text-sm font-semibold text-white">هم‌پخش</span>}

                        {/* Vertical Div */}
                        <div className="hidden sm:block w-px h-6 bg-white/[0.1]"></div>

                        {/* Breadcrumbs */}
                        {activeSection === 'files' && breadcrumbs.length > 1 && <nav aria-label="مسیر کمد" className="flex items-center gap-0.5 overflow-hidden hidden sm:flex">
                            {breadcrumbs.map((crumb, index) => (
                                <div key={crumb.id || 'root'} className="flex items-center min-w-0">
                                    {index > 0 && <ChevronRight className="w-4 h-4 text-dark-600 mx-1 shrink-0 rotate-180" />}
                                    <button
                                        onClick={() => navigateToBreadcrumb(index)}
                                        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-sm truncate max-w-[150px] transition-colors ${index === breadcrumbs.length - 1
                                            ? 'text-white font-medium bg-white/[0.05]'
                                            : 'text-dark-400 hover:text-white hover:bg-white/[0.05]'
                                            }`}
                                    >
                                        {index === 0 && <Home className="w-3.5 h-3.5 shrink-0" />}
                                        <span className="truncate">{crumb.name}</span>
                                    </button>
                                </div>
                            ))}
                        </nav>}
                    </div>

                    {/* Right: Actions */}
                    <div className="mr-2 flex shrink-0 items-center gap-1 sm:mr-4 sm:gap-2">
                        {activeSection !== 'settings' && replayHere &&
                            <SectionGuide blocked={Boolean(drawerChat || openPackId || previewFile)} key={activeSection} section={replayHere} />}
                        {activeSection === 'settings' && <div ref={setGuideTarget} dir="rtl" className="flex shrink-0 items-center gap-1 empty:hidden sm:gap-2"/>}
                        <QuickAppearanceMenu tooltipPlacement="bottom" onAdvanced={()=>{localStorage.setItem('komod-settings-target','appearance');setActiveSection('settings');window.setTimeout(()=>window.dispatchEvent(new Event('komod-open-appearance')),0)}}/>
                        {activeSection === 'files' && hiddenOnly && <button onClick={closeVaultItems} className="flex h-10 shrink-0 items-center gap-2 rounded-xl border border-amber-400/25 bg-amber-500/10 px-2.5 text-xs text-amber-100 transition hover:bg-amber-500/15" title="خروج از نمایش موارد مخفی"><ChevronRight className="h-4 w-4"/><span className="hidden sm:inline">بازگشت به کمد</span></button>}
                        {clipboard && (clipboard.files.length > 0 || clipboard.folders.length > 0) && (
                            <button
                                onClick={handlePaste}
                                className="mr-2 btn-secondary py-1.5 px-3 text-xs flex items-center gap-2 bg-primary-500/10 text-primary-300 border-primary-500/20 hover:bg-primary-500/20"
                            >
                                <Clipboard className="w-3.5 h-3.5" />
                                انتقال به اینجا ({clipboard.files.length + clipboard.folders.length})
                            </button>
                        )}

                        {activeSection === 'files' && !readOnlyWorkspace && (
                            <>
                                <input ref={uploadInputRef} type="file" multiple className="hidden" onChange={handleWebUpload} />
                                <button type="button" onClick={event => { event.currentTarget.focus(); setShowAddMenu(true); }} aria-haspopup="dialog" aria-label="افزودن به کمد" className="btn-primary flex !h-11 !min-h-11 shrink-0 items-center justify-center gap-2 !rounded-xl !px-3 !py-0 text-sm shadow-lg shadow-primary-500/20"><Plus aria-hidden="true" className="h-5 w-5"/><span>افزودن<span className="hidden sm:inline"> به کمد</span></span></button>
                            </>
                        )}
                    </div>
                </header>

                {/* Content Area */}
                <div
                    ref={containerRef}
                    data-main-scroll="true"
                    className={`relative flex-1 overflow-auto overscroll-y-contain p-4 outline-none transition-colors sm:p-6 lg:p-8 ${previewFile&&isPlayerMinimized?'pb-52 md:pb-24':'pb-28 md:pb-6'} ${isFileDragOver?'ring-2 ring-inset ring-primary-400/60 bg-primary-500/[.04]':''}`}
                    style={{ overscrollBehaviorY: 'contain' }}
                    onTouchStart={handlePullStart}
                    onTouchMove={handlePullMove}
                    onTouchEnd={handlePullEnd}
                    onTouchCancel={handlePullEnd}
                    onMouseDown={handleMouseDown}
                    onMouseMove={handleMouseMove}
                    onMouseUp={handleMouseUp}
                    onMouseLeave={handleMouseUp}
                    tabIndex={0}
                    onDragEnter={event=>{if(event.dataTransfer.types.includes('Files'))setIsFileDragOver(true)}}
                    onDragOver={event=>{event.preventDefault();if(event.dataTransfer.types.includes('Files'))event.dataTransfer.dropEffect='copy'}}
                    onDragLeave={event=>{if(event.currentTarget===event.target)setIsFileDragOver(false)}}
                    onDrop={handleExternalFileDrop}
                >
                    {isFileDragOver&&<div className="pointer-events-none fixed inset-4 z-[220] flex items-center justify-center rounded-3xl border-2 border-dashed border-primary-400/60 bg-dark-950/80 backdrop-blur-sm"><div className="text-center"><Upload className="mx-auto h-10 w-10 text-primary-300"/><p className="mt-3 font-bold">فایل‌ها را اینجا رها کن</p><p className="mt-1 text-xs text-dark-400">چند فایل با هم هم پشتیبانی می‌شود</p></div></div>}
                    {pullEnabled && pullDistance > 0 && <div className="pointer-events-none fixed left-1/2 top-[calc(9rem+env(safe-area-inset-top))] z-[120] whitespace-nowrap rounded-full border border-white/10 bg-dark-900/95 px-3 py-1.5 text-xs text-primary-200 shadow-xl backdrop-blur" style={{ transform: `translate(-50%, ${pullDistance / 3}px)` }}>{pullDistance >= 52 ? 'رها کن تا تازه بشه ✨' : 'برای تازه‌سازی پایین بکش'}</div>}
                    {activeSection === 'playlists' ? <Suspense fallback={<SectionFallback/>}><PlaylistBrowser headerTarget={headerTarget} /></Suspense> : activeSection === 'rooms' ? <Suspense fallback={<SectionFallback/>}><RoomsPage /></Suspense> : activeSection === 'settings' ? <Suspense fallback={<SectionFallback/>}><SettingsPage guideTarget={guideTarget} onReplay={setReplay} headerTarget={headerTarget} /></Suspense> : activeSection === 'downloads' ? <Suspense fallback={<SectionFallback/>}><DownloadsPage /></Suspense> : <>
                    {activeSection === 'files' && !replayHere && !currentFolderId && !readOnlyWorkspace && !previewFile && !hiddenOnly &&
                        <GuideOffer onStart={()=>setReplay('start')}/>}
                    <div className="cabinet-heading mx-auto mb-4 flex max-w-7xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className={`page-heading flex min-w-0 items-center gap-3 ${activeSection==='files'?'rounded-[1.4rem] border border-white/[.065] bg-gradient-to-l from-primary-500/[.08] via-dark-900/55 to-transparent px-3 py-3 sm:px-4':''}`}>
                            {activeSection==='files'&&<span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-primary-300/15 bg-primary-500/15 text-primary-200 shadow-lg shadow-primary-950/10">{breadcrumbs.length>1?<FolderIcon className="h-5 w-5"/>:<Home className="h-5 w-5"/>}</span>}
                            <div className="min-w-0 flex-1">
                                <h1 className="truncate text-2xl font-black tracking-tight text-white sm:text-3xl">{sectionTitle}</h1>
                            </div>
                            {activeSection === 'files' && (showCounterSkeleton ? <div role="status" aria-label="در حال دریافت شمارش" className="flex shrink-0 gap-1">
                                <span className="h-6 w-12 animate-pulse rounded-lg bg-white/[.06] motion-reduce:animate-none"/><span className="h-6 w-12 animate-pulse rounded-lg bg-white/[.06] motion-reduce:animate-none"/>
                            </div> : <div className="flex shrink-0 items-center gap-1"><span className="rounded-lg bg-white/[.045] px-2 py-1 text-[10px] text-dark-300 sm:rounded-xl sm:px-2.5 sm:py-1.5 sm:text-xs"><b className="ml-1 text-dark-100">{shownFolderCount.toLocaleString('fa-IR')}</b>کشو</span><span className="rounded-lg bg-white/[.045] px-2 py-1 text-[10px] text-dark-300 sm:rounded-xl sm:px-2.5 sm:py-1.5 sm:text-xs"><b className="ml-1 text-dark-100">{(shownPackCount+shownFileCount).toLocaleString('fa-IR')}</b>مورد</span></div>)}
                        </div>
                        {!readOnlyWorkspace && activeSection === 'files' && (selectionMode || selectedItemCount > 0) && <div
                            data-selection-tools data-desktop-selection-bar className="fixed inset-x-4 bottom-6 z-40 mx-auto hidden w-max max-w-[calc(100vw-8rem)] items-center gap-1 rounded-2xl border border-white/[.09] bg-dark-900/95 p-1.5 shadow-2xl backdrop-blur-xl md:right-28 md:flex">
                            <span className="shrink-0 rounded-xl bg-white/[.06] px-3 py-2 text-xs font-semibold text-dark-100">{selectedItemCount ? `${selectedItemCount.toLocaleString('fa-IR')} انتخاب` : 'انتخاب گروهی'}</span>
                            {selectedItems.length > 0 && <button type="button" className={desktopSelectionButton} onClick={() => setMoveItems({ files: selectedFilesForActions, folders: selectedFoldersForActions })}><FolderInput className="h-4 w-4"/>جابه‌جایی</button>}
                            {selectedFilesForActions.length > 0 && <>
                                <button type="button" className={desktopSelectionButton} onClick={() => void downloadSelectedFiles()}><Download className="h-4 w-4"/>دانلود</button>
                                <button type="button" className={desktopSelectionButton} onClick={() => setShowCreatePack(true)}><Boxes className="h-4 w-4"/>افزودن به جعبه</button>
                            </>}
                            {selectedItemCount > 0 && <>
                                <button type="button" className={`${desktopSelectionButton} text-red-300 hover:bg-red-500/10`} onClick={requestSelectionDelete}><Trash2 className="h-4 w-4"/>حذف</button>
                                <button type="button" className={desktopSelectionButton} aria-haspopup="dialog" aria-expanded={Boolean(desktopMore)} onClick={event => setDesktopMore(desktopMore ? null : event.currentTarget)}><MoreVertical className="h-4 w-4"/>بیشتر</button>
                            </>}
                            <button type="button" className="btn-icon h-9 w-9 shrink-0" aria-label="پایان انتخاب گروهی" onClick={cancelSelection}><X className="h-4 w-4"/></button>
                            {desktopMore && hasSelectionActions && <CabinetPopover anchor={desktopMore} above panelClassName="selection-tools" label="کارهای بیشتر انتخاب گروهی" onClose={() => setDesktopMore(null)}>
                                <div onClick={() => setDesktopMore(null)} className="[&_.context-menu-item]:min-h-9 [&_.context-menu-item]:text-xs">
                                    {(selectedFilesForActions.length > 0 || selectedPacksForActions.length > 0) && <button className="context-menu-item rounded-xl" onClick={() => void sendSelectedToTelegram()}><Send className="h-4 w-4"/>ارسال به تلگرام</button>}
                                    {selectedFilesForActions.length > 0 && <button className="context-menu-item rounded-xl" onClick={() => {
                                        selectedFilesForActions.forEach(file => void saveFileOffline(file));
                                        addToast(`${selectedFilesForActions.length.toLocaleString('fa-IR')} فایل به صف ذخیره آفلاین اضافه شد.`);
                                    }}><DownloadCloud className="h-4 w-4"/>ذخیره آفلاین فایل‌ها</button>}
                                    {selectionExtraActions(true)}
                                </div>
                            </CabinetPopover>}
                        </div>}
                    </div>
                    {!readOnlyWorkspace && (selectionMode || selectedItemCount > 0) && activeSection === 'files' && (
                        <div data-selection-tools {...selectionHintEvents} className="sticky top-0 z-[105] mx-auto mb-3 flex min-h-14 max-w-md items-center gap-1 rounded-2xl border border-primary-500/25 bg-dark-900/95 p-1.5 shadow-2xl backdrop-blur-xl md:hidden">
                            <span aria-live="polite" className="min-w-0 flex-1 px-2 text-xs font-semibold text-primary-200">{selectedItemCount ? `${selectedItemCount.toLocaleString('fa-IR')} انتخاب` : 'انتخاب گروهی'}</span>
                            <button type="button" disabled={!selectedItems.length} className="btn-icon !h-11 !w-11 shrink-0 text-dark-200 disabled:opacity-30" aria-label="جابه‌جایی" title="جابه‌جایی" onClick={() => setMoveItems({ files: selectedFilesForActions, folders: selectedFoldersForActions })}><FolderInput className="h-5 w-5" /></button>
                            <button type="button" disabled={!hasSelectionActions} className="btn-icon !h-11 !w-11 shrink-0 text-red-300 hover:bg-red-500/10 disabled:opacity-30" aria-label="حذف" title="حذف" onClick={requestSelectionDelete}><Trash2 className="h-5 w-5" /></button>
                            {hasSelectionActions && <button type="button" className={`btn-icon !h-11 !w-11 shrink-0 ${mobileMore?'app-control-selected':'text-dark-300'}`} aria-label="کارهای بیشتر" title="کارهای بیشتر" aria-haspopup="dialog" aria-expanded={Boolean(mobileMore)} onClick={event=>setMobileMore(mobileMore?null:event.currentTarget)}><MoreVertical className="h-5 w-5"/></button>}
                            <button type="button" className="btn-icon !h-11 !w-11 shrink-0 text-dark-300" aria-label="پایان انتخاب گروهی" title="پایان انتخاب" onClick={cancelSelection}><X className="h-5 w-5" /></button>
                            {mobileMore && hasSelectionActions && <CabinetPopover anchor={mobileMore} toolbar panelClassName="selection-tools" label="کارهای بیشتر انتخاب گروهی" onClose={()=>setMobileMore(null)}>
                                <div data-selection-action-menu className="flex flex-nowrap items-center gap-1 overflow-x-auto overscroll-x-contain" onClick={event=>{if((event.target as HTMLElement).closest('button'))setMobileMore(null)}}>
                                    {(selectedFilesForActions.length>0||selectedPacksForActions.length>0) && <button type="button" className="context-menu-item rounded-xl" onClick={()=>void sendSelectedToTelegram()}><Send className="h-4 w-4"/><span className="sr-only">ارسال به تلگرام</span></button>}
                                    {selectedFilesForActions.length>0 && <button type="button" className="context-menu-item rounded-xl" onClick={()=>{
                                        selectedFilesForActions.forEach(file=>void saveFileOffline(file));
                                        addToast(`${selectedFilesForActions.length.toLocaleString('fa-IR')} فایل به صف ذخیره آفلاین اضافه شد.`);
                                    }}><DownloadCloud className="h-4 w-4"/><span className="sr-only">ذخیره آفلاین فایل‌ها</span></button>}
                                    {selectionExtraActions(false)}
                                </div>
                            </CabinetPopover>}
                            {selectionHint&&<ControlHint {...selectionHint}/>}
                        </div>
                    )}
                    {activeSection === 'files' && activeSharedWorkspace && <div className="mx-auto mb-3 flex max-w-7xl items-center gap-3 rounded-2xl border border-primary-400/20 bg-primary-500/[.07] px-3 py-2.5"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-500/15 text-primary-300"><UsersRound aria-hidden="true" className="h-5 w-5"/></span><div className="min-w-0 flex-1"><strong dir="auto" className="block truncate text-sm text-primary-100">فضای {activeSharedWorkspace.name}</strong><p className="text-xs text-primary-100/60">{activeSharedWorkspace.permission==='write'?'اجازهٔ مشاهده و ذخیره داری':'این فضا فقط قابل مشاهده است'}</p></div></div>}
                    {activeSection === 'files' && hiddenOnly && <div className="mx-auto mb-4 flex max-w-7xl items-center gap-3 rounded-2xl border border-amber-400/20 bg-amber-500/[.07] p-3 shadow-lg shadow-black/5"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-400/10 text-amber-200"><EyeOff className="h-5 w-5"/></span><div className="min-w-0 flex-1"><strong className="block text-sm text-amber-100">فقط موارد مخفی</strong><p className="mt-0.5 truncate text-xs text-amber-100/60">{shownFolderCount+shownFileCount ? `${(shownFolderCount+shownFileCount).toLocaleString('fa-IR')} مورد پیدا شد` : 'مورد مخفی‌ای در این بخش نیست'}</p></div><button onClick={closeVaultItems} className="flex min-h-10 shrink-0 items-center gap-2 rounded-xl bg-white/[.07] px-3 text-xs text-white transition hover:bg-white/[.12]"><ChevronRight className="h-4 w-4"/> بازگشت به کمد</button></div>}
                    {activeSection === 'files' && (
                        <div className="mx-auto mb-5 max-w-7xl">
                            <div className="flex flex-col gap-2.5">
                                {savedFilters.length>0&&<div className="rounded-2xl border border-white/[.06] bg-dark-900/45 p-2">
                                    <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                                        {savedFilters.map(filter=><div key={filter.id} className={`flex shrink-0 items-center rounded-xl border transition ${activeSavedFilterId===filter.id?'border-primary-400/35 bg-primary-500/15 text-primary-100':'border-white/[.07] bg-white/[.025] text-dark-300'}`}>
                                            <button type="button" onClick={()=>applySavedFilter(filter)} className="flex min-h-9 items-center gap-2 px-3 text-xs font-medium"><Sparkles className="h-3.5 w-3.5"/><span>{filter.name}</span></button>
                                            <button type="button" onClick={()=>void removeSavedFilter(filter.id)} className="ml-1 flex h-7 w-7 items-center justify-center rounded-lg text-dark-500 hover:bg-red-500/10 hover:text-red-300" title="حذف کشوی هوشمند"><X className="h-3.5 w-3.5"/></button>
                                        </div>)}
                                    </div>
                                </div>}
                                <div className="cabinet-command-bar relative z-[100] flex w-full items-center gap-2 overflow-visible rounded-[1.35rem] border border-white/[0.075] bg-dark-900/65 p-2 shadow-lg shadow-black/[.06] backdrop-blur-xl" {...selectionHintEvents}>
                                    <div className="flex min-w-0 flex-1 items-center justify-start gap-1 overflow-x-auto rounded-2xl bg-dark-950/35 p-1">
                                    <button title="تازه‌سازی" aria-label="تازه‌سازی" onClick={handleRefresh} className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl px-2.5 text-dark-400 transition hover:bg-white/[.05] hover:text-white sm:px-3"><RefreshCw className={`h-4 w-4 ${filesFetching ? 'animate-spin' : ''}`}/><span className="hidden text-xs font-semibold lg:inline">تازه‌سازی</span></button>
                                    <button ref={sortButtonRef} type="button" title="مرتب‌سازی" aria-label="مرتب‌سازی" aria-haspopup="dialog" aria-expanded={showSort} onClick={() => setShowSort(value => !value)}
                                        className={`flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl px-2.5 text-xs font-semibold transition-colors sm:px-3 ${showSort ? 'app-control-selected' : 'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}>
                                        <ArrowDownUp className="h-4 w-4" />
                                        <span className="hidden sm:inline">مرتب‌سازی</span>
                                    </button>
                                    <button title="فقط نشان‌شده‌ها؛ نگه‌داشتن برای موارد مخفی" aria-label="فقط نشان‌شده‌ها" onPointerDown={beginHiddenPress} onPointerUp={endHiddenPress} onPointerCancel={endHiddenPress} onPointerLeave={endHiddenPress} onClick={toggleFavorites} className={`flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl px-2.5 text-xs font-semibold transition-colors sm:px-3 ${showHidden?'ring-1 ring-primary-400/50':favoriteOnly?'bg-amber-400/15 text-amber-200':'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}><Star className={`h-4 w-4 ${favoriteOnly ? 'fill-current' : ''}`}/><span className="hidden lg:inline">نشان‌شده‌ها</span></button>
                                    {!readOnlyWorkspace && <button title="انتخاب گروهی" aria-label="انتخاب گروهی" onClick={toggleSelectionMode} className={`flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-xl text-xs font-semibold transition-colors lg:w-auto lg:px-3 ${selectionMode ? 'app-control-selected' : 'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}>
                                        <ListChecks className="h-4 w-4" />
                                        <span className="hidden lg:inline">انتخاب</span>
                                    </button>}
                                    {!readOnlyWorkspace && <button onClick={toggleSelectAll} aria-busy={selectingAll} disabled={selectingAll || searchPending || visibleItemCount === 0 || (!selectionMode && selectedItemCount === 0)} title={allVisibleSelected ? 'لغو انتخاب همه' : someVisibleSelected ? 'انتخاب دوبارهٔ همه' : 'انتخاب همه'} aria-label={allVisibleSelected ? 'لغو انتخاب همه' : someVisibleSelected ? 'بخشی انتخاب شده' : 'انتخاب همه'} className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xs transition-colors disabled:pointer-events-none disabled:opacity-0 aria-busy:!opacity-100 ${allVisibleSelected || someVisibleSelected ? 'app-control-selected' : 'text-dark-400 hover:text-white'}`}>
                                            {selectingAll ? <RefreshCw className="h-4 w-4 animate-spin" /> : allVisibleSelected ? <CheckSquare className="h-4 w-4" /> : someVisibleSelected ? <Minus className="h-4 w-4" /> : <Square className="h-4 w-4" />}
                                        </button>}
                                    </div>
                                    {currentDrawer&&<button className="btn-icon h-10 w-10 shrink-0 text-primary-200" aria-label="نمای چت کشو" title="نمای چت کشو" onClick={()=>setDrawerChat(true)}><ChatIcon size={20}/></button>}
                                    <div className="relative shrink-0 sm:hidden"><button type="button" aria-haspopup="menu" aria-expanded={showViewDropdown} aria-label="انتخاب نما" title="انتخاب نما" onClick={()=>setShowViewDropdown(value=>!value)} className={`flex h-10 w-10 items-center justify-center rounded-xl border border-white/[.07] bg-dark-950/55 transition ${showViewDropdown?'text-white ring-1 ring-primary-400/40':'text-primary-200'}`}>{viewMode==='grid'?<Grid className="h-4 w-4"/>:viewMode==='dense'?<LayoutGrid className="h-4 w-4"/>:viewMode==='compact'?<Grid3X3 className="h-4 w-4"/>:<List className="h-4 w-4"/>}</button>{showViewDropdown&&<div role="menu" aria-label="نماهای کمد" className="absolute left-0 top-full z-[90] mt-2 flex w-44 max-w-[calc(100vw-2rem)] flex-col gap-1 overflow-hidden rounded-2xl border border-white/10 bg-dark-900 p-1.5 shadow-2xl shadow-black/50 backdrop-blur-xl">{([['grid','نمای کارتی بزرگ',Grid],['dense','نمای فشرده',LayoutGrid],['compact','نمای خیلی کوچک',Grid3X3],['list','نمای فهرست',List]] as const).map(([mode,label,Icon])=><button key={mode} type="button" role="menuitemradio" aria-checked={viewMode===mode} onClick={()=>{setViewMode(mode);setShowViewDropdown(false)}} className={`flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 text-right text-xs transition ${viewMode===mode?'app-control-selected':'text-dark-300 hover:bg-white/[.07] hover:text-white'}`}><Icon className="h-4 w-4 shrink-0"/><span className="min-w-0 flex-1 whitespace-nowrap">{label}</span></button>)}</div>}</div>
                                    <div className="hidden shrink-0 items-center rounded-2xl border border-white/[.07] bg-dark-950/55 p-1 sm:flex" aria-label="انتخاب نما"><button title="نمای کارتی بزرگ" aria-label="نمای کارتی بزرگ" onClick={()=>setViewMode('grid')} className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${viewMode==='grid'?'app-control-selected':'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}><Grid className="h-4 w-4"/></button><button title="نمای متراکم" aria-label="نمای فشرده" onClick={()=>setViewMode('dense')} className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${(viewMode==='dense'||viewMode==='compact')?'app-control-selected':'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}><LayoutGrid className="h-4 w-4"/></button><button title="نمای خیلی کوچک" aria-label="نمای خیلی کوچک" onClick={()=>setViewMode('compact')} className={`md:hidden flex h-9 w-9 items-center justify-center rounded-xl transition ${viewMode==='compact'?'app-control-selected':'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}><Grid3X3 className="h-4 w-4"/></button><button title="نمای فهرست" aria-label="نمای فهرست" onClick={()=>setViewMode('list')} className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${viewMode==='list'?'app-control-selected':'text-dark-400 hover:bg-white/[.05] hover:text-white'}`}><List className="h-4 w-4"/></button></div>
                                </div>
                                {selectionHint&&!selectionMode&&<ControlHint {...selectionHint}/>}
                            </div>
                            {contentScope !== 'folders' && <div {...filterSlide} role="group" aria-label="نوع فایل" className="grid min-w-0 grid-cols-6 gap-1 pb-1 md:flex md:gap-1.5">
                                {([
                                    ['همه', null, Grid], ['ویدیو', 'video', Film], ['صدا', 'audio', Music],
                                    ['عکس', 'image', ImageIcon], ['متن', 'text', StickyNote], ['فایل', 'document', FileText],
                                ] as const).map(([label, type, icon]) =>
                                    <FileTypePill key={label} value={type ?? 'all'} label={label} icon={icon}
                                        active={type ? fileTypeFilter.includes(type) : fileTypeFilter.length === 0}
                                        onClick={() => toggleFileType(type)}/>)}
                            </div>}
                            {showSort && sortButtonRef.current && <CabinetPopover anchor={sortButtonRef.current} panelClassName="cabinet-sort" label="گزینه‌های مرتب‌سازی" onClose={() => setShowSort(false)}>
                                <div role="group" aria-label="معیار مرتب‌سازی" className="grid gap-1">
                                    {scopeSortFields.map(field => {
                                        const active=field===currentSort.field;
                                        const ascending=currentSort.direction==='asc';
                                        const Arrow=ascending?ArrowUp:ArrowDown;
                                        return <button key={field} type="button" aria-pressed={active}
                                            aria-label={sortLabels[field]+(active?(ascending?'، صعودی':'، نزولی'):'')}
                                            className={`flex min-h-10 items-center justify-between gap-2 rounded-xl px-3 text-sm ${active?'app-control-selected':'text-dark-300 hover:bg-white/[.05]'}`}
                                            onClick={()=>active?updateSort({field,direction:ascending?'desc':'asc'}):updateSort({field,direction:['created','updated'].includes(field)?'desc':'asc'})}>
                                            {sortLabels[field]}{active&&<Arrow aria-hidden size={17}/>}
                                        </button>;
                                    })}
                                </div>
                            </CabinetPopover>}
                        </div>
                    )}
                    {activeSection === 'activity' && (
                        <div className="mx-auto mb-4 flex max-w-7xl justify-end">
                            <div className="flex items-center gap-1 rounded-xl border border-white/[0.06] bg-dark-900/50 p-1" aria-label="تغییر نمای فعالیت">
                                <button title="نمای کارتی بزرگ" aria-label="نمای کارتی بزرگ" onClick={() => setViewMode('grid')} className={`flex h-9 w-9 items-center justify-center rounded-full ${viewMode === 'grid' ? 'bg-primary-600 text-white' : 'text-dark-400 hover:bg-white/[0.05] hover:text-white'}`}><Grid className="h-4 w-4" /></button>
                                <button title="نمای کاشی متراکم" aria-label="نمای کاشی متراکم" onClick={() => setViewMode('dense')} className={`flex h-9 w-9 items-center justify-center rounded-full ${viewMode === 'dense' ? 'bg-primary-600 text-white' : 'text-dark-400 hover:bg-white/[0.05] hover:text-white'}`}><LayoutGrid className="h-4 w-4" /></button>
                                <button title="نمای خیلی کوچک" aria-label="نمای خیلی کوچک" onClick={() => setViewMode('compact')} className={`flex h-9 w-9 items-center justify-center rounded-full ${viewMode === 'compact' ? 'bg-primary-600 text-white' : 'text-dark-400 hover:bg-white/[0.05] hover:text-white'}`}><Grid3X3 className="h-4 w-4" /></button>
                                <button title="نمای لیستی" aria-label="نمای لیستی" onClick={() => setViewMode('list')} className={`flex h-9 w-9 items-center justify-center rounded-full ${viewMode === 'list' ? 'bg-primary-600 text-white' : 'text-dark-400 hover:bg-white/[0.05] hover:text-white'}`}><List className="h-4 w-4" /></button>
                            </div>
                        </div>
                    )}
                    {activeSection === 'activity' ? (
                        <div className="mx-auto max-w-7xl space-y-8 pb-20">
                            {isLoading && displayFiles?.length === 0 ? (
                                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                                    {[...Array(6)].map((_, i) => <div key={i} className="aspect-video animate-pulse rounded-xl bg-dark-800/50" />)}
                                </div>
                            ) : activityError ? (
                                <div className="flex flex-col items-center justify-center rounded-3xl border border-red-500/15 bg-red-500/[0.04] px-5 py-14 text-center">
                                    <div className="mb-4 text-4xl">🧭</div>
                                    <h3 className="text-lg font-bold text-white">فعالیت‌ها بارگذاری نشد</h3>
                                    <p className="mt-2 max-w-sm text-sm leading-7 text-dark-400">ارتباط با کمد برقرار نشد. دوباره تلاش کن تا ادامه پخش و فایل‌های تازه را بیاورم.</p>
                                    <button className="btn-primary mt-5" onClick={handleRefresh}>تلاش دوباره</button>
                                </div>
                            ) : displayFiles?.length === 0 ? (
                                <div className="flex flex-col items-center justify-center px-5 py-14 text-center">
                                    <div className="mb-4 text-5xl">⏱️</div>
                                    <h3 className="text-xl font-bold text-white">هنوز فعالیتی ثبت نشده</h3>
                                    <p className="mt-2 max-w-sm text-sm leading-7 text-dark-400">با باز کردن یک آهنگ یا ویدیو، ادامه پخشش اینجا می‌آید. فایل‌های تازه هم در همین صفحه دیده می‌شوند.</p>
                                </div>
                            ) : (
                                <>
                                    {continueWatchingFiles.length > 0 && (
                                        <section>
                                            <div className="mb-3 flex items-end justify-between gap-3">
                                                <div><h2 className="text-lg font-bold text-white">▶️ ادامه پخش</h2><p className="mt-1 text-xs text-dark-400">از همان جایی که رها کردی ادامه بده</p></div>
                                                <span className="text-xs text-dark-500">{continueWatchingFiles.length.toLocaleString('fa-IR')} مورد</span>
                                            </div>
                                            <div className={viewMode === 'list' ? 'flex flex-col gap-2' : viewMode === 'compact' ? 'grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-8 xl:grid-cols-9' : viewMode === 'dense' ? 'grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8' : 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'}>
                                                {continueWatchingFiles.map(file => <FileCard key={file.id} file={file} viewMode={viewMode} selected={false} selectionMode={false} onSelect={() => undefined} onPlay={() => handleFileOpen(file)} />)}
                                            </div>
                                        </section>
                                    )}
                                    {recentlyAddedFiles.length > 0 && (
                                        <section>
                                            <div className="mb-3 flex items-end justify-between gap-3">
                                                <div><h2 className="text-lg font-bold text-white">✨ تازه‌های کمد</h2><p className="mt-1 text-xs text-dark-400">فایل‌هایی که به‌تازگی اضافه شده‌اند</p></div>
                                                <span className="text-xs text-dark-500">{recentlyAddedFiles.length.toLocaleString('fa-IR')} مورد</span>
                                            </div>
                                            <div className={viewMode === 'list' ? 'flex flex-col gap-2' : viewMode === 'compact' ? 'grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-8 xl:grid-cols-9' : viewMode === 'dense' ? 'grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8' : 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'}>
                                                {recentlyAddedFiles.map(file => <FileCard key={file.id} file={file} viewMode={viewMode} selected={false} selectionMode={false} onSelect={() => undefined} onPlay={() => handleFileOpen(file)} />)}
                                            </div>
                                        </section>
                                    )}
                                </>
                            )}
                        </div>
                    ) : (isLoading || filesFetching || foldersLoading || (showPacks && packsLoading) || (hiddenOnly && folderTreeLoading)) && shownFolderCount+shownPackCount+shownFileCount===0 ? (
                        <div role="status" aria-live="polite" className="mx-auto w-full max-w-7xl animate-fade-in"><p className="mb-3 text-center text-xs text-dark-400">در حال بارگذاری محتویات کشو…</p><div aria-hidden="true" className={cabinetItemsLayout}>
                            {[...Array(10)].map((_, i) => (
                                <div key={i} className={`bg-dark-800/50 rounded-xl animate-pulse ${viewMode==='list'?'h-16':'aspect-video'}`}></div>
                            ))}
                        </div></div>
                    ) : (
                        <>
                             {/* Unified View */}
                            {libraryError && !vaultAccessError && <div role="alert" className="mx-auto mb-3 flex max-w-7xl flex-wrap items-center justify-center gap-3 rounded-2xl bg-dark-900/65 p-3 text-sm text-dark-200">
                                دریافت کامل فهرست ممکن نشد.
                                <button className="btn-secondary min-h-11" onClick={()=>void retryLibrary()}>تلاش دوباره</button>
                            </div>}
                            {shownFolderCount + shownPackCount + shownFileCount > 0 ? (
                                <div className="mx-auto max-w-7xl pb-20">
                                    {splitDrawerContents && <h2 className="mb-3 text-sm font-semibold text-dark-300">کشوها</h2>}
                                    <div className={cabinetItemsLayout}>
                                    {folderCards}
                                    {packCards}
                                    {!splitDrawerContents && renderCabinetFiles()}
                                    </div>
                                    {splitDrawerContents && <section aria-labelledby="cabinet-files-heading" className="mt-5 border-t border-white/[.07] pt-4">
                                        <h2 id="cabinet-files-heading" className="mb-3 text-sm font-semibold text-dark-300">فایل‌ها</h2>
                                        <div className={cabinetItemsLayout}>{renderCabinetFiles()}</div>
                                    </section>}

                                </div>
                            ) : libraryError ? null : (
                                <EmptyState
                                    className="mx-auto w-full max-w-7xl animate-fade-in"
                                    icon={hiddenOnly ? <EyeOff /> : contentScope === 'folders' ? <FolderIcon /> : <Search />}
                                    title={hiddenOnly ? 'گاوصندوق خالی است' : contentScope === 'folders' ? 'کشویی پیدا نشد' : 'چیزی پیدا نشد'}
                                    description={hiddenOnly ? 'در حال حاضر فایل یا کشوی مخفی‌ای نداری.' : searchQuery ? 'عبارت جست‌وجو یا فیلترها را تغییر بده.' : 'فایل‌ها را برای ربات تلگرام بفرست تا به کمدت اضافه شوند.'}
                                    action={hiddenOnly ? <button onClick={closeVaultItems} className="btn-primary flex items-center gap-2"><ChevronRight className="h-4 w-4"/>بازگشت به کمد</button> : undefined}
                                />
                            )}

                            <SelectionRectangle />
                        </>
                    )}

                    {/* Loading indicator for infinite scroll */}
                    {activeSection === 'files' && showFiles && filesFetching && page > 1 && hasMore && (
                        <div className="flex justify-center py-4">
                            <div className="w-6 h-6 border-2 border-primary-500/30 border-t-primary-500 rounded-full animate-spin"></div>
                        </div>
                    )}

                    {/* No more files message */}
                    {activeSection === 'files' && showFiles && !hasMore && allFiles.length > 0 && (
                        <div className="text-center py-4 text-dark-400">
                            همه فایل‌ها نمایش داده شدند
                        </div>
                    )}
                    </>}
                </div>
            </main>

            <Toasts />

            {/* Modals */}
            {showNewFolder && (
                <NewFolderModal
                    parentId={currentFolderId}
                    onClose={() => setShowNewFolder(false)}
                />
            )}

                {moveItems && (
                    <MoveFileModal
                        items={moveItems}
                        onClose={() => setMoveItems(null)}
                    />
                )}

            {createPortal(<SheetPresence>{showSelectionDelete && <div className="fixed inset-0 z-[290] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={()=>setShowSelectionDelete(false)}><section data-mobile-sheet dir="rtl" className="w-full max-w-sm rounded-3xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl" onClick={event=>event.stopPropagation()}><header className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-500/10 text-red-300"><Trash2 className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h3 className="font-bold">حذف {selectedItemCount.toLocaleString('fa-IR')} مورد</h3><p className="mt-1 text-xs text-dark-400">{selectedPacksForActions.length.toLocaleString('fa-IR')} جعبه در این انتخاب است.</p></div><button className="btn-icon" onClick={()=>setShowSelectionDelete(false)}><X className="h-4 w-4"/></button></header><p className="mt-4 text-sm leading-7 text-dark-300">می‌خواهی محتویات کشوها و جعبه‌های انتخابی هم از کمد حذف شوند؟ فایل‌هایی که جداگانه انتخاب کرده‌ای در هر دو حالت حذف می‌شوند.</p><div className="mt-5 grid gap-2"><button className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-red-600 text-sm font-semibold text-white" onClick={()=>void deleteSelectedKinds(true)}><Trash2 className="h-4 w-4"/>حذف همراه محتویات</button><button className="btn-secondary min-h-11" onClick={()=>void deleteSelectedKinds(false)}>فقط حذف کشوها و جعبه‌ها</button><button className="min-h-10 text-sm text-dark-400" onClick={()=>setShowSelectionDelete(false)}>بی‌خیال</button></div></section></div>}</SheetPresence>,document.body)}

            {deleteConfirm && (
                <DeleteConfirmModal
                    type={deleteConfirm.type}
                    count={deleteConfirm.items.length}
                    name={deleteConfirm.items.length === 1
                        ? (deleteConfirm.type === 'file' ? (deleteConfirm.items[0] as TelegramFile).file_name : (deleteConfirm.items[0] as Folder).name)
                        : undefined
                    }
                    onConfirm={handleDeleteConfirm}
                    onClose={() => setDeleteConfirm(null)}
                />
            )}

            {/* Rename modals */}
            <RenameModal
                isOpen={!!renameFile}
                onClose={() => setRenameFile(null)}
                onRename={handleRenameFile}
                currentName={renameFile?.file_name || ''}
                itemType="file"
            />

            <RenameModal
                isOpen={!!renameFolder}
                onClose={() => setRenameFolder(null)}
                onRename={handleRenameFolder}
                currentName={renameFolder?.name || ''}
                itemType="folder"
            />

            {descriptionItem&&<Suspense fallback={null}><DescriptionModal
                isOpen
                itemType={descriptionItem.type}
                currentDescription={descriptionItem.item.description || ''}
                initialPreview={descriptionItem.mode === 'preview'}
                onClose={() => setDescriptionItem(null)}
                onSave={handleSaveDescription}
            /></Suspense>}
            <BatchEditModal
                open={showBatchEdit}
                count={selectedFilesForActions.length}
                onClose={() => setShowBatchEdit(false)}
                onSave={handleBatchEdit}
            />
            <SheetPresence>{showCombineTexts&&<div className="fixed inset-0 z-[260] flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-4" onClick={()=>setShowCombineTexts(false)}><section data-mobile-sheet dir="rtl" className="w-full max-w-md rounded-t-3xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl sm:rounded-3xl" onClick={event=>event.stopPropagation()}><header className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-500/15 text-primary-200"><Combine className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="font-bold">ترکیب متن‌ها</h2><p className="mt-1 text-xs text-dark-400">{selectedTextFilesForActions.length.toLocaleString('fa-IR')} متن، به ترتیب نمایش فعلی</p></div><button className="btn-icon" onClick={()=>setShowCombineTexts(false)}><X className="h-5 w-5"/></button></header><label className="mt-4 block text-xs text-dark-400">نام فایل تازه<input value={combineTitle} onChange={event=>setCombineTitle(event.target.value)} className="input mt-1.5 w-full text-right" maxLength={180}/></label><div className="mt-4"><p className="mb-2 text-xs text-dark-400">جداکننده متن‌ها</p><div className="grid grid-cols-3 gap-1 rounded-2xl border border-white/[.07] bg-dark-950/40 p-1">{([{value:'line',label:'خط جداکننده'},{value:'blank',label:'فاصله خالی'},{value:'none',label:'بدون فاصله'}] as const).map(option=><button key={option.value} onClick={()=>setCombineSeparator(option.value)} className={`min-h-10 rounded-xl px-2 text-[11px] ${combineSeparator===option.value?'bg-primary-500 text-white':'text-dark-400'}`}>{option.label}</button>)}</div></div><label className="mt-4 flex min-h-12 items-center gap-3 rounded-2xl bg-white/[.035] px-3"><input type="checkbox" checked={combineIncludeNames} onChange={event=>setCombineIncludeNames(event.target.checked)} className="h-5 w-5 accent-primary-500"/><span className="text-sm">نام هر فایل بالای متنش نوشته شود</span></label><div className="mt-5 grid grid-cols-2 gap-2"><button onClick={combineSelectedTexts} className="btn-primary min-h-11">ساخت فایل</button><button className="btn-secondary" onClick={()=>setShowCombineTexts(false)}>لغو</button></div></section></div>}</SheetPresence>
            <Suspense fallback={null}>
                <SheetPresence>{showCreatePack && <CreatePackModal fileIds={packFileIds.length?packFileIds:selectedFilesForActions.map(file=>file.id)} parentFolderId={effectiveFolderId} packs={packs} onClose={()=>{setShowCreatePack(false);setPackFileIds([])}} onCreated={pack=>{setShowCreatePack(false);setPackFileIds([]);cancelSelection();setOpenPackId(pack.id);addToast('جعبه به‌روز شد 📦','success')}}/>}</SheetPresence>
                {drawerChat&&currentDrawer&&<DrawerChat key={currentDrawer.id} folder={currentDrawer} onOpenPack={activeWorkspaceId?undefined:setOpenPackId} suspended={openPackId!==null} close={()=>setDrawerChat(false)}/>}
                {openPackId!==null&&<PackViewer packId={openPackId} editOnOpen={editOnOpen} initialFileId={restorePackFileId} onClose={()=>{setOpenPackId(null);setEditOnOpen(false);setRestorePackFileId(null)}} onOpenFile={handleFileOpen}/>}
            </Suspense>
            <SheetPresence>{showVaultPrompt && <div className="fixed inset-0 z-[190] flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-4" onClick={()=>setShowVaultPrompt(false)}><div data-mobile-sheet className="w-full max-w-sm rounded-t-3xl border border-white/10 bg-dark-900 p-5 sm:rounded-3xl" onClick={event=>event.stopPropagation()}><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-500/15 text-primary-200"><EyeOff className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="font-bold">گاوصندوق</h2><p className="text-xs text-dark-400">موارد مخفی را کنار بقیهٔ فایل‌ها ببین.</p></div><button className="btn-icon" onClick={()=>setShowVaultPrompt(false)}><X className="h-5 w-5"/></button></div>{!sessionStorage.getItem('komod-vault-token')&&<PasswordInput autoFocus value={vaultPassword} onChange={event=>setVaultPassword(event.target.value)} className="input mt-4 w-full" placeholder="رمز گاوصندوق"/>}<div className="mt-4 grid gap-2"><button disabled={unlockVault.isPending||(!sessionStorage.getItem('komod-vault-token')&&!vaultPassword)} onClick={()=>void showVaultItems()} className="btn-primary min-h-11 disabled:opacity-40">نمایش موارد مخفی</button>{showHidden&&<button onClick={closeVaultItems} className="min-h-10 rounded-xl text-sm text-red-300 hover:bg-red-500/10">بستن گاوصندوق</button>}</div></div></div>}</SheetPresence>
            <AddToolsMenu open={showAddMenu} onClose={()=>setShowAddMenu(false)} onUpload={()=>uploadInputRef.current?.click()} onUploadKashoob={canUploadKashoob ? ()=>setShowKashoobUpload(true) : undefined} onCreateText={()=>{setTextFolder(incomingFolderForType('text'));setTextEditorPreview(false);setShowTextComposer(true)}} onCreateFolder={()=>setShowNewFolder(true)} onImportLink={openImportLink} onImportDrive={openImportDrive} onOpenTTS={()=>openSpeechTools('tts')} onOpenSTT={()=>openSpeechTools('stt')} onWatchTogether={openWatchTogether}/>
            <SheetPresence>{showKashoobUpload && canUploadKashoob && <KashoobUpload initialFolder={incomingFolderForType('audio')}
                folders={importFolderOptions} onClose={()=>setShowKashoobUpload(false)}/>}</SheetPresence>
            {!inTransferCenter&&<UploadProgressPanel progress={uploadProgress} mode={uploadPanelMode} onModeChange={setUploadPanelMode} onCancel={()=>uploadAbortRef.current?.abort()}/>}
            <SheetPresence>{showSendPicker&&<div className="fixed inset-0 z-[280] flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4" onClick={()=>setShowSendPicker(false)}><section data-mobile-sheet dir="rtl" className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-white/10 bg-dark-900 p-5 shadow-2xl sm:rounded-3xl" onClick={event=>event.stopPropagation()}><header className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-500/15 text-primary-200"><Send className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="font-bold">ارسال به تلگرام</h2><p className="mt-1 text-xs text-dark-400">{selectedFilesForActions.length.toLocaleString('fa-IR')} فایل و {selectedPacksForActions.length.toLocaleString('fa-IR')} جعبه انتخاب شده است.</p></div><button className="btn-icon" onClick={()=>setShowSendPicker(false)}><X className="h-5 w-5"/></button></header><DeliveryTargetPicker onReady={setSendReady} value={sendDestinationIds} onChange={setSendDestinationIds}/><div className="mt-5 grid grid-cols-2 gap-2"><button disabled={!sendReady||sendingToTelegram} onClick={()=>void sendSelectedToTelegram(sendDestinationIds)} className="btn-primary min-h-11 disabled:opacity-40">{sendingToTelegram?'در حال ارسال…':'ارسال'}</button><button className="btn-secondary" onClick={()=>setShowSendPicker(false)}>لغو</button></div></section></div>}</SheetPresence>
            {!inTransferCenter&&<ImportQueuePanel jobs={importJobs} mode={importPanelMode} onModeChange={setImportPanelMode} onCancelAll={()=>void cancelAllImportJobs()} onClearFinished={()=>void clearFinishedImportJobs()} onControl={(jobId,action)=>void controlImportJob(jobId,action)}/>}
            <SheetPresence>{showDriveUpload&&<div className="fixed inset-0 z-[285] flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4" onClick={()=>setShowDriveUpload(false)}><section data-mobile-sheet dir="rtl" className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-white/10 bg-dark-900 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-3xl sm:p-5" onClick={event=>event.stopPropagation()}><header className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-300"><UploadCloud className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="font-bold">ارسال به گوگل درایو</h2><p className="mt-1 text-xs text-dark-400">{driveUploadFileIds.length.toLocaleString('fa-IR')} فایل از کمد انتخاب شده است.</p></div><button className="btn-icon" onClick={()=>setShowDriveUpload(false)}><X className="h-5 w-5"/></button></header>
                {driveUploadFiles.length>0&&<div className="mt-4 flex gap-1 overflow-x-auto pb-1">{driveUploadFiles.slice(0,8).map(file=><span key={file.id} dir="auto" className="max-w-44 shrink-0 truncate rounded-xl bg-white/[.05] px-2.5 py-1.5 text-xs text-dark-300">{file.file_name}</span>)}</div>}
                {!driveConnection?.connected?<div className="mt-4 rounded-2xl border border-amber-400/15 bg-amber-500/[.06] p-4"><strong className="text-sm text-amber-200">حساب گوگل متصل نیست</strong><p className="mt-1 text-xs leading-6 text-dark-400">اتصال محدود برای ارسال به ریشهٔ درایو کافی است؛ اتصال کامل امکان انتخاب کشو را هم می‌دهد.</p><div className="mt-3 grid grid-cols-2 gap-2"><button disabled={driveConnecting||!driveConnection?.picker_configured} onClick={()=>connectGoogleDriveForUpload('picker')} className="btn-primary min-h-11 disabled:opacity-40">اتصال محدود</button><button disabled={driveConnecting||!driveConnection?.full_configured} onClick={()=>connectGoogleDriveForUpload('full')} className="btn-secondary min-h-11 disabled:opacity-40">اتصال کامل</button></div></div>:!driveConnection.can_upload?<div className="mt-4 rounded-2xl border border-amber-400/20 bg-amber-500/[.07] p-4"><strong className="text-sm text-amber-200">اتصال فعلی فقط خواندنی است</strong><p className="mt-1 text-xs leading-6 text-dark-400">برای فعال‌شدن ارسال، همین حساب را یک‌بار با دسترسی جدید دوباره متصل کن.</p><button disabled={driveConnecting} onClick={()=>connectGoogleDriveForUpload(driveConnection.mode||'picker')} className="btn-primary mt-3 w-full min-h-11">اتصال دوباره</button></div>:<>
                    <div className="mt-4 flex items-center gap-3 rounded-2xl border border-emerald-400/15 bg-emerald-500/[.06] p-3"><CheckSquare className="h-5 w-5 text-emerald-300"/><div className="min-w-0 flex-1"><strong className="block text-sm">آمادهٔ ارسال</strong><span dir="ltr" className="block truncate text-left text-xs text-emerald-200">{driveConnection.email}</span></div></div>
                    {driveConnection.mode==='full'?<div className="mt-4 rounded-2xl border border-white/[.08] bg-dark-950/30 p-3"><div className="flex items-center gap-1"><div className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-xs text-dark-400">{drivePath.map((item,index)=><button key={item.id} onClick={()=>{setDriveUploadFolderId(item.id);void loadDriveFolder(item.id,item.name)}} className={`rounded-lg px-2 py-1.5 ${driveUploadFolderId===item.id?'bg-primary-500/15 text-primary-200':'hover:bg-white/[.05]'}`}>{index?'‹ ':''}{item.name}</button>)}</div><button disabled={driveLoading} onClick={()=>{const current=drivePath[drivePath.length-1];void loadDriveFolder(current?.id||'root',current?.name||'درایو من')}} className="btn-icon h-9 w-9 shrink-0"><RefreshCw className={`h-4 w-4 ${driveLoading?'animate-spin':''}`}/></button></div><p className="mt-2 rounded-xl bg-primary-500/[.07] px-3 py-2 text-xs text-primary-200">مقصد: {drivePath.find(item=>item.id===driveUploadFolderId)?.name||'درایو من'}</p><div className="mt-2 grid max-h-56 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">{driveLoading?<p className="col-span-full py-8 text-center text-xs text-dark-500">در حال خواندن کشو‌ها…</p>:driveEntries.filter(item=>driveEntryKind(item)==='folder').map(item=><button key={item.id} onClick={()=>{setDriveUploadFolderId(item.id);void loadDriveFolder(item.id,item.name)}} className="flex min-w-0 items-center gap-2 rounded-xl bg-white/[.035] p-3 text-right hover:bg-white/[.07]"><FolderIcon className="h-4 w-4 shrink-0 text-amber-300"/><span dir="auto" className="truncate text-xs">{item.name}</span></button>)}{!driveLoading&&!driveEntries.some(item=>driveEntryKind(item)==='folder')&&<p className="col-span-full py-6 text-center text-xs text-dark-500">کشو‌ای داخل این مسیر نیست؛ همین مسیر انتخاب شده است.</p>}</div></div>:<p className="mt-4 rounded-2xl border border-white/[.07] bg-white/[.03] px-4 py-3 text-sm text-dark-300">فایل‌ها در «درایو من» ذخیره می‌شوند. برای انتخاب کشو، اتصال کامل را فعال کن.</p>}
                </>}
                <div className="mt-5 grid grid-cols-2 gap-2"><button disabled={!driveConnection?.connected||!driveConnection.can_upload||driveUploadSubmitting} onClick={()=>void submitDriveUpload()} className="btn-primary min-h-11 disabled:opacity-40">{driveUploadSubmitting?'در حال ثبت…':'شروع ارسال'}</button><button onClick={()=>setShowDriveUpload(false)} className="btn-secondary min-h-11">لغو</button></div>
            </section></div>}</SheetPresence>
            <SheetPresence>{showImportLink && <div className="fixed inset-0 z-[170] flex items-end justify-center overflow-hidden bg-black/70 backdrop-blur-sm sm:items-center sm:p-4" onClick={event => event.stopPropagation()}><form data-mobile-sheet className="max-h-[92dvh] w-full max-w-lg overflow-x-hidden overflow-y-auto overscroll-contain rounded-t-3xl border border-white/10 bg-dark-900 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:max-h-[calc(100dvh-2rem)] sm:rounded-3xl sm:p-5" onClick={event => event.stopPropagation()} onSubmit={submitImportLink}><div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-500/15 text-primary-200"><Link2 className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="font-bold">ذخیره از لینک</h2><p className="text-xs text-dark-400">لینک یوتیوب، اینستاگرام، پینترست یا کست‌باکس را بفرست.</p></div><button type="button" className="btn-icon" onClick={() => {setShowImportLink(false);sessionStorage.removeItem('komod-pending-share')}}><X className="h-5 w-5"/></button></div><div className="mt-4"><AutoTextarea dir="auto" autoFocus rows={3} className="input w-full resize-none text-right" value={importUrl} onChange={event => setImportUrl(event.target.value)} placeholder="لینک‌هات رو اینجا وارد کن"/></div>{importUrl.trim() && <p className={`mt-2 text-xs ${importPlatform || importUrls.length > 1 ? 'text-emerald-300' : 'text-red-300'}`}>{(importUrls.length>1 || importPlatform)&&<Check className="inline h-4 w-4"/>} {importUrls.length > 1 ? `${importUrls.length.toLocaleString('fa-IR')} لینک برای افزودن دسته‌ای` : importPlatform === 'youtube' ? 'لینک یوتیوب شناسایی شد' : importPlatform === 'instagram' ? 'لینک اینستاگرام شناسایی شد' : importPlatform === 'pinterest' ? 'پین پینترست شناسایی شد' : importPlatform === 'castbox' ? 'لینک Castbox شناسایی شد' : 'لینک معتبر یوتیوب، اینستاگرام، پینترست یا Castbox نیست'}</p>}<CustomSelect className="mt-3" placement="top" label="کشوی مقصد" value={importFolder === 'new' ? 'new' : String(importFolder ?? 'root')} onChange={value => setImportFolder(value === 'new' ? 'new' : value === 'root' ? null : Number(value))} options={[{value:'root',label:'🗃️ فایل‌های من'},...(currentFolderId !== null?[{value:String(currentFolderId),label:'📍 کشوی فعلی'}]:[]),...importFolderOptions.filter(option => option.value !== String(currentFolderId)),{value:'new',label:'➕ ساخت کشوی تازه…'}]}/>{importFolder === 'new' && <input className="input mt-3 w-full" value={importFolderName} onChange={event => setImportFolderName(event.target.value)} placeholder="نام کشوی تازه"/>}{(importPlatform === 'youtube' || importUrls.length > 1) && <CustomSelect className="mt-3" placement="top" label="خروجی" value={importQuality} onChange={setImportQuality} options={[{value:'audio',label:'🎧 صدا'},{value:'480',label:'🎬 480p'},{value:'720',label:'🎬 720p'},{value:'1080',label:'🎬 1080p'}]}/>}{importUrls.filter(url=>classifyImportUrl(url)==='youtube').length>1&&<YouTubeQualityPicker links={youtubeImportUrls} metadata={importMetadata} loading={importMetadataLoading} defaultQuality={importQuality} values={importQualities} onChange={(url,value)=>setImportQualities(current=>({...current,[url]:value}))}/>}<CustomSelect className="mt-3" placement="top" label="بعد از آماده‌شدن" value={importDeliveryMode} onChange={setImportDeliveryMode} options={[{value:'library',label:'فقط ذخیره در کمد'},{value:'both',label:'ذخیره در کمد و ارسال در تلگرام'},{value:'telegram',label:'فقط ارسال در تلگرام'}]}/>{importDeliveryMode!=='library'&&<DeliveryTargetPicker onReady={setImportReady} value={importDestinationIds} onChange={setImportDestinationIds}/>}<div className="mt-5 flex gap-2"><button type="button" className="btn-secondary flex-1" onClick={() => {setShowImportLink(false);sessionStorage.removeItem('komod-pending-share')}}>لغو</button><button disabled={(importDeliveryMode!=='library'&&!importReady)||!importUrl.trim() || (!importPlatform && importUrls.length < 2) || importLinkMutation.isPending || (importFolder === 'new' && !importFolderName.trim())} className="btn-primary flex-1 disabled:opacity-50">{importLinkMutation.isPending ? 'در حال ثبت…' : 'افزودن به صف'}</button></div></form></div>}</SheetPresence>
            <SheetPresence>{showImportDrive && <div className="fixed inset-0 z-[170] flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4" onClick={()=>setShowImportDrive(false)}>
                <form data-mobile-sheet className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-3xl border border-white/10 bg-dark-900 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-3xl sm:p-5" onClick={event=>event.stopPropagation()} onSubmit={submitDriveImport}>
                    <div className="flex items-center gap-3">
                        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-500/15 text-primary-200"><Cloud className="h-5 w-5"/></span>
                        <div className="min-w-0 flex-1"><h2 className="font-bold">افزودن از گوگل درایو</h2><p className="mt-1 text-xs text-dark-400">فایل‌ها را با انتخاب‌گر گوگل یا لینک اضافه کن.</p></div>
                        <button type="button" className="btn-icon" onClick={()=>setShowImportDrive(false)}><X className="h-5 w-5"/></button>
                    </div>
                    {driveConnection?.connected&&<div className="mt-4 flex flex-wrap items-center gap-2 rounded-2xl border border-emerald-400/15 bg-emerald-500/[.07] p-3">
                        <CheckSquare className="h-5 w-5 text-emerald-300"/>
                        <div className="min-w-0 flex-1">
                            <strong className="block text-sm">حساب گوگل متصل است</strong>
                            <select dir="ltr" aria-label="حساب گوگل فعال" className="mt-1 max-w-full rounded-lg border border-white/10 bg-dark-900 px-2 py-1 text-xs text-emerald-200 outline-none" value={`${driveConnection.email||''}|${driveConnection.mode||''}`} onChange={event=>{const [email,mode]=event.target.value.split('|');void switchGoogleDrive(email,mode as 'full'|'picker')}}>
                                {(driveConnection.accounts||[]).map(account=><option key={`${account.email}|${account.mode}`} value={`${account.email}|${account.mode}`}>{account.email} · {account.mode==='full'?'دسترسی کامل':'انتخاب‌گر'}</option>)}
                            </select>
                        </div>
                        <button type="button" className="btn-secondary px-3 py-2 text-xs" disabled={driveConnecting} onClick={()=>void connectGoogleDrive('picker')}>افزودن حساب</button>
                        <button type="button" className="btn-icon h-9 w-9" title="خروج از این حساب" onClick={()=>void disconnectGoogleDrive()}><X className="h-4 w-4"/></button>
                    </div>}
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        <div className="rounded-2xl border border-primary-400/15 bg-primary-500/[.06] p-4">
                            <strong className="text-sm">انتخاب فایل با Google Picker</strong>
                            <p className="mt-1 text-xs leading-6 text-dark-400">برای همه کاربران؛ فقط فایل‌هایی که خودت انتخاب می‌کنی در دسترس کمد قرار می‌گیرند.</p>
                            <button type="button" disabled={!driveConnection?.picker_configured||driveConnecting||driveLoading} onClick={()=>void openGoogleDrivePicker()} className="btn-primary mt-3 w-full disabled:opacity-40">{driveConnecting?'در حال بازکردن گوگل…':driveLoading?'در حال آماده‌سازی…':'انتخاب از گوگل درایو'}</button>
                            {driveConnection&&!driveConnection.picker_configured&&<p className="mt-2 text-xs text-amber-300">تنظیمات Google Picker روی سرور کامل نشده است.</p>}
                        </div>
                        <div className="rounded-2xl border border-white/[.08] bg-dark-950/35 p-4">
                            <strong className="text-sm">مرور کامل درایو</strong>
                            <p className="mt-1 text-xs leading-6 text-dark-400">ویژه حساب‌هایی که در فهرست تست گوگل تأیید شده‌اند.</p>
                            {driveConnection?.mode==='full'?<button type="button" onClick={()=>void toggleDriveBrowser()} className={`mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold transition ${driveBrowserVisible?'bg-white/[.06] text-dark-200 hover:bg-white/[.1]':'bg-primary-500/15 text-primary-100 hover:bg-primary-500/25'}`}>{driveBrowserVisible?<EyeOff className="h-4 w-4"/>:<Eye className="h-4 w-4"/>}{driveBrowserVisible?'پنهان‌کردن محتویات درایو':'نمایش محتویات درایو'}</button>:<button type="button" disabled={!driveConnection?.full_configured||driveConnecting} onClick={()=>void connectGoogleDrive('full')} className="btn-secondary mt-3 w-full disabled:opacity-40">اتصال کامل آزمایشی</button>}
                        </div>
                    </div>
                    {driveSelected.size>0&&<div className="mt-3 rounded-2xl border border-emerald-400/15 bg-emerald-500/[.06] p-3"><strong className="text-sm text-emerald-200">{driveSelected.size.toLocaleString('fa-IR')} فایل انتخاب شده</strong><div className="mt-2 flex flex-wrap gap-1">{Object.values(driveSelectedDetails).slice(0,8).map(item=><span key={item.id} dir="auto" className="max-w-40 truncate rounded-lg bg-white/[.06] px-2 py-1 text-[11px] text-dark-300">{item.name}</span>)}</div></div>}
                    {driveConnection?.mode==='full'&&driveBrowserVisible&&<div className="mt-4 rounded-2xl border border-white/[.07] bg-dark-950/20 p-2.5 sm:p-3">
                        <div className="flex items-center gap-1 text-xs text-dark-400"><div className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap">{drivePath.map((item,index)=><button type="button" key={item.id} onClick={()=>void loadDriveFolder(item.id,item.name)} className="rounded-lg px-2 py-1 hover:bg-white/[.05] hover:text-white">{index?'‹ ':''}{item.name}</button>)}</div><button type="button" disabled={driveLoading} onClick={()=>{const current=drivePath[drivePath.length-1];void loadDriveFolder(current?.id||'root',current?.name||'درایو من')}} className="btn-icon h-8 w-8 shrink-0" title="تازه‌سازی"><RefreshCw className={`h-3.5 w-3.5 ${driveLoading?'animate-spin':''}`}/></button></div>
                        <label className="relative mt-2 block"><Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dark-500"/><input value={driveQuery} onChange={event=>setDriveQuery(event.target.value)} className="input h-10 w-full !pr-10" placeholder="جست‌وجو در این کشو"/></label>
                        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_auto]"><CustomSelect value={driveTypeFilter} onChange={value=>setDriveTypeFilter(value as DriveTypeFilter)} label="نوع فایل" options={(Object.keys(driveKindLabel) as DriveTypeFilter[]).map(value=>({value,label:driveKindLabel[value]}))}/><CustomSelect value={driveSort} onChange={value=>{setDriveSort(value as DriveSort);setDriveSortDirection(value==='name'?'asc':'desc')}} label="مرتب‌سازی" options={[{value:'name',label:'نام'},{value:'modified',label:'تاریخ تغییر'},{value:'size',label:'حجم'},{value:'type',label:'نوع فایل'}]}/><div className="col-span-2 flex h-10 items-center justify-end gap-1 sm:col-span-1"><button type="button" onClick={()=>setDriveSortDirection(value=>value==='asc'?'desc':'asc')} className="btn-icon h-10 w-10" title="تغییر جهت مرتب‌سازی"><ArrowDownUp className="h-4 w-4"/></button>{([['list',List],['grid',LayoutGrid],['dense',Grid]] as [DriveViewMode,typeof List][]).map(([mode,Icon])=><button type="button" key={mode} onClick={()=>{setDriveViewMode(mode);localStorage.setItem('komod-drive-view',mode)}} className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${driveViewMode===mode?'bg-primary-500 text-white':'bg-white/[.035] text-dark-400 hover:text-white'}`} title={mode==='list'?'لیستی':mode==='grid'?'کارتی':'کاشی کوچک'}><Icon className="h-4 w-4"/></button>)}</div></div>
                        <div className={`mt-2 max-h-72 overflow-y-auto rounded-2xl border border-white/[.07] bg-dark-950/35 p-2 ${driveViewMode==='list'?'space-y-1':driveViewMode==='grid'?'grid grid-cols-2 gap-2 sm:grid-cols-3':'grid grid-cols-3 gap-1.5 sm:grid-cols-5'}`}>{driveLoading?<div className="col-span-full py-10 text-center text-sm text-dark-500">در حال خواندن درایو…</div>:visibleDriveEntries.map(item=>{const kind=driveEntryKind(item),folder=kind==='folder',selected=driveSelected.has(item.id),Icon=folder?FolderIcon:kind==='image'?ImageIcon:kind==='video'?Film:kind==='audio'?Music:FileText;return <button type="button" key={item.id} onClick={()=>folder?void loadDriveFolder(item.id,item.name):setDriveSelected(previous=>{const next=new Set(previous);if(next.has(item.id)){next.delete(item.id);setDriveSelectedDetails(details=>{const copy={...details};delete copy[item.id];return copy})}else{next.add(item.id);setDriveSelectedDetails(details=>({...details,[item.id]:item}))}return next})} className={`relative flex w-full min-w-0 max-w-full overflow-hidden rounded-xl text-right transition ${driveViewMode==='list'?'min-h-12 items-center gap-3 px-3':'min-h-24 flex-col items-center justify-center gap-2 p-2 text-center'} ${selected?'bg-primary-500/15 text-primary-100 ring-1 ring-primary-400/25':'hover:bg-white/[.045]'}`}><span className={`flex shrink-0 items-center justify-center rounded-xl ${driveViewMode==='list'?'h-8 w-8':'h-11 w-11'} ${folder?'bg-amber-500/10 text-amber-300':'bg-primary-500/10 text-primary-300'}`}><Icon className={driveViewMode==='list'?'h-4 w-4':'h-5 w-5'}/></span><span className="min-w-0 max-w-full flex-1 overflow-hidden"><strong dir="auto" title={item.name} className={`block max-w-full truncate ${driveViewMode==='dense'?'text-xs':'text-sm'}`}>{item.name}</strong>{driveViewMode!=='dense'&&<small className="mt-1 block max-w-full truncate text-[10px] text-dark-500">{driveKindLabel[kind]}{item.size?` · ${formatFileSize(Number(item.size))}`:''}</small>}</span>{selected&&!folder&&<CheckSquare className="absolute left-2 top-2 h-4 w-4 text-primary-300"/>}</button>})}{!driveLoading&&!visibleDriveEntries.length&&<div className="col-span-full py-10 text-center text-sm text-dark-500">موردی با این فیلتر پیدا نشد.</div>}</div>
                    </div>}
                    <div className="my-4 flex items-center gap-3 text-xs text-dark-500"><span className="h-px flex-1 bg-white/[.07]"/>یا لینک عمومی<span className="h-px flex-1 bg-white/[.07]"/></div>
                    <AutoTextarea dir="rtl" rows={3} className="input w-full resize-none text-right" value={driveUrl} onChange={event=>setDriveUrl(event.target.value)} placeholder="چند لینک گوگل درایو را پشت سر هم وارد کن"/>
                    <p className="mt-2 text-xs text-dark-500">لینک‌ها لازم نیست در خط‌های جدا باشند؛ برنامه خودش آن‌ها را تشخیص می‌دهد.</p>
                    <CustomSelect className="mt-3" placement="top" label="کشوی مقصد" value={String(driveFolder??'root')} onChange={value=>setDriveFolder(value==='root'?null:Number(value))} options={[{value:'root',label:'🗃️ فایل‌های من'},...(currentFolderId!==null?[{value:String(currentFolderId),label:'📍 کشوی فعلی'}]:[]),...importFolderOptions.filter(option=>option.value!==String(currentFolderId))]}/>
                    <label className="mt-3 flex min-h-12 cursor-pointer items-center gap-3 rounded-2xl border border-white/[.07] bg-white/[.025] px-3"><input type="checkbox" checked={driveSendToTelegram} onChange={event=>setDriveSendToTelegram(event.target.checked)} className="h-5 w-5 accent-primary-500"/><span className="text-sm">بعد از ذخیره، در تلگرام هم بفرست</span></label>
                    {driveSendToTelegram&&<DeliveryTargetPicker onReady={setDriveReady} value={driveDestinationIds} onChange={setDriveDestinationIds}/>}
                    <div className="mt-5 flex gap-2"><button type="button" className="btn-secondary flex-1" onClick={()=>setShowImportDrive(false)}>لغو</button><button disabled={(driveSendToTelegram&&!driveReady)||(!extractImportUrls(driveUrl).length&&!driveSelected.size)||driveSubmitting} className="btn-primary flex-1 disabled:opacity-50">{driveSubmitting?'در حال ثبت…':`افزودن ${driveSelected.size?driveSelected.size.toLocaleString('fa-IR'):''}`}</button></div>
                </form>
            </div>}</SheetPresence>            {showTextComposer && (
                <div className="fixed inset-0 z-[170] flex justify-center bg-black/80 p-0 backdrop-blur-sm sm:p-4">
                    <form className="flex h-full w-full max-w-6xl flex-col overflow-hidden bg-dark-900 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:h-[calc(100dvh-2rem)] sm:rounded-3xl sm:border sm:border-white/10 sm:p-5" onClick={event => event.stopPropagation()} onSubmit={handleCreateText}>
                        <div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-500/15 text-primary-200"><StickyNote className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="font-bold">یادداشت تازه</h2><p className="text-xs text-dark-400">متن بلند یا مارک‌داون را مستقیم در کمد ذخیره کن.</p></div><button type="button" className="btn-icon" onClick={() => setShowTextComposer(false)}><X className="h-5 w-5"/></button></div>
                        {(!navigator.onLine||forceOffline)&&<p className="mt-4 rounded-xl border border-amber-400/20 bg-amber-500/[.08] px-3 py-2 text-xs leading-6 text-amber-200">این یادداشت روی همین دستگاه ذخیره می‌شود و بعد از اتصال، خودکار به کمد اضافه خواهد شد.</p>}
                        <div className="mt-4 grid shrink-0 gap-2 sm:grid-cols-[minmax(0,1fr)_18rem]"><input className="input w-full" value={textFileName} onChange={event => setTextFileName(event.target.value)} placeholder="نام یادداشت" maxLength={240}/><CustomSelect placement="bottom" label="کشوی مقصد" value={String(textFolder ?? 'root')} onChange={value=>setTextFolder(value==='root'?null:Number(value))} options={[{value:'root',label:'🗃️ فایل‌های من'},...importFolderOptions]}/></div>
                        <div className="mt-3 flex shrink-0 items-center justify-between rounded-xl border border-white/[.07] bg-dark-950/40 p-1"><span className="px-2 text-xs text-dark-400">ویرایشگر مارک‌داون</span><div className="flex items-center gap-1"><input ref={noteAttachmentInput} type="file" className="hidden" onChange={event=>{const selected=event.target.files?.[0];event.target.value='';if(selected)void addNoteAttachment(selected)}}/><button type="button" className="btn-icon h-8 w-8" disabled={uploadFileMutation.isPending} title="افزودن تصویر یا فایل؛ تصویر را می‌توانی مستقیم جای‌گذاری کنی" aria-label="افزودن تصویر یا فایل" onClick={()=>noteAttachmentInput.current?.click()}><ImageIcon className="h-4 w-4"/></button><div className="grid grid-cols-2 gap-1"><button type="button" onClick={()=>setTextEditorPreview(false)} className={`rounded-lg px-3 py-1.5 text-xs ${!textEditorPreview?'bg-primary-500/15 text-primary-100':'text-dark-400'}`}>نوشتن</button><button type="button" onClick={()=>setTextEditorPreview(true)} className={`rounded-lg px-3 py-1.5 text-xs ${textEditorPreview?'bg-primary-500/15 text-primary-100':'text-dark-400'}`}>پیش‌نمایش</button></div></div></div>
                        {!textEditorPreview&&<EmbeddedImageStrip content={textContent}/>}<div className="mt-3 min-h-0 flex-1 overflow-hidden rounded-2xl border border-white/[.07] bg-dark-950/30">{textEditorPreview?<div className="h-full overflow-y-auto p-4 sm:p-6"><MarkdownContent content={textContent||'*پیش‌نمایش یادداشت اینجا نمایش داده می‌شود.*'}/></div>:<textarea ref={noteEditorRef} autoFocus dir="rtl" onPaste={pasteNoteImage} className="h-full min-h-[50dvh] w-full resize-none bg-transparent p-4 text-right leading-8 outline-none sm:min-h-0" value={textContent} onChange={event => setTextContent(event.target.value)} placeholder={'# عنوان یادداشت\n\nمتنت را با مارک‌داون بنویس…'}/>}</div>
                        <div className="mt-4 flex shrink-0 gap-2"><button type="button" className="btn-secondary flex-1 sm:flex-none sm:px-8" onClick={() => setShowTextComposer(false)}>لغو</button><button disabled={!textContent.trim() || uploadFileMutation.isPending} className="btn-primary flex-1 sm:flex-none sm:px-10 disabled:opacity-50">{uploadFileMutation.isPending ? 'در حال ذخیره…' : (!navigator.onLine||forceOffline) ? 'ذخیره روی دستگاه' : 'ذخیره یادداشت'}</button></div>
                    </form>
                </div>
            )}
        </div>
    );
}
