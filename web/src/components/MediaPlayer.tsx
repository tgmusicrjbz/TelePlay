/**
 * MediaPlayer - full screen video/audio player
 */
import { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { X, Repeat, Repeat1, SlidersHorizontal, Play, Pause, Volume2, VolumeX, Maximize, Minimize, SkipBack, SkipForward, Download, AlertTriangle, ArrowUpDown, Copy, Gauge, ChevronDown, Repeat2, Shuffle, Headphones, RotateCcw, RotateCw, Clock3, ListPlus, ListMusic, GripVertical, Trash2, RectangleHorizontal, Smartphone, MonitorSmartphone, Film, LockKeyhole, UnlockKeyhole, MoreHorizontal, Save, History, EyeOff, ListEnd, FileText, PanelBottomOpen, PanelBottomClose } from 'lucide-react';
import AudioWaveform from './AudioWaveform';
import { TelegramFile, useUpdateProgress, useFile, api, useCreatePlaylist, useAddPlaylistItems, useDeleteFile, useRemovePlaylistItem } from '../lib/api';
import { useAppStore } from '../lib/store';
import { closestCenter, DndContext, DragEndEvent, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { getOfflineMedia } from '../lib/offline';
import { useShallow } from 'zustand/react/shallow';
import { withoutFileExtension } from '../lib/fileNames';
import { useQueryClient } from '@tanstack/react-query';
import { downloadFileToDevice } from '../lib/deviceDownload';

const PLAYBACK_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4] as const;
const playbackSpeedLabel = (speed: number) => `${speed === 1 ? '1.0' : speed}x`;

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
    const { playQueue, queueIndex, queueSource, repeatMode, autoAdvance, playNext, playPrevious, shuffleQueue, reverseQueue, removeQueueItem, moveQueueItem, appendQueueItems, setRepeatMode, setAutoAdvance, setPlaylistFile, addToast } = useAppStore(useShallow(state=>({playQueue:state.playQueue,queueIndex:state.queueIndex,queueSource:state.queueSource,repeatMode:state.repeatMode,autoAdvance:state.autoAdvance,playNext:state.playNext,playPrevious:state.playPrevious,shuffleQueue:state.shuffleQueue,reverseQueue:state.reverseQueue,removeQueueItem:state.removeQueueItem,moveQueueItem:state.moveQueueItem,appendQueueItems:state.appendQueueItems,setRepeatMode:state.setRepeatMode,setAutoAdvance:state.setAutoAdvance,setPlaylistFile:state.setPlaylistFile,addToast:state.addToast})));
    const videoRef = useRef<HTMLVideoElement>(null);
    const playlistEntry = file as TelegramFile & { _playlistId?: number; _playlistItemId?: number };
    const playbackEntryKey = (file as TelegramFile & { _queueEntryId?: string })._queueEntryId || `file-${file.id}`;
    const playbackSourceKey = `${file.id}:${file.stream_url}`;
    const playbackCheckpointKey = `komod-playback-position:${localStorage.getItem('komod-current-account') || 'guest'}:${file.id}`;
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
        return PLAYBACK_SPEEDS.includes(saved as typeof PLAYBACK_SPEEDS[number]) ? saved : 1;
    });
    const [isLoading, setIsLoading] = useState(true);
    const [showLoadingStatus,setShowLoadingStatus]=useState(false);
    useEffect(()=>{if(!isLoading){setShowLoadingStatus(false);return}const timer=window.setTimeout(()=>setShowLoadingStatus(true),450);return()=>window.clearTimeout(timer)},[isLoading]);
    const [error, setError] = useState<string | null>(null);
    const [missingFromStorage, setMissingFromStorage] = useState(false);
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
    const [audioOnly, setAudioOnly] = useState(false);
    const [videoHidden, setVideoHidden] = useState(false);
    const [audioVariantUrl, setAudioVariantUrl] = useState<string|null>(file.audio_stream_url || null);
    const [preparingAudio, setPreparingAudio] = useState(false);
    const [compatibleVideoUrl, setCompatibleVideoUrl] = useState<string|null>(file.compatible_video_stream_url || null);
    const [compatibilityMessage, setCompatibilityMessage] = useState<string|null>(null);
    const [compatibilityProgress, setCompatibilityProgress] = useState(0);
    const compatibilityAttempted = useRef(false);
    const audioSwitchPosition = useRef<number|null>(null);
    const [videoOrientation, setVideoOrientation] = useState<'auto' | 'portrait' | 'landscape'>('auto');
    const [controlsLocked, setControlsLocked] = useState(false);
    const [skipFeedback, setSkipFeedback] = useState<'backward' | 'forward' | null>(null);
    const [thumbnailFailed, setThumbnailFailed] = useState(false);
    const [showQueue, setShowQueue] = useState(false);
    const [showHistory, setShowHistory] = useState(false);
    const [historyItems, setHistoryItems] = useState<TelegramFile[]>([]);
    const [queueName, setQueueName] = useState('');
    const [showQueueSave, setShowQueueSave] = useState(false);
    const [recommendations, setRecommendations] = useState<TelegramFile[]>([]);
    const [showRecommendations, setShowRecommendations] = useState(false);
    const createPlaylist = useCreatePlaylist();
    const addPlaylistItems = useAddPlaylistItems();
    const [showTools, setShowTools] = useState(false);
    const [showMoreMenu, setShowMoreMenu] = useState(false);
    useEffect(() => {setShowTools(false)}, [file.id, isMinimized]);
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
        const syncFullscreen = () => setIsFullscreen(document.fullscreenElement === containerRef.current);
        document.addEventListener('fullscreenchange', syncFullscreen);
        return () => document.removeEventListener('fullscreenchange', syncFullscreen);
    }, []);
    useEffect(()=>{setAudioOnly(false);setVideoHidden(false);setAudioVariantUrl(file.audio_stream_url||null);setCompatibleVideoUrl(file.compatible_video_stream_url||null);setCompatibilityMessage(null);setCompatibilityProgress(0);compatibilityAttempted.current=false;},[file.id,file.audio_stream_url,file.compatible_video_stream_url]);
    useEffect(()=>{
        let disposed=false; let settled=false; let objectUrl:string|null=null;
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
    },[file.id,file.stream_url,playbackSourceKey]);

    // Fetch fresh file details to get latest progress
    const { data: extendedFile } = useFile(file.id);
    const { mutate: updateProgress } = useUpdateProgress();

    const isVideo = file.file_type === 'video';
    const hasQueue = playQueue.length > 0;
    const showTrackCounter = hasQueue;
    const RepeatIcon = repeatMode === 'one' ? Repeat1 : repeatMode === 'all' ? Repeat2 : Repeat;
    const canShuffle = playQueue.length > 1;
    const shuffleAndContinue = () => {
        if (playQueue.length < 2) return;
        shuffleQueue();
        addToast(playQueue.length > 2 ? 'ادامهٔ صف تصادفی شد و پخش پیوسته روشن است.' : 'پخش پیوسته برای مورد بعدی روشن شد.', 'info');
    };
    const toggleAudioOnly = async () => {
        if (preparingAudio) return;
        setShowMoreMenu(false);
        audioSwitchPosition.current = videoRef.current?.currentTime || 0;
        if (audioOnly) { setAudioOnly(false); setVideoHidden(false); return; }
        if (audioVariantUrl) { setAudioOnly(true); setVideoHidden(false); return; }
        setPreparingAudio(true);
        setVideoHidden(true);
        try {
            const {data}=await api.post(`/stream/${file.id}/audio-variant`);
            setAudioVariantUrl(data.stream_url); setAudioOnly(true); setVideoHidden(false);
        } catch(error:any) {
            audioSwitchPosition.current=null;
            setVideoHidden(false);
            addToast(error?.response?.data?.detail||'ساخت نسخه صوتی انجام نشد.','error');
        } finally { setPreparingAudio(false); }
    };
    const prepareCompatibleVideo = useCallback(async () => {
        if (!isVideo || compatibilityAttempted.current || offlineStreamUrl) return;
        compatibilityAttempted.current = true;
        const resumeAt = videoRef.current?.currentTime || currentTime || 0;
        setError(null); setIsLoading(true); setCompatibilityMessage('در حال آماده‌سازی نسخه سازگار…'); setCompatibilityProgress(3);
        try {
            let {data} = await api.post<{state:string;progress:number;message:string;stream_url?:string}>(`/stream/${file.id}/compatible-video`);
            for (let attempt=0; attempt<400 && data.state!=='done' && data.state!=='error'; attempt+=1) {
                setCompatibilityMessage(data.message || 'در حال آماده‌سازی نسخه سازگار…');
                setCompatibilityProgress(Math.max(3, Math.min(96, Number(data.progress) || 0)));
                await new Promise(resolve=>window.setTimeout(resolve,3000));
                data=(await api.get<typeof data>(`/stream/${file.id}/compatible-video/status`)).data;
            }
            if (data.state!=='done'||!data.stream_url) throw new Error(data.message||'آماده‌سازی نسخه سازگار انجام نشد.');
            setCompatibleVideoUrl(data.stream_url); setCompatibilityMessage(null); setCompatibilityProgress(100); setError(null);
            window.setTimeout(()=>{if(videoRef.current){videoRef.current.currentTime=resumeAt;void videoRef.current.play().catch(()=>undefined)}},180);
        } catch(error:any) {
            compatibilityAttempted.current=false;
            setCompatibilityMessage(null); setCompatibilityProgress(0); setIsLoading(false);
            setError(error?.response?.data?.detail||error?.message||'آماده‌سازی نسخه سازگار انجام نشد.');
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
            .catch((error:any)=>addToast(error?.response?.data?.detail||'حذف فایل انجام نشد.','error'));
    };
    const removeCurrentPlaylistItem = () => {
        const id=playlistEntry._playlistId, itemId=playlistEntry._playlistItemId;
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
        void removePlaylistItem.mutateAsync({id,itemId}).then(()=>addToast('از پلی‌لیست حذف شد.')).catch((error:any)=>addToast(error?.response?.data?.detail||'حذف از پلی‌لیست انجام نشد؛ صف را دوباره باز کن.','error'));
    };
    const saveNamedQueue = async () => {
        const name = queueName.trim();
        if (!name || !playQueue.length) return;
        try {
            const playlist = await createPlaylist.mutateAsync({name, description:'ذخیره‌شده از صف پخش'});
            await addPlaylistItems.mutateAsync({id:playlist.id,fileIds:playQueue.map(item=>item.id),allowDuplicates:true});
            setQueueName(''); setShowQueueSave(false);
            addToast('صف پخش به‌عنوان پلی‌لیست ذخیره شد 💾');
        } catch (error:any) { addToast(error?.response?.data?.detail || 'ذخیره صف انجام نشد.', 'error'); }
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
        if (!media || queueSource === 'playlist' || media.currentTime >= 1 || currentTime >= 1) return;
        const checkpoint=readPlaybackCheckpoint();
        const resumeAt=Math.max(checkpoint,Number(extendedFile?.last_pos||0));
        const knownDuration=Number(extendedFile?.duration||media.duration||0);
        if (resumeAt>0 && (!knownDuration || resumeAt<knownDuration*.95)) {
            media.currentTime=resumeAt;
            setCurrentTime(resumeAt);
        }
    }, [extendedFile,currentTime,readPlaybackCheckpoint,queueSource]);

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
    const saveProgress = useCallback(() => {
        if (videoRef.current && !error) {
            writePlaybackCheckpoint(videoRef.current.currentTime,true);
            updateProgress({
                fileId: file.id,
                position: Math.floor(videoRef.current.currentTime),
                duration: videoRef.current.duration
            });
        }
    }, [file.id, error, updateProgress,writePlaybackCheckpoint]);

    // Save on unmount
    useEffect(() => {
        return () => saveProgress();
    }, [saveProgress]);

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
            videoRef.current.muted = !isMuted;
            setIsMuted(!isMuted);
        }
    };

    const toggleFullscreen = async () => {
        if (!document.fullscreenElement) {
            try {
                await containerRef.current?.requestFullscreen();
                setIsFullscreen(document.fullscreenElement === containerRef.current);
            } catch {
                setIsFullscreen(false);
            }
        } else {
            await document.exitFullscreen();
        }
    };

    const setSpeed = (nextSpeed: number, closeMenu = true) => {
        setPlaybackSpeed(nextSpeed);
        localStorage.setItem('komod-playback-speed', String(nextSpeed));
        if (videoRef.current) {
            videoRef.current.playbackRate = nextSpeed;
        }
        if (closeMenu) setShowSpeedMenu(false);
    };

    const speedMenuContent = <div role="group" aria-label="تنظیم سرعت پخش" dir="ltr" className="w-56 max-w-[calc(100vw-1rem)] rounded-xl border border-white/10 dark-media-overlay bg-black/90 p-3 text-white shadow-xl shadow-black/50">
        <div className="flex items-center justify-between gap-3">
            <span className="text-lg font-bold tabular-nums text-primary-200">{playbackSpeedLabel(playbackSpeed)}</span>
            <button type="button" dir="rtl" disabled={playbackSpeed===1} onClick={()=>setSpeed(1,false)} className="rounded-lg px-2 py-1 font-sans text-xs font-medium text-dark-300 hover:bg-white/[.07] hover:text-white disabled:opacity-40">سرعت عادی</button>
        </div>
        <input type="range" min={0} max={PLAYBACK_SPEEDS.length-1} step={1} value={Math.max(0,PLAYBACK_SPEEDS.findIndex(speed=>speed===playbackSpeed))} onChange={event=>setSpeed(PLAYBACK_SPEEDS[Number(event.target.value)]??1,false)} aria-label="سرعت پخش" aria-valuetext={playbackSpeedLabel(playbackSpeed)} className="mt-3 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-primary-400 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-primary-300 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary-300"/>
        <div className="relative mt-1.5 h-4 text-[10px] tabular-nums text-dark-400"><span className="absolute left-0">0.25x</span><span className="absolute left-[30%] -translate-x-1/2">1x</span><span className="absolute right-0">4x</span></div>
    </div>;

    // Closing on click keeps the pressed control in place until pointer-up.
    useEffect(() => {
        if (!showSpeedMenu) return;
        const closeOutside = (event: MouseEvent) => {
            if (event.target instanceof Element && !event.target.closest('[data-player-speed-menu]')) setShowSpeedMenu(false);
        };
        document.addEventListener('click', closeOutside);
        return () => document.removeEventListener('click', closeOutside);
    }, [showSpeedMenu]);

    const toggleVideoOrientation = async () => {
        const next = videoOrientation === 'auto' ? 'landscape' : videoOrientation === 'landscape' ? 'portrait' : 'auto';
        const orientation = screen.orientation as ScreenOrientation & { lock?: (value: 'landscape' | 'portrait') => Promise<void>; unlock?: () => void };
        setVideoOrientation(next);
        try {
            if (next === 'auto') {
                orientation?.unlock?.();
                return;
            }
            const telegramApp = (window as Window & { Telegram?: { WebApp?: { requestFullscreen?: () => void } } }).Telegram?.WebApp;
            try { telegramApp?.requestFullscreen?.(); } catch { /* older Telegram clients */ }
            if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
                try { await containerRef.current.requestFullscreen(); } catch { /* Telegram WebView may reject DOM fullscreen */ }
            }
            await new Promise(resolve => setTimeout(resolve, 120));
            if (!orientation?.lock) throw new Error('orientation-lock-unavailable');
            await orientation.lock(next);
            setIsFullscreen(Boolean(document.fullscreenElement) || Boolean(telegramApp));
        } catch {
            setVideoOrientation('auto');
            addToast('قفل چرخش در این مرورگر پشتیبانی نمی‌شود؛ چرخش خودکار فعال ماند.', 'error');
        }
    };

    const lockControls = () => {
        setShowTools(false);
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
        setShowMoreMenu(false);
        setShowSleepMenu(false);
        setShowSpeedMenu(false);
        setShowVolumePopover(false);
        setShowQueue(false);
        setMinimized(true);
        const orientation = screen.orientation as ScreenOrientation & { unlock?: () => void };
        try { orientation?.unlock?.(); } catch { /* unsupported by this WebView */ }
        setVideoOrientation('auto');
        try { (window as Window & { Telegram?: { WebApp?: { exitFullscreen?: () => void } } }).Telegram?.WebApp?.exitFullscreen?.(); } catch { /* optional API */ }
        try {
            if (document.fullscreenElement) await document.exitFullscreen();
        } catch {
            // Some Telegram WebViews leave fullscreen themselves after orientation unlock.
        }
        setIsFullscreen(false);
    };

    useEffect(() => () => {
        const orientation = screen.orientation as ScreenOrientation & { unlock?: () => void };
        orientation?.unlock?.();
    }, []);

    const handleTimeUpdate = (event: React.SyntheticEvent<HTMLMediaElement>) => {
        if (event.currentTarget !== videoRef.current) return;
        if (videoRef.current) {
            const mediaDuration = Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0;
            const nextTime = Math.max(0, videoRef.current.currentTime || 0);
            setCurrentTime(mediaDuration > 0 ? Math.min(nextTime, mediaDuration) : nextTime);
            writePlaybackCheckpoint(nextTime);
        }
    };

    const downloadCurrentFile = () => {
        addToast('دانلود شروع شد؛ پیشرفت در مرکز انتقال‌ها نمایش داده می‌شود.','info');
        void downloadFileToDevice(file).then(
            mode=>addToast(mode==='browser'?'دانلود به مرورگر سپرده شد.':'دانلود کامل شد.'),
            reason=>{if(reason?.code!=='ERR_CANCELED')addToast(reason?.response?.data?.detail||'دانلود انجام نشد.','error')},
        );
    };

    const handleLoadedMetadata = (event: React.SyntheticEvent<HTMLMediaElement>) => {
        if (event.currentTarget !== videoRef.current) return;
        if (videoRef.current) {
            const nextDuration = Number.isFinite(videoRef.current.duration) ? Math.max(0, videoRef.current.duration) : 0;
            setDuration(nextDuration);
            setCurrentTime(current => nextDuration > 0 ? Math.min(current, nextDuration) : current);
            videoRef.current.playbackRate = playbackSpeed;
            const resumeKey = `komod-player-resume-${file.id}`;
            const resumeAt = Number(sessionStorage.getItem(resumeKey) || 0);
            // The pack viewer and the global minimized player are two mounts of
            // the same media, so either one may consume the hand-off position.
            if (queueSource !== 'playlist' && Number.isFinite(resumeAt) && resumeAt > 0) {
                videoRef.current.currentTime = nextDuration > 0 ? Math.min(resumeAt, Math.max(0, nextDuration - .1)) : resumeAt;
                setCurrentTime(videoRef.current.currentTime);
                sessionStorage.removeItem(resumeKey);
            }
            if (audioSwitchPosition.current !== null) {
                videoRef.current.currentTime = Math.min(audioSwitchPosition.current, Math.max(0, nextDuration - .1));
                setCurrentTime(videoRef.current.currentTime);
                audioSwitchPosition.current = null;
            }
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
        if (event.currentTarget !== videoRef.current) return;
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
        try { localStorage.removeItem(playbackCheckpointKey); } catch { /* storage may be unavailable */ }
        saveProgress();
        if (sleepMode === 'track') {
            setIsPlaying(false);
            setSleepMode('off');
            return;
        }
        if (sleepMode === 'end' && (!hasQueue || queueIndex >= playQueue.length - 1)) {
            setIsPlaying(false);
            setSleepMode('off');
            return;
        }
        if (repeatMode === 'one' && videoRef.current) {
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

    const handleError = () => {
        if (videoRef.current?.error) {
            sourceResumePosition.current=Math.max(sourceResumePosition.current,videoRef.current.currentTime||currentTime||readPlaybackCheckpoint());
            const code = videoRef.current.error.code;
            setIsLoading(false);
            void (async()=>{
                if (!offlineStreamUrl) {
                    try {
                        await api.get(`/files/${file.id}`);
                    } catch (requestError:any) {
                        if ([404,410].includes(requestError?.response?.status)) {
                            setMissingFromStorage(true);
                            setError('این فایل از کانال ذخیره‌سازی حذف شده و اکنون از فهرست کمد هم کنار گذاشته شد.');
                            queryClient.removeQueries({queryKey:['file',file.id]});
                            await Promise.all([
                                queryClient.invalidateQueries({queryKey:['files']}),
                                queryClient.invalidateQueries({queryKey:['all-files-picker']}),
                                queryClient.invalidateQueries({queryKey:['folders']}),
                                queryClient.invalidateQueries({queryKey:['folderTree']}),
                            ]);
                            return;
                        }
                    }
                }
                if (code === 2) {
                    setError('ارتباط با فایل قطع شد یا اینترنت پایدار نیست.');
                } else if (code === 3) {
                    if (isVideo && !compatibleVideoUrl && !offlineStreamUrl) { void prepareCompatibleVideo(); return; }
                    setError(`فایل دریافت شد، اما مرورگر نتوانست ${isVideo ? 'تصویر ویدیو' : 'صدای آن'} را رمزگشایی کند.`);
                } else if (code === 4) {
                    if (isVideo && !compatibleVideoUrl && !offlineStreamUrl) { void prepareCompatibleVideo(); return; }
                    setError(isVideo
                        ? 'مرورگر نتوانست این ویدیو را شروع کند. پسوند MP4 به‌تنهایی سازگاری را تضمین نمی‌کند و ممکن است کُدک تصویر یا صدا پشتیبانی نشود؛ یک‌بار تلاش دوباره یا دانلود فایل را امتحان کن.'
                        : 'مرورگر نتوانست این فایل صدا را شروع کند. ممکن است کُدک داخلی فایل پشتیبانی نشود؛ یک‌بار تلاش دوباره یا دانلود فایل را امتحان کن.');
                } else {
                    setError('پخش فایل متوقف شد؛ ممکن است اتصال یا دسترسی فایل موقتاً مشکل داشته باشد.');
                }
            })();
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

    const setSleepTimer = (mode: 'off' | '15' | '30' | '45' | '60' | 'track' | 'end') => {
        if (sleepTimeout.current) clearTimeout(sleepTimeout.current);
        setSleepMode(mode);
        setShowSleepMenu(false);
        setShowMoreMenu(false);
        if (mode === '15' || mode === '30' || mode === '45' || mode === '60') {
            sleepTimeout.current = setTimeout(() => {
                videoRef.current?.pause();
                setIsPlaying(false);
                setSleepMode('off');
            }, Number(mode) * 60 * 1000);
        }
    };

    const sleepMenuContent = <div role="menu" aria-label="تایمر خواب" dir="rtl" className="grid grid-cols-2 gap-1 p-1.5">
        {([['15','۱۵ دقیقه'],['30','۳۰ دقیقه'],['45','۴۵ دقیقه'],['60','۱ ساعت'],['track',isVideo?'پایان ویدیو':'پایان آهنگ'],['end','پایان صف']] as const).map(([mode,label])=><button type="button" role="menuitemradio" aria-checked={sleepMode===mode} key={mode} onClick={()=>setSleepTimer(mode)} className={`min-h-9 rounded-lg px-1.5 text-center text-[11px] transition ${sleepMode===mode?'bg-primary-500/25 font-bold text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`}>{label}</button>)}
        {sleepMode!=='off'&&<button type="button" role="menuitem" onClick={()=>setSleepTimer('off')} className="col-span-2 min-h-9 rounded-lg border-t border-white/10 text-xs text-red-300 hover:bg-red-500/10">لغو تایمر</button>}
    </div>;

    useEffect(() => {
        if (!showSleepMenu) return;
        const closeOutside = (event: MouseEvent) => {
            if (event.target instanceof Element && !event.target.closest('[data-player-sleep-menu]')) setShowSleepMenu(false);
        };
        document.addEventListener('click', closeOutside);
        return () => document.removeEventListener('click', closeOutside);
    }, [showSleepMenu]);

    useEffect(() => () => {
        if (sleepTimeout.current) clearTimeout(sleepTimeout.current);
    }, []);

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
            setVolume(vol);
            setIsMuted(vol === 0);
        }
    };

    // Keyboard controls
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && showTools) {e.preventDefault();setShowTools(false);return;}
            if (e.key === 'Escape' && (showVolumePopover || showSpeedMenu || showSleepMenu || showMoreMenu)) {e.preventDefault();setShowVolumePopover(false);setShowSpeedMenu(false);setShowSleepMenu(false);setShowMoreMenu(false);return;}
            const target = e.target as HTMLElement | null;
            if (target && (['INPUT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable)) return;
            if (error) return;

            switch (e.key) {
                case ' ':
                case 'k':
                    e.preventDefault();
                    togglePlay();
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
                    if (isFullscreen) {
                        document.exitFullscreen();
                    } else if (!isMinimized) {
                        // If full screen mode (not minimized), esc minimizes? or closes?
                        // Standard behavior: ESC closes modal.
                        // But for music we might want minimize.
                        // Let's stick to close on ESC for now, user can minimize via button.
                        onClose();
                    }
                    break;
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isFullscreen, onClose, error, isPlaying, isMinimized, showTools, showVolumePopover, showSpeedMenu, showSleepMenu, showMoreMenu]);

    const revealControls = useCallback(() => {
        if (controlsLocked) return;
        setShowControls(true);
        if (hideControlsTimeout.current) {
            clearTimeout(hideControlsTimeout.current);
        }
        // Music controls stay visible. Hiding transport controls on every tap is
        // useful for video, but makes an audio player feel broken.
        if (!isVideo) return;
        if (showTools || showVolumePopover || showSpeedMenu || showSleepMenu || showMoreMenu) return;
        hideControlsTimeout.current = setTimeout(() => {
            if (!isMinimized) {
                setShowControls(false);
                setShowSpeedMenu(false);
            }
        }, 3000);
    }, [controlsLocked, isMinimized, isVideo, showTools, showSleepMenu, showSpeedMenu, showMoreMenu, showVolumePopover]);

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
        if (controlsLocked) return;
        const target = event.target as HTMLElement;
        if (showTools && !target.closest('[data-player-tools], [data-player-tools-toggle], [data-player-queue-toggle]')) {
            setShowTools(false);
            revealControls();
            return;
        }
        if (showVolumePopover && !target.closest('[data-player-volume]')) {
            setShowVolumePopover(false);
            if (!target.closest('button, input, a, [role="menu"]')) return;
        }
        if (showMoreMenu && !target.closest('[data-player-more-menu]')) {
            setShowMoreMenu(false);
            revealControls();
            return;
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
        const side = event.clientX < bounds.left + bounds.width / 2 ? 'left' : 'right';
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
        if (lastPointerType.current === 'touch' || controlsLocked || (event.target as HTMLElement).closest('button, input, a, [role="menu"]')) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const position = (event.clientX - bounds.left) / bounds.width;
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
        endedEntryRef.current = null;
        setPublicUrl(null);
        sourceResumePosition.current=queueSource === 'playlist' ? 0 : readPlaybackCheckpoint();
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
    const safeCurrentTime = Number.isFinite(currentTime)
        ? Math.max(0, safeDuration > 0 ? Math.min(currentTime, safeDuration) : currentTime)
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
            loop={repeatMode === 'one' && sleepMode !== 'track'}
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
            loop={repeatMode === 'one' && sleepMode !== 'track'}
            preload={playbackSourceReady ? 'auto' : 'none'}
        />
    );

    // The compact player remains above the mobile navigation, but below menus and
    // modal sheets.  This keeps destructive/confirming actions fully tappable.
    const playerLayer = isMinimized ? 'z-[120]' : 'z-[240]';
    const compactMiniPlayer = isMinimized && miniPlayerMode === 'badge';
    const hasMinimizedReader = Boolean(minimizedReader);

    const classicVideoControls = isVideo ? <>
                    {/* Top bar */}
                    <div data-player-controls data-player-top className={`absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 to-transparent ${compactInline?'p-2':'p-3 sm:p-4'} ${isVideo ? 'overflow-hidden' : ''}`}>
                        <div className={`min-w-0 flex-1 ${inlineExpanded?'pl-24':''}`}>
                            {isVideo && <h3 dir="auto" className={`w-full truncate text-start font-medium text-white ${compactInline?'text-sm':'text-base sm:text-lg'}`} title={cleanFileName}>{cleanFileName}</h3>}
                        </div>
                        {!inline && <div className="flex shrink-0 items-center justify-end gap-1 sm:gap-2">
                             <button
                                onClick={() => void minimizePlayer()}
                                className="p-2 text-white hover:bg-white/20 rounded-full transition-colors"
                                title="کوچک‌نمایی"
                            >
                                <ChevronDown className="w-6 h-6" />
                            </button>
                            <button
                                onClick={onClose} aria-label="بستن پخش"
                                className="p-2 text-white hover:bg-white/20 rounded-full transition-colors"
                            >
                                <X className="w-6 h-6" />
                            </button>
                        </div>}
                    </div>
                    {showTrackCounter && <p data-track-counter dir="rtl" className="absolute left-1/2 top-16 z-50 -translate-x-1/2 whitespace-nowrap rounded-xl border border-white/15 bg-black/75 px-4 py-2 text-sm font-bold text-white shadow-xl backdrop-blur-md">ترک <span className="font-black text-primary-300">{queuePosition.toLocaleString('fa-IR')}</span> از <span className="font-black text-primary-300">{queueLength.toLocaleString('fa-IR')}</span></p>}

                    {/* Secondary tools stay away from the transport controls. */}
                    <div data-player-controls data-player-tools className={`absolute left-1/2 z-40 flex w-max max-w-[calc(100%-0.75rem)] -translate-x-1/2 flex-nowrap items-center justify-center gap-0.5 rounded-2xl border border-white/10 bg-black/45 shadow-xl backdrop-blur-md ${compactInline?'top-12 p-0.5':'top-28 p-1 sm:top-28 sm:gap-1 sm:p-1.5'}`}>
                        {isVideo && <div data-player-more-menu className="relative">
                            <button onClick={() => { setShowMoreMenu(open => !open); setShowSpeedMenu(false); setShowSleepMenu(false); }} className={`rounded-lg p-2 transition-all ${showMoreMenu || repeatMode !== 'off' || audioOnly || sleepMode !== 'off' ? 'bg-primary-500/25 text-primary-200' : 'text-white/80 hover:bg-white/10'}`} title="گزینه‌های بیشتر" aria-expanded={showMoreMenu}><MoreHorizontal className="h-5 w-5"/></button>
                            {showMoreMenu && <div role="menu" aria-label="گزینه‌های بیشتر ویدیو" dir="rtl" onPointerDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()} className="absolute left-0 top-[calc(100%+.45rem)] z-[110] box-border max-h-[min(60dvh,22rem)] w-44 max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-black/90 p-1.5 text-right shadow-2xl shadow-black/60 backdrop-blur-2xl">
                                <div className="space-y-1">
                                <button className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs transition ${videoHidden?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={()=>{setVideoHidden(value=>{if(!value&&audioOnly)setAudioOnly(false);return !value});setShowMoreMenu(false)}}><EyeOff className="h-4 w-4 shrink-0"/><span>{videoHidden?'روشن کردن تصویر':'خاموش کردن تصویر'}</span></button>
                                <button disabled={preparingAudio} className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs transition disabled:opacity-50 ${audioOnly?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={()=>void toggleAudioOnly()}><Headphones className="h-4 w-4 shrink-0"/><span>{preparingAudio?'آماده‌سازی…':audioOnly ? 'بازگشت به ویدیو' : 'فقط صدا'}</span></button>
                                <button className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs transition ${repeatMode!=='off'?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={() => {setRepeatMode(repeatMode === 'off' ? (hasQueue ? 'all' : 'one') : repeatMode === 'all' ? 'one' : 'off');setShowMoreMenu(false)}}><RepeatIcon className="h-4 w-4 shrink-0"/><span>{repeatMode === 'off' ? 'تکرار خاموش' : repeatMode === 'all' ? 'تکرار صف' : 'تکرار همین ویدیو'}</span></button>
                                {hasQueue && <button className={`flex min-h-10 w-full items-center justify-start gap-2 rounded-lg px-2.5 text-right text-xs transition ${autoAdvance?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={() => {setAutoAdvance(!autoAdvance);setShowMoreMenu(false)}}><ListEnd className="h-4 w-4 shrink-0"/><span className="min-w-0 flex-1 text-right">پخش پیوسته</span><span className="text-[10px] opacity-75">{autoAdvance ? 'روشن' : 'خاموش'}</span></button>}
                                <button data-player-sleep-menu className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs transition ${sleepMode!=='off'?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={() => setShowSleepMenu(open=>!open)} aria-expanded={showSleepMenu}><Clock3 className="h-4 w-4 shrink-0"/><span>تایمر خواب</span><ChevronDown className={`mr-auto h-3.5 w-3.5 transition-transform ${showSleepMenu?'rotate-180':''}`}/></button>
                                {showSleepMenu&&<div data-player-sleep-menu className="rounded-xl border border-white/10 bg-black/90">{sleepMenuContent}</div>}
                                {!inline&&queueSource==='playlist'&&playlistEntry._playlistItemId&&<button className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs text-red-200 hover:bg-red-500/10" onClick={removeCurrentPlaylistItem}><Trash2 className="h-4 w-4"/>حذف از پلی‌لیست</button>}
                                {!inline&&<button className="flex min-h-10 w-full items-center gap-2 rounded-lg border-t border-white/10 px-2.5 text-xs text-dark-400 transition hover:bg-red-500/10 hover:text-red-300" onClick={deleteCurrentFromCabinet}><Trash2 className="h-4 w-4 shrink-0"/><span>حذف از کمد</span></button>}
                                </div>
                            </div>}
                        </div>}
                        {!isVideo&&<div data-player-more-menu className="relative"><button onClick={()=>{setShowMoreMenu(open=>!open);setShowSpeedMenu(false)}} className="rounded-lg p-2 text-white/70 hover:bg-white/10" title="گزینه‌های بیشتر" aria-expanded={showMoreMenu}><MoreHorizontal className="h-5 w-5"/></button>{showMoreMenu&&<div role="menu" dir="rtl" aria-label="گزینه‌های بیشتر صدا" className="absolute left-0 top-[calc(100%+.45rem)] z-[110] w-44 rounded-2xl border border-white/10 bg-black/90 p-1.5 text-right shadow-2xl"><button className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 text-xs text-dark-200 hover:bg-white/[.06]" onClick={()=>{setShowMoreMenu(false);downloadCurrentFile()}}><Download className="h-4 w-4"/>دانلود فایل</button>{!inline&&queueSource==='playlist'&&playlistEntry._playlistItemId&&<button className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 text-xs text-red-200 hover:bg-red-500/10" onClick={removeCurrentPlaylistItem}><Trash2 className="h-4 w-4"/>حذف از پلی‌لیست</button>}{!inline&&<button className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 text-xs text-dark-400 hover:bg-red-500/10 hover:text-red-300" onClick={deleteCurrentFromCabinet}><Trash2 className="h-4 w-4"/>حذف از کمد</button>}</div>}</div>}
                        <button data-contextual-tooltip onClick={() => setPlaylistFile(file)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="افزودن به پلی‌لیست"><ListPlus className="h-5 w-5" /></button>
                        {hasQueue && <button onClick={() => setShowQueue(true)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="صف پخش"><ListMusic className="h-5 w-5" /></button>}
                        {!isVideo && <button data-contextual-tooltip onClick={() => handleSkip(-10)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="۱۰ ثانیه عقب"><RotateCcw className="h-5 w-5" /></button>}
                        <div data-player-speed-menu className="relative">
                            <button data-contextual-tooltip onClick={() => { setShowSpeedMenu(open => !open); setShowMoreMenu(false); setShowSleepMenu(false); }} className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-all ${playbackSpeed !== 1 ? 'border-primary-500/40 bg-primary-500/30 text-primary-300' : 'border-white/10 bg-white/10 text-white/80 hover:bg-white/20'}`} title="انتخاب سرعت پخش" aria-expanded={showSpeedMenu}><Gauge className="w-4 h-4" /><span>{playbackSpeedLabel(playbackSpeed)}</span></button>
                            {showSpeedMenu && <div data-player-speed-menu className="absolute left-1/2 top-full z-[110] mt-2 -translate-x-1/2">{speedMenuContent}</div>}
                        </div>
                        {!isVideo && <button data-contextual-tooltip onClick={() => handleSkip(10)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="۱۰ ثانیه جلو"><RotateCw className="h-5 w-5" /></button>}
                        {!isVideo && <div data-player-sleep-menu className="relative">
                            <button onClick={() => {setShowMoreMenu(false);setShowSleepMenu(open=>!open)}} className={`p-2 rounded-lg transition-all ${sleepMode !== 'off' ? 'bg-primary-500/30 text-primary-300' : 'hover:bg-white/10 text-white/80'}`} title="تایمر خواب" aria-expanded={showSleepMenu}><Clock3 className="h-5 w-5" /></button>
                            {showSleepMenu&&<div data-player-sleep-menu className="absolute left-1/2 top-full z-[110] mt-2 w-52 max-w-[calc(100vw-1rem)] -translate-x-1/2 rounded-xl border border-white/10 bg-black/90 shadow-xl shadow-black/50">{sleepMenuContent}</div>}
                        </div>}
                        {isVideo && <button onClick={() => void toggleVideoOrientation()} className={`rounded-lg p-2 transition-all ${videoOrientation !== 'auto' ? 'bg-primary-500/30 text-primary-300' : 'text-white/80 hover:bg-white/10'}`} title={videoOrientation === 'auto' ? 'چرخش خودکار؛ بعدی: افقی' : videoOrientation === 'landscape' ? 'قفل افقی؛ بعدی: عمودی' : 'قفل عمودی؛ بعدی: خودکار'}>{videoOrientation === 'landscape' ? <RectangleHorizontal className="h-5 w-5"/> : videoOrientation === 'portrait' ? <Smartphone className="h-5 w-5"/> : <MonitorSmartphone className="h-5 w-5"/>}</button>}
                        {isVideo && <div data-player-volume className="relative"><button onClick={() => setShowVolumePopover(open => !open)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="صدا" aria-expanded={showVolumePopover}>{isMuted || volume === 0 ? <VolumeX className="h-5 w-5"/> : <Volume2 className="h-5 w-5"/>}</button>{showVolumePopover && <div className="absolute left-1/2 top-full z-[110] mt-2 flex w-36 -translate-x-1/2 items-center rounded-xl border border-white/10 bg-dark-900/95 p-3 shadow-2xl" onClick={event=>event.stopPropagation()}><input type="range" min={0} max={1} step={0.05} value={isMuted ? 0 : volume} onChange={handleVolumeChange} className="h-1 w-full cursor-pointer appearance-none rounded-full bg-white/30 [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary-300 [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-primary-300" aria-label="شدت صدا"/></div>}</div>}
                        <button onClick={lockControls} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="قفل لمس"><LockKeyhole className="h-5 w-5"/></button>
                        <button onClick={toggleFullscreen} className="p-2 rounded-lg hover:bg-white/10 text-white/80" title={isFullscreen ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'}>{isFullscreen ? <Minimize className="w-5 h-5" /> : <Maximize className="w-5 h-5" />}</button>
                    </div>

                    {/* Transport controls: queue navigation for music, seeking for video. */}
                    <div data-player-controls data-player-transport dir="ltr" className={`absolute left-1/2 z-30 flex -translate-x-1/2 items-center ${isVideo && !audioOnly && !videoHidden ? `top-1/2 -translate-y-1/2 ${compactInline?'gap-0.5':'gap-2 sm:gap-5'}` : `${compactInline?'bottom-20 gap-0.5':'bottom-32 gap-2 sm:gap-5'}`}`}>
                        {isVideo && <button disabled={!hasQueue} onClick={(e) => { e.stopPropagation(); playPrevious(); }} className="rounded-full p-2 text-white/65 transition hover:bg-white/10 hover:text-white disabled:opacity-30" title="ویدیوی قبلی"><SkipBack className="h-5 w-5"/></button>}
                        <button disabled={!isVideo && !hasQueue} onClick={(e) => { e.stopPropagation(); isVideo ? handleSkip(-10) : playPrevious(); }} className="rounded-full p-3 text-white/70 transition hover:bg-white/10 hover:text-white disabled:opacity-30" title={isVideo ? '۱۰ ثانیه عقب' : 'ترک قبلی'}>{isVideo ? <RotateCcw className="h-6 w-6"/> : <SkipBack className="h-7 w-7"/>}</button>
                        {isVideo ? <button data-primary-play onClick={(e) => { e.stopPropagation(); togglePlay(e); }} className={`flex items-center justify-center rounded-full bg-primary-500 text-white shadow-2xl shadow-primary-500/35 transition duration-200 hover:scale-105 hover:bg-primary-400 active:scale-95 ${compactInline?'h-14 w-14':'h-20 w-20'}`} aria-label={isPlaying ? 'توقف' : 'پخش'}>{isPlaying ? <Pause className={compactInline?'h-6 w-6':'h-9 w-9'}/> : <Play className={`${compactInline?'h-6 w-6':'h-9 w-9'} ml-1`}/>}</button> : <button data-primary-play onClick={(e) => { e.stopPropagation(); togglePlay(e); }} className={`flex items-center justify-center rounded-full bg-primary-500 text-white shadow-xl shadow-primary-500/30 transition hover:scale-105 hover:bg-primary-400 ${compactInline?'h-14 w-14':'h-20 w-20'}`}>{isPlaying ? <Pause className={compactInline?'h-6 w-6':'h-9 w-9'}/> : <Play className={`${compactInline?'h-6 w-6':'h-9 w-9'} ml-1`}/>}</button>}
                        <button disabled={!isVideo && !hasQueue} onClick={(e) => { e.stopPropagation(); isVideo ? handleSkip(10) : playNext(); }} className="rounded-full p-3 text-white/70 transition hover:bg-white/10 hover:text-white disabled:opacity-30" title={isVideo ? '۱۰ ثانیه جلو' : 'ترک بعدی'}>{isVideo ? <RotateCw className="h-6 w-6"/> : <SkipForward className="h-7 w-7"/>}</button>
                        {isVideo && <button disabled={!hasQueue} onClick={(e) => { e.stopPropagation(); playNext(); }} className="rounded-full p-2 text-white/65 transition hover:bg-white/10 hover:text-white disabled:opacity-30" title="ویدیوی بعدی"><SkipForward className="h-5 w-5"/></button>}
                    </div>

                    {/* Bottom controls */}
                    <div data-player-controls data-player-bottom className={`absolute z-30 rounded-2xl border border-white/[.08] bg-black/35 shadow-[0_10px_35px_rgba(0,0,0,.28)] backdrop-blur-xl ${compactInline?'bottom-2 left-2 right-2 px-2 py-2':'bottom-3 left-3 right-3 px-3 py-3 sm:bottom-4 sm:left-5 sm:right-5 sm:px-4 sm:py-3.5'}`}>
                        {/* Progress bar */}
                        <div className="group/progress mb-4 flex items-center gap-2.5 sm:gap-4">
                            {isLoading&&showLoadingStatus&&!error&&(!isVideo||audioOnly||videoHidden)&&<span data-player-loading-inline role="status" aria-label="در حال بارگذاری صدا" className="pointer-events-none flex h-5 shrink-0 items-center gap-0.5"><i/><i/><i/><i/></span>}
                            <span dir="ltr" className="font-player min-w-[42px] text-center text-[11px] font-semibold tracking-wide text-white/85">{formatPersianMetaTime(safeCurrentTime)}</span>
                            <div className={`relative h-2 flex-1 cursor-pointer overflow-visible rounded-full bg-white/15 ${safeDuration<=0?'animate-pulse':''}`}>
                                {/* Buffered progress can be added here */}
                                <div
                                    className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-primary-600 via-primary-500 to-primary-300 shadow-lg shadow-primary-500/30"
                                    style={{ width: `${progressPercent}%` }}
                                />
                                {safeDuration>0&&<span className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md shadow-black/40" style={{ left: `clamp(6px, ${progressPercent}%, calc(100% - 6px))` }}/>}
                                <input
                                    type="range"
                                    min={0}
                                    max={safeDuration || 100}
                                    value={safeCurrentTime}
                                    onChange={handleSeek} disabled={controlsLocked} aria-label="موقعیت پخش"
                                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                />
                            </div>
                            <span dir="ltr" className="font-player min-w-[42px] text-center text-[11px] font-semibold tracking-wide text-white/85">{formatPersianMetaTime(safeDuration)}</span>
                        </div>

                    </div>
    </> : null;

    // Unified Render
    return (
        <div
            ref={containerRef}
            className={`${isMinimized ? 'mini-player' : isVideo ? 'video-player classic-video-player' : 'video-player player-redesigned'} ${inline ? 'relative h-full w-full overflow-hidden bg-black' : `fixed ${playerLayer}`} transition-colors duration-150 ${
                inline ? '' :
                isMinimized
                    ? compactMiniPlayer
                        ? `bottom-[calc(5.75rem+env(safe-area-inset-bottom))] left-2.5 h-14 ${hasMinimizedReader ? 'w-[17.25rem]' : 'w-[8.75rem]'} overflow-visible rounded-full border border-white/10 bg-dark-900/95 shadow-2xl backdrop-blur-xl md:bottom-3 md:left-3`
                        : 'bottom-[calc(5.75rem+env(safe-area-inset-bottom))] left-2.5 right-2.5 h-[4.5rem] overflow-hidden rounded-[1.35rem] border border-white/10 bg-dark-900/95 shadow-2xl backdrop-blur-xl lg:bottom-3 lg:left-[calc(50%-3rem)] lg:right-auto lg:h-[4.5rem] lg:w-[min(80rem,calc(100vw-9rem))] lg:-translate-x-1/2 lg:rounded-2xl'
                : 'inset-0 bg-black flex items-center justify-center font-sans'
            }`}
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
            onMouseMove={undefined}
            onPointerDown={compactMiniPlayer ? handleBadgePointerDown : undefined}
            onPointerMove={compactMiniPlayer ? handleBadgePointerMove : undefined}
            onPointerCancel={compactMiniPlayer ? handleBadgePointerUp : undefined}
            onPointerUp={!isMinimized ? handlePlayerPointerUp : undefined}
            onPointerUpCapture={compactMiniPlayer ? handleBadgePointerUp : undefined}
            onClickCapture={compactMiniPlayer ? event=>{if(suppressBadgeClick.current){event.preventDefault();event.stopPropagation();suppressBadgeClick.current=false}} : undefined}
            onDoubleClick={!isMinimized && !controlsLocked ? handlePlayerDoubleClick : undefined}
        >
            {!isMinimized && !isVideo && authorizedThumbnailUrl && <div data-player-backdrop aria-hidden="true" style={{backgroundImage: `url(${JSON.stringify(authorizedThumbnailUrl)})`}}/>}
            {/* Media Element - Always present */}
            <div className={`w-full h-full ${isMinimized ? 'hidden' : 'flex items-center justify-center'}`}>
                {error ? (
                    <div className="text-center p-8 max-w-md glass-panel z-10 animate-scale-in">
                        <div className="w-16 h-16 rounded-2xl bg-yellow-500/20 flex items-center justify-center mx-auto mb-5 border border-yellow-500/30">
                            <AlertTriangle className="w-8 h-8 text-yellow-400" />
                        </div>
                        <h3 className="text-xl font-bold text-white mb-2">پخش فایل متوقف شد</h3>
                        <p className="text-dark-300 mb-6">{error}</p>

                        <div className="flex flex-col gap-3">
                            {missingFromStorage ? (
                                !inline && <button onClick={onClose} className="btn-primary flex items-center justify-center gap-2"><X className="h-4 w-4"/> بستن پخش‌کننده</button>
                            ) : <>
                            <button onClick={() => { sourceResumePosition.current=Math.max(sourceResumePosition.current,videoRef.current?.currentTime||currentTime||readPlaybackCheckpoint()); setError(null); setIsLoading(true); setStreamRetry(Date.now()); window.setTimeout(() => void videoRef.current?.play().catch(() => undefined), 120); }} className="btn-primary flex items-center justify-center gap-2"><RotateCw className="h-4 w-4"/> تلاش دوباره</button>
                            <div className="flex gap-3">
                                <Button
                                    onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(externalUrl); }}
                                    className="flex-1 btn-secondary flex items-center justify-center gap-2"
                                >
                                    <Copy className="w-4 h-4" />
                                    کپی پیوند
                                </Button>
                                <button
                                    type="button"
                                    className="flex-1 btn-secondary flex items-center justify-center gap-2"
                                    onClick={(e) => {e.stopPropagation();downloadCurrentFile()}}
                                >
                                    <Download className="w-4 h-4" />
                                    دانلود
                                </button>
                            </div>
                            </>}
                        </div>
                        {!inline && <button
                            onClick={onClose}
                            className="mt-6 text-dark-400 hover:text-white text-sm transition-colors"
                        >
                            بستن
                        </button>}
                    </div>
                ) : (
                    <>
                        {MediaElement}

                        {/* Loading Spinner */}
                        {isLoading && showLoadingStatus && !error && !isMinimized && isVideo && !audioOnly && !videoHidden && (
                            <div data-player-loading className="pointer-events-none absolute inset-0 z-20 bg-black/20">
                                <div data-player-loading-spinner data-player-loading-video aria-label="در حال بارگذاری ویدیو" role="status"><span/><span/><span/><span/>{compatibilityMessage&&<i className="absolute bottom-1 left-2 right-2 h-0.5 overflow-hidden rounded-full bg-white/10"><i className="block h-full bg-primary-400 transition-[width]" style={{width:`${compatibilityProgress}%`}}/></i>}</div>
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
                            {authorizedThumbnailUrl && !thumbnailFailed ? <img src={authorizedThumbnailUrl} alt="" className="h-full w-full object-cover" onError={() => setThumbnailFailed(true)} /> : <span className="flex h-full w-full items-center justify-center text-lg">{isVideo ? '🎬' : '🎵'}</span>}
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
                            {authorizedThumbnailUrl && !thumbnailFailed ? <img src={authorizedThumbnailUrl} alt="" className="h-full w-full object-cover" onError={() => setThumbnailFailed(true)} /> : <span className="flex h-full w-full items-center justify-center text-lg">{isVideo ? '🎬' : '🎵'}</span>}
                        </span>
                        <span className="min-w-0"><strong dir="auto" className="block truncate text-start text-xs text-white sm:text-sm">{cleanFileName}</strong><small dir="ltr" className="font-player block text-start text-[10px] text-dark-400 sm:text-xs">{formatPersianMetaTime(safeCurrentTime)} / {formatPersianMetaTime(safeDuration)}</small></span>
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
            {isMinimized && miniPlayerMode === 'bar' && <div dir="ltr" className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden bg-dark-700"><div className="h-full bg-primary-500" style={{ width: `${progressPercent}%` }} /></div>}

            {!isMinimized && controlsLocked && (
                <button
                    onClick={(event) => { event.stopPropagation(); setControlsLocked(false); setShowControls(true); }}
                    className="absolute left-4 top-4 z-[80] flex h-12 w-12 items-center justify-center rounded-2xl border border-white/15 dark-media-overlay bg-black/65 text-white shadow-2xl backdrop-blur-md"
                    title="باز کردن قفل لمس"
                    aria-label="باز کردن قفل لمس"
                >
                    <UnlockKeyhole className="h-5 w-5" />
                </button>
            )}

            {/* Fullscreen Controls overlay */}
            {!error && !isMinimized && (
                <div
                    data-player-surface className={`absolute inset-0 transition-opacity duration-300 ${showControls||!isVideo||audioOnly||videoHidden||controlsLocked ? 'opacity-100' : 'opacity-0 cursor-none'}`}
                    style={{ pointerEvents: showControls||!isVideo||audioOnly||videoHidden ? 'auto' : 'none' }}
                    onPointerDown={isVideo ? undefined : revealControls}
                >
                    {isVideo ? classicVideoControls : <>
                    {/* Top bar */}
                    <div data-player-controls data-player-top className={`absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 to-transparent ${compactInline?'p-2':'p-3 sm:p-4'} ${isVideo ? 'overflow-hidden' : ''}`}>
                    {showTrackCounter && <p data-track-counter dir="rtl" className="absolute left-1/2 top-16 z-50 -translate-x-1/2 whitespace-nowrap rounded-xl border border-white/15 dark-media-overlay bg-black/75 px-4 py-2 text-sm font-bold text-white shadow-xl backdrop-blur-md">ترک <span className="font-black text-primary-300">{queuePosition.toLocaleString('fa-IR')}</span> از <span className="font-black text-primary-300">{queueLength.toLocaleString('fa-IR')}</span></p>}
                        <button type="button" data-player-tools-toggle onClick={() => {setShowTools(open => !open);setShowMoreMenu(false);setShowSpeedMenu(false);setShowSleepMenu(false);setShowVolumePopover(false)}} aria-expanded={showTools} aria-label="ابزارهای پخش" title="ابزارهای پخش" className="flex h-11 shrink-0 items-center justify-center gap-2 rounded-full border border-white/10 bg-dark-900/70 px-3 text-white/80"><SlidersHorizontal className="h-4 w-4"/><span className="text-xs">ابزارها</span></button>
                        {hasQueue && <button type="button" data-player-queue-toggle onClick={() => {setShowTools(false);setShowQueue(true)}} title="صف پخش" aria-label="صف پخش" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/80 hover:bg-white/10"><ListMusic className="h-5 w-5"/></button>}
                        <div className={`min-w-0 flex-1 ${inlineExpanded?'pl-24':''}`}>
                            {isVideo && <h3 dir="auto" className={`w-full truncate text-start font-medium text-white ${compactInline?'text-sm':'text-base sm:text-lg'}`} title={cleanFileName}>{cleanFileName}</h3>}
                        </div>
                        {!inline && <div className="flex shrink-0 items-center justify-end gap-1 sm:gap-2">
                             <button
                                onClick={() => void minimizePlayer()}
                                className="p-2 text-white hover:bg-white/20 rounded-full transition-colors"
                                title="کوچک‌نمایی"
                            >
                                <ChevronDown className="w-6 h-6" />
                            </button>
                            <button
                                onClick={onClose}
                                aria-label="بستن پخش"
                                className="p-2 text-white hover:bg-white/20 rounded-full transition-colors"
                            >
                                <X className="w-6 h-6" />
                            </button>
                        </div>}
                    </div>


                    {/* Secondary tools stay away from the transport controls. */}
                    <div data-player-controls data-player-tools data-open={showTools} onPointerUp={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} aria-label="ابزارهای پخش" dir="rtl" className={`absolute left-1/2 z-40 flex w-max max-w-[calc(100%-0.75rem)] -translate-x-1/2 flex-nowrap items-center justify-center gap-0.5 rounded-2xl border border-white/10 bg-black/45 shadow-xl backdrop-blur-md ${compactInline?'top-12 p-0.5':'top-28 p-1 sm:top-28 sm:gap-1 sm:p-1.5'}`}>
                        <header data-player-tools-heading><strong>ابزارهای پخش</strong><button type="button" onClick={() => setShowTools(false)} aria-label="بستن ابزارها"><X className="h-5 w-5"/></button></header>
                        {isVideo && <div data-player-more-menu className="relative">
                            <button onClick={() => { setShowMoreMenu(open => !open); setShowSpeedMenu(false); setShowSleepMenu(false); }} className={`rounded-lg p-2 transition-all ${showMoreMenu || repeatMode !== 'off' || audioOnly || sleepMode !== 'off' ? 'bg-primary-500/25 text-primary-200' : 'text-white/80 hover:bg-white/10'}`} title="گزینه‌های بیشتر" aria-expanded={showMoreMenu}><MoreHorizontal className="h-5 w-5"/></button>
                            {showMoreMenu && <div role="menu" aria-label="گزینه‌های بیشتر ویدیو" dir="rtl" onPointerDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()} className="absolute left-0 top-[calc(100%+.45rem)] z-[110] box-border max-h-[min(60dvh,22rem)] w-44 max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 dark-media-overlay bg-black/90 p-1.5 text-right shadow-2xl shadow-black/60 backdrop-blur-2xl">
                                <div className="space-y-1">
                                <button className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs transition ${videoHidden?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={()=>{setVideoHidden(value=>{if(!value&&audioOnly)setAudioOnly(false);return !value});setShowMoreMenu(false)}}><EyeOff className="h-4 w-4 shrink-0"/><span>{videoHidden?'روشن کردن تصویر':'خاموش کردن تصویر'}</span></button>
                                <button disabled={preparingAudio} className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs transition disabled:opacity-50 ${audioOnly?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={()=>void toggleAudioOnly()}><Headphones className="h-4 w-4 shrink-0"/><span>{preparingAudio?'آماده‌سازی…':audioOnly ? 'بازگشت به ویدیو' : 'فقط صدا'}</span></button>
                                <button className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs transition ${repeatMode!=='off'?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={() => {setRepeatMode(repeatMode === 'off' ? (hasQueue ? 'all' : 'one') : repeatMode === 'all' ? 'one' : 'off');setShowMoreMenu(false)}}><RepeatIcon data-repeat-mode={repeatMode} className="h-4 w-4 shrink-0"/><span>{repeatMode === 'off' ? 'تکرار خاموش' : repeatMode === 'all' ? 'تکرار صف' : 'تکرار همین ویدیو'}</span></button>
                                {hasQueue && <button className={`flex min-h-10 w-full items-center justify-start gap-2 rounded-lg px-2.5 text-right text-xs transition ${autoAdvance?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={() => {setAutoAdvance(!autoAdvance);setShowMoreMenu(false)}}><ListEnd className="h-4 w-4 shrink-0"/><span className="min-w-0 flex-1 text-right">پخش پیوسته</span><span className="text-[10px] opacity-75">{autoAdvance ? 'روشن' : 'خاموش'}</span></button>}
                                <button data-player-sleep-menu className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs transition ${sleepMode!=='off'?'bg-primary-500/20 text-primary-200':'text-dark-200 hover:bg-white/[.07]'}`} onClick={() => setShowSleepMenu(open=>!open)} aria-expanded={showSleepMenu}><Clock3 className="h-4 w-4 shrink-0"/><span>تایمر خواب</span><ChevronDown className={`mr-auto h-3.5 w-3.5 transition-transform ${showSleepMenu?'rotate-180':''}`}/></button>
                                {showSleepMenu&&<div data-player-sleep-menu className="rounded-xl border border-white/10 dark-media-overlay bg-black/90">{sleepMenuContent}</div>}
                                {!inline&&queueSource==='playlist'&&playlistEntry._playlistItemId&&<button className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs text-red-200 hover:bg-red-500/10" onClick={removeCurrentPlaylistItem}><Trash2 className="h-4 w-4"/>حذف از پلی‌لیست</button>}
                                {!inline&&<button className="flex min-h-10 w-full items-center gap-2 rounded-lg border-t border-white/10 px-2.5 text-xs text-dark-400 transition hover:bg-red-500/10 hover:text-red-300" onClick={deleteCurrentFromCabinet}><Trash2 className="h-4 w-4 shrink-0"/><span>حذف از کمد</span></button>}
                                </div>
                            </div>}
                        </div>}
                        {!isVideo&&<div data-player-more-menu className="relative"><button onClick={()=>{setShowMoreMenu(open=>!open);setShowSpeedMenu(false)}} className="rounded-lg p-2 text-white/70 hover:bg-white/10" title="گزینه‌های بیشتر" aria-expanded={showMoreMenu}><MoreHorizontal className="h-5 w-5"/></button>{showMoreMenu&&<div role="menu" dir="rtl" aria-label="گزینه‌های بیشتر صدا" className="absolute left-0 top-[calc(100%+.45rem)] z-[110] w-44 rounded-2xl border border-white/10 dark-media-overlay bg-black/90 p-1.5 text-right shadow-2xl"><button className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 text-xs text-dark-200 hover:bg-white/[.06]" onClick={()=>{setShowMoreMenu(false);downloadCurrentFile()}}><Download className="h-4 w-4"/>دانلود فایل</button>{!inline&&queueSource==='playlist'&&playlistEntry._playlistItemId&&<button className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 text-xs text-red-200 hover:bg-red-500/10" onClick={removeCurrentPlaylistItem}><Trash2 className="h-4 w-4"/>حذف از پلی‌لیست</button>}{!inline&&<button className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 text-xs text-dark-400 hover:bg-red-500/10 hover:text-red-300" onClick={deleteCurrentFromCabinet}><Trash2 className="h-4 w-4"/>حذف از کمد</button>}</div>}</div>}
                        <button data-contextual-tooltip onClick={() => setPlaylistFile(file)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="افزودن به پلی‌لیست"><ListPlus className="h-5 w-5" /></button>
                        {hasQueue && <button onClick={() => setShowQueue(true)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="صف پخش"><ListMusic className="h-5 w-5" /></button>}
                        {!isVideo && <button data-contextual-tooltip onClick={() => handleSkip(-10)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="۱۰ ثانیه عقب"><RotateCcw className="h-5 w-5" /></button>}
                        <div data-player-speed-menu className="relative">
                            <button data-contextual-tooltip onClick={() => { setShowSpeedMenu(open => !open); setShowMoreMenu(false); setShowSleepMenu(false); }} className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-all ${playbackSpeed !== 1 ? 'border-primary-500/40 bg-primary-500/30 text-primary-300' : 'border-white/10 bg-white/10 text-white/80 hover:bg-white/20'}`} title="انتخاب سرعت پخش" aria-expanded={showSpeedMenu}><Gauge className="w-4 h-4" /><span>{playbackSpeedLabel(playbackSpeed)}</span></button>
                            {showSpeedMenu && <div data-player-speed-menu className="absolute left-1/2 top-full z-[110] mt-2 -translate-x-1/2">{speedMenuContent}</div>}
                        </div>
                        {!isVideo && <button data-contextual-tooltip onClick={() => handleSkip(10)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="۱۰ ثانیه جلو"><RotateCw className="h-5 w-5" /></button>}
                        {!isVideo && <div data-player-sleep-menu className="relative">
                            <button onClick={() => {setShowMoreMenu(false);setShowSleepMenu(open=>!open)}} className={`p-2 rounded-lg transition-all ${sleepMode !== 'off' ? 'bg-primary-500/30 text-primary-300' : 'hover:bg-white/10 text-white/80'}`} title="تایمر خواب" aria-expanded={showSleepMenu}><Clock3 className="h-5 w-5" /></button>
                            {showSleepMenu&&<div data-player-sleep-menu className="absolute left-1/2 top-full z-[110] mt-2 w-52 max-w-[calc(100vw-1rem)] -translate-x-1/2 rounded-xl border border-white/10 dark-media-overlay bg-black/90 shadow-xl shadow-black/50">{sleepMenuContent}</div>}
                        </div>}
                        {isVideo && <button onClick={() => void toggleVideoOrientation()} className={`rounded-lg p-2 transition-all ${videoOrientation !== 'auto' ? 'bg-primary-500/30 text-primary-300' : 'text-white/80 hover:bg-white/10'}`} title={videoOrientation === 'auto' ? 'چرخش خودکار؛ بعدی: افقی' : videoOrientation === 'landscape' ? 'قفل افقی؛ بعدی: عمودی' : 'قفل عمودی؛ بعدی: خودکار'}>{videoOrientation === 'landscape' ? <RectangleHorizontal className="h-5 w-5"/> : videoOrientation === 'portrait' ? <Smartphone className="h-5 w-5"/> : <MonitorSmartphone className="h-5 w-5"/>}</button>}
                        {isVideo && <div data-player-volume className="relative"><button onClick={() => setShowVolumePopover(open => !open)} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="صدا" aria-expanded={showVolumePopover}>{isMuted || volume === 0 ? <VolumeX className="h-5 w-5"/> : <Volume2 className="h-5 w-5"/>}</button>{showVolumePopover && <div className="absolute left-1/2 top-full z-[110] mt-2 flex w-36 -translate-x-1/2 items-center rounded-xl border border-white/10 bg-dark-900/95 p-3 shadow-2xl" onClick={event=>event.stopPropagation()}><input type="range" min={0} max={1} step={0.05} value={isMuted ? 0 : volume} onChange={handleVolumeChange} className="h-1 w-full cursor-pointer appearance-none rounded-full bg-white/30 [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary-300 [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-primary-300" aria-label="شدت صدا"/></div>}</div>}
                        <button onClick={lockControls} className="rounded-lg p-2 text-white/80 hover:bg-white/10" title="قفل لمس"><LockKeyhole className="h-5 w-5"/></button>
                        <button onClick={toggleFullscreen} className="p-2 rounded-lg hover:bg-white/10 text-white/80" title={isFullscreen ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'}>{isFullscreen ? <Minimize className="w-5 h-5" /> : <Maximize className="w-5 h-5" />}</button>

                        {!isVideo && <div data-player-audio-actions className="player-tools-audio">
                            <button disabled={!canShuffle} onClick={shuffleAndContinue} title="پخش تصادفی"><Shuffle className="h-5 w-5"/></button>
                            <button disabled={!hasQueue} aria-pressed={autoAdvance} onClick={() => setAutoAdvance(!autoAdvance)} title="پخش پیوسته"><ListEnd className="h-5 w-5"/></button>
                            <button aria-pressed={repeatMode !== 'off'} onClick={() => setRepeatMode(repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off')} title={repeatMode === 'one' ? 'تکرار همین آهنگ' : repeatMode === 'all' ? 'تکرار همه' : 'تکرار خاموش'}><RepeatIcon data-repeat-mode={repeatMode} className="h-5 w-5"/></button>
                            <label className="player-tools-volume"><Volume2 className="h-4 w-4"/><span className="sr-only">شدت صدا</span><input type="range" min={0} max={1} step={0.05} value={isMuted ? 0 : volume} onChange={handleVolumeChange} aria-label="شدت صدا"/></label>
                        </div>}
                    </div>

                    {/* Transport controls: queue navigation for music, seeking for video. */}
                    <div data-player-controls data-player-transport dir="ltr" className={`absolute left-1/2 z-30 flex -translate-x-1/2 items-center ${isVideo && !audioOnly && !videoHidden ? `top-1/2 -translate-y-1/2 ${compactInline?'gap-0.5':'gap-2 sm:gap-5'}` : `${compactInline?'bottom-20 gap-0.5':'bottom-32 gap-2 sm:gap-5'}`}`}>
                        {hasQueue && <button type="button" data-desktop-queue-edge data-contextual-tooltip data-tooltip-placement="bottom" data-player-queue-toggle onClick={() => {setShowTools(false);setShowQueue(true)}} title="صف پخش" aria-label="صف پخش"><ListMusic className="h-5 w-5"/></button>}
                        {!isVideo && <button data-contextual-tooltip data-tooltip-placement="bottom" data-desktop-transport data-player-shuffle disabled={!canShuffle} onClick={shuffleAndContinue} title="پخش تصادفی" aria-label="پخش تصادفی"><Shuffle className="h-5 w-5"/></button>}
                        {isVideo && <button data-contextual-tooltip data-tooltip-placement="bottom" disabled={!hasQueue} onClick={(e) => { e.stopPropagation(); playPrevious(); }} className="rounded-full p-2 text-white/65 transition hover:bg-white/10 hover:text-white disabled:opacity-30" title="ویدیوی قبلی"><SkipBack className="h-5 w-5"/></button>}
                        <button data-contextual-tooltip data-tooltip-placement="bottom" disabled={!isVideo && !hasQueue} onClick={(e) => { e.stopPropagation(); isVideo ? handleSkip(-10) : playPrevious(); }} className="rounded-full p-3 text-white/70 transition hover:bg-white/10 hover:text-white disabled:opacity-30" title={isVideo ? '۱۰ ثانیه عقب' : 'ترک قبلی'}>{isVideo ? <RotateCcw className="h-6 w-6"/> : <SkipBack className="h-7 w-7"/>}</button>
                        {isVideo ? <button data-contextual-tooltip data-tooltip-placement="bottom" data-primary-play onClick={(e) => { e.stopPropagation(); togglePlay(e); }} className={`flex items-center justify-center rounded-full bg-primary-500 text-white shadow-2xl shadow-primary-500/35 transition duration-200 hover:scale-105 hover:bg-primary-400 active:scale-95 ${compactInline?'h-14 w-14':'h-20 w-20'}`} aria-label={isPlaying ? 'توقف' : 'پخش'}>{isPlaying ? <Pause className={compactInline?'h-6 w-6':'h-9 w-9'}/> : <Play className={`${compactInline?'h-6 w-6':'h-9 w-9'} ml-1`}/>}</button> : <button data-contextual-tooltip data-tooltip-placement="bottom" data-primary-play onClick={(e) => { e.stopPropagation(); togglePlay(e); }} aria-label={isPlaying ? 'مکث' : 'پخش'} className={`flex items-center justify-center rounded-full bg-primary-500 text-white shadow-xl shadow-primary-500/30 transition hover:scale-105 hover:bg-primary-400 ${compactInline?'h-14 w-14':'h-20 w-20'}`}>{isPlaying ? <Pause className={compactInline?'h-6 w-6':'h-9 w-9'}/> : <Play className={`${compactInline?'h-6 w-6':'h-9 w-9'} ml-1`}/>}</button>}
                        <button data-contextual-tooltip data-tooltip-placement="bottom" disabled={!isVideo && !hasQueue} onClick={(e) => { e.stopPropagation(); isVideo ? handleSkip(10) : playNext(); }} className="rounded-full p-3 text-white/70 transition hover:bg-white/10 hover:text-white disabled:opacity-30" title={isVideo ? '۱۰ ثانیه جلو' : 'ترک بعدی'}>{isVideo ? <RotateCw className="h-6 w-6"/> : <SkipForward className="h-7 w-7"/>}</button>
                        {isVideo && <button data-contextual-tooltip data-tooltip-placement="bottom" disabled={!hasQueue} onClick={(e) => { e.stopPropagation(); playNext(); }} className="rounded-full p-2 text-white/65 transition hover:bg-white/10 hover:text-white disabled:opacity-30" title="ویدیوی بعدی"><SkipForward className="h-5 w-5"/></button>}
                        {!isVideo && <button data-contextual-tooltip data-tooltip-placement="bottom" data-desktop-transport data-player-repeat aria-pressed={repeatMode !== 'off'} onClick={() => setRepeatMode(repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off')} title={repeatMode === 'one' ? 'تکرار همین آهنگ' : repeatMode === 'all' ? 'تکرار همه' : 'تکرار خاموش'} aria-label="تکرار"><RepeatIcon data-repeat-mode={repeatMode} className="h-5 w-5"/></button>}
                        <div data-player-volume className="desktop-player-volume">
                            <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" onClick={() => setShowVolumePopover(open => !open)} aria-expanded={showVolumePopover} aria-label="تنظیم صدا"><Volume2 className="h-5 w-5"/></button>
                            {showVolumePopover && <div className="desktop-volume-popover" onPointerUp={event => event.stopPropagation()}><button type="button" aria-label={isMuted ? 'وصل صدا' : 'قطع صدا'} onClick={toggleMute}>{isMuted ? <VolumeX className="h-4 w-4"/> : <Volume2 className="h-4 w-4"/>}</button><input type="range" min={0} max={1} step={0.05} value={isMuted ? 0 : volume} onChange={handleVolumeChange} aria-label="شدت صدا"/></div>}
                        </div>
                    </div>

                    <div data-player-desktop-actions dir="ltr" data-player-controls>
                        <div data-player-more-menu className="relative">
                            <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" aria-label="گزینه‌های بیشتر" aria-expanded={showMoreMenu} onClick={() => {setShowMoreMenu(open => !open);setShowSpeedMenu(false);setShowSleepMenu(false)}}><MoreHorizontal className="h-5 w-5"/></button>
                            {showMoreMenu && <div className="desktop-player-more-menu" dir="rtl" role="menu" aria-label="گزینه‌های بیشتر" onPointerUp={event => event.stopPropagation()}>
                                <button role="menuitem" onClick={() => {setShowMoreMenu(false);downloadCurrentFile()}}><Download className="h-4 w-4"/>دانلود فایل</button>
                                {hasQueue && <button role="menuitemcheckbox" aria-checked={autoAdvance} onClick={() => setAutoAdvance(!autoAdvance)}><ListEnd className="h-4 w-4"/>پخش پیوسته<span className="mr-auto text-[10px]">{autoAdvance ? 'روشن' : 'خاموش'}</span></button>}
                                {isVideo && <><button role="menuitem" disabled={preparingAudio} onClick={() => void toggleAudioOnly()}><Headphones className="h-4 w-4"/>{preparingAudio ? 'آماده‌سازی…' : audioOnly ? 'بازگشت به ویدیو' : 'فقط صدا'}</button><button role="menuitemcheckbox" aria-checked={videoHidden} onClick={() => {setVideoHidden(value => {if(!value && audioOnly)setAudioOnly(false);return !value});setShowMoreMenu(false)}}><EyeOff className="h-4 w-4"/>خاموش کردن تصویر</button><button role="menuitem" onClick={() => setRepeatMode(repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off')}><RepeatIcon data-repeat-mode={repeatMode} className="h-4 w-4"/>{repeatMode === 'off' ? 'تکرار خاموش' : repeatMode === 'all' ? 'تکرار صف' : 'تکرار همین ویدیو'}</button></>}
                                {!inline && queueSource === 'playlist' && playlistEntry._playlistItemId && <button role="menuitem" onClick={removeCurrentPlaylistItem}><Trash2 className="h-4 w-4"/>حذف از پلی‌لیست</button>}
                                {!inline && <button role="menuitem" className="text-red-300" onClick={deleteCurrentFromCabinet}><Trash2 className="h-4 w-4"/>حذف از کمد</button>}
                            </div>}
                        </div>
                        <div data-player-sleep-menu className="relative">
                            <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" aria-label="تایمر خواب" aria-expanded={showSleepMenu} onClick={() => {setShowSleepMenu(open => !open);setShowSpeedMenu(false);setShowMoreMenu(false)}}><Clock3 className="h-5 w-5"/></button>
                            {showSleepMenu && <div className="desktop-player-speed-menu">{sleepMenuContent}</div>}
                        </div>
                        <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" aria-label="۱۰ ثانیه جلو" onClick={() => handleSkip(10)}><RotateCw className="h-5 w-5"/></button>
                        <div data-player-speed-menu className="relative">
                            <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" onClick={() => {setShowSpeedMenu(open => !open);setShowMoreMenu(false);setShowSleepMenu(false)}} aria-expanded={showSpeedMenu} aria-label="سرعت پخش"><Gauge className="h-5 w-5"/><span data-speed-badge dir="ltr">{playbackSpeedLabel(playbackSpeed)}</span></button>
                            {showSpeedMenu && <div className="desktop-player-speed-menu">{speedMenuContent}</div>}
                        </div>
                        <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" aria-label="۱۰ ثانیه عقب" onClick={() => handleSkip(-10)}><RotateCcw className="h-5 w-5"/></button>
                        <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" aria-label="افزودن به پلی‌لیست" onClick={() => setPlaylistFile(file)}><ListPlus className="h-5 w-5"/></button>
                        <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" aria-label="قفل لمس" onClick={lockControls}><LockKeyhole className="h-5 w-5"/></button>
                        <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" aria-label={isFullscreen ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'} onClick={toggleFullscreen}>{isFullscreen ? <Minimize className="h-5 w-5"/> : <Maximize className="h-5 w-5"/>}</button>
                        {isVideo && <button type="button" data-contextual-tooltip data-tooltip-placement="bottom" aria-label="چرخش تصویر" onClick={() => void toggleVideoOrientation()}><MonitorSmartphone className="h-5 w-5"/></button>}
                        <button type="button" data-audio-toolbar-queue data-player-queue-toggle data-contextual-tooltip data-tooltip-placement="bottom" aria-label="صف پخش" disabled={!hasQueue} onClick={()=>setShowQueue(true)}><ListMusic className="h-5 w-5"/></button>
                        <div data-player-volume className="audio-toolbar-volume relative"><button type="button" data-contextual-tooltip data-tooltip-placement="bottom" aria-label="تنظیم صدا" aria-expanded={showVolumePopover} onClick={()=>setShowVolumePopover(open=>!open)}>{isMuted||volume===0?<VolumeX className="h-5 w-5"/>:<Volume2 className="h-5 w-5"/>}</button>{showVolumePopover&&<div className="audio-toolbar-volume-panel" onPointerUp={event=>event.stopPropagation()}><button type="button" onClick={toggleMute} aria-label={isMuted?'وصل صدا':'قطع صدا'}>{isMuted?<VolumeX className="h-4 w-4"/>:<Volume2 className="h-4 w-4"/>}</button><input type="range" min={0} max={1} step={0.05} value={isMuted?0:volume} onChange={handleVolumeChange} aria-label="شدت صدا"/></div>}</div>
                    </div>

                    <div data-player-shortcuts dir="rtl">
                        <button type="button" data-player-tools-toggle aria-label="ابزارهای پخش" aria-expanded={showTools} onClick={() => {setShowTools(open => !open);setShowMoreMenu(false);setShowSpeedMenu(false);setShowSleepMenu(false);setShowVolumePopover(false)}}><MoreHorizontal className="h-5 w-5"/><span>ابزارها</span></button>
                        {hasQueue && <button type="button" data-player-queue-toggle aria-label="صف پخش" onClick={() => {setShowTools(false);setShowQueue(true)}}><ListMusic className="h-5 w-5"/><span>صف پخش</span></button>}
                    </div>

                    {/* Bottom controls */}
                    <div data-player-controls data-player-bottom className={`absolute z-30 rounded-2xl border border-white/[.08] bg-black/35 shadow-[0_10px_35px_rgba(0,0,0,.28)] backdrop-blur-xl ${compactInline?'bottom-2 left-2 right-2 px-2 py-2':'bottom-3 left-3 right-3 px-3 py-3 sm:bottom-4 sm:left-5 sm:right-5 sm:px-4 sm:py-3.5'}`}>
                        {/* Progress bar */}
                        <div className="group/progress mb-4 flex items-center gap-2.5 sm:gap-4">
                            <span dir="ltr" className="font-player min-w-[42px] text-center text-[11px] font-semibold tracking-wide text-white/85">{formatPersianMetaTime(safeCurrentTime)}</span>
                            <div data-seek-rail className={`relative h-2 flex-1 cursor-pointer overflow-visible rounded-full bg-white/15 ${safeDuration<=0?'animate-pulse':''}`}>
                                {!isVideo ? <AudioWaveform fileId={file.id} revision={`${file.file_unique_id || file.id}:${file.file_size || 0}`} progress={progressPercent}/> : <>
                                {/* Buffered progress can be added here */}
                                <div
                                    className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-primary-600 via-primary-500 to-primary-300 shadow-lg shadow-primary-500/30"
                                    style={{ width: `${progressPercent}%` }}
                                />
                                {safeDuration>0&&<span className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md shadow-black/40" style={{ left: `clamp(6px, ${progressPercent}%, calc(100% - 6px))` }}/>}
                                </>}
                                <input
                                    type="range"
                                    min={0}
                                    max={safeDuration || 100}
                                    value={safeCurrentTime}
                                    onChange={handleSeek} disabled={controlsLocked}
                                    aria-label="موقعیت پخش"
                                    dir="ltr"
                                    className="absolute -inset-y-2 left-0 h-6 w-full opacity-0 cursor-pointer"
                                />
                            </div>
                            <span dir="ltr" className="font-player min-w-[42px] text-center text-[11px] font-semibold tracking-wide text-white/85">{formatPersianMetaTime(safeDuration)}</span>
                        </div>

                    </div>
                    </>}
                        {/* Audio Visualization / Thumbnail for non-video files in Fullscreen */}
                        {(!isVideo || audioOnly || videoHidden) && !isMinimized && (
                            <div data-player-artwork className={`absolute z-10 flex flex-col items-center justify-center text-center animate-scale-in ${compactInline?'inset-x-2 top-12 bottom-28':'inset-x-4 top-16 bottom-44'}`}>
                                <div data-player-cover className={`shrink-0 ${compactInline?'mb-2 w-28 sm:w-36':'mb-6 w-60 sm:w-72 lg:w-80'}`}>
                                    <div data-player-cover-art className={`relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-3xl shadow-[0_12px_30px_rgba(0,0,0,.35)] ${authorizedThumbnailUrl && !audioOnly && !thumbnailFailed ? 'bg-dark-800' : 'bg-gradient-to-br from-primary-500/20 to-pink-500/20'}`}>
                                        {authorizedThumbnailUrl && !audioOnly && !thumbnailFailed ? (
                                            <img
                                                src={authorizedThumbnailUrl}
                                                alt={file.file_name}
                                                className="h-full w-full object-cover"
                                                onError={() => setThumbnailFailed(true)}
                                            />
                                        ) : (
                                            <>
                                                <div className="absolute inset-0 animate-pulse bg-gradient-to-tr from-primary-500/10 to-transparent"/>
                                                {audioOnly ? <Headphones className="h-24 w-24 text-primary-300 drop-shadow-lg" /> : videoHidden ? <EyeOff className="h-24 w-24 text-primary-300 drop-shadow-lg" /> : isVideo ? <Film className="h-24 w-24 text-primary-300 drop-shadow-lg" /> : <span className="text-8xl transform transition-transform duration-500 group-hover:scale-125 drop-shadow-lg">🎵</span>}
                                            </>
                                        )}
                                    </div>
                                    {isLoading && showLoadingStatus && !error && (
                                        <span data-player-loading-audio role="status" aria-label="در حال بارگذاری صدا" className="pointer-events-none mt-1 flex h-4 items-center justify-center gap-0.5">
                                            <i/><i/><i/><i/>
                                        </span>
                                    )}
                                </div>
                                <div data-player-track-info>
                                <p dir="auto" className={`max-w-[80vw] truncate text-start font-bold text-white drop-shadow-md ${compactInline?'text-sm':'text-2xl'}`}>{cleanFileName}</p>
                                {audioOnly && <p className="mb-2 text-sm text-dark-300">حالت فقط صدا فعاله</p>}
                                {videoHidden && !audioOnly && <p className="mb-2 text-sm text-dark-300">تصویر خاموشه؛ صدای همین ویدیو پخش می‌شه</p>}
                                {isVideo && <p className="font-player text-primary-400 font-medium" dir="ltr">{formatPersianMetaTime(safeCurrentTime)} / {formatPersianMetaTime(safeDuration)}</p>}
                                </div>
                            </div>
                        )}


                </div>
            )}

            {!isMinimized && showQueue && (
                <div className="absolute inset-0 z-[100] flex items-end justify-center bg-black/70 sm:items-center sm:p-5" onPointerUp={event=>event.stopPropagation()} onClick={() => setShowQueue(false)}>
                    <section dir="rtl" className="flex max-h-[84dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[2rem] border border-white/10 bg-dark-950 shadow-2xl sm:rounded-3xl" onClick={event => event.stopPropagation()}>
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
    );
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

// Helper button component for cleaner code
function Button({ onClick, className, children }: { onClick?: (e: any) => void, className?: string, children: React.ReactNode }) {
    return (
        <button onClick={onClick} className={className}>
            {children}
        </button>
    );
}
