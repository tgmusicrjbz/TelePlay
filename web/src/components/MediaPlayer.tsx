import { useVisibleCaption } from './TagChips';
import CoverImage from './CoverImage';
/**
 * MediaPlayer - full screen video/audio player
 */
import { useRef, useEffect, useState, useCallback, useMemo, useLayoutEffect } from 'react';
import { X, Repeat, Repeat1, Play, Pause, Volume2, VolumeX, Maximize, Minimize, SkipBack, SkipForward, Download, AlertTriangle, ArrowUpDown, Copy, FastForward, ChevronDown, Repeat2, Shuffle, Headphones, RotateCw, Clock3, ListPlus, ListMusic, GripVertical, Trash2, Film, LockKeyhole, UnlockKeyhole, MoreVertical, Save, History, ListEnd, FileText, PanelBottomOpen, PanelBottomClose, Music2, PictureInPicture2, Plus, Minus } from 'lucide-react';
import { PlaylistSummary, TelegramFile, useUpdateProgress, useFile, api, useCreatePlaylist, useAddPlaylistItems, useDeleteFile, useRemovePlaylistItem } from '../lib/api';
import { useAppStore } from '../lib/store';
import { closestCenter, DndContext, DragEndEvent, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { getOfflineMedia } from '../lib/offline';
import { useShallow } from 'zustand/react/shallow';
import './komod-player.css';
import { PortraitGestures, VideoCaption, VideoCaptionSheet } from './PortraitVideo';
import PlayerSeekIcon from './PlayerSeekIcon';
import { AddToPlaylistContent } from './AddToPlaylistDialog';
import { withoutFileExtension } from '../lib/fileNames';
import { useQueryClient } from '@tanstack/react-query';
import { downloadFileToDevice } from '../lib/deviceDownload';
import { playerActionError, requestStatus } from '../lib/playerErrors';

type PlaybackFailure = 'missing' | 'signIn' | 'forbidden' | 'connection' | 'unsupported' | 'preparation' | 'busy' | 'unknown';

const playbackFailures: Record<PlaybackFailure, { title: string; detail: string }> = {
    missing: { title: 'فایل در دسترس نیست', detail: 'این فایل دیگر در کمد موجود نیست.' },
    signIn: { title: 'پخش شروع نشد', detail: 'دوباره وارد حساب شو و فایل را باز کن.' },
    forbidden: { title: 'دسترسی به فایل ممکن نیست', detail: 'اجازهٔ پخش این فایل را نداری.' },
    connection: { title: 'اتصال قطع شد', detail: 'اینترنت را بررسی کن و دوباره امتحان کن.' },
    unsupported: { title: 'فایل پخش نشد', detail: 'این فایل در مرورگر فعلی پخش نمی‌شود.' },
    preparation: { title: 'فایل پخش نشد', detail: 'آماده‌سازی ویدیو برای پخش انجام نشد.' },
    busy: { title: 'پخش شروع نشد', detail: 'کمی صبر کن و دوباره امتحان کن.' },
    unknown: { title: 'فایل پخش نشد', detail: 'کمی بعد دوباره امتحان کن.' },
};

function requestPlaybackFailure(error: unknown): PlaybackFailure | undefined {
    switch (requestStatus(error)) {
        case 401: return 'signIn';
        case 403: return 'forbidden';
        case 429: return 'busy';
        default: return undefined;
    }
}

const SPEED_STOPS = [
    { position: 0, speed: 0.25 },
    { position: 20, speed: 1 },
    { position: 40, speed: 1.25 },
    { position: 60, speed: 1.5 },
    { position: 80, speed: 2 },
    { position: 100, speed: 4 },
];

function mapSpeed(value: number, from: 'position' | 'speed', to: 'position' | 'speed') {
    const endIndex = SPEED_STOPS.findIndex(stop => value <= stop[from]);
    if (endIndex === 0) return SPEED_STOPS[0][to];
    if (endIndex < 0) return SPEED_STOPS[SPEED_STOPS.length - 1][to];
    const start = SPEED_STOPS[endIndex - 1];
    const end = SPEED_STOPS[endIndex];
    return start[to] + (value - start[from]) / (end[from] - start[from]) * (end[to] - start[to]);
}

const speedNumber = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 2 });
const playbackSpeedLabel = (speed: number) => `${speedNumber.format(speed)}×`;

export default function MediaPlayer() {
    const { previewFile, playQueue, queueIndex, setPreviewFile, isPlayerMinimized, playerRestoredFromStorage, setPlayerMinimized, clearQueue, contentPreviewFile, isContentPreviewMinimized, setContentPreviewMinimized, setContentPreviewFile } = useAppStore(useShallow(state=>({previewFile:state.previewFile,playQueue:state.playQueue,queueIndex:state.queueIndex,setPreviewFile:state.setPreviewFile,isPlayerMinimized:state.isPlayerMinimized,playerRestoredFromStorage:state.playerRestoredFromStorage,setPlayerMinimized:state.setPlayerMinimized,clearQueue:state.clearQueue,contentPreviewFile:state.contentPreviewFile,isContentPreviewMinimized:state.isContentPreviewMinimized,setContentPreviewMinimized:state.setContentPreviewMinimized,setContentPreviewFile:state.setContentPreviewFile})));
    // The queue index is the playback source of truth. Keeping the compact bar
    // tied only to previewFile allowed it to show the previous item while the
    // queue had already advanced.
    const queuedFile = queueIndex >= 0 && queueIndex < playQueue.length ? playQueue[queueIndex] : null;
    const file = queuedFile || previewFile;

    if (!file || (file.file_type !== 'video' && file.file_type !== 'audio')) return null;

    const minimizedReader = contentPreviewFile && isContentPreviewMinimized ? contentPreviewFile : null;
    const restoreReader = () => {
        if (!minimizedReader) return;
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        try {
            const origin=JSON.parse(sessionStorage.getItem('komod-pack-preview-origin')||'null') as {packId?:number;fileId?:number}|null;
            if(origin?.packId&&origin.fileId===minimizedReader.id){
                sessionStorage.removeItem('komod-pack-preview-origin');
                window.dispatchEvent(new CustomEvent('komod-pack-restore',{detail:{packId:origin.packId,fileId:origin.fileId}}));
                setContentPreviewFile(null);
                return;
            }
        } catch { sessionStorage.removeItem('komod-pack-preview-origin'); }
        setContentPreviewMinimized(false);
    };

    return <MediaPlayerContent file={file} onClose={() => { sessionStorage.removeItem('komod-pack-preview-origin'); setPreviewFile(null); clearQueue(); }} isMinimized={isPlayerMinimized} restored={playerRestoredFromStorage} setMinimized={setPlayerMinimized} minimizedReader={minimizedReader} onRestoreReader={restoreReader} onCloseReader={()=>setContentPreviewFile(null)} />;
}

interface MediaPlayerContentProps {
    file: TelegramFile;
    onClose: () => void;
    isMinimized: boolean;
    restored?: boolean;
    setMinimized: (minimized: boolean) => void;
    inline?: boolean;
    inlineExpanded?: boolean;
    minimizedReader?: TelegramFile | null;
    onRestoreReader?: () => void;
    onCloseReader?: () => void;
}

export function InlineMediaPlayer({ file, expanded = false }: { file: TelegramFile; expanded?: boolean }) {
    return <MediaPlayerContent file={file} onClose={() => undefined} isMinimized={false} setMinimized={() => undefined} inline inlineExpanded={expanded} />;
}

