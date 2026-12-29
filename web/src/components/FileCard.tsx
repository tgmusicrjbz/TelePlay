import { Check } from './Checks';
import CoverImage from './CoverImage';
/**
 * FileCard component - displays a single file in grid or list view
 */
import { startTransition, memo, useCallback, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { useCardHold } from './useCardHold';
import { Play, MoreVertical, StickyNote, Film, Music, FileText, Image, Star, Pin, Link2 } from 'lucide-react';
import { TelegramFile, formatPersianDate, formatFileSize, formatDuration, useUpdateFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import TagChips, { useVisibleCaption } from './TagChips';
import { useCardDisplayPreferences } from '../lib/cardDisplay';
import BlurredPreview from './BlurredPreview';

interface FileCardProps {
    file: TelegramFile;
    hasTranscript?: boolean;
    viewMode: 'grid' | 'dense' | 'compact' | 'list';
    selected: boolean;
    windowed?: boolean;
    selectionMode?: boolean;
    onSelect: (multi: boolean) => void;
    onPlay: () => void;
}

type LibraryProps = Pick<FileCardProps, 'viewMode' | 'selectionMode'> & {
    files: TelegramFile[];
    selected: ReadonlySet<number>;
    transcripts: ReadonlySet<number>;
    onSelect: (id:number, multi:boolean) => void;
    onPlay: (file:TelegramFile) => void;
};

type PageProps = Omit<LibraryProps, 'onPlay' | 'onSelect'> & {
    handlers: {current: Pick<LibraryProps,'onPlay'|'onSelect'>};
    windowed: boolean;
};

// Skip reconciliation of previous pages on append, even for placeholder cards.
// Limit comparisons to the items and selection flags within this page.
const FilePage = memo(function FilePage({files,selected,transcripts,handlers,...props}:PageProps){
    return <>{files.map(file=><FileCard {...props} key={file.id} file={file}
        hasTranscript={transcripts.has(file.id)} selected={selected.has(file.id)}
        onSelect={multi=>handlers.current.onSelect(file.id,multi)}
        onPlay={()=>handlers.current.onPlay(file)}/>)}</>;
}, (a,b)=>a.viewMode===b.viewMode && a.selectionMode===b.selectionMode && a.windowed===b.windowed
    && a.handlers===b.handlers && a.files.length===b.files.length && a.files.every((file,i)=>
        file===b.files[i] && a.selected.has(file.id)===b.selected.has(file.id)
        && a.transcripts.has(file.id)===b.transcripts.has(file.id)));

export function LibraryCards({files,onSelect,onPlay,...props}:LibraryProps){
    const handlers=useRef({onSelect,onPlay});
    useLayoutEffect(()=>{handlers.current={onSelect,onPlay}});
    // On narrow screens the first 20 grid cards already fill several screens.
    // Paint them before mounting the rest of the first page at lower priority.
    const [ready,setReady]=useState(()=>window.innerWidth>=640);
    const defer=!ready && props.viewMode==='grid' && !props.selectionMode && files.length>20 && files.length<=50;
    useEffect(()=>{
        if(!defer)return;
        let frame=requestAnimationFrame(()=>{
            frame=requestAnimationFrame(()=>startTransition(()=>setReady(true)));
        });
        return ()=>cancelAnimationFrame(frame);
    },[defer]);
    return <LibraryPages {...props} files={defer?files.slice(0,20):files} handlers={handlers}/>;
}

// Parent updates such as typing or transfer progress only change callbacks.
// Keep page arrays intact until the actual data or selection changes.
const LibraryPages = memo(function LibraryPages({files,handlers,...props}:Omit<PageProps,'windowed'>){
    const pages=[];
    for(let i=0;i<files.length;i+=50){
        pages.push(<FilePage key={i} {...props} handlers={handlers} files={files.slice(i,i+50)}
            windowed={files.length>100}/>);
    }
    return <>{pages}</>;
});

// A single observer for the whole library. Preserve each measured grid slot
// (and its selection geometry) while removing expensive offscreen contents.
const visibility = new WeakMap<Element,(entry:IntersectionObserverEntry)=>void>();
let observer: IntersectionObserver | undefined;
function useCardWindow(enabled:boolean){
    const [height,setHeight]=useState(0);
    const element=useRef<HTMLDivElement|null>(null);
    const attach=useCallback((node:HTMLDivElement|null)=>{
        if(element.current){
            observer?.unobserve(element.current);
            visibility.delete(element.current);
        }
        element.current=node;
        if(!node||!enabled||typeof IntersectionObserver==='undefined')return;
        observer??=new IntersectionObserver(entries=>{
            for(const entry of entries)visibility.get(entry.target)?.(entry);
        },{rootMargin:'800px 0px'});
        visibility.set(node,entry=>{
            if(entry.isIntersecting)setHeight(0);
            else if(!node.contains(document.activeElement)&&entry.boundingClientRect.height>0){
                setHeight(value=>value||entry.boundingClientRect.height);
            }
        });
        observer.observe(node);
    },[enabled]);
    return {height:enabled?height:0,attach};
}

// Stable handlers keep memoized cards current even when a parent changes its
// selection or the playback queue without changing the visual props.
export default function FileCard({onPlay, onSelect, ...props}: FileCardProps) {
    const handlers = useRef({onPlay,onSelect});
    useLayoutEffect(()=>{ handlers.current={onPlay,onSelect}; });
    const play = useCallback(()=>handlers.current.onPlay(),[]);
    const select = useCallback((multi:boolean)=>handlers.current.onSelect(multi),[]);
    const {height,attach}=useCardWindow(Boolean(props.windowed));
    if(height)return <div ref={attach} style={{height}} data-file-id={props.file.id} data-selected={props.selected}
        aria-label={props.file.file_name} onClick={()=>props.selectionMode?select(true):play()}/>;
    return <CardBody attach={attach} {...props} onPlay={play} onSelect={select}/>;
}

const CardBody = memo(function CardBody({
    file,
    attach,
    hasTranscript = false,
    viewMode,
    selected,
    selectionMode = false,
    onSelect,
    onPlay
}: FileCardProps & {attach:(node:HTMLDivElement|null)=>void}) {
    const showMenu = useAppStore(state=>state.activeContextMenu?.type==='file'&&state.activeContextMenu.item.id===file.id);
    const setActiveContextMenu = useAppStore(state=>state.setActiveContextMenu);
    const addToast = useAppStore(state=>state.addToast);
    const updateFile = useUpdateFile();
    const cardDisplay=useCardDisplayPreferences(viewMode==='list');
    const [thumbnailFailed, setThumbnailFailed] = useState(false);
    const caption = useVisibleCaption(file.description);
    const isMedia = file.file_type === 'audio' || file.file_type === 'video';
    const textFirst = Boolean(file.prefer_text_view && caption?.trim());
    const captionPreview = cardDisplay.fileDescription && caption?.trim() && (
        !selectionMode && !textFirst && ['audio','video','document','image'].includes(file.file_type)
            ? <button type="button" title="خواندن متن" aria-label={'خواندن متن '+file.file_name}
                className="mt-0.5 block max-w-full text-right text-xs leading-5 text-dark-300 hover:text-primary-200"
                onPointerDown={event=>event.stopPropagation()}
                onClick={event=>{event.stopPropagation();useAppStore.getState().setContentPreviewFile({...file,prefer_text_view:true})}}>
                <bdi dir="auto" className="line-clamp-2 [overflow-wrap:anywhere]">{caption}</bdi>
            </button>
            : <p dir="auto" className="mt-0.5 line-clamp-2 text-right text-xs leading-5 text-dark-300 [overflow-wrap:anywhere]">{caption}</p>
    );
    const transcriptBadge = isMedia && hasTranscript && (
        <span title="رونویسی آماده است" aria-label="رونویسی آماده است" className="inline-flex items-center gap-1 text-[10px] text-dark-300">
            <StickyNote aria-hidden="true" className="h-3 w-3"/>رونویسی
        </span>
    );
    const {held:longPressed, handlers:hold, cancel:cancelHold} = useCardHold(onSelect);
    const favorite = updateFile.isPending ? updateFile.variables?.is_favorite ?? file.is_favorite : file.is_favorite;
    const toggleFavorite = async (event: React.MouseEvent) => {
        event.stopPropagation();
        try {
            await updateFile.mutateAsync({ id: file.id, is_favorite: !file.is_favorite });
        } catch {
            addToast('تغییر نشان فایل ذخیره نشد.', 'error');
            return;
        }
        addToast(file.is_favorite ? 'از نشان‌شده‌ها برداشته شد' : 'به نشان‌شده‌ها اضافه شد ⭐');
    };

    const handleContextMenu = (e: React.MouseEvent) => {
        cancelHold();
        e.preventDefault();
        e.stopPropagation();
        if (longPressed.current) return;
        if (!selected) {
            onSelect(false);
        }
        setActiveContextMenu({ type: 'file', item: file, x: e.clientX, y: e.clientY });
    };

    const handleClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (longPressed.current) { longPressed.current = false; return; }
        if (selectionMode) onSelect(true);
        else onPlay();
    };

    // Generate authenticated stream URL for thumbnail
    const token = localStorage.getItem('access_token');
    const original = file.file_type === 'image' ? file.stream_url : null;
    const [retryOriginal, setRetryOriginal] = useState<string>();
    const previewSize = viewMode === 'list' ? 128 : viewMode === 'grid' ? 480 : 256;
    const source = file.thumbnail_url || original;
    const cardUrl = source?.replace(/(\/api\/stream\/\d+)(?:\/thumbnail)?(?=\?|$)/, '$1/thumbnail');
    const preview = cardUrl?.includes('/thumbnail') && !cardUrl.startsWith('blob:')
        ? cardUrl + (cardUrl.includes('?') ? '&' : '?') + 'preview=' + previewSize : source;
    const thumbnailSource = textFirst ? null : retryOriginal === preview ? original : preview;
    const failThumbnail = () => {
        if (!file.thumbnail_url && original && preview && thumbnailSource !== original) setRetryOriginal(preview);
        else setThumbnailFailed(true);
    };
    const authorizedThumbnailUrl = thumbnailSource
        ? thumbnailSource.startsWith('blob:') ? thumbnailSource : `${thumbnailSource}${thumbnailSource.includes('?') ? '&' : '?'}token=${encodeURIComponent(token || '')}`
        : null;
    useEffect(() => setThumbnailFailed(false), [authorizedThumbnailUrl]);

    const fallbackThumbnail = (large = false) => <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-gradient-to-br from-primary-500/25 via-dark-900 to-pink-500/20"><div className="absolute -left-6 -top-6 h-20 w-20 rounded-full bg-primary-400/10 blur-2xl"/><div className="absolute -bottom-7 -right-5 h-20 w-20 rounded-full bg-pink-400/10 blur-2xl"/><span className={`relative flex items-center justify-center rounded-2xl border border-white/10 bg-black/20 text-primary-200 shadow-xl ${large ? 'h-16 w-16' : 'h-10 w-10'}`}>{getIcon()}</span></div>;

    const getIcon = () => {
        if (textFirst) return <FileText className="w-8 h-8 text-blue-400" />;
        switch (file.file_type) {
            case 'video': return <Film className="w-8 h-8 text-primary-400" />;
            case 'audio': return <Music className="w-8 h-8 text-pink-400" />;
            case 'image': return <Image className="w-8 h-8 text-emerald-400" />;
            default: return <FileText className="w-8 h-8 text-blue-400" />;
        }
    };

    const getSmallIcon = () => {
        if (textFirst) return <FileText className="w-3 h-3 text-blue-400" />;
        switch (file.file_type) {
            case 'video': return <Film className="w-3 h-3 text-primary-400" />;
            case 'audio': return <Music className="w-3 h-3 text-pink-400" />;
            case 'image': return <Image className="w-3 h-3 text-emerald-400" />;
            default: return <FileText className="w-3 h-3 text-blue-400" />;
        }
    };

    const typeLabel = textFirst ? 'متن' : (({ video: 'ویدیو', audio: 'صدا', image: 'عکس', document: 'سند', text: 'متن' } as Record<string, string>)[file.file_type] || 'فایل');

    if (viewMode === 'list') {
        return (
            <div
                className={`library-card relative flex items-center gap-2 md:gap-4 rounded-2xl p-3 cursor-pointer active:scale-[0.99]
                    ${selected
                        ? 'text-primary-100'
                        : ''
                    }`}
                data-selected={selected}
                onClick={handleClick}
                onContextMenu={handleContextMenu}
                {...hold}
                ref={attach} data-file-id={file.id}
            >
            <BlurredPreview active={Boolean(file.is_blurred)} card compact />
            {selectionMode && <div className="absolute left-0 top-0 z-30 flex h-11 w-11 items-center justify-center"><div className={`flex h-6 w-6 items-center justify-center selection-box border ${selected ? 'border-primary-400 bg-primary-500 text-white' : 'border-white/30 bg-dark-900/90'}`}>{selected && <Check className="h-4 w-4" />}</div></div>}
            {cardDisplay.statusBadges&&file.is_pinned && <span className="absolute left-10 top-2 z-10 text-primary-300" title="پین‌شده"><Pin className="h-3.5 w-3.5 fill-current"/></span>}
            <button onClick={toggleFavorite} disabled={updateFile.isPending} className={`absolute right-2 top-2 z-10 rounded-full p-1.5 ${favorite ? 'bg-amber-400/15 text-amber-300' : 'text-dark-500 opacity-0 group-hover:opacity-100'}`} aria-pressed={Boolean(favorite)} title={favorite ? 'برداشتن نشان' : 'نشان کردن'}><Star className={`h-3.5 w-3.5 ${favorite ? 'fill-current' : ''}`}/></button>
                <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-white/[0.05] bg-dark-800/80">
                    <div className="absolute inset-0 flex items-center justify-center transition duration-300">
                        {authorizedThumbnailUrl && !thumbnailFailed ? (
                            <CoverImage src={authorizedThumbnailUrl} alt={file.file_name} loading="lazy" decoding="async" className="h-full w-full object-cover" onError={failThumbnail} />
                        ) : (
                            fallbackThumbnail()
                        )}
                    </div>
                </div>

                <div className="min-w-0 flex-1">
                    <bdi dir="auto" className={`block truncate text-right text-sm font-medium ${selected ? 'text-primary-200' : 'text-white'}`}>{file.file_name}</bdi>
                    {captionPreview}
                    {cardDisplay.fileTags&&<TagChips tags={file.tags} compact show={cardDisplay.listFields?.fileTags}/>}
                    {cardDisplay.statusBadges && transcriptBadge && <div className="mt-1">{transcriptBadge}</div>}
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-dark-400 empty:hidden md:hidden">
                        {cardDisplay.statusBadges && file.is_shortcut && <span className="flex items-center gap-1 text-primary-300" title="بدون مصرف فضای اضافه"><Link2 className="h-3 w-3"/>میان‌بر</span>}
                        {cardDisplay.fileType && <span className="flex items-center gap-1">{getSmallIcon()}{typeLabel}</span>}
                        {cardDisplay.fileSize && file.file_size>0 && <span>{formatFileSize(file.file_size)}</span>}
                        {!textFirst && cardDisplay.fileDuration && !!file.duration && <bdi dir="ltr">{formatDuration(file.duration)}</bdi>}
                        {!textFirst && cardDisplay.fileProgress && !!file.last_pos && !!file.duration && file.last_pos/file.duration>0.05 &&
                            <span className="text-primary-400">{Math.min(1,file.last_pos/file.duration).toLocaleString('fa-IR',{style:'percent'})}</span>}
                        {cardDisplay.fileDate && file.updated_at && <time dateTime={file.updated_at}>{formatPersianDate(file.updated_at)}</time>}
                    </div>
                </div>

                <div className="hidden max-w-[52%] shrink-0 flex-wrap items-center justify-end gap-y-1 text-xs text-dark-300 empty:!hidden md:flex">
                    {cardDisplay.fileType && <span className="inline-flex w-16 items-center gap-1">{getSmallIcon()}{typeLabel}</span>}
                    {cardDisplay.fileSize && <span className="w-20">{file.file_size>0?formatFileSize(file.file_size):'—'}</span>}
                    {cardDisplay.fileDuration && <bdi dir="ltr" className="w-16 text-center tabular-nums">{isMedia && file.duration ? formatDuration(file.duration) : '—'}</bdi>}
                    {cardDisplay.fileProgress && <span className="w-12 text-center tabular-nums">{isMedia && file.duration && file.last_pos ? Math.min(1,file.last_pos/file.duration).toLocaleString('fa-IR',{style:'percent'}) : '—'}</span>}
                    {cardDisplay.fileDate && file.updated_at && <time dateTime={file.updated_at}>{formatPersianDate(file.updated_at)}</time>}
                </div>
                {selectionMode && <span className="hidden w-8 shrink-0 md:block" aria-hidden="true"/>}
                {!selectionMode && <div className="relative z-30 shrink-0">
                    <button
                        aria-label="گزینه‌های فایل" aria-haspopup="dialog" aria-expanded={showMenu}
                        onClick={(e) => {
                            e.stopPropagation();
                            if (showMenu) {
                                setActiveContextMenu(null);
                            } else {
                                const rect = e.currentTarget.getBoundingClientRect();
                                setActiveContextMenu({ type: 'file', item: file, x: rect.right, y: rect.bottom, anchorTop: rect.top });
                            }
                        }}
                        className={`p-2 rounded-lg transition-colors ${showMenu ? 'bg-white/10 text-white' : 'hover:bg-white/[0.08] text-dark-300'}`}
                    >
                        <MoreVertical className="w-4 h-4" />
                    </button>
                </div>}
            </div>
        );
    }

    // Grid view
    const dense = viewMode === 'dense';
    const compact = viewMode === 'compact';
    const tight = dense || compact;
    return (
        <div
            className={`library-card min-w-0 max-w-full overflow-hidden ${compact ? 'p-1' : dense ? 'p-2' : 'p-3'} rounded-2xl cursor-pointer group relative select-none
                ${selected
                    ? 'text-primary-100'
                    : ''
                }`}
            data-selected={selected}
            onClick={handleClick}
            onContextMenu={handleContextMenu}
            {...hold}
            ref={attach} data-file-id={file.id}
        >
            <BlurredPreview active={Boolean(file.is_blurred)} card />
            {selectionMode && <div className="absolute left-0 top-0 z-30 flex h-11 w-11 items-center justify-center"><div className={`flex h-6 w-6 items-center justify-center selection-box border ${selected ? 'border-primary-400 bg-primary-500 text-white' : 'border-white/30 bg-dark-900/90'}`}>{selected && <Check className="h-4 w-4" />}</div></div>}
            {!tight&&cardDisplay.statusBadges&&file.is_pinned && <span className="absolute left-10 top-2 z-20 rounded-full bg-dark-950/75 p-1.5 text-primary-300" title="پین‌شده"><Pin className="h-3.5 w-3.5 fill-current"/></span>}
            {!tight&&cardDisplay.statusBadges&&file.is_shortcut && <span className="absolute bottom-14 right-3 z-20 flex max-w-[calc(100%-1.5rem)] items-center gap-1 truncate rounded-full border border-white/10 bg-dark-950/80 px-2 py-1 text-[10px] text-primary-200" title="نسخه تکراری؛ به فایل اصلی وصل است و فضای کانال را دوباره مصرف نمی‌کند"><Link2 className="h-3 w-3 shrink-0"/> بدون فضای اضافه</span>}
            <button onClick={toggleFavorite} disabled={updateFile.isPending} className={`absolute right-2 top-2 z-20 flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-dark-950/75 backdrop-blur ${favorite ? 'text-amber-300' : 'text-white/65 opacity-0 group-hover:opacity-100'}`} aria-pressed={Boolean(favorite)} title={favorite ? 'برداشتن نشان' : 'نشان کردن'}><Star className={`h-4 w-4 ${favorite ? 'fill-current' : ''}`}/></button>
            <div className={`${compact?'aspect-square':'aspect-video'} rounded-lg ${compact?'mb-1':dense ? 'mb-2' : 'mb-3'} overflow-hidden relative border ${selected ? 'border-primary-500/20' : 'border-white/[0.05]'} bg-dark-900/50`}>
                <div className="absolute inset-0 transition duration-300">
                    {authorizedThumbnailUrl && !thumbnailFailed ? (
                        <>
                            <CoverImage src={authorizedThumbnailUrl} alt={file.file_name} loading="lazy" decoding="async" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105" onError={failThumbnail} />
                            <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100"></div>
                        </>
                    ) : (
                        textFirst ? <div className="flex h-full items-center bg-primary-500/[.07] px-3 pt-5">
                            <p dir="auto" className="line-clamp-3 text-right text-xs leading-6 text-dark-100 [overflow-wrap:anywhere]">{caption}</p>
                        </div> : fallbackThumbnail(true)
                    )}
                </div>
                {/* Progress Bar */}
                {!textFirst&&cardDisplay.fileProgress&&!!file.last_pos && !!file.duration && (file.last_pos / file.duration > 0.05) && (
                    <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/40">
                        <div
                            className="h-full bg-primary-500"
                            style={{ width: `${Math.min(100, (file.last_pos / file.duration) * 100)}%` }}
                        />
                    </div>
                )}

                {/* Duration badge */}
                {!compact&&!textFirst&&cardDisplay.fileDuration&&!!file.duration && (
                    <div className="absolute bottom-1.5 right-1.5 dark-media-overlay bg-black/60 backdrop-blur-md px-1.5 py-0.5 rounded text-[10px] font-medium text-white shadow-sm">
                        {formatDuration(file.duration)}
                    </div>
                )}

                {/* Play overlay for video/audio */}
                {!textFirst&&(file.file_type === 'video' || file.file_type === 'audio') && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all duration-300">
                        <button type="button" aria-label={`پخش ${file.file_name}`} onClick={event=>{event.stopPropagation();onPlay()}} className="pointer-events-auto w-10 h-10 rounded-full bg-white/10 backdrop-blur-md flex items-center justify-center shadow-lg border border-white/20 hover:scale-110 transition-transform">
                            <Play className="w-4 h-4 text-white ml-0.5" fill="currentColor" />
                        </button>
                    </div>
                )}
            </div>

            <div className="flex min-w-0 items-start justify-between gap-1">
                <div className="min-w-0 flex-1">
                    <bdi dir="auto" className={`block truncate text-right font-medium transition-colors ${compact?'px-0.5 text-[10px]':dense?'text-xs':'text-sm'} ${selected ? 'text-primary-200' : 'text-white group-hover:text-primary-300'}`} title={file.file_name}>
                        {file.file_name}
                    </bdi>
                    {transcriptBadge && <div className="mt-1">{transcriptBadge}</div>}
                    {!tight&&!textFirst&&captionPreview}
                    {!tight&&cardDisplay.fileTags&&<TagChips tags={file.tags} compact/>}
                    {!tight&&<div className="file-metadata mt-1 flex min-w-0 items-center gap-2 overflow-hidden">
                        {cardDisplay.fileType&&<span className={`flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md border ${
                            selected
                            ? 'bg-primary-500/20 border-primary-500/20 text-primary-300'
                            : 'bg-dark-800 border-white/[0.05] text-dark-400 group-hover:border-white/[0.1]'
                        }`}>
                            {getSmallIcon()}
                            <span>{typeLabel}</span>
                        </span>}
                        {cardDisplay.fileSize&&file.file_size>0&&<p className="text-[10px] text-dark-500">
                            {formatFileSize(file.file_size)}
                        </p>}
                    </div>}
                </div>

                {!selectionMode && <div className={`z-30 shrink-0 transition-opacity ${compact?'absolute left-1 top-1 md:relative md:left-auto md:top-auto':'relative'}`}>
                   <button
                        aria-label="گزینه‌های فایل" aria-haspopup="dialog" aria-expanded={showMenu}
                        onClick={(e) => {
                            e.stopPropagation();
                            if (showMenu) {
                                setActiveContextMenu(null);
                            } else {
                                const rect = e.currentTarget.getBoundingClientRect();
                                setActiveContextMenu({ type: 'file', item: file, x: rect.right, y: rect.bottom, anchorTop: rect.top });
                            }
                        }}
                        className={`${compact?'border border-white/10 bg-dark-950/70 p-1':'p-1.5'} rounded-lg transition-colors ${showMenu ? 'bg-white/10 text-white' : 'hover:bg-white/[0.08] text-dark-300'}`}
                    >
                        <MoreVertical className={compact?'h-3 w-3':'h-4 w-4'} />
                    </button>
                </div>}
            </div>
        </div>
    );
} );