function MediaPlayerContent({ file, onClose, isMinimized, restored = false, setMinimized, inline = false, inlineExpanded = false, minimizedReader = null, onRestoreReader, onCloseReader }: MediaPlayerContentProps) {
    const queryClient = useQueryClient();
    const deleteFile = useDeleteFile();
    const removePlaylistItem = useRemovePlaylistItem();
    const { playQueue, queueIndex, queueSource, repeatMode, autoAdvance, playNext, playPrevious, shuffleQueue, reverseQueue, removeQueueItem, moveQueueItem, appendQueueItems, setRepeatMode, setAutoAdvance, addToast } = useAppStore(useShallow(state=>({playQueue:state.playQueue,queueIndex:state.queueIndex,queueSource:state.queueSource,repeatMode:state.repeatMode,autoAdvance:state.autoAdvance,playNext:state.playNext,playPrevious:state.playPrevious,shuffleQueue:state.shuffleQueue,reverseQueue:state.reverseQueue,removeQueueItem:state.removeQueueItem,moveQueueItem:state.moveQueueItem,appendQueueItems:state.appendQueueItems,setRepeatMode:state.setRepeatMode,setAutoAdvance:state.setAutoAdvance,addToast:state.addToast})));
    const videoRef = useRef<HTMLVideoElement>(null);
    const playbackEntryKey = (file as TelegramFile & { _queueEntryId?: string })._queueEntryId || `file-${file.id}`;
    const playbackSourceKey = file.offlineBlob ? `local:${playbackEntryKey}` : `${file.id}:${file.stream_url}`;
    const playbackCheckpointKey = `komod-playback-position:${localStorage.getItem('komod-current-account') || 'guest'}:${file.id}`;
    const completedFiles = useRef(new Set<number>());
    const endedEntryRef = useRef<string | null>(null);
    const sourceResumePosition = useRef(0);
    const lastCheckpointWrite = useRef(0);
    const containerRef = useRef<HTMLDivElement>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [volume, setVolume] = useState(1);
    const [isMuted, setIsMuted] = useState(false);
    const [showControls, setShowControls] = useState(true);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [miniPlayerMode, setMiniPlayerMode] = useState<'badge'|'bar'>(()=>localStorage.getItem('komod-mini-player-default')==='bar'?'bar':'badge');
    const [badgePosition, setBadgePosition] = useState<{left:number;top:number}|null>(null);
    const badgeDrag = useRef<{pointerId:number;startX:number;startY:number;left:number;top:number;moved:boolean}|null>(null);
    const suppressBadgeClick = useRef(false);
    const handleBadgePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || !containerRef.current) return;
        const button = (event.target as HTMLElement).closest('button');
        if (button && !['بازکردن پخش‌کننده','بازکردن متن'].includes(button.title)) return;
        const bounds = containerRef.current.getBoundingClientRect();
        badgeDrag.current = {pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,left:bounds.left,top:bounds.top,moved:false};
        (button || event.currentTarget).setPointerCapture(event.pointerId);
    };
    const handleBadgePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = badgeDrag.current;
        if (!drag || drag.pointerId !== event.pointerId || !containerRef.current) return;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx,dy) < 6) return;
        drag.moved = true;
        const width = containerRef.current.offsetWidth;
        const height = containerRef.current.offsetHeight;
        setBadgePosition({left:Math.max(8,Math.min(window.innerWidth-width-8,drag.left+dx)),top:Math.max(8,Math.min(window.innerHeight-height-8,drag.top+dy))});
    };
    const handleBadgePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
        if (badgeDrag.current?.pointerId !== event.pointerId) return;
        suppressBadgeClick.current = badgeDrag.current.moved;
        badgeDrag.current = null;
        const target=event.target as HTMLElement;
        if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
    };
    useEffect(()=>{const sync=()=>setMiniPlayerMode(localStorage.getItem('komod-mini-player-default')==='bar'?'bar':'badge');window.addEventListener('komod-mini-player-default-changed',sync);return()=>window.removeEventListener('komod-mini-player-default-changed',sync)},[]);
    const compactInline = inline && !inlineExpanded && !isFullscreen;
    const [playbackSpeed, setPlaybackSpeed] = useState(() => {
        const saved = Number(localStorage.getItem('komod-playback-speed') || 1);
        return Number.isFinite(saved) && saved >= 0.25 && saved <= 4 ? saved : 1;
    });
    const [isLoading, setIsLoading] = useState(true);
    const [showLoadingStatus,setShowLoadingStatus]=useState(false);
    useEffect(()=>{if(!isLoading){setShowLoadingStatus(false);return}const timer=window.setTimeout(()=>setShowLoadingStatus(true),450);return()=>window.clearTimeout(timer)},[isLoading]);
    const [error, setError] = useState<PlaybackFailure | null>(null);
    const [streamRetry, setStreamRetry] = useState(0);
    // Every queue occurrence receives a persistent id in the store. Deriving the
    // dnd id from its array index made dnd-kit see a new item after every move,
    // which visually snapped the row back to its old position.
    const queueRows = useMemo(() => playQueue.map((item, index) => ({
        item,
        index,
        id: (item as TelegramFile & { _queueEntryId?: string })._queueEntryId || `queue-${item.id}-${index}`,
    })), [playQueue]);
    const hideControlsTimeout = useRef<ReturnType<typeof setTimeout>>();
    const singleTapTimeout = useRef<ReturnType<typeof setTimeout>>();
    const feedbackTimeout = useRef<ReturnType<typeof setTimeout>>();
    const backgroundPlaybackRequested = useRef(false);
    const playRequestVersion = useRef(0);
    const userPausedEntryRef = useRef<string|null>(null);
    const restoredPausedSession = useRef(restored);
    useEffect(()=>{if(!restored)restoredPausedSession.current=false},[restored]);
    const lastTap = useRef<{ at: number; side: 'left' | 'right' } | null>(null);
    const lastPointerType = useRef<string>('mouse');
    const [publicUrl, setPublicUrl] = useState<string | null>(null);
    const [showSpeedMenu, setShowSpeedMenu] = useState(false);
    const [showVolumePopover, setShowVolumePopover] = useState(false);
    const [showSleepMenu, setShowSleepMenu] = useState(false);
    const [sleepMode, setSleepMode] = useState<'off' | '15' | '30' | '45' | '60' | 'track' | 'end'>('off');
    const sleepTimeout = useRef<ReturnType<typeof setTimeout>>();
    const sleepDeadline = useRef<number | null>(null);
    const [audioOnly, setAudioOnly] = useState(false);
    const [videoHidden, setVideoHidden] = useState(false);
    const [audioVariantUrl, setAudioVariantUrl] = useState<string|null>(file.audio_stream_url || null);
    const [compatibleVideoUrl, setCompatibleVideoUrl] = useState<string|null>(file.compatible_video_stream_url || null);
    const [compatibilityMessage, setCompatibilityMessage] = useState<string|null>(null);
    const [compatibilityProgress, setCompatibilityProgress] = useState(0);
    const compatibilityAttempted = useRef(false);
    const audioVariantFailed = useRef(false);
    const audioSwitch = useRef<{ position: number; playing: boolean } | null>(null);
    const [controlsLocked, setControlsLocked] = useState(false);
    const [skipFeedback, setSkipFeedback] = useState<'backward' | 'forward' | null>(null);
    const [thumbnailFailed, setThumbnailFailed] = useState(false);
    const [showQueue, setShowQueue] = useState(false);
    const [playlistTarget, setPlaylistTarget] = useState<TelegramFile | null>(null);
    const [showHistory, setShowHistory] = useState(false);
    const [historyItems, setHistoryItems] = useState<TelegramFile[]>([]);
    const [queueName, setQueueName] = useState('');
    const [showQueueSave, setShowQueueSave] = useState(false);
    const [recommendations, setRecommendations] = useState<TelegramFile[]>([]);
    const [showRecommendations, setShowRecommendations] = useState(false);
    const createPlaylist = useCreatePlaylist();
    const addPlaylistItems = useAddPlaylistItems();
    const [showMoreMenu, setShowMoreMenu] = useState(false);
    const [activeQueueId, setActiveQueueId] = useState<string | null>(null);
    const [playbackSource,setPlaybackSource]=useState<{key:string;offlineUrl:string|null;ready:boolean}>(()=>({key:playbackSourceKey,offlineUrl:null,ready:file.stream_url.startsWith('blob:')}));
    const playbackSourceReady=playbackSource.key===playbackSourceKey&&playbackSource.ready;
    const offlineStreamUrl=playbackSource.key===playbackSourceKey?playbackSource.offlineUrl:null;
    const queueDropTargetRef = useRef<string | null>(null);
    const queueSensors = useSensors(
        useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
        useSensor(TouchSensor, { activationConstraint: { distance: 4 } }),
        useSensor(KeyboardSensor, {coordinateGetter:sortableKeyboardCoordinates}),
    );
    const formatPlayerTime = (seconds: number) => {
        const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
        const hours = Math.floor(safe / 3600);
        const minutes = Math.floor((safe % 3600) / 60);
        const secs = safe % 60;
        return hours > 0 ? `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}` : `${minutes}:${secs.toString().padStart(2, '0')}`;
    };
    const formatPersianMetaTime = (seconds: number) => formatPlayerTime(seconds).replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);

    const readPlaybackCheckpoint = useCallback(() => {
        try {
            const saved = JSON.parse(localStorage.getItem(playbackCheckpointKey) || 'null') as {position?:number;updatedAt?:number}|null;
            if (!saved || !Number.isFinite(saved.position) || Number(saved.position) <= 0) return 0;
            // A very old checkpoint is less reliable than server progress and
            // should not unexpectedly seek a file months later.
            if (Date.now() - Number(saved.updatedAt || 0) > 30 * 24 * 60 * 60 * 1000) return 0;
            return Number(saved.position);
        } catch { return 0; }
    }, [playbackCheckpointKey]);
    const writePlaybackCheckpoint = useCallback((position:number, force=false) => {
        if (!Number.isFinite(position) || position < 1) return;
        const now=Date.now();
        if (!force && now-lastCheckpointWrite.current<2000) return;
        lastCheckpointWrite.current=now;
        try { localStorage.setItem(playbackCheckpointKey, JSON.stringify({position,updatedAt:now})); } catch { /* storage may be unavailable */ }
    },[playbackCheckpointKey]);

    useEffect(() => {
        const media = videoRef.current;
        return () => {backgroundPlaybackRequested.current=false;playRequestVersion.current++;media?.pause()};
    }, [playbackEntryKey]);
    useEffect(() => setThumbnailFailed(false), [file.id]);
    useEffect(() => {
        const syncFullscreen = () => {
            const active = document.fullscreenElement === containerRef.current;
            setIsFullscreen(active);
            if (!active) setLandscapeRequested(false);
        };
        document.addEventListener('fullscreenchange', syncFullscreen);
        return () => document.removeEventListener('fullscreenchange', syncFullscreen);
    }, []);
    useEffect(()=>{audioVariantFailed.current=false;audioSwitch.current=null;setAudioOnly(false);setVideoHidden(false);setAudioVariantUrl(file.audio_stream_url||null);setCompatibleVideoUrl(file.compatible_video_stream_url||null);setCompatibilityMessage(null);setCompatibilityProgress(0);compatibilityAttempted.current=false;},[file.id,file.audio_stream_url,file.compatible_video_stream_url]);
    useEffect(()=>{
        let disposed=false; let settled=false; let objectUrl:string|null=null;
        if(file.offlineBlob){
            const url=URL.createObjectURL(file.offlineBlob);
            setPlaybackSource({key:playbackSourceKey,offlineUrl:url,ready:true});
            return ()=>URL.revokeObjectURL(url);
        }
        if(file.stream_url.startsWith('blob:')){setPlaybackSource({key:playbackSourceKey,offlineUrl:null,ready:true});return}
        setPlaybackSource({key:playbackSourceKey,offlineUrl:null,ready:false});
        const complete=(record?:Awaited<ReturnType<typeof getOfflineMedia>>)=>{
            if(disposed||settled)return;
            settled=true;
            if(record)objectUrl=URL.createObjectURL(record.blob);
            setPlaybackSource({key:playbackSourceKey,offlineUrl:objectUrl,ready:true});
        };
        const timeout=window.setTimeout(()=>complete(),navigator.onLine?80:700);
        void getOfflineMedia(file.id).then(record=>complete(record)).catch(()=>complete());
        return()=>{disposed=true;window.clearTimeout(timeout);if(objectUrl)URL.revokeObjectURL(objectUrl)};
    },[file.id,file.stream_url,file.offlineBlob,playbackSourceKey]);

    // Fetch fresh file details to get latest progress
    const { data: extendedFile } = useFile(file.id, !file.offlineBlob && !file.stream_url.startsWith('blob:') && navigator.onLine);
    const readOnlyWorkspace = Boolean(localStorage.getItem('komod-active-workspace')) && localStorage.getItem('komod-active-workspace-permission') === 'read';
    const { mutate: updateProgress } = useUpdateProgress();

    const isVideo = file.file_type === 'video';
    const hasQueue = playQueue.length > 0;
    const [landscapeRequested, setLandscapeRequested] = useState(false);
    const coverSwipe = useRef<{id:number;x:number;y:number;entry:string}|null>(null);
    const [showCaption, setShowCaption] = useState(false);
    const [portraitScreen, setPortraitScreen] = useState(() => window.innerHeight > window.innerWidth);
    const rotateStage = isVideo && landscapeRequested && portraitScreen && !isMinimized;
    const bottomSheet = portraitScreen && !rotateStage;
    const portrait = isVideo && bottomSheet && !compactInline && !isMinimized && !audioOnly && !videoHidden;
    const wheelTime = useRef(0);
    const wheelDelta = useRef(0);
    const lastWheel = useRef(0);
    useEffect(() => setShowCaption(false), [playbackEntryKey, isMinimized]);
    useEffect(() => {
        if (!isVideo || isMinimized || compactInline) setLandscapeRequested(false);
    }, [isVideo, isMinimized, compactInline]);

    // Native Android can rotate its activity even when WebView denies orientation.lock.
    // While the viewport remains upright the entire stage uses landscape dimensions.
    const cap = window.Capacitor;
    const nativeOrientation = cap?.getPlatform?.() === 'android' && cap.nativePromise;
    const shouldLockOrientation = landscapeRequested && (Boolean(nativeOrientation) || isFullscreen || !document.fullscreenEnabled);
    useEffect(() => {
        if (!shouldLockOrientation) return;
        const orientation = screen.orientation as ScreenOrientation & { lock?: (value: 'landscape') => Promise<void> };
        let disposed = false;
        const lockScreen = async () => {
            try { await orientation?.lock?.('landscape'); } catch { /* use the rotated stage */ }
        };
        if (nativeOrientation) {
            void nativeOrientation('PlayerOrientation', 'setLandscape', { enabled: true }).catch(() => {
                if (!disposed) void lockScreen();
            });
        } else void lockScreen();
        return () => {
            disposed = true;
            if (nativeOrientation) void nativeOrientation('PlayerOrientation', 'setLandscape', { enabled: false }).catch(() => {});
            try { orientation?.unlock?.(); } catch { /* optional in WebViews */ }
        };
    }, [nativeOrientation, shouldLockOrientation]);
    const neighbors = useMemo(()=>{
        const find = (step: 1 | -1) => {
            if (!portrait || queueIndex < 0) return -1;
            for (let offset=1; offset<playQueue.length; offset++) {
                const raw=queueIndex+step*offset;
                if ((raw<0 || raw>=playQueue.length) && repeatMode!=='all') break;
                const index=(raw+playQueue.length)%playQueue.length;
                if(playQueue[index].file_type==='video') return index;
            }
            return -1;
        };
        return {1:find(1), '-1':find(-1)};
    },[portrait,playQueue,queueIndex,repeatMode]);
    const navigateVideo = useCallback((step: 1 | -1) => {
        const next=neighbors[step];
        if(next>=0) useAppStore.getState().playQueueItem(next);
        else addToast(step > 0 ? 'ویدیوی بعدی در صف نیست.' : 'ویدیوی قبلی در صف نیست.', 'info');
    }, [neighbors,addToast]);
    const RepeatIcon = repeatMode === 'one' ? Repeat1 : repeatMode === 'all' ? Repeat2 : Repeat;
    const [shuffleFlash, setShuffleFlash] = useState(false);
    const shuffleTimer = useRef<ReturnType<typeof setTimeout>>();
    useEffect(() => () => clearTimeout(shuffleTimer.current), []);
    const repeatLabel = repeatMode === 'one' ? 'تکرار همین مورد' : repeatMode === 'all' ? 'تکرار صف' : 'تکرار خاموش';
    const canShuffle = playQueue.length > 1;
    const shuffleAndContinue = () => {
        if (playQueue.length < 2) return;
        shuffleQueue();
        clearTimeout(shuffleTimer.current);
        setShuffleFlash(true);
        shuffleTimer.current = setTimeout(() => setShuffleFlash(false), 550);
        addToast(playQueue.length > 2 ? 'ادامهٔ صف تصادفی شد و پخش پیوسته روشن است.' : 'پخش پیوسته برای مورد بعدی روشن شد.', 'info');
    };
    const rememberAudioSwitch = () => {
        const media = videoRef.current;
        if (media) audioSwitch.current = { position: media.currentTime, playing: !media.paused || backgroundPlaybackRequested.current };
    };

    const toggleAudioOnly = () => {
        setShowMoreMenu(false);
        if (videoHidden && audioOnly) rememberAudioSwitch();
        if (!videoHidden) audioVariantFailed.current = false;
        setVideoHidden(!videoHidden);
        if (videoHidden) setAudioOnly(false);
    };

    useEffect(() => {
        if (!isVideo || !videoHidden || audioOnly || !playbackSourceReady || audioVariantFailed.current) return;
        if (offlineStreamUrl || file.stream_url.startsWith('blob:')) return;
        if (audioVariantUrl) {
            rememberAudioSwitch();
            setAudioOnly(true);
            return;
        }
        const abort = new AbortController();
        void api.post<{ stream_url?: string }>(`/stream/${file.id}/audio-variant`, undefined, { signal: abort.signal })
            .then(({data}) => {
                if (!abort.signal.aborted && data.stream_url) setAudioVariantUrl(data.stream_url);
            })
            .catch(() => {
                // The existing video stream keeps playing with its picture hidden.
            });
        return () => abort.abort();
    }, [isVideo, videoHidden, audioOnly, playbackSourceReady, audioVariantUrl, offlineStreamUrl, file.id, file.stream_url]);

    const prepareCompatibleVideo = useCallback(async () => {
        if (!isVideo || compatibilityAttempted.current || offlineStreamUrl) return;
        compatibilityAttempted.current = true;
        const resumeAt = videoRef.current?.currentTime || currentTime || 0;
        setError(null); setIsLoading(true); setCompatibilityMessage('در حال آماده‌سازی نسخه سازگار…'); setCompatibilityProgress(3);
        try {
            let {data} = await api.post<{state:string;progress:number;stream_url?:string}>(`/stream/${file.id}/compatible-video`);
            for (let attempt=0; attempt<400 && data.state!=='done' && data.state!=='error'; attempt+=1) {
                setCompatibilityProgress(Math.max(3, Math.min(96, Number(data.progress) || 0)));
                await new Promise(resolve=>window.setTimeout(resolve,3000));
                data=(await api.get<typeof data>(`/stream/${file.id}/compatible-video/status`)).data;
            }
            if (data.state!=='done'||!data.stream_url) throw new Error('آماده‌سازی ویدیو انجام نشد.');
            setCompatibleVideoUrl(data.stream_url); setCompatibilityMessage(null); setCompatibilityProgress(100); setError(null);
            window.setTimeout(()=>{if(videoRef.current){videoRef.current.currentTime=resumeAt;void videoRef.current.play().catch(()=>undefined)}},180);
        } catch(error) {
            compatibilityAttempted.current=false;
            setCompatibilityMessage(null); setCompatibilityProgress(0); setIsLoading(false);
            setError(requestPlaybackFailure(error) ?? ([404, 410].includes(requestStatus(error) ?? 0) ? 'missing' : 'preparation'));
        }
    },[currentTime,file.id,isVideo,offlineStreamUrl]);
    const deleteCurrentFromCabinet = () => {
        if (inline) return;
        const deletedId=file.id;
        setShowMoreMenu(false);
        if (playQueue.length) {
            const next=playQueue.filter(item=>item.id!==deletedId);
            if (next.length) {
                const nextIndex=playQueue.slice(0,queueIndex).filter(item=>item.id!==deletedId).length%next.length;
                useAppStore.setState({playQueue:next,queueIndex:nextIndex,previewFile:next[nextIndex],playerRestoredFromStorage:false});
            } else {
                videoRef.current?.pause();
                useAppStore.setState({playQueue:[],queueIndex:-1,queueSource:'other',previewFile:null});
            }
        } else {
            videoRef.current?.pause();
            useAppStore.getState().setPreviewFile(null);
        }
        void deleteFile.mutateAsync(deletedId)
            .then(()=>addToast('فایل از کمد حذف شد.'))
            .catch(error=>addToast(playerActionError(error, 'حذف فایل انجام نشد.'), 'error'));
    };
    const removeCurrentPlaylistItem = () => {
        const id=file._playlistId, itemId=file._playlistItemId;
        if (!id || !itemId) return;
        setShowMoreMenu(false);
        const currentIndex=queueIndex;
        if (playQueue.length > 1) {
            useAppStore.setState(state=>{
                const next=state.playQueue.filter((_,index)=>index!==currentIndex);
                const nextIndex=currentIndex<next.length?currentIndex:0;
                return {playQueue:next,queueIndex:nextIndex,previewFile:next[nextIndex],playerRestoredFromStorage:false};
            });
        } else {
            videoRef.current?.pause();
            useAppStore.setState({playQueue:[],queueIndex:-1,queueSource:'other',previewFile:file});
        }
        void removePlaylistItem.mutateAsync({id,itemId}).then(()=>addToast('از پلی‌لیست حذف شد.')).catch(error=>addToast(playerActionError(error, 'حذف از پلی‌لیست انجام نشد.'), 'error'));
    };
    const saveNamedQueue = async () => {
        const name = queueName.trim();
        if (!name || !playQueue.length) return;
        try {
            const playlist = await createPlaylist.mutateAsync({name, description:'ذخیره‌شده از صف پخش'});
            await addPlaylistItems.mutateAsync({id:playlist.id,fileIds:playQueue.map(item=>item.id),allowDuplicates:true});
            setQueueName(''); setShowQueueSave(false);
            addToast('صف پخش به‌عنوان پلی‌لیست ذخیره شد 💾');
        } catch (error) { addToast(playerActionError(error, 'ذخیرهٔ صف انجام نشد.'), 'error'); }
    };
    const loadHistory = async () => {
        setShowHistory(value=>!value);
        if (!historyItems.length) {
            try { setHistoryItems((await api.get('/files/play-history',{params:{per_page:50}})).data.files || []); }
            catch { addToast('تاریخچه پخش بارگذاری نشد.', 'error'); }
        }
    };
    const loadRecommendations = async () => {
        setShowRecommendations(value=>!value);
        if (!recommendations.length) {
            try { setRecommendations((await api.get('/files/recommendations',{params:{after_file_id:file.id,limit:12}})).data||[]); }
            catch { addToast('پیشنهادهای پخش آماده نشد.', 'error'); }
        }
    };

    // Public links are created only from the explicit share action. Playback,
    // download and copy use the signed-in URL and never publish a file.
    useEffect(() => {
        const fileData = extendedFile || file;
        setPublicUrl(fileData.public_stream_url ? getAbsoluteUrl(fileData.public_stream_url) : null);
    }, [file.id, extendedFile]);

    // Restore progress. Prefer the device checkpoint because it is written
    // during playback and survives a WebView/service-worker reload; server
    // progress is intentionally less frequent.
    useEffect(() => {
        const media=videoRef.current;
        if (!media || completedFiles.current.has(file.id) || queueSource === 'playlist' || media.currentTime >= 1 || currentTime >= 1) return;
        const checkpoint=readPlaybackCheckpoint();
        const resumeAt=Math.max(checkpoint,Number(extendedFile?.last_pos||0));
        const knownDuration=Number(media.duration||extendedFile?.duration||file.duration||0);
        if (resumeAt>0 && knownDuration>0 && resumeAt<knownDuration*.95) {
            media.currentTime=resumeAt;
            setCurrentTime(resumeAt);
        }
    }, [extendedFile,currentTime,duration,readPlaybackCheckpoint,queueSource,file.id,file.duration]);

    // Save progress periodically
    useEffect(() => {
        const interval = setInterval(() => {
            if (isPlaying && videoRef.current && !error) {
                updateProgress({
                    fileId: file.id,
                    position: Math.floor(videoRef.current.currentTime),
                    duration: videoRef.current.duration
                });
            }
        }, 10000); // Save every 10s

        return () => clearInterval(interval);
    }, [isPlaying, file.id, error, updateProgress]);

    // Save on close/pause
    const saveProgress = useCallback((media=videoRef.current) => {
        if (media && !error && Number.isFinite(media.duration) && media.currentTime > 0) {
            if (!media.ended && media.currentTime < media.duration*.95) writePlaybackCheckpoint(media.currentTime,true);
            else try { localStorage.removeItem(playbackCheckpointKey); } catch { /* storage unavailable */ }
            updateProgress({fileId: file.id, position: Math.floor(media.currentTime), duration: media.duration});
        }
    }, [file.id, error, updateProgress,writePlaybackCheckpoint,playbackCheckpointKey]);

    // Capture this entry's element. By cleanup the ref may already point at its successor.
    useEffect(() => {
        const media = videoRef.current;
        return () => { if (media && !media.ended) saveProgress(media); };
    }, [saveProgress,playbackEntryKey]);

    const togglePlay = (e?: React.SyntheticEvent) => {
        e?.stopPropagation();
        const media = videoRef.current;
        if (media) {
            if (backgroundPlaybackRequested.current || !media.paused) {
                playRequestVersion.current++;
                userPausedEntryRef.current=playbackEntryKey;
                backgroundPlaybackRequested.current = false;
                setIsPlaying(false);
                media.pause();
                saveProgress();
            } else {
                restoredPausedSession.current = false;
                userPausedEntryRef.current=null;
                backgroundPlaybackRequested.current = true;
                const version=++playRequestVersion.current;
                setIsPlaying(true);
                void media.play().catch(() => { if (playRequestVersion.current===version) {setIsPlaying(false);backgroundPlaybackRequested.current=false;} });
            }
        }
    };

    const toggleMute = () => {
        if (videoRef.current) {
            if (!volume) {
                videoRef.current.volume = 1;
                setVolume(1);
            }
            videoRef.current.muted = !isMuted && !!volume;
            setIsMuted(videoRef.current.muted);
        }
    };

    const toggleFullscreen = async (preferLandscape = false) => {
        const player = containerRef.current;
        if (!player) return;
        if (landscapeRequested || (document.fullscreenElement === player && !(preferLandscape && portraitScreen))) {
            setLandscapeRequested(false);
            if (document.fullscreenElement === player) {
                try { await document.exitFullscreen(); } catch { /* WebView owns fullscreen */ }
            }
            return;
        }
        if (preferLandscape && portraitScreen) {
            setLandscapeRequested(true);
            revealControls();
        }
        if (!document.fullscreenElement) {
            try { await player.requestFullscreen(); } catch { /* inline fullscreen fallback */ }
        }
    };

    const [speedSliderPosition, setSpeedSliderPosition] = useState<number | null>(null);
    const setSpeed = (nextSpeed: number) => {
        setPlaybackSpeed(nextSpeed);
        localStorage.setItem('komod-playback-speed', String(nextSpeed));
        if (videoRef.current) {
            videoRef.current.playbackRate = nextSpeed;
        }
    };

    const speedPosition = speedSliderPosition ?? mapSpeed(playbackSpeed, 'speed', 'position');
    const selectSpeed = (speed: number) => {
        setSpeedSliderPosition(null);
        setSpeed(speed);
    };
    const speedMenuContent = <div role="group" aria-label="تنظیم سرعت پخش" dir="ltr" className="komod-speed-card">
        <div className="komod-speed-adjust">
            <button type="button" className="icon-btn" disabled={playbackSpeed <= .25} aria-label="کاهش سرعت"
                onClick={() => selectSpeed(Math.max(.25, Math.round((playbackSpeed - .25) * 100) / 100))}><Minus /></button>
            <div className="komod-speed-scale">
                <input className="komod-meter" type="range" min={0} max={100} step={0.5} value={speedPosition}
                    style={{'--komod-meter-value': `${speedPosition}%`} as React.CSSProperties}
                    aria-label="سرعت پخش" aria-valuetext={playbackSpeedLabel(playbackSpeed)}
                    onChange={event => {
                        const position = Number(event.target.value);
                        setSpeedSliderPosition(position);
                        const snap = SPEED_STOPS.find(stop => Math.abs(stop.position - position) <= 2.4);
                        setSpeed(snap?.speed ?? Math.round(mapSpeed(position, 'position', 'speed') * 20) / 20);
                    }} />
                <div className="komod-speed-marks" aria-hidden="true">
                    {[.25, 1, 2, 4].map(speed => <span key={speed} style={{left: `${mapSpeed(speed, 'speed', 'position')}%`}}>{playbackSpeedLabel(speed)}</span>)}
                </div>
            </div>
            <button type="button" className="icon-btn" disabled={playbackSpeed >= 4} aria-label="افزایش سرعت"
                onClick={() => selectSpeed(Math.min(4, Math.round((playbackSpeed + .25) * 100) / 100))}><Plus /></button>
        </div>
        <div className="komod-speed-presets">
            {[.5, 1, 1.5, 2, 3, 4].map(speed => (
                <button type="button" key={speed} aria-pressed={speed === playbackSpeed} onClick={() => selectSpeed(speed)}>
                    {bottomSheet && <FastForward aria-hidden="true"/>}<bdi dir="ltr">{playbackSpeedLabel(speed)}</bdi>
                </button>
            ))}
        </div>
    </div>;

    const controlTrigger = useRef<HTMLButtonElement | null>(null);
    const controlPopover = useRef<HTMLDivElement | null>(null);
    useLayoutEffect(() => {
        const panel = controlPopover.current;
        const trigger = controlTrigger.current;
        const player = containerRef.current;
        if (portraitScreen || !(showSpeedMenu || (showSleepMenu && !isVideo)) || !panel || !trigger || !player) return;

        const position = () => {
            const visibleTrigger = trigger.getClientRects().length ? trigger
                : Array.from(player.querySelectorAll(showSpeedMenu?'button[data-player-speed-menu]':'button[data-player-panel-trigger="sleep"]')).find(button => button.getClientRects().length);
            if (!(panel.offsetParent instanceof HTMLElement) || !visibleTrigger) return;
            const parent = panel.offsetParent.getBoundingClientRect();
            const bounds = player.getBoundingClientRect();
            const anchor = visibleTrigger.getBoundingClientRect();
            const gap = 8;
            const left = Math.min(bounds.right - panel.offsetWidth - gap,
                Math.max(bounds.left + gap, (anchor.left + anchor.right - panel.offsetWidth) / 2));
            const top = Math.max(bounds.top + gap,
                Math.min(anchor.top - panel.offsetHeight - gap >= bounds.top ? anchor.top - panel.offsetHeight - gap : anchor.bottom + gap, bounds.bottom - panel.offsetHeight - gap));
            panel.style.setProperty('--speed-left', `${left - parent.left}px`);
            panel.style.setProperty('--speed-top', `${top - parent.top}px`);
        };
        position();
        const observer = new ResizeObserver(position);
        observer.observe(player);
        observer.observe(panel);
        return () => observer.disconnect();
    }, [showSpeedMenu,showSleepMenu,isVideo,portraitScreen]);

    const caption = useVisibleCaption((extendedFile?.id === file.id && extendedFile.description?.trim()) || file.description)?.trim();
    const closePanels = useCallback(() => {
        setShowVolumePopover(false);
        setShowSpeedMenu(false);
        setShowSleepMenu(false);
        setShowMoreMenu(false);
        setShowCaption(false);
        setPlaylistTarget(null);
        setShowQueue(false);
    }, []);
    const openPanel = showCaption && caption ? 'caption' : showSpeedMenu ? 'speed' : showMoreMenu ? 'more' : showSleepMenu ? 'sleep'
        : playlistTarget ? 'playlist' : showQueue ? 'queue' : null;

    useEffect(() => {
        if (!openPanel || isMinimized) return;
        const closeOutside = (event: MouseEvent) => {
            const player = containerRef.current;
            const target = event.target;
            if (!player || !(target instanceof Element)) return;
            if (player.contains(target)) {
                const panel = target.closest(`[data-player-panel="${openPanel}"], [data-player-panel-trigger="${openPanel}"]`);
                if (panel) return;
                // A dismissing tap must not also seek or activate a control behind the panel.
                event.stopPropagation();
                event.preventDefault();
            }
            closePanels();
        };
        document.addEventListener('click', closeOutside, true);
        return () => document.removeEventListener('click', closeOutside, true);
    }, [openPanel, isMinimized, closePanels]);

    const lockControls = () => {
        setShowMoreMenu(false);
        setControlsLocked(true);
        setShowControls(false);
        setShowSpeedMenu(false);
        setShowSleepMenu(false);
        setShowVolumePopover(false);
    };

    const minimizePlayer = async () => {
        // Update the UI first. Fullscreen/orientation APIs are unreliable in some
        // Telegram WebViews and must never block the minimize action.
        setMiniPlayerMode(localStorage.getItem('komod-mini-player-default')==='bar'?'bar':'badge');
        closePanels();
        setMinimized(true);
        setLandscapeRequested(false);
        try { (window as Window & { Telegram?: { WebApp?: { exitFullscreen?: () => void } } }).Telegram?.WebApp?.exitFullscreen?.(); } catch { /* optional API */ }
        try {
            if (document.fullscreenElement) await document.exitFullscreen();
        } catch {
            // Some Telegram WebViews leave fullscreen themselves after orientation unlock.
        }
        setIsFullscreen(false);
    };

    const handleTimeUpdate = (event: React.SyntheticEvent<HTMLMediaElement>) => {
        if (event.currentTarget !== videoRef.current) return;
        if (videoRef.current) {
            const mediaDuration = Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0;
            const nextTime = Math.max(0, videoRef.current.currentTime || 0);
            setCurrentTime(mediaDuration > 0 ? Math.min(nextTime, mediaDuration) : nextTime);
            if (mediaDuration && nextTime < mediaDuration*.95) {
                if(nextTime>=1) completedFiles.current.delete(file.id);
                writePlaybackCheckpoint(nextTime);
            }
        }
    };

    const downloadCurrentFile = () => {
        addToast('دانلود شروع شد؛ پیشرفت در مرکز انتقال‌ها نمایش داده می‌شود.','info');
        void downloadFileToDevice(file).then(
            mode=>addToast(mode==='browser'?'دانلود به مرورگر سپرده شد.':'دانلود کامل شد.'),
            reason=>{if(reason?.code!=='ERR_CANCELED')addToast(playerActionError(reason, 'دانلود انجام نشد.'), 'error')},
        );
    };

    const handleLoadedMetadata = (event: React.SyntheticEvent<HTMLMediaElement>) => {
        if (event.currentTarget !== videoRef.current) return;
        if (videoRef.current) {
            const nextDuration = Number.isFinite(videoRef.current.duration) ? Math.max(0, videoRef.current.duration) : 0;
            setDuration(nextDuration);
            setCurrentTime(current => nextDuration > 0 ? Math.min(current, nextDuration) : current);
            videoRef.current.playbackRate = playbackSpeed;
            videoRef.current.volume = volume;
            videoRef.current.muted = isMuted;
            const resumeKey = `komod-player-resume-${file.id}`;
            const resumeAt = Number(sessionStorage.getItem(resumeKey) || 0);
            sessionStorage.removeItem(resumeKey);
            if (completedFiles.current.has(file.id) && !audioSwitch.current) {
                sourceResumePosition.current = 0;
                videoRef.current.currentTime = 0;
                setCurrentTime(0);
                setIsLoading(false);
                return;
            }
            // The pack viewer and the global minimized player are two mounts of
            // the same media, so either one may consume the hand-off position.
            if (queueSource !== 'playlist' && Number.isFinite(resumeAt) && resumeAt > 0 && (!nextDuration || resumeAt<nextDuration*.95)) {
                videoRef.current.currentTime = nextDuration > 0 ? Math.min(resumeAt, Math.max(0, nextDuration - .1)) : resumeAt;
                setCurrentTime(videoRef.current.currentTime);
            }
            if (audioSwitch.current) {
                const {position, playing} = audioSwitch.current;
                audioSwitch.current = null;
                videoRef.current.currentTime = nextDuration > 0 ? Math.min(position, Math.max(0, nextDuration - .1)) : position;
                setCurrentTime(videoRef.current.currentTime);
                setIsLoading(false);
                if (playing) {
                    backgroundPlaybackRequested.current = true;
                    void videoRef.current.play().catch(() => {
                        backgroundPlaybackRequested.current = false;
                        setIsPlaying(false);
                    });
                }
                return;
            }
            if (nextDuration && sourceResumePosition.current >= nextDuration*.95) sourceResumePosition.current = 0;
            if (sourceResumePosition.current > 0) {
                videoRef.current.currentTime = nextDuration > 0 ? Math.min(sourceResumePosition.current, Math.max(0, nextDuration - .1)) : sourceResumePosition.current;
                setCurrentTime(videoRef.current.currentTime);
                sourceResumePosition.current = 0;
            } else if (queueSource !== 'playlist' && videoRef.current.currentTime < 1) {
                const checkpoint=readPlaybackCheckpoint();
                if (checkpoint>0 && (!nextDuration || checkpoint<nextDuration*.95)) {
                    videoRef.current.currentTime=checkpoint;
                    setCurrentTime(checkpoint);
                }
            }
            setIsLoading(false);
        }
    };

    const handleWaiting = (event: React.SyntheticEvent<HTMLMediaElement>) => { if (event.currentTarget === videoRef.current && !event.currentTarget.paused) setIsLoading(true); };
    const handlePlaying = (event: React.SyntheticEvent<HTMLMediaElement>) => { if (event.currentTarget !== videoRef.current) return; if (!backgroundPlaybackRequested.current) { event.currentTarget.pause(); return; } endedEntryRef.current = null; setIsLoading(false); setIsPlaying(true); };
    const handlePause = (event: React.SyntheticEvent<HTMLMediaElement>) => {
        if (event.currentTarget !== videoRef.current || audioSwitch.current) return;
        if (!document.hidden) backgroundPlaybackRequested.current = false;
        setIsPlaying(false);
        // Some mobile WebViews emit a synthetic pause as soon as they are
        // backgrounded. Resume only when the user had not requested a pause.
        if (document.hidden && backgroundPlaybackRequested.current) {
            window.setTimeout(() => void videoRef.current?.play().catch(() => undefined), 120);
        }
    };

    const handleEnded = (event: React.SyntheticEvent<HTMLMediaElement>) => {
        if (event.currentTarget !== videoRef.current || endedEntryRef.current === playbackEntryKey) return;
        endedEntryRef.current = playbackEntryKey;
        completedFiles.current.add(file.id);
        sourceResumePosition.current = 0;
        saveProgress();
        if (sleepMode === 'track' || (sleepMode === 'end' && (!autoAdvance || queueIndex >= playQueue.length - 1))) {
            pauseForSleep();
            return;
        }
        if (repeatMode === 'one' && sleepMode !== 'end' && videoRef.current) {
            endedEntryRef.current = null;
            videoRef.current.currentTime = 0;
            void videoRef.current.play();
            return;
        }
        if (!autoAdvance || !playNext()) {
            backgroundPlaybackRequested.current = false;
            setIsPlaying(false);
        } else {
            // Keep the transport UI active during the source handoff. The new
            // media element will confirm the state again through onPlaying.
            backgroundPlaybackRequested.current = true;
            setIsPlaying(true);
        }
    };

    const handleError = async (event: React.SyntheticEvent<HTMLMediaElement>) => {
        const media = event.currentTarget;
        const code = media.error?.code;
        if (!code || media !== videoRef.current) return;
        if (audioOnly && videoHidden) {
            audioVariantFailed.current = true;
            if (!audioSwitch.current) rememberAudioSwitch();
            setAudioOnly(false);
            return;
        }
        const source = media.currentSrc;
        const isCurrent = () => media === videoRef.current && media.currentSrc === source;
        sourceResumePosition.current = Math.max(sourceResumePosition.current, media.currentTime || currentTime || readPlaybackCheckpoint());
        setIsLoading(false);
        setIsPlaying(false);

        if (!offlineStreamUrl) {
            try {
                await api.get(`/files/${file.id}`);
            } catch (requestError) {
                if (!isCurrent()) return;
                const status = requestStatus(requestError);
                if (status === 404 || status === 410) {
                    setError('missing');
                    queryClient.removeQueries({queryKey: ['file', file.id]});
                    void Promise.all([
                        queryClient.invalidateQueries({queryKey: ['files']}),
                        queryClient.invalidateQueries({queryKey: ['all-files-picker']}),
                        queryClient.invalidateQueries({queryKey: ['folders']}),
                        queryClient.invalidateQueries({queryKey: ['folderTree']}),
                    ]);
                    return;
                }
                const failure = requestPlaybackFailure(requestError);
                if (failure) { setError(failure); return; }
            }
        }

        if (!isCurrent()) return;
        if (code === 2 || (!offlineStreamUrl && !navigator.onLine)) {
            setError('connection');
        } else if (code === 3 || code === 4) {
            if (isVideo && !compatibleVideoUrl && !offlineStreamUrl && !compatibilityAttempted.current) {
                void prepareCompatibleVideo();
                return;
            }
            setError('unsupported');
        } else {
            setError('unknown');
        }
    };

    const handleSkip = (seconds: number) => {
        if (videoRef.current) {
            const mediaDuration = Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : duration;
            const nextTime = Math.max(0, Math.min(videoRef.current.currentTime + seconds, mediaDuration || videoRef.current.currentTime + Math.max(0, seconds)));
            videoRef.current.currentTime = nextTime;
            setCurrentTime(nextTime);
        }
    };

    const pauseForSleep = useCallback(() => {
        clearTimeout(sleepTimeout.current);
        sleepDeadline.current = null;
        backgroundPlaybackRequested.current = false;
        userPausedEntryRef.current = playbackEntryKey;
        playRequestVersion.current += 1;
        videoRef.current?.pause();
        setIsPlaying(false);
        setSleepMode('off');
        addToast('تایمر خواب پخش را متوقف کرد.', 'info');
    }, [playbackEntryKey, addToast]);

    const setSleepTimer = (mode: typeof sleepMode) => {
        sleepDeadline.current = /^(15|30|45|60)$/.test(mode) ? Date.now() + Number(mode) * 60_000 : null;
        setSleepMode(mode);
        setShowSleepMenu(false);
        setShowMoreMenu(false);
        addToast(mode === 'off' ? 'تایمر خواب خاموش شد.' : 'تایمر خواب فعال شد.', 'info');
        scheduleSleep();
    };

    const scheduleSleep = useCallback(() => {
        clearTimeout(sleepTimeout.current);
        if (sleepDeadline.current === null) return;
        const remaining = sleepDeadline.current - Date.now();
        if (remaining <= 0) pauseForSleep();
        else sleepTimeout.current = setTimeout(pauseForSleep, remaining);
    }, [pauseForSleep]);

    useEffect(() => {
        scheduleSleep();
        document.addEventListener('visibilitychange', scheduleSleep);
        return () => {
            clearTimeout(sleepTimeout.current);
            document.removeEventListener('visibilitychange', scheduleSleep);
        };
    }, [scheduleSleep]);

    const sleepMenuContent = <div role="menu" aria-label="تایمر خواب" dir="rtl" className="komod-sleep-card">
        <div className="komod-sleep-durations">
            {([['15', '۱۵ دقیقه'], ['30', '۳۰ دقیقه'], ['45', '۴۵ دقیقه'], ['60', '۱ ساعت']] as const).map(([mode, label]) => (
                <button type="button" role="menuitemradio" aria-checked={sleepMode === mode} key={mode}
                    onClick={() => setSleepTimer(mode)}>{bottomSheet && <Clock3 aria-hidden="true"/>}{label}</button>
            ))}
        </div>
        <div className="komod-sleep-endings">
            <button type="button" role="menuitemradio" aria-checked={sleepMode === 'track'} onClick={() => setSleepTimer('track')}>
                {isVideo ? <Film aria-hidden="true"/> : <Music2 aria-hidden="true" />}{isVideo ? 'پایان ویدیو' : 'پایان آهنگ'}
            </button>
            <button type="button" role="menuitemradio" aria-checked={sleepMode === 'end'} onClick={() => setSleepTimer('end')}>
                <ListEnd aria-hidden="true" />پایان صف
            </button>
        </div>
        {sleepMode !== 'off' && <button className="komod-sleep-cancel" type="button" role="menuitem" onClick={() => setSleepTimer('off')}>{bottomSheet && <X aria-hidden="true"/>}لغو تایمر</button>}
    </div>;

    useEffect(() => {
        const keepPlaybackAlive = () => {
            if (!document.hidden || restoredPausedSession.current) return;
            const media = videoRef.current;
            if (!media || !backgroundPlaybackRequested.current || !media.paused || media.ended) return;
            void media.play().catch(() => undefined);
        };
        document.addEventListener('visibilitychange', keepPlaybackAlive);
        return () => {
            document.removeEventListener('visibilitychange', keepPlaybackAlive);
        };
    }, [file.id]);


    const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (videoRef.current) {
            const time = parseFloat(e.target.value);
            videoRef.current.currentTime = time;
            setCurrentTime(time);
        }
    };

    const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (videoRef.current) {
            const vol = parseFloat(e.target.value);
            videoRef.current.volume = vol;
            videoRef.current.muted = vol === 0;
            setVolume(vol);
            setIsMuted(vol === 0);
        }
    };

    // Keyboard controls
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Dismiss the top layer before the cabinet's Escape shortcut closes the player.
            if (e.key === 'Escape' && (openPanel || showVolumePopover || landscapeRequested || isFullscreen)) {
                e.preventDefault();
                e.stopPropagation();
                if (openPanel || showVolumePopover) closePanels();
                else void toggleFullscreen();
                return;
            }
            if (openPanel === 'caption') return;
            const target = e.target as HTMLElement | null;
            if (target && (['INPUT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable)) return;
            if (error || controlsLocked) return;
            if (e.key === ' ' && target?.closest('button, a')) return;

            switch (e.key) {
                case ' ':
                case 'k':
                    e.preventDefault();
                    togglePlay();
                    break;
                case 'ArrowUp':
                case 'ArrowDown':
                    if (portrait && !openPanel && !target?.closest('.portrait-caption')) {
                        e.preventDefault();
                        navigateVideo(e.key === 'ArrowDown' ? 1 : -1);
                    }
                    break;
                case 'ArrowLeft':
                case 'j':
                    e.preventDefault();
                    handleSkip(-10);
                    break;
                case 'ArrowRight':
                case 'l':
                    e.preventDefault();
                    handleSkip(10);
                    break;
                case 'm':
                    toggleMute();
                    break;
                case 'f':
                    toggleFullscreen();
                    break;
                case 'Escape':
                    if (!isMinimized) onClose();
                    break;
            }
        };

        const capture = Boolean(openPanel || showVolumePopover || landscapeRequested || isFullscreen);
        window.addEventListener('keydown', handleKeyDown, capture);
        return () => window.removeEventListener('keydown', handleKeyDown, capture);
    }, [portrait, landscapeRequested, navigateVideo, openPanel, closePanels, isMuted, volume, controlsLocked, isFullscreen, onClose, error, isPlaying, isMinimized, showQueue, playlistTarget, showVolumePopover, showSpeedMenu, showSleepMenu, showMoreMenu]);

    const revealControls = useCallback(() => {
        if (controlsLocked) return;
        setShowControls(true);
        if (hideControlsTimeout.current) {
            clearTimeout(hideControlsTimeout.current);
        }
        // Music controls stay visible. Hiding transport controls on every tap is
        // useful for video, but makes an audio player feel broken.
        if (!isVideo) return;
        if (showVolumePopover || showSpeedMenu || showSleepMenu || showMoreMenu) return;
        hideControlsTimeout.current = setTimeout(() => {
            if (!isMinimized) {
                setShowControls(false);
                setShowSpeedMenu(false);
            }
        }, 3000);
    }, [controlsLocked, isMinimized, isVideo, showSleepMenu, showSpeedMenu, showMoreMenu, showVolumePopover]);

    const toggleVideoControls = useCallback(() => {
        if (hideControlsTimeout.current) clearTimeout(hideControlsTimeout.current);
        setShowControls(current => {
            const next = !current;
            if (next) {
                hideControlsTimeout.current = setTimeout(() => setShowControls(false), 3000);
            }
            return next;
        });
    }, []);

    const showSkipFeedback = (direction: 'backward' | 'forward') => {
        setSkipFeedback(direction);
        if (feedbackTimeout.current) clearTimeout(feedbackTimeout.current);
        feedbackTimeout.current = setTimeout(() => setSkipFeedback(null), 650);
    };

    const handlePlayerPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
        lastPointerType.current = event.pointerType;
        if (controlsLocked || openPanel) return;
        const target = event.target as HTMLElement;
        if (showVolumePopover && !target.closest('[data-player-volume]')) {
            setShowVolumePopover(false);
            if (!target.closest('button, input, a, [role="menu"]')) return;
        }
        if (target.closest('button, input, a, [role="menu"]')) {
            revealControls();
            return;
        }

        if (event.pointerType !== 'touch') {
            if (singleTapTimeout.current) clearTimeout(singleTapTimeout.current);
            singleTapTimeout.current = setTimeout(() => {
                if (isVideo) toggleVideoControls();
                else setShowControls(current => !current);
            }, 330);
            return;
        }

        const bounds = containerRef.current?.getBoundingClientRect();
        if (!bounds) return;
        const side = (rotateStage ? event.clientY < bounds.top + bounds.height / 2 : event.clientX < bounds.left + bounds.width / 2) ? 'left' : 'right';
        const now = Date.now();
        const previousTap = lastTap.current;

        if (previousTap && previousTap.side === side && now - previousTap.at <= 320) {
            if (singleTapTimeout.current) clearTimeout(singleTapTimeout.current);
            handleSkip(side === 'right' ? 10 : -10);
            showSkipFeedback(side === 'right' ? 'forward' : 'backward');
            lastTap.current = null;
            return;
        }

        lastTap.current = { at: now, side };
        if (singleTapTimeout.current) clearTimeout(singleTapTimeout.current);
        singleTapTimeout.current = setTimeout(() => {
            if (isVideo) toggleVideoControls();
            else setShowControls(current => !current);
            lastTap.current = null;
        }, 330);
    };

    const handlePlayerDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
        if (singleTapTimeout.current) clearTimeout(singleTapTimeout.current);
        if (openPanel || lastPointerType.current === 'touch' || controlsLocked || (event.target as HTMLElement).closest('button, input, a, [role="menu"]')) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const position = rotateStage ? (event.clientY - bounds.top) / bounds.height : (event.clientX - bounds.left) / bounds.width;
        if (position < 0.4 || position > 0.6) {
            const forward = position > 0.6;
            handleSkip(forward ? 10 : -10);
            showSkipFeedback(forward ? 'forward' : 'backward');
        } else {
            void toggleFullscreen();
        }
    };

    useEffect(() => {
        revealControls();
        return () => {
            if (hideControlsTimeout.current) clearTimeout(hideControlsTimeout.current);
            if (singleTapTimeout.current) clearTimeout(singleTapTimeout.current);
            if (feedbackTimeout.current) clearTimeout(feedbackTimeout.current);
        };
    }, [isPlaying, isMinimized, revealControls]);

    // A restored player is useful as a paused "continue listening" card, but
    // entering the cabinet must never start audio by itself. Explicitly opened
    // files and queue changes still begin playing immediately.
    useEffect(() => {
        setError(null);
        setCurrentTime(0);
        setDuration(0);
        setIsLoading(true);
        userPausedEntryRef.current = null;
        endedEntryRef.current = null;
        setPublicUrl(null);
        sourceResumePosition.current=queueSource === 'playlist' || completedFiles.current.has(file.id) ? 0 : readPlaybackCheckpoint();
        lastCheckpointWrite.current=0;
    }, [playbackEntryKey,queueSource]);

    useEffect(() => {
        if (playbackSourceReady && videoRef.current && !error) {
            if (userPausedEntryRef.current===playbackEntryKey) return;
            if (restoredPausedSession.current && !backgroundPlaybackRequested.current) {
                videoRef.current.pause();
                setIsPlaying(false);
                return;
            }
            restoredPausedSession.current = false;
            backgroundPlaybackRequested.current = true;
            const version=++playRequestVersion.current;
            setIsPlaying(true);
            videoRef.current.play().catch(() => { if (playRequestVersion.current===version) {setIsPlaying(false);backgroundPlaybackRequested.current=false;} });
        }
    }, [error, playbackEntryKey, playbackSourceReady]); // Re-run for every queue occurrence, including duplicate files.

    const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
    const safeCurrentTime = safeDuration > 0 && Number.isFinite(currentTime)
        ? Math.max(0, Math.min(currentTime, safeDuration))
        : 0;
    const progressPercent = safeDuration > 0 ? Math.min(100, (safeCurrentTime / safeDuration) * 100) : 0;
    const restoreFromMinimized=()=>{
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        try {
            const origin=JSON.parse(sessionStorage.getItem('komod-pack-preview-origin')||'null') as {packId?:number;fileId?:number}|null;
            if(origin?.packId&&origin.fileId===file.id){
                const position=videoRef.current?.currentTime??safeCurrentTime;
                if(Number.isFinite(position)&&position>0)sessionStorage.setItem(`komod-player-resume-${file.id}`,String(position));
                sessionStorage.removeItem('komod-pack-preview-origin');
                window.dispatchEvent(new CustomEvent('komod-pack-restore',{detail:{packId:origin.packId,fileId:origin.fileId}}));
                onClose();
                return;
            }
        } catch { sessionStorage.removeItem('komod-pack-preview-origin'); }
        setMinimized(false);
    };
    const normalizedFileName = (extendedFile?.file_name || file.file_name).replace(/^[a-f\d]{24,}[-_. ]+/i, '').trim() || file.file_name;
    const cleanFileName = withoutFileExtension(normalizedFileName);
    const playlistName = file._playlistId && queueSource === 'playlist'
        ? queryClient.getQueryData<PlaylistSummary>(['playlists', file._playlistId])?.name
        : undefined;
    const queuePosition = hasQueue && queueIndex >= 0 ? queueIndex + 1 : 1;
    const queueLength = hasQueue ? playQueue.length : 1;
    const token = localStorage.getItem('access_token');

    const getAbsoluteUrl = (url: string) => {
        if (!url) return '';
        if (url.startsWith('http')) return url;
        return `${window.location.origin}${url}`;
    };

    const selectedStreamUrl = audioOnly && audioVariantUrl ? audioVariantUrl : (offlineStreamUrl||compatibleVideoUrl||file.stream_url);
    const isOfflineSource = selectedStreamUrl.startsWith('blob:');
    const relativeStreamUrl = isOfflineSource ? selectedStreamUrl : `${selectedStreamUrl}${selectedStreamUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token || '')}&retry=${streamRetry}`;
    const authorizedStreamUrl = isOfflineSource ? relativeStreamUrl : getAbsoluteUrl(relativeStreamUrl);
    const externalUrl = publicUrl || authorizedStreamUrl;

    // Authorized Thumbnail URL
    const relativeThumbnailUrl = file.thumbnail_url ? `${file.thumbnail_url}${file.thumbnail_url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token || '')}` : null;
    const authorizedThumbnailUrl = relativeThumbnailUrl ? getAbsoluteUrl(relativeThumbnailUrl) : null;

    useEffect(() => {
        if (!('mediaSession' in navigator)) return;
        if (restoredPausedSession.current && !isPlaying) return;
        const notificationTitle = cleanFileName;
        const descriptionLine = (file.description || '').split(/\r?\n/).map(line => line.trim()).find(line => line && !/^https?:\/\//i.test(line))?.replace(/^[📺📷🎧🎬📝]\s*/u, '');
        const normalizedDescription = descriptionLine?.replace(/\.(mp3|m4a|aac|ogg|opus|wav|flac|mp4|mkv|webm|mov)$/i, '').trim();
        const usefulDescription = normalizedDescription && normalizedDescription !== notificationTitle ? normalizedDescription.slice(0, 72) : 'کمد';
        navigator.mediaSession.metadata = new MediaMetadata({
            title: notificationTitle,
            artist: usefulDescription,
            album: hasQueue ? `قطعه ${queuePosition.toLocaleString('fa-IR')} از ${queueLength.toLocaleString('fa-IR')}` : '',
            artwork: authorizedThumbnailUrl ? [96, 128, 192, 256, 384, 512].map(size => ({ src: authorizedThumbnailUrl, sizes: `${size}x${size}` })) : undefined,
        });
        const actions: Array<[MediaSessionAction, MediaSessionActionHandler | null]> = [
            ['play', async () => { backgroundPlaybackRequested.current = true; const media = videoRef.current; if (media?.paused) await media.play(); }],
            ['pause', () => { backgroundPlaybackRequested.current = false; const media = videoRef.current; if (media && !media.paused) media.pause(); }],
            ['previoustrack', hasQueue ? () => { playPrevious(); } : null],
            ['nexttrack', hasQueue ? () => { playNext(); } : null],
            ['seekbackward', details => handleSkip(-(details.seekOffset || 10))],
            ['seekforward', details => handleSkip(details.seekOffset || 10)],
        ];
        actions.forEach(([action, handler]) => {
            try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* unsupported action */ }
        });
        return () => actions.forEach(([action]) => {
            try { navigator.mediaSession.setActionHandler(action, null); } catch { /* unsupported action */ }
        });
    }, [file.id, file.description, cleanFileName, authorizedThumbnailUrl, hasQueue, queuePosition, queueLength, isPlaying]);

    useEffect(() => {
        if ('mediaSession' in navigator) navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    }, [isPlaying]);

    useEffect(() => {
        if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState || safeDuration <= 0) return;
        try {
            navigator.mediaSession.setPositionState({ duration: safeDuration, playbackRate: videoRef.current?.playbackRate || 1, position: Math.min(safeCurrentTime, safeDuration) });
        } catch { /* Some embedded browsers expose MediaSession without position state support. */ }
    }, [safeCurrentTime, safeDuration]);

    // Common Media Element
    const MediaElement = isVideo ? (
        <video
            key={playbackEntryKey}
            ref={videoRef}
            poster={portrait && authorizedThumbnailUrl ? authorizedThumbnailUrl : undefined}
            src={playbackSourceReady ? authorizedStreamUrl : undefined}
            className={`max-w-full max-h-full w-full h-full object-contain ${isMinimized ? 'hidden' : ''} ${audioOnly || videoHidden ? 'invisible' : 'visible'}`}
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onCanPlay={()=>setIsLoading(false)}
            onWaiting={handleWaiting}
            onPlaying={handlePlaying}
            onPause={handlePause}
            onError={handleError}
            onEnded={handleEnded}
            loop={repeatMode === 'one' && sleepMode !== 'track' && sleepMode !== 'end'}
            controls={false}
            playsInline
            preload={playbackSourceReady ? 'auto' : 'none'}
        />
    ) : (
        <audio
            key={playbackEntryKey}
            ref={videoRef as React.RefObject<HTMLAudioElement>}
            src={playbackSourceReady ? authorizedStreamUrl : undefined}
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onCanPlay={()=>setIsLoading(false)}
            onWaiting={handleWaiting}
            onPlaying={handlePlaying}
            onPause={handlePause}
            onError={handleError}
            onEnded={handleEnded}
            loop={repeatMode === 'one' && sleepMode !== 'track' && sleepMode !== 'end'}
            preload={playbackSourceReady ? 'auto' : 'none'}
        />
    );

    // The compact player remains above the mobile navigation, but below menus and
    // modal sheets.  This keeps destructive/confirming actions fully tappable.
    const playerLayer = isMinimized ? 'z-[120]' : 'z-[240]';
    const compactMiniPlayer = isMinimized && miniPlayerMode === 'badge';
    const hasMinimizedReader = Boolean(minimizedReader);

    const menuAnchor = useRef<'right' | 'middle' | 'left'>('right');
    const holdTimer = useRef<ReturnType<typeof setTimeout>>();
    const [holdingUnlock, setHoldingUnlock] = useState(false);
    const [progressPreview, setProgressPreview] = useState<{ fraction: number; time: number } | null>(null);
    const [pipActive, setPipActive] = useState(false);
    useEffect(() => {
        const media = videoRef.current;
        if (!(media instanceof HTMLVideoElement)) return;
        const entered = () => setPipActive(true);
        const exited = () => setPipActive(false);
        media.addEventListener('enterpictureinpicture', entered);
        media.addEventListener('leavepictureinpicture', exited);
        return () => {
            media.removeEventListener('enterpictureinpicture', entered);
            media.removeEventListener('leavepictureinpicture', exited);
        };
    }, [playbackEntryKey, error]);

    const cancelUnlock = () => {
        clearTimeout(holdTimer.current);
        holdTimer.current = undefined;
        setHoldingUnlock(false);
    };
    const startUnlock = () => {
        if (holdTimer.current) return;
        setHoldingUnlock(true);
        holdTimer.current = setTimeout(() => {
            cancelUnlock();
            setControlsLocked(false);
            setShowControls(true);
        }, 460);
    };
    useEffect(() => {
        cancelUnlock();
        return () => clearTimeout(holdTimer.current);
    }, [controlsLocked, isMinimized, file.id]);

    useEffect(() => {
        const player = containerRef.current;
        if (!player || isMinimized) return;
        const observer = new ResizeObserver(([{ contentRect }]) => {
            setPortraitScreen(contentRect.height > contentRect.width);
            if (contentRect.width < 760 || contentRect.height <= 480) setShowVolumePopover(false);
        });
        observer.observe(player);
        return () => observer.disconnect();
    }, [isMinimized]);

    const toggleMenu = (menu: 'more' | 'speed' | 'sleep', anchor: typeof menuAnchor.current = 'right') => {
        menuAnchor.current = anchor;
        setSpeedSliderPosition(null);
        setShowMoreMenu(menu === 'more' && !showMoreMenu);
        setShowSpeedMenu(menu === 'speed' && !showSpeedMenu);
        setShowSleepMenu(menu === 'sleep' && !showSleepMenu);
        setShowVolumePopover(false);
    };

    const togglePip = async () => {
        const media = videoRef.current;
        if (!(media instanceof HTMLVideoElement)) return;
        try {
            if (document.pictureInPictureElement === media) await document.exitPictureInPicture();
            else await media.requestPictureInPicture();
        } catch {
            addToast('تصویر در تصویر برای این ویدیو در دسترس نیست.', 'error');
        }
    };

    const counter = <span className="counter-pill" data-track-counter>
        {isVideo ? 'ویدیو' : 'ترک'} <strong>{queuePosition.toLocaleString('fa-IR')}</strong> از <strong>{queueLength.toLocaleString('fa-IR')}</strong>
    </span>;
    const closeButton = <button className="icon-btn" onClick={onClose} aria-label="بستن" title="بستن"><X /></button>;
    const minimizeButton = <button className="icon-btn" onClick={minimizePlayer} aria-label="کوچک‌نمایی" title="کوچک‌نمایی"><ChevronDown /></button>;
    const loadingAudio = !isVideo && isLoading && showLoadingStatus;
    const eq = <span className={`eq-bars ${isPlaying || loadingAudio ? '' : 'paused'}`}
        aria-hidden={!loadingAudio} role={loadingAudio ? 'status' : undefined}
        aria-label={loadingAudio ? 'در حال بارگذاری صدا' : undefined}>
        <i className="eq-bar" /><i className="eq-bar" /><i className="eq-bar" /><i className="eq-bar" /><i className="eq-bar" />
    </span>;

    const progress = <div className={`progress-wrap ${controlsLocked ? 'is-locked' : ''}`} data-seek-rail dir="ltr">
        <span className="time-label">{formatPersianMetaTime(safeCurrentTime)}</span>
        <div className="progress-track-area" onPointerLeave={() => setProgressPreview(null)}
            onPointerMove={event => {
                if (event.pointerType === 'touch' || controlsLocked || !safeDuration) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const fraction = Math.max(0, Math.min(1, rotateStage ? (event.clientY - rect.top) / rect.height : (event.clientX - rect.left) / rect.width));
                setProgressPreview({fraction, time: fraction * safeDuration});
            }}>
            {progressPreview && <span className="progress-hover-tip" style={{left: `${progressPreview.fraction * 100}%`}}>{formatPersianMetaTime(progressPreview.time)}</span>}
            <div className="progress-track"><div className="progress-fill" style={{width: `${progressPercent}%`}} /></div>
            <span className="progress-thumb" style={{left: `${progressPercent}%`}} />
            <input className="komod-seek-input" type="range" min={0} max={safeDuration || 100} step="any"
                value={safeCurrentTime} onChange={handleSeek} disabled={controlsLocked || !safeDuration} aria-label="موقعیت پخش" />
        </div>
        <span className="time-label total">{formatPersianMetaTime(safeDuration)}</span>
    </div>;

    const unlock = controlsLocked && <div className="komod-lock-slot">
        <button type="button" className="komod-unlock" data-holding={holdingUnlock} aria-label="برای باز کردن قفل نگه دارید"
            onPointerDown={event => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                startUnlock();
            }}
            onPointerUp={cancelUnlock} onLostPointerCapture={cancelUnlock} onPointerCancel={cancelUnlock} onBlur={cancelUnlock}
            onKeyDown={event => {
                if (event.key === ' ' || event.key === 'Enter') {
                    event.preventDefault();
                    event.stopPropagation();
                    startUnlock();
                }
            }}
            onKeyUp={event => {
                if (event.key === ' ' || event.key === 'Enter') {
                    event.stopPropagation();
                    cancelUnlock();
                }
            }}
            onClick={event => event.stopPropagation()}><UnlockKeyhole /></button>
        {holdingUnlock && <span aria-hidden="true">برای باز کردن نگه دارید</span>}
    </div>;

    const moreButton = (mobile = false) => <button type="button" data-player-more-menu data-player-panel-trigger="more" className="icon-btn"
        onClick={() => toggleMenu('more', mobile ? 'left' : 'right')} title="گزینه‌های بیشتر" aria-label="گزینه‌های بیشتر" aria-expanded={showMoreMenu}>
        {isVideo?<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M3 8h18M3 16h12"/></svg>:<MoreVertical />}
    </button>;
    const speedButton = (mobile = false) => <button type="button" data-player-speed-menu data-player-panel-trigger="speed" className={`speed-pill ${playbackSpeed !== 1 || showSpeedMenu ? 'active' : ''}`}
        onClick={event => { controlTrigger.current = event.currentTarget; toggleMenu('speed', mobile ? 'middle' : 'right'); }} title="سرعت پخش" aria-label="سرعت پخش" aria-expanded={showSpeedMenu}>
        <span dir="ltr">{playbackSpeedLabel(playbackSpeed)}</span>
    </button>;
    const sleepButton = <button type="button" className={`icon-btn ${sleepMode !== 'off' || showSleepMenu ? 'active' : ''}`}
        data-player-sleep-menu data-player-panel-trigger="sleep" onClick={event => { controlTrigger.current=event.currentTarget; toggleMenu('sleep'); }} title="تایمر خواب" aria-label="تایمر خواب" aria-expanded={showSleepMenu}><Clock3 /></button>;
    const lockButton = <button type="button" className="icon-btn" onClick={lockControls} title="قفل لمس" aria-label="قفل لمس"><LockKeyhole /></button>;
    const openPlaylistDrawer = () => {
        setShowQueue(false);
        setShowMoreMenu(false);
        setShowVolumePopover(false);
        setPlaylistTarget(current => current ? null : file);
    };
    const playlistButton = !readOnlyWorkspace && file.id > 0 && <button type="button" className="icon-btn" data-player-panel-trigger="playlist" onClick={openPlaylistDrawer} title="افزودن به پلی‌لیست" aria-label="افزودن به پلی‌لیست"><ListPlus /></button>;
    const queueButton = <button type="button" data-player-queue-toggle data-player-panel-trigger="queue" className={`icon-btn ${showQueue ? 'active' : ''}`}
        onClick={() => {setPlaylistTarget(null); setShowQueue(open => !open);}} title="صف پخش" aria-label="صف پخش" aria-expanded={showQueue}><ListMusic /></button>;
    const pipButton = document.pictureInPictureEnabled && <button type="button" className={`icon-btn ${pipActive ? 'active' : ''}`}
        onClick={() => void togglePip()} title="تصویر در تصویر" aria-label="تصویر در تصویر" aria-pressed={pipActive}><PictureInPicture2 /></button>;
    const fullscreenActive = isFullscreen || landscapeRequested;
    const fullscreenButton = <button type="button" className="icon-btn video-fs-btn" onClick={() => void toggleFullscreen()}
        title={fullscreenActive ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'} aria-label={fullscreenActive ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'}>{fullscreenActive ? <Minimize /> : <Maximize />}</button>;
    const volumeIcon = isMuted || !volume ? <VolumeX /> : <Volume2 />;
    const volumePercent = Math.round((isMuted ? 0 : volume) * 100);
    const volumeButton = <button type="button" data-player-volume className="icon-btn komod-volume-trigger"
        onClick={() => {
            setShowVolumePopover(open => !open);
            setShowMoreMenu(false);
            setShowSleepMenu(false);
            setShowSpeedMenu(false);
        }} title="تنظیم صدا" aria-label="تنظیم صدا" aria-expanded={showVolumePopover}>{volumeIcon}</button>;
    const volumeBar = showVolumePopover && <div data-player-volume className="inline-volume-bar">
        <input className="komod-meter" type="range" min={0} max={1} step={0.01} value={isMuted ? 0 : volume}
            style={{'--komod-meter-value': `${volumePercent}%`} as React.CSSProperties}
            onChange={handleVolumeChange} aria-label="شدت صدا" />
        <output className="inline-vol-pct" dir="rtl">{volumePercent.toLocaleString('fa-IR')}٪</output>
    </div>;
    const repeatButton = <button type="button" className={`${isVideo ? '' : 'icon-btn'} ${repeatMode !== 'off' ? 'active' : ''}`} aria-pressed={repeatMode !== 'off'}
        onClick={() => setRepeatMode(repeatMode === 'off' ? (hasQueue ? 'all' : 'one') : repeatMode === 'all' ? 'one' : 'off')}
        title={repeatLabel} aria-label={repeatLabel}>
        <RepeatIcon data-repeat-mode={repeatMode} />
        {isVideo ? repeatLabel : <span className="repeat-label">{repeatMode === 'one' ? 'یکی' : repeatMode === 'all' ? 'همه' : 'خاموش'}</span>}
    </button>;

    const transport = <div dir="ltr" className={isVideo ? 'video-dock-center' : 'audio-dock-center'}>
        {!isVideo && <button type="button" className={`icon-btn ${shuffleFlash ? 'active' : ''}`} disabled={!canShuffle} onClick={shuffleAndContinue} title="پخش تصادفی" aria-label="پخش تصادفی"><Shuffle /></button>}
        <button type="button" className="icon-btn" disabled={!hasQueue} onClick={playPrevious} title="قبلی" aria-label="قبلی"><SkipBack /></button>
        <button type="button" className={`icon-btn ${isVideo ? '' : 'seek-desktop-only'}`} onClick={() => handleSkip(-10)} title="۱۰ ثانیه عقب" aria-label="۱۰ ثانیه عقب"><PlayerSeekIcon backward /></button>
        <button type="button" className="play-btn" onClick={togglePlay} aria-label={isPlaying ? 'مکث' : 'پخش'} title={isPlaying ? 'مکث' : 'پخش'}>{isPlaying ? <Pause /> : (
            <svg className="komod-play-triangle" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8.25 4.5 19.5 12 8.25 19.5Z" fill="currentColor" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
            </svg>
        )}</button>
        <button type="button" className={`icon-btn ${isVideo ? '' : 'seek-desktop-only'}`} onClick={() => handleSkip(10)} title="۱۰ ثانیه جلو" aria-label="۱۰ ثانیه جلو"><PlayerSeekIcon /></button>
        <button type="button" className="icon-btn" disabled={!hasQueue} onClick={playNext} title="بعدی" aria-label="بعدی"><SkipForward /></button>
        {!isVideo && repeatButton}
    </div>;

    const moreContent = <div className="komod-more-list" role="group" aria-label="گزینه‌های بیشتر" dir="rtl">
        <div className="komod-menu-group" role="group" aria-label="پخش">
            <button role="switch" aria-checked={autoAdvance} disabled={!hasQueue} onClick={() => setAutoAdvance(!autoAdvance)}>
                <ListEnd />پخش پیوسته <span className="komod-menu-switch" aria-hidden="true" />
            </button>
            {!isVideo && !readOnlyWorkspace && file.id > 0 && <button className="komod-mobile-action audio-nonportrait-action" onClick={openPlaylistDrawer}><ListPlus />افزودن به پلی‌لیست</button>}
            {isVideo && <button data-player-sleep-menu
                onClick={() => toggleMenu('sleep', menuAnchor.current)}><Clock3 />تایمر خواب
                {sleepMode !== 'off' && <i className="komod-menu-dot" aria-label="فعال" />}
            </button>}
            {isVideo && repeatButton}
            {portrait && <>
                <button onClick={() => { controlTrigger.current = null; toggleMenu('speed'); }}>
                    <FastForward/>سرعت پخش <small dir="ltr">{playbackSpeedLabel(playbackSpeed)}</small>
                </button>
                {pipButton && <button onClick={() => { setShowMoreMenu(false); void togglePip(); }}>
                    <PictureInPicture2/>تصویر در تصویر
                </button>}
            </>}
        </div>
        <div className="komod-menu-group" role="group" aria-label="فایل و نمایش">
            {!isVideo && <button onClick={() => {setShowMoreMenu(false); void toggleFullscreen();}}>
                <Maximize />{fullscreenActive ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'}
            </button>}
            {caption && <button onClick={() => { setShowMoreMenu(false); setShowCaption(true); }}><FileText/>{isVideo?'توضیحات ویدیو':'توضیحات آهنگ'}</button>}
            {isVideo && <>
                <button aria-pressed={videoHidden} onClick={toggleAudioOnly}><Headphones />{videoHidden ? 'نمایش تصویر' : 'فقط صدا'}</button>
                {!readOnlyWorkspace && file.id>0 && <button className={portrait?'':'komod-mobile-action'} onClick={openPlaylistDrawer}><ListPlus />افزودن به پلی‌لیست</button>}
                {!portrait && <button className="komod-portrait-action" onClick={() => {setShowMoreMenu(false); void toggleFullscreen(true);}}>
                    <Maximize />{fullscreenActive ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'}
                </button>}
            </>}
            <button onClick={() => {setShowMoreMenu(false); downloadCurrentFile();}}><Download />دانلود فایل</button>
        </div>
        {!inline && <div className="komod-menu-group" role="group" aria-label="حذف">
            {queueSource === 'playlist' && file._playlistItemId && <button className="komod-danger" onClick={removeCurrentPlaylistItem}><Trash2 />حذف از پلی‌لیست</button>}
            <button className="komod-danger" onClick={deleteCurrentFromCabinet}><Trash2 />حذف از کمد</button>
        </div>}
    </div>;

    const popover = (showMoreMenu || showSpeedMenu || showSleepMenu) && <div className={bottomSheet ? "komod-popover komod-sheet" : "komod-popover"} ref={showSpeedMenu || (showSleepMenu && !isVideo) ? controlPopover : undefined} data-align={menuAnchor.current}
        data-menu-kind={openPanel} data-player-panel={openPanel}
        data-player-more-menu data-player-speed-menu data-player-sleep-menu dir="rtl">
        <header dir="rtl"><strong>{showSpeedMenu && <FastForward aria-hidden="true" />}{showSpeedMenu ? 'سرعت پخش' : showSleepMenu ? 'تایمر خواب' : 'گزینه‌های بیشتر'}</strong>{showSpeedMenu && <output className="komod-speed-current" dir="ltr">{playbackSpeedLabel(playbackSpeed)}</output>}
            <button className="icon-btn" aria-label="بستن منو" onClick={() => {
                setShowMoreMenu(false); setShowSpeedMenu(false); setShowSleepMenu(false);
            }}><X /></button>
        </header>
        {showSpeedMenu ? speedMenuContent : showSleepMenu ? sleepMenuContent : moreContent}
    </div>;

    // Unified Render
    return (
        <div
            ref={containerRef}
            className={`${isMinimized ? 'mini-player' : 'video-player komod-player'} ${inline ? 'relative h-full w-full overflow-hidden bg-black' : `fixed ${playerLayer}`} transition-colors duration-150 ${
                inline ? '' :
                isMinimized
                    ? compactMiniPlayer
                        ? `bottom-[calc(5.75rem+env(safe-area-inset-bottom))] left-2.5 h-14 ${hasMinimizedReader ? 'w-[17.25rem]' : 'w-[8.75rem]'} overflow-visible rounded-full border border-white/10 bg-dark-900/95 shadow-2xl backdrop-blur-xl md:bottom-3 md:left-3`
                        : 'bottom-[calc(5.5rem+env(safe-area-inset-bottom))] h-16 overflow-hidden rounded-2xl border border-white/10 bg-dark-900 shadow-xl md:bottom-3'
                : 'inset-0 bg-black flex items-center justify-center font-sans'
            }`}
            data-queue-open={(showQueue || Boolean(playlistTarget)) && !isMinimized}
            data-portrait={portrait || undefined}
            data-rotated={rotateStage || undefined}
            data-media-kind={isVideo ? 'video' : 'audio'}
            data-inline={compactInline ? 'true' : 'false'}
            data-embedded={inline ? 'true' : 'false'}
            data-fullscreen={isFullscreen ? 'true' : 'false'}
            data-audio-surface={!isVideo || audioOnly || videoHidden ? 'true' : 'false'}
            data-controls-locked={controlsLocked ? 'true' : 'false'}
            data-mini-player-badge={isMinimized ? 'true' : 'false'}
            data-mini-player-mode={isMinimized ? miniPlayerMode : 'full'}
            data-minimized-items-tray={isMinimized && hasMinimizedReader ? 'true' : 'false'}
            style={compactMiniPlayer && badgePosition ? {left:badgePosition.left,top:badgePosition.top,bottom:'auto',touchAction:'none'} : compactMiniPlayer ? {touchAction:'none'} : undefined}
            onWheel={portrait ? event => {
                if (controlsLocked || openPanel || error || event.ctrlKey) return;
                const now = Date.now();
                if (now - lastWheel.current > 180) wheelDelta.current = 0;
                lastWheel.current = now;
                if (now - wheelTime.current < 500) return;
                wheelDelta.current += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
                if (Math.abs(wheelDelta.current) < 48) return;
                wheelTime.current = now;
                navigateVideo(wheelDelta.current > 0 ? 1 : -1);
                wheelDelta.current = 0;
            } : undefined}
            onPointerDown={compactMiniPlayer ? handleBadgePointerDown : undefined}
            onPointerMove={compactMiniPlayer ? handleBadgePointerMove : undefined}
            onPointerCancel={compactMiniPlayer ? handleBadgePointerUp : undefined}
            onPointerUp={!isMinimized && !portrait ? handlePlayerPointerUp : undefined}
            onPointerUpCapture={compactMiniPlayer ? handleBadgePointerUp : undefined}
            onClickCapture={compactMiniPlayer ? event=>{if(suppressBadgeClick.current){event.preventDefault();event.stopPropagation();suppressBadgeClick.current=false}} : undefined}
            onDoubleClick={!isMinimized && !portrait && !controlsLocked ? handlePlayerDoubleClick : undefined}
        >
            <div className="komod-player-stage">
            {!isMinimized && !isVideo && authorizedThumbnailUrl && !thumbnailFailed && <div data-player-backdrop aria-hidden="true" style={{backgroundImage: `url(${JSON.stringify(authorizedThumbnailUrl)})`}}/>}
            {/* Media Element - Always present */}
            <div className={`komod-media-plane w-full h-full ${isMinimized ? 'hidden' : 'flex items-center justify-center'}`}>
                {error ? (
                    <section dir="rtl" aria-label="خطای پخش" className="z-10 mx-3 max-h-[calc(100%-1rem)] w-full max-w-sm overflow-y-auto rounded-2xl border border-white/10 bg-dark-950 p-4 text-center shadow-xl sm:p-5">
                        <div role="alert">
                            <AlertTriangle aria-hidden="true" className="mx-auto mb-2 h-6 w-6 text-amber-300" />
                            <h3 className="text-base font-bold text-white">{playbackFailures[error].title}</h3>
                            <p className="mt-1 text-sm leading-6 text-dark-300">{playbackFailures[error].detail}</p>
                        </div>
                        {error !== 'missing' && error !== 'signIn' && error !== 'forbidden' && <>
                            <button type="button" className="btn-primary mx-auto mt-3 inline-flex min-h-10 items-center justify-center gap-2 px-4"
                                onClick={() => {
                                    sourceResumePosition.current = Math.max(sourceResumePosition.current, currentTime || readPlaybackCheckpoint());
                                    userPausedEntryRef.current = null;
                                    compatibilityAttempted.current = false;
                                    setStreamRetry(Date.now());
                                    setIsLoading(true);
                                    setError(null);
                                }}><RotateCw aria-hidden="true" className="h-4 w-4" />تلاش دوباره</button>
                            <div className="mt-2 flex flex-wrap justify-center gap-x-3 text-xs">
                                <button type="button" className="inline-flex min-h-9 items-center gap-1 text-dark-300 hover:text-white" onClick={downloadCurrentFile}><Download aria-hidden="true" className="h-4 w-4" />دانلود</button>
                                <button type="button" className="inline-flex min-h-9 items-center gap-1 text-dark-300 hover:text-white"
                                    onClick={async () => {
                                        try { await navigator.clipboard.writeText(externalUrl); addToast('پیوند کپی شد.'); }
                                        catch { addToast('کپی پیوند انجام نشد.', 'error'); }
                                    }}><Copy aria-hidden="true" className="h-4 w-4" />کپی پیوند</button>
                                {!inline && <button type="button" className="min-h-9 px-1 text-dark-300 hover:text-white" onClick={onClose}>بستن</button>}
                            </div>
                        </>}
                        {!inline && (error === 'missing' || error === 'signIn' || error === 'forbidden') &&
                            <button type="button" className="btn-secondary mt-3 min-h-10 px-4" onClick={onClose}>بستن</button>}
                    </section>
                ) : (
                    <>
                        {MediaElement}
                        {portrait && ([-1,1] as const).map(step=>{
                            const item=playQueue[neighbors[step]];
                            if (!item) return null;
                            const url=item.thumbnail_url;
                            return <div key={step} aria-hidden="true" className="portrait-preview" style={{transform:`translateY(${step*100}%)`}}>
                                <Film size={42}/>
                                {url&&<img src={getAbsoluteUrl(`${url}${url.includes('?')?'&':'?'}token=${encodeURIComponent(token||'')}`)} alt="" onError={event=>event.currentTarget.removeAttribute('src')}/>}
                            </div>;
                        })}

                        {/* Loading Spinner */}
                        {isLoading && showLoadingStatus && !error && !isMinimized && isVideo && !audioOnly && !videoHidden && (
                            <div data-player-loading className="pointer-events-none absolute inset-0 z-20 bg-black/20">
                                <div data-player-loading-spinner aria-label="در حال بارگذاری ویدیو" role="status"><span/><span/><span/><span/>{compatibilityMessage&&<i className="absolute bottom-1 left-2 right-2 h-0.5 overflow-hidden rounded-full bg-white/10"><i className="block h-full bg-primary-400 transition-[width]" style={{width:`${compatibilityProgress}%`}}/></i>}</div>
                            </div>
                        )}
                        {skipFeedback && !isMinimized && (
                            <div className={`pointer-events-none absolute top-1/2 z-40 -translate-y-1/2 rounded-xl border border-white/10 dark-media-overlay bg-black/70 px-3 py-2 text-sm font-bold text-white shadow-xl backdrop-blur-md ${skipFeedback === 'forward' ? 'right-[18%]' : 'left-[18%]'}`}>
                                {skipFeedback === 'forward' ? '+۱۰ ثانیه' : '−۱۰ ثانیه'}
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Minimized Controls */}
            {isMinimized && miniPlayerMode === 'badge' && (
                <div dir="ltr" className="relative z-10 flex h-full w-full items-stretch">
                    <div dir="rtl" className="relative flex h-full w-[8.75rem] shrink-0 items-center justify-center gap-1.5 p-1">
                        <button onClick={restoreFromMinimized} className="h-11 w-11 shrink-0 overflow-hidden rounded-full border border-white/10 bg-dark-800 shadow-inner" title="بازکردن پخش‌کننده" aria-label="بازکردن پخش‌کننده">
                            {authorizedThumbnailUrl && !thumbnailFailed ? <CoverImage src={authorizedThumbnailUrl} alt="" className="h-full w-full object-cover" onError={() => setThumbnailFailed(true)} /> : <span className="flex h-full w-full items-center justify-center text-lg">{isVideo ? <Film size={19}/> : <Music2 size={19}/>}</span>}
                        </button>
                        <button onClick={togglePlay} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-600 text-white shadow-lg shadow-primary-500/20 transition hover:bg-primary-500" title={isPlaying ? 'مکث' : 'پخش'} aria-label={isPlaying ? 'مکث' : 'پخش'}>
                            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                        </button>
                        <button onClick={() => setMiniPlayerMode('bar')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-dark-300 transition hover:bg-white/10 hover:text-white" title="نمایش نوار پخش پایین" aria-label="نمایش نوار پخش پایین">
                            <PanelBottomOpen className="h-4 w-4" />
                        </button>
                        <button onClick={onClose} className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full border border-white/15 bg-dark-950 text-dark-300 shadow-lg transition hover:text-red-300" title="بستن پخش" aria-label="بستن پخش"><X className="h-3 w-3" /></button>
                        <div dir="ltr" className="absolute bottom-0 left-2 right-2 h-0.5 overflow-hidden rounded-full bg-dark-700"><div className="h-full bg-primary-500" style={{ width: `${progressPercent}%` }} /></div>
                    </div>
                    {minimizedReader && (
                        <div dir="rtl" className="relative flex h-full w-[8.5rem] shrink-0 items-center border-l border-white/10 p-1">
                            <button onClick={onRestoreReader} className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-full text-right transition hover:bg-white/[.05]" title="بازکردن متن">
                                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/10 bg-blue-500/15 text-blue-300"><FileText className="h-5 w-5" /></span>
                                <strong dir="auto" className="min-w-0 flex-1 truncate text-start text-[11px]">{minimizedReader.file_name}</strong>
                                <Maximize className="ml-1 h-4 w-4 shrink-0 text-dark-300" />
                            </button>
                            <button onClick={onCloseReader} className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full border border-white/15 bg-dark-950 text-dark-300 shadow-lg transition hover:text-red-300" title="بستن متن" aria-label="بستن متن"><X className="h-3 w-3" /></button>
                        </div>
                    )}
                </div>
            )}

            {isMinimized && miniPlayerMode === 'bar' && (
                <div dir="rtl" className="mini-bar-content relative z-10 mx-auto flex h-full w-full max-w-7xl items-center gap-2 px-2.5 sm:gap-4 sm:px-4">
                    <button onClick={restoreFromMinimized} className="mini-bar-media flex min-w-0 flex-1 items-center gap-2 text-right sm:max-w-sm" title="بازکردن پخش‌کننده">
                        <span className="h-11 w-11 shrink-0 overflow-hidden rounded-xl border border-white/10 bg-dark-800">
                            {authorizedThumbnailUrl && !thumbnailFailed ? <CoverImage src={authorizedThumbnailUrl} alt="" className="h-full w-full object-cover" onError={() => setThumbnailFailed(true)} /> : <span className="flex h-full w-full items-center justify-center text-lg">{isVideo ? <Film size={19}/> : <Music2 size={19}/>}</span>}
                        </span>
                        <span className="min-w-0"><strong dir="auto" className="block truncate text-right text-xs text-dark-100 sm:text-sm">{cleanFileName}</strong><small dir="ltr" className="font-player mt-0.5 block truncate text-right text-[10px] tabular-nums text-dark-300 sm:text-xs">{formatPersianMetaTime(safeCurrentTime)} / {formatPersianMetaTime(safeDuration)}</small></span>
                    </button>
                    <div dir="ltr" className="mini-bar-transport flex shrink-0 items-center gap-0.5 sm:gap-1">
                        <button onClick={playPrevious} className="btn-icon flex h-8 w-8" title="قبلی" aria-label="قبلی"><SkipBack className="h-4 w-4" /></button>
                        <button onClick={togglePlay} className="flex h-10 w-10 items-center justify-center rounded-full bg-primary-600 text-white shadow-lg shadow-primary-500/20 hover:bg-primary-500" title={isPlaying ? 'مکث' : 'پخش'}>{isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}</button>
                        <button onClick={playNext} className="btn-icon flex h-8 w-8" title="بعدی" aria-label="بعدی"><SkipForward className="h-4 w-4" /></button>
                    </div>
                    <div className="mini-bar-actions flex shrink-0 items-center gap-2 sm:gap-3">
                    <div id="komod-transfer-dock" className="flex max-w-[6.5rem] shrink-0 items-center gap-1 overflow-hidden" aria-label="وضعیت انتقال‌ها" />
                    {minimizedReader && (
                        <div className="relative flex shrink-0 items-center border-r border-white/10 pr-2">
                            <button onClick={onRestoreReader} className="flex h-10 max-w-36 items-center gap-1.5 rounded-xl px-1.5 text-blue-200 transition hover:bg-white/[.05]" title="بازکردن متن"><FileText className="h-5 w-5 shrink-0" /><span dir="auto" className="hidden max-w-20 truncate text-xs sm:block">{minimizedReader.file_name}</span></button>
                            <button onClick={onCloseReader} className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-white/15 bg-dark-950 text-dark-300 shadow-lg hover:text-red-300" title="بستن متن" aria-label="بستن متن"><X className="h-2.5 w-2.5" /></button>
                        </div>
                    )}
                    <div className="flex shrink-0 items-center gap-0.5">
                        <button onClick={() => setMiniPlayerMode('badge')} className="btn-icon h-8 w-8" title="جمع‌کردن به نشان کوچک" aria-label="جمع‌کردن به نشان کوچک"><PanelBottomClose className="h-4 w-4" /></button>
                        <button onClick={onClose} className="btn-icon h-8 w-8 hover:text-red-300" title="بستن پخش" aria-label="بستن پخش"><X className="h-4 w-4" /></button>
                    </div>
                    </div>
                </div>
            )}
            {isMinimized && miniPlayerMode === 'bar' && <div dir="ltr" className="pointer-events-none absolute inset-x-3 bottom-0 z-20 h-[3px] overflow-hidden rounded-full bg-dark-700"><div className="h-full bg-primary-500" style={{ width: `${progressPercent}%` }} /></div>}

            {openPanel && openPanel !== 'caption' && !isMinimized && <div className="komod-panel-shade" aria-hidden="true" />}

            {!error && !isMinimized && (
                <div data-player-surface className={`komod-player-surface ${isVideo && !showControls && !controlsLocked && !audioOnly && !videoHidden && !showQueue && !playlistTarget && !showMoreMenu && !showSpeedMenu && !showSleepMenu && !showVolumePopover ? 'komod-overlays-hidden' : ''}`} dir="rtl">
                    {portrait ? <div className="portrait-video">
                        {!controlsLocked && <>
                            <PortraitGestures key={playbackEntryKey} video={videoRef} speed={playbackSpeed}
                                playing={isPlaying} loading={isLoading} blocked={Boolean(openPanel)}
                                toggle={togglePlay} navigate={navigateVideo} available={step=>neighbors[step]>=0}/>
                            {!isPlaying && !isLoading && <button type="button" className="portrait-mute" onClick={toggleMute}
                                aria-label={isMuted||!volume?'وصل صدا':'قطع صدا'}>{volumeIcon}</button>}
                            <header>
                                {!inline && closeButton}
                                {queueLength > 1 && counter}
                                {!inline && minimizeButton}
                            </header>
                            <div className="portrait-actions">
                                {queueButton}
                                <button type="button" className="icon-btn" onClick={()=>void toggleFullscreen(true)} aria-label="چرخش صفحه" title="چرخش صفحه"><ScreenRotationIcon/></button>
                                {fullscreenButton}{lockButton}{moreButton(true)}
                            </div>
                            <footer>
                                <VideoCaption title={cleanFileName} text={caption} onOpen={() => setShowCaption(true)}/>
                                {progress}
                            </footer>
                        </>}
                    </div> : isVideo ? <div className="video-layout">
                        <header className="video-header komod-hide-when-locked">
                            <div className="video-header-row1">
                                {!inline && closeButton}
                                {caption ? <button className="video-title-text" dir="auto" title={cleanFileName} aria-label="نمایش توضیحات ویدیو"
                                    aria-haspopup="dialog" onClick={() => setShowCaption(true)}>{cleanFileName}</button>
                                    : <h2 className="video-title-text" dir="auto" title={cleanFileName}>{cleanFileName}</h2>}
                                {landscapeRequested && <button type="button" className="icon-btn" aria-label="بازگشت به نمای عمودی" onClick={() => void toggleFullscreen()}><ScreenRotationIcon/></button>}
                                <div className="video-counter-far-left">{counter}</div>
                                {!inline && minimizeButton}
                            </div>
                            <div className="video-header-row2-portrait">{counter}</div>
                        </header>
                        <div className="video-canvas-wrap">
                            {(audioOnly || videoHidden) && <div className="audio-only-stage">
                                <span className="audio-only-orb"><Headphones /></span>
                                {eq}
                                <p>فقط صدا</p>
                            </div>}
                            <div className="video-rotate-corner komod-hide-when-locked">
                                <button type="button" className="icon-btn" onClick={() => void toggleFullscreen(true)}
                                    aria-label={fullscreenActive ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'}>{fullscreenActive ? <Minimize /> : <Maximize />}</button>
                            </div>
                        </div>
                        <div className="video-bottom">
                            <div className="komod-video-hud-anchor">
                                <div className={`glass-hud video-hud-box ${controlsLocked ? 'locked-transparent' : ''}`}>
                                    {progress}
                                    <div className="video-controls-row-wrap">
                                        <div className="video-dock-grid komod-hide-when-locked">
                                            <div className="video-dock-right">
                                                {moreButton()}{fullscreenButton}
                                                {pipButton && <span className="video-desktop-only">{pipButton}</span>}
                                                {speedButton()}
                                            </div>
                                            {transport}
                                            <div className="video-dock-left dock-left-relative">
                                                <span className="video-desktop-only">{playlistButton}</span>{pipButton && <span className="video-landscape-action">{pipButton}</span>}
                                                <span className="video-landscape-lock">{lockButton}</span>{queueButton}{volumeButton}{volumeBar}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                                {!bottomSheet && popover}
                            </div>
                            <div className="video-mobile-util-row komod-hide-when-locked">
                                {queueButton}{pipButton}{speedButton(true)}{lockButton}{moreButton(true)}
                            </div>
                        </div>
                    </div> : <div className="audio-layout">
                        <header className="audio-header komod-hide-when-locked">
                            <div className="audio-header-right">{!inline && closeButton}
                                {caption && <button type="button" className="icon-btn" data-player-panel-trigger="caption"
                                    aria-haspopup="dialog" aria-label="نمایش توضیحات آهنگ" title="توضیحات آهنگ"
                                    onClick={()=>setShowCaption(true)}><FileText/></button>}<span className="audio-desktop-timer">{sleepButton}</span></div>
                            <div className="audio-header-center">{counter}</div>
                            <div className="audio-header-left"><span className="audio-counter-by-minimize">{counter}</span>{!inline && minimizeButton}</div>
                        </header>
                        <div className="audio-body">
                            <div className="audio-cover-stage">
                                <div data-player-cover className="audio-cover"
                                    onPointerDown={event=>{
                                        if (!event.isPrimary || event.button!==0 || controlsLocked || openPanel || playQueue.length<2) return;
                                        event.currentTarget.setPointerCapture(event.pointerId);
                                        coverSwipe.current={id:event.pointerId,x:event.clientX,y:event.clientY,entry:playbackEntryKey};
                                    }}
                                    onPointerMove={event=>{
                                        const start=coverSwipe.current;
                                        if(start?.id!==event.pointerId) return;
                                        const offset=Math.max(-36,Math.min(36,(event.clientX-start.x)*.35));
                                        event.currentTarget.style.setProperty('--cover-shift',`${offset}px`);
                                    }}
                                    onLostPointerCapture={event=>{
                                        if(coverSwipe.current?.id===event.pointerId) coverSwipe.current=null;
                                        event.currentTarget.style.removeProperty('--cover-shift');
                                    }}
                                    onPointerUp={event=>{
                                        const start=coverSwipe.current;
                                        if(start?.id!==event.pointerId) return;
                                        coverSwipe.current=null;
                                        event.currentTarget.style.removeProperty('--cover-shift');
                                        const dx=event.clientX-start.x, dy=event.clientY-start.y;
                                        if(Math.hypot(dx,dy)<12) return;
                                        event.stopPropagation();
                                        if(controlsLocked || openPanel || start.entry!==playbackEntryKey || playQueue.length<2) return;
                                        if(Math.abs(dx)<40 || Math.abs(dx)<1.4*Math.abs(dy)) return;
                                        if(singleTapTimeout.current) clearTimeout(singleTapTimeout.current);
                                        lastTap.current=null;
                                        if(dx<0) playNext(); else playPrevious();
                                    }}>
                                    <div data-player-cover-art className="komod-cover-art">
                                        {authorizedThumbnailUrl && !thumbnailFailed
                                            ? <CoverImage draggable={false} src={authorizedThumbnailUrl} alt="" onError={() => setThumbnailFailed(true)} />
                                            : <span className="audio-vinyl" aria-hidden="true"/>}
                                    </div>
                                </div>
                            </div>
                            <div className="audio-controls-col">
                                <div data-player-track-info>
                                    <div className="audio-meta">{eq}<h2 className="audio-title" dir="auto" title={cleanFileName}>{cleanFileName}</h2>
                                        {playlistName && <span className="audio-source" dir="auto">{playlistName}</span>}
                                    </div>
                                </div>
                                <div className="audio-mobile-util-row komod-hide-when-locked" data-player-audio-actions>
                                    {queueButton}<span className="komod-portrait-action">{playlistButton}</span>{speedButton(true)}{sleepButton}{lockButton}{moreButton(true)}
                                </div>
                                <div className="audio-progress-box">{progress}</div>
                                <div className="audio-dock-wrap">
                                    <div className={`glass-dock audio-dock ${controlsLocked ? 'locked-transparent' : ''}`}>
                                        <div className="audio-dock-right komod-hide-when-locked">{moreButton()}{playlistButton}{speedButton()}</div>
                                        <div className="komod-hide-when-locked">{transport}</div>
                                        <div className="audio-dock-left dock-left-relative komod-hide-when-locked">{queueButton}{volumeButton}{volumeBar}</div>
                                    </div>
                                    {!bottomSheet && popover}
                                </div>
                            </div>
                        </div>
                    </div>}
                    {bottomSheet && popover}
                    {unlock}
                </div>
            )}

            {!isMinimized && openPanel === 'caption' && caption && <VideoCaptionSheet
                label={isVideo?'توضیحات ویدیو':'توضیحات آهنگ'} title={cleanFileName} text={caption} onClose={() => setShowCaption(false)} />}
            {!isMinimized && playlistTarget && (
                <div className="komod-queue-overlay absolute inset-0 z-[100]" onPointerUp={event => event.stopPropagation()}>
                    <section dir="rtl" data-player-panel="playlist" role="dialog" aria-label="افزودن به پلی‌لیست" className="komod-queue-panel flex flex-col overflow-hidden border border-white/10 bg-dark-950" onClick={event => event.stopPropagation()}>
                        <header className="flex shrink-0 items-center gap-2.5 border-b border-white/[.08] px-4 py-3">
                            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary-500/15 text-primary-200"><ListPlus className="h-5 w-5" /></span>
                            <h2 className="min-w-0 flex-1 text-sm font-bold">افزودن به پلی‌لیست</h2>
                            <button className="btn-icon" aria-label="بستن افزودن به پلی‌لیست" onClick={() => setPlaylistTarget(null)}><X className="h-5 w-5" /></button>
                        </header>
                        <AddToPlaylistContent files={[playlistTarget]} onClose={() => setPlaylistTarget(null)} />
                    </section>
                </div>
            )}

            {!isMinimized && showQueue && (
                <div className="komod-queue-overlay absolute inset-0 z-[100]" onPointerUp={event=>event.stopPropagation()}>
                    <section dir="rtl" data-player-panel="queue" aria-label="صف پخش" className="komod-queue-panel flex max-h-[84dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[2rem] border border-white/10 bg-dark-950 shadow-2xl sm:rounded-3xl" onClick={event => event.stopPropagation()}>
                        <header className="border-b border-white/[.08] px-4 py-4">
                            <div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-500/15 text-primary-200"><ListMusic className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="font-bold">{showHistory?'تاریخچه پخش':showRecommendations?'پیشنهاد بعدی':'صف پخش'}</h2><p className="mt-0.5 text-xs text-dark-400">{showHistory?`${historyItems.length.toLocaleString('fa-IR')} مورد اخیر`:showRecommendations?`${recommendations.length.toLocaleString('fa-IR')} پیشنهاد`:`${Math.max(0, playQueue.length-queueIndex-1).toLocaleString('fa-IR')} مورد در ادامه`}</p></div><button className="btn-icon" onClick={()=>setShowQueue(false)} aria-label="بستن صف"><X className="h-5 w-5"/></button></div>
                            <div className="mt-3 flex items-center gap-1.5 text-xs">
                                <button type="button" data-contextual-tooltip title="صف پخش" aria-label="صف پخش" onClick={()=>{setShowHistory(false);setShowRecommendations(false)}} className={`btn-icon h-9 w-9 shrink-0 ${!showHistory&&!showRecommendations?'text-primary-200':'text-dark-400'}`}><ListMusic className="h-4 w-4"/></button>
                                <button type="button" data-contextual-tooltip title="پیشنهادهای پخش" aria-label="پیشنهادهای پخش" onClick={()=>{setShowHistory(false);void loadRecommendations()}} className={`btn-icon h-9 w-9 shrink-0 ${showRecommendations?'text-primary-200':'text-dark-400'}`}><ListPlus className="h-4 w-4"/></button>
                                <button type="button" data-contextual-tooltip title="تاریخچه پخش" aria-label="تاریخچه پخش" onClick={()=>{setShowRecommendations(false);void loadHistory()}} className={`btn-icon h-9 w-9 shrink-0 ${showHistory?'text-primary-200':'text-dark-400'}`}><History className="h-4 w-4"/></button>
                                <button type="button" data-contextual-tooltip title={autoAdvance?'پخش پیوسته روشن؛ خاموش کردن':'پخش پیوسته خاموش؛ روشن کردن'} aria-label={autoAdvance?'خاموش کردن پخش پیوسته':'روشن کردن پخش پیوسته'} aria-pressed={autoAdvance} onClick={()=>setAutoAdvance(!autoAdvance)} className={`btn-icon h-9 w-9 shrink-0 ${autoAdvance?'text-primary-200':'text-dark-400'}`}><ListEnd className="h-4 w-4"/></button>
                                <button type="button" data-contextual-tooltip title="معکوس کردن ترتیب صف" aria-label="معکوس کردن ترتیب صف" onClick={reverseQueue} className="btn-icon h-9 w-9 shrink-0"><ArrowUpDown className="h-4 w-4"/></button>
                                <button type="button" data-contextual-tooltip title="ذخیره صف به‌عنوان پلی‌لیست" aria-label="ذخیره صف به‌عنوان پلی‌لیست" onClick={()=>setShowQueueSave(value=>!value)} className="btn-icon h-9 w-9 shrink-0"><Save className="h-4 w-4"/></button>
                            </div>
                        </header>
                        {showQueueSave&&<div className="flex gap-2 border-b border-white/[.07] p-3"><input autoFocus value={queueName} onChange={event=>setQueueName(event.target.value)} onKeyDown={event=>{if(event.key==='Enter')void saveNamedQueue()}} className="input min-w-0 flex-1 text-sm" placeholder="نام این صف"/><button disabled={!queueName.trim()||createPlaylist.isPending||addPlaylistItems.isPending} onClick={()=>void saveNamedQueue()} className="btn-primary shrink-0 px-4 text-xs disabled:opacity-40">ذخیره</button></div>}
                        {showHistory?<div className="min-h-0 overflow-y-auto p-3">{historyItems.map((item,index)=><button key={item.id} onClick={()=>{useAppStore.getState().startQueue(historyItems,index);setShowHistory(false)}} className="mb-1.5 flex w-full items-center gap-3 rounded-2xl bg-white/[.025] p-3 text-right hover:bg-white/[.06]"><History className="h-4 w-4 shrink-0 text-dark-500"/><span dir="auto" className="min-w-0 flex-1 truncate text-sm">{item.file_name.replace(/\.[^.]+$/,'')}</span><span className="text-[10px] text-dark-500">{item.last_pos?`${Math.floor(item.last_pos/60).toLocaleString('fa-IR')} دقیقه`:''}</span></button>)}</div>:showRecommendations?<div className="min-h-0 overflow-y-auto p-3">{recommendations.map(item=><div key={item.id} className="mb-1.5 flex items-center gap-2 rounded-2xl bg-white/[.025] p-2"><button onClick={()=>useAppStore.getState().startQueue([item],0)} dir="auto" className="min-w-0 flex-1 truncate p-1 text-right text-sm">{item.file_name.replace(/\.[^.]+$/,'')}</button><button onClick={()=>{appendQueueItems([item]);setRecommendations(items=>items.filter(value=>value.id!==item.id))}} className="btn-icon h-9 w-9" title="افزودن به صف"><ListPlus className="h-4 w-4"/></button></div>)}</div>:<DndContext sensors={queueSensors} collisionDetection={closestCenter} onDragStart={({active})=>{const id=String(active.id);setActiveQueueId(id);queueDropTargetRef.current=id}} onDragCancel={()=>{setActiveQueueId(null);queueDropTargetRef.current=null}} onDragEnd={({active,over}:DragEndEvent)=>{if(over&&active.id!==over.id){const from=queueRows.findIndex(row=>row.id===String(active.id));const to=queueRows.findIndex(row=>row.id===String(over.id));if(from>=0&&to>=0)moveQueueItem(from,to)}setActiveQueueId(null);queueDropTargetRef.current=null}}>
                            <SortableContext items={queueRows.map(row=>row.id)} strategy={verticalListSortingStrategy}>
                                <div className="min-h-0 space-y-2 overflow-y-auto bg-dark-950 p-3 sm:p-4">{queueRows.map(({item,index,id})=><SortableQueueRow key={id} sortableId={id} item={item} index={index} currentIndex={queueIndex} onPlay={()=>{useAppStore.getState().playQueueItem(index);setShowQueue(false)}} onRemove={()=>removeQueueItem(index)}/>)}</div>
                            </SortableContext>
                            <DragOverlay dropAnimation={{duration:140,easing:'ease-out'}}>{activeQueueId&&<div className="flex min-h-14 w-[min(26rem,calc(100vw-2rem))] items-center gap-3 rounded-2xl border border-primary-400/30 bg-dark-800 px-3 shadow-2xl"><GripVertical className="h-4 w-4 text-primary-300"/><span dir="auto" className="truncate text-sm">{queueRows.find(row=>row.id===activeQueueId)?.item.file_name.replace(/\.[^.]+$/,'')}</span></div>}</DragOverlay>
                        </DndContext>}
                    </section>
                </div>
            )}

            </div>
        </div>
    );
}

function ScreenRotationIcon() {
    return <svg viewBox="0 0 24 24" aria-hidden="true" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="7.5" y="4" width="9" height="16" rx="2" transform="rotate(-45 12 12)" />
        <path d="M13 2a10 10 0 0 1 9 9m0-4v4h-4M11 22a10 10 0 0 1-9-9m0 4v-4h4"/>
    </svg>;
}

function SortableQueueRow({sortableId,item,index,currentIndex,onPlay,onRemove}:{sortableId:string;item:TelegramFile;index:number;currentIndex:number;onPlay:()=>void;onRemove:()=>void}) {
    const sortable=useSortable({id:sortableId});
    const current=index===currentIndex;
    return <article ref={sortable.setNodeRef} style={{transform:CSS.Transform.toString(sortable.transform),transition:sortable.transition}} className={`flex items-center gap-3 rounded-2xl border px-3 py-2.5 ${current?'border-primary-400/35 bg-primary-500/10':'border-white/[.08] bg-dark-900'} ${sortable.isDragging?'z-20 opacity-70 shadow-2xl':''}`}>
        <button {...sortable.attributes} {...sortable.listeners} className="flex h-10 w-7 shrink-0 touch-none items-center justify-center rounded-lg text-dark-400 hover:bg-white/[.06] hover:text-white" aria-label="جابه‌جایی در صف"><GripVertical className="h-4 w-4"/></button>
        <button onClick={onPlay} className="flex min-w-0 flex-1 items-center gap-3 text-right"><span className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-primary-500/15 text-primary-300">{item.file_type==='video'?<Film className="h-5 w-5"/>:<Headphones className="h-5 w-5"/>}{item.thumbnail_url&&<img src={`${item.thumbnail_url}${item.thumbnail_url.includes('?')?'&':'?'}token=${encodeURIComponent(localStorage.getItem('access_token')||'')}`} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" onError={event=>{event.currentTarget.style.display='none'}}/>}</span><span className="min-w-0"><span dir="auto" className="block truncate text-sm font-semibold">{item.file_name.replace(/\.[^.]+$/,'')}</span><span className="mt-1 block text-[11px] text-dark-400">{current?'در حال پخش':item.file_type==='video'?'ویدیو':'آهنگ'}</span></span></button>
        {!current&&<button onClick={onRemove} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-dark-400 hover:bg-red-500/10 hover:text-red-300" title="حذف موقت از صف"><Trash2 className="h-4 w-4"/></button>}
    </article>;
}
