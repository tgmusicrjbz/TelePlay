import { AutoTextarea } from './AutoTextarea';
import './markdown-reader.css';
import { useChatMedia, stepChatMedia } from '../lib/chatMedia';
import SheetPresence from './SheetPresence';
import { useVisibleCaption } from './TagChips';
import { Check } from './Checks';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowRight, Bold, BookOpen, Braces, ChevronLeft, ChevronRight, Code2, Copy, Download, Eraser, ExternalLink, Eye, EyeOff, FileBox, FileText, Heading1, Image as ImageIcon, ImagePlus, Italic, Link, Link2, List, ListChecks, ListOrdered, Maximize2, Minimize2, Minus, Moon, MoreVertical, MoveHorizontal, PanelBottomClose, Pencil, Plus, Quote, Redo2, RemoveFormatting, ScanText, Scissors, Settings2, Smartphone, Sigma, Sparkles, Strikethrough, Sun, Table2, Underline, Undo2, Wand2, WrapText, X, ZoomIn, ZoomOut } from 'lucide-react';
import { api, canPreviewText, type TelegramFile, useFiles, useRefineSTTText, useUpdateFile, useUploadFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import { cacheTextFile, getOfflineText, updateOfflineTextDraft } from '../lib/offline';
import CustomSelect from './CustomSelect';
import { lazy, Suspense } from 'react';
import { useShallow } from 'zustand/react/shallow';
import EmbeddedImageStrip from './EmbeddedImageStrip';
import InternalFileLinkPicker from './InternalFileLinkPicker';
import ZoomableImage from './ZoomableImage';
import { getMarkdownReaderLayout, getMarkdownSettings, getMarkdownThemeOptions, markdownFonts, MarkdownSettings, saveMarkdownReaderLayout } from '../lib/markdownSettings';
import { downloadFileToDevice } from '../lib/deviceDownload';
import {shortcutAction} from '../lib/keyboardShortcuts';
import {applyInlineStyleChange,highlightColors,InlineSourceSelection,InlineStyleChange,rangeForInlineSelection,removeInlineSelection,repairLegacyInlineStyles,resolveInlineSelection,sourceStyleAt,textColors,updateInlineStyle} from '../lib/inlineTextStyles';

const Reader = lazy(() => import('./MarkdownContent'));
const Inline = lazy(() => import('./MarkdownInline').then(module => ({default:module.MarkdownInline})));
function MarkdownContent(props: React.ComponentProps<typeof Reader>) {
    return <Suspense fallback={<div className="whitespace-pre-wrap">{props.content}</div>}><Reader {...props}/></Suspense>;
}
function MarkdownInline(props: React.ComponentProps<typeof Inline>) {
    return <Suspense fallback={props.content}><Inline {...props}/></Suspense>;
}
const readerFonts=markdownFonts;
const emptyImageItems:TelegramFile[]=[];

export default function ContentPreview() {
    const { contentPreviewFile: file, contentPreviewHistory, setContentPreviewFile, goBackContentPreview, addToast, isContentPreviewMinimized, setContentPreviewMinimized, isPlayerMinimized, previewFile } = useAppStore(useShallow(state=>({
        contentPreviewFile:state.contentPreviewFile,contentPreviewHistory:state.contentPreviewHistory,
        setContentPreviewFile:state.setContentPreviewFile,goBackContentPreview:state.goBackContentPreview,
        addToast:state.addToast,isContentPreviewMinimized:state.isContentPreviewMinimized,
        setContentPreviewMinimized:state.setContentPreviewMinimized,isPlayerMinimized:state.isPlayerMinimized,
        previewFile:state.previewFile,
    })));
    const syncDescription = (updated: TelegramFile) => {
        const {contentPreviewFile,contentPreviewHistory} = useAppStore.getState();
        if (contentPreviewFile?.id!==updated.id) return;
        useAppStore.setState({
            contentPreviewFile:{...contentPreviewFile,description:updated.description},
            contentPreviewHistory:contentPreviewHistory.map(entry=>entry.id===updated.id?{...entry,description:updated.description}:entry),
        });
    };
    const gallery=useChatMedia(state=>state.files);
    const chatPhoto=file?.file_type==='image'&&gallery.some(item=>item.id===file.id);
    const imageCaption=useVisibleCaption(file?._packCaption||file?.description)?.trim();
    const [localSource,setLocalSource]=useState<{blob:Blob;url:string}>();
    useLayoutEffect(()=>{
        const blob=file?.offlineBlob;
        if(!blob){setLocalSource(undefined);return}
        const url=URL.createObjectURL(blob);
        setLocalSource({blob,url});
        return ()=>URL.revokeObjectURL(url);
    },[file?.offlineBlob]);
    const [content, setContent] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [editing, setEditing] = useState(false);
    const [editorPreview,setEditorPreview]=useState(false);
    const [editorSelection,setEditorSelection]=useState<{top:number;left:number}|null>(null);
    const [editorMenu,setEditorMenu]=useState<'format'|'color'|'block'>('format');
    const [draft, setDraft] = useState('');
    const [savedDraft, setSavedDraft] = useState('');
    const [saving, setSaving] = useState(false);
    const [inlineSelection,setInlineSelection]=useState<(InlineSourceSelection&{top:number;left:number;visibleText:string;all?:boolean})|null>(null);
    const inlineSelectionRef=useRef<(InlineSourceSelection&{top:number;left:number;visibleText:string;all?:boolean})|null>(null);
    const [inlineMenu,setInlineMenu]=useState<'format'|'color'>('format');
    const [inlineSaving,setInlineSaving]=useState(false);
    const inlineContentRef=useRef('');
    const renderedInlineContentRef=useRef('');
    const backdropPointerStartedRef=useRef(false);
    const minimizedReaderRef=useRef<HTMLDivElement>(null);
    const [readerBadgePosition,setReaderBadgePosition]=useState<{left:number;top:number}|null>(null);
    const readerBadgeDrag=useRef<{pointerId:number;startX:number;startY:number;left:number;top:number;moved:boolean}|null>(null);
    const suppressReaderBadgeClick=useRef(false);
    const startReaderBadgeDrag=(event:React.PointerEvent<HTMLDivElement>)=>{if(event.button!==0||!minimizedReaderRef.current)return;const button=(event.target as HTMLElement).closest('button');if(button&&button.title!=='بازکردن متن')return;const bounds=minimizedReaderRef.current.getBoundingClientRect();readerBadgeDrag.current={pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,left:bounds.left,top:bounds.top,moved:false};(button||event.currentTarget).setPointerCapture(event.pointerId)};
    const moveReaderBadge=(event:React.PointerEvent<HTMLDivElement>)=>{const drag=readerBadgeDrag.current;if(!drag||drag.pointerId!==event.pointerId||!minimizedReaderRef.current)return;const dx=event.clientX-drag.startX;const dy=event.clientY-drag.startY;if(!drag.moved&&Math.hypot(dx,dy)<6)return;drag.moved=true;const width=minimizedReaderRef.current.offsetWidth;const height=minimizedReaderRef.current.offsetHeight;setReaderBadgePosition({left:Math.max(8,Math.min(window.innerWidth-width-8,drag.left+dx)),top:Math.max(8,Math.min(window.innerHeight-height-8,drag.top+dy))})};
    const endReaderBadgeDrag=(event:React.PointerEvent<HTMLDivElement>)=>{if(readerBadgeDrag.current?.pointerId!==event.pointerId)return;suppressReaderBadgeClick.current=readerBadgeDrag.current.moved;readerBadgeDrag.current=null;const target=event.target as HTMLElement;if(target.hasPointerCapture(event.pointerId))target.releasePointerCapture(event.pointerId)};
    const inlineRestoreRef=useRef<{content:string;selection:InlineSourceSelection;visibleText:string}|null>(null);
    const captureInlineSelectionRef=useRef<()=>void>(()=>undefined);
    const selectingTextRef=useRef(false);
    const inlineSaveJobs=useRef(new Map<number,{userId:number;latest:string|null;saving:boolean;timer:number|null;retries:number;promise:Promise<void>|null}>());
    const inlineCacheTimers=useRef(new Map<number,number>());
    const inlineFlushRef=useRef<(fileId:number)=>Promise<void>>(()=>Promise.resolve());
    const inlineUndo=useRef<string[]>([]);
    const inlineRedo=useRef<string[]>([]);
    const uploadAttachment=useUploadFile();
    const attachmentInput=useRef<HTMLInputElement>(null);
    const shortcutHandler=useRef<(event:KeyboardEvent)=>void>();
    const [imageFailed, setImageFailed] = useState(false);
    const [imageRetry, setImageRetry] = useState(0);
    const [imageScale, setImageScale] = useState(1);
    const [imageQuality,setImageQuality]=useState<'optimized'|'original'>('optimized');
    const [imageDescriptionVisible,setImageDescriptionVisible]=useState(true);
    const [imageDescriptionWidth,setImageDescriptionWidth]=useState(320);
    const imageDescriptionDrag=useRef<{pointerId:number;startX:number;startWidth:number}|null>(null);
    const imageNavigationRef=useRef(false);
    const [photoCaptionOpen,setPhotoCaptionOpen]=useState(false);
    const photoFrame=useRef<HTMLDivElement>(null);
    const travel=useRef(0);
    useLayoutEffect(()=>{
        setPhotoCaptionOpen(false);
        const step=travel.current;
        travel.current=0;
        if(!step||window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
        const motion=photoFrame.current?.animate?.([
            {transform:'translateX('+(-step*28)+'%)',opacity:.4},
            {transform:'none',opacity:1}
        ],{duration:230,easing:'cubic-bezier(.22,1,.36,1)'});
        return ()=>motion?.cancel();
    },[file?.id]);
    const [openingExternal,setOpeningExternal]=useState(false);
    const [readerFullscreen, setReaderFullscreen] = useState(false);
    const initialMarkdown=useRef<MarkdownSettings>(getMarkdownSettings());
    const initialLayout=useRef(getMarkdownReaderLayout(initialMarkdown.current));
    const [readerChromeHidden,setReaderChromeHidden]=useState(initialLayout.current.focus);
    const [readerHeaderVisible,setReaderHeaderVisible]=useState(initialLayout.current.header);
    const [readerActionsVisible,setReaderActionsVisible]=useState(initialLayout.current.actions);
    const [readerFontSize, setReaderFontSize] = useState(initialMarkdown.current.fontSize);
    const [readerLineHeight, setReaderLineHeight] = useState(initialMarkdown.current.lineHeight);
    const [readerTone, setReaderTone] = useState(initialMarkdown.current.theme);
    const [readerFont, setReaderFont] = useState(initialMarkdown.current.font);
    const [readerWrap, setReaderWrap] = useState(initialMarkdown.current.wrap);
    const [readerWide, setReaderWide] = useState(initialMarkdown.current.wide);
    const [readerAlign, setReaderAlign] = useState<'right' | 'left' | 'center' | 'justify'>(initialMarkdown.current.align);
    const [readerDirection,setReaderDirection]=useState<'rtl'|'ltr'>(initialMarkdown.current.direction);
    const [textAttachmentPosition,setTextAttachmentPosition]=useState<'start'|'end'>(initialMarkdown.current.textAttachmentPosition);
    const [readerToolsVisible,setReaderToolsVisible]=useState(initialLayout.current.display);
    const [readerActionVisibility,setReaderActionVisibility]=useState(initialMarkdown.current.readerActions);
    const [readerToneOptions,setReaderToneOptions]=useState(getMarkdownThemeOptions);
    const [showInternalLinkPicker,setShowInternalLinkPicker]=useState(false);
    const [showAIEditor,setShowAIEditor]=useState(false);
    const [aiVersions,setAIVersions]=useState<string[]>([]);
    const [aiVersion,setAIVersion]=useState(0);
    const [aiText,setAIText]=useState('');
    const [aiPrompt,setAIPrompt]=useState('');
    const [aiStatus,setAIStatus]=useState('');
    const [aiError,setAIError]=useState('');
    const refineText=useRefineSTTText();
    const updateFile=useUpdateFile();
    const previewRef = useRef<HTMLElement>(null);
    const editorRef = useRef<HTMLTextAreaElement>(null);
    // A delayed initial fetch must never replace a locally saved version.
    const textLoadVersionRef = useRef(0);
    const textFirst = Boolean(file?.prefer_text_view);
    const textReader = Boolean(file && (canPreviewText(file) || textFirst));
    const show = !!file && (textFirst || (file.file_type !== 'audio' && file.file_type !== 'video'));
    const isTouchSelection=window.matchMedia('(pointer: coarse)').matches||window.innerWidth<640;
    const {data:imageNeighborhood,isError:neighborsFailed}=useQuery({queryKey:['image-neighbors',file?.id],
        placeholderData:previous=>previous?.items.some(item=>item.id===file?.id&&item.user_id===file.user_id)?previous:undefined,
        queryFn:async()=> (await api.get<{items:TelegramFile[]}>(`/files/${file!.id}/image-neighbors`)).data,enabled:!chatPhoto&&show&&file?.file_type==='image'&&!textFirst&&Boolean(file?.id&&file.id>0)&&navigator.onLine,staleTime:30_000});
    const {data:imageLibrary}=useFiles(undefined,'image','',1,'created:desc',false,false,false,false,false,!chatPhoto&&show&&file?.file_type==='image'&&!textFirst&&(!navigator.onLine||file.id<0||neighborsFailed));
    const imageItems=chatPhoto?gallery.filter(item=>item.file_type==='image'):imageNeighborhood?.items||imageLibrary?.files||emptyImageItems;
    const imageIndex=file?.file_type==='image'?imageItems.findIndex(item=>item.id===file.id):-1;
    const showImageAt=(index:number)=>{const next=imageItems[index];if(next&&next.id!==file?.id){travel.current=Math.sign(index-imageIndex);imageNavigationRef.current=true;setContentPreviewFile({...next,prefer_text_view:false})}};
    const maxImageDescriptionWidth=()=>Math.max(240,Math.min(560,(previewRef.current?.clientWidth??window.innerWidth)-340));
    const resizeImageDescription=(width:number)=>setImageDescriptionWidth(Math.max(240,Math.min(maxImageDescriptionWidth(),width)));
    const startImageDescriptionResize=(event:React.PointerEvent<HTMLDivElement>)=>{if(event.button!==0)return;event.preventDefault();imageDescriptionDrag.current={pointerId:event.pointerId,startX:event.clientX,startWidth:event.currentTarget.parentElement?.offsetWidth??imageDescriptionWidth};event.currentTarget.setPointerCapture(event.pointerId)};
    const moveImageDescriptionResize=(event:React.PointerEvent<HTMLDivElement>)=>{const drag=imageDescriptionDrag.current;if(drag?.pointerId!==event.pointerId)return;resizeImageDescription(drag.startWidth+drag.startX-event.clientX)};
    const endImageDescriptionResize=(event:React.PointerEvent<HTMLDivElement>)=>{if(imageDescriptionDrag.current?.pointerId!==event.pointerId)return;imageDescriptionDrag.current=null;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId)};

    useEffect(()=>{if(!file)setImageDescriptionVisible(true)},[file]);
    useEffect(() => { const settings=getMarkdownSettings();const layout=getMarkdownReaderLayout(settings);setImageFailed(false);setImageRetry(0);setImageScale(1);setImageQuality('optimized');if(!imageNavigationRef.current)setReaderFullscreen(false);imageNavigationRef.current=false;setReaderChromeHidden(layout.focus);setReaderHeaderVisible(layout.header);setReaderActionsVisible(layout.actions);setReaderToolsVisible(layout.display);setReaderActionVisibility(settings.readerActions);setEditing(false);setEditorPreview(true);setEditorSelection(null); }, [file?.id]);
    useEffect(()=>{inlineUndo.current=[];inlineRedo.current=[];inlineRestoreRef.current=null;inlineSelectionRef.current=null;setInlineSelection(null);setInlineSaving(false)},[file?.id]);
    useEffect(()=>{if(!inlineRestoreRef.current||inlineRestoreRef.current.content===content)inlineContentRef.current=content},[content]);
    useLayoutEffect(()=>{inlineSelectionRef.current=inlineSelection},[inlineSelection]);
    useLayoutEffect(()=>{
        renderedInlineContentRef.current=content;
        const pending=inlineRestoreRef.current;
        if(!pending||pending.content!==content||!previewRef.current)return;
        inlineRestoreRef.current=null;
        const range=rangeForInlineSelection(previewRef.current,content,pending.selection,pending.visibleText);
        const selection=window.getSelection();
        if(range&&selection){selection.removeAllRanges();selection.addRange(range);const refreshed=resolveInlineSelection(content,range);if(refreshed)setInlineSelection(current=>{const next=current?{...refreshed,top:current.top,left:current.left,visibleText:pending.visibleText}:current;inlineSelectionRef.current=next;return next})}
    },[content]);
    useEffect(()=>{
        let timer:number|null=null;
        const changed=()=>{
            if(timer!==null){window.clearTimeout(timer);timer=null}
            if(selectingTextRef.current)return;
            const selection=window.getSelection();
            if(!selection||selection.isCollapsed){inlineSelectionRef.current=null;setInlineSelection(null);return}
            if(window.matchMedia('(pointer: coarse)').matches){
                const selectedText=selection.toString();
                setInlineSelection(current=>current?.visibleText===selectedText?current:null);
            }
            timer=window.setTimeout(()=>{timer=null;if(!selectingTextRef.current)captureInlineSelectionRef.current()},window.matchMedia('(pointer: coarse)').matches?260:40);
        };
        const pointerFinished=()=>{
            if(!selectingTextRef.current)return;
            selectingTextRef.current=false;
            window.requestAnimationFrame(()=>captureInlineSelectionRef.current());
        };
        document.addEventListener('selectionchange',changed);
        document.addEventListener('pointerup',pointerFinished,true);
        document.addEventListener('pointercancel',pointerFinished,true);
        return()=>{document.removeEventListener('selectionchange',changed);document.removeEventListener('pointerup',pointerFinished,true);document.removeEventListener('pointercancel',pointerFinished,true);if(timer!==null)window.clearTimeout(timer)};
    },[]);
    useEffect(()=>{const retry=()=>{for(const [id,job] of inlineSaveJobs.current){if(job.latest!==null){job.retries=0;void inlineFlushRef.current(id)}}};window.addEventListener('online',retry);return()=>window.removeEventListener('online',retry)},[]);
    useEffect(()=>{const listener=(event:KeyboardEvent)=>shortcutHandler.current?.(event);document.addEventListener('keydown',listener,true);return()=>document.removeEventListener('keydown',listener,true)},[]);
    useEffect(()=>{const sync=()=>setReaderToneOptions(getMarkdownThemeOptions());window.addEventListener('komod-markdown-themes-changed',sync);return()=>window.removeEventListener('komod-markdown-themes-changed',sync)},[]);
    useEffect(()=>{const sync=()=>{const next=getMarkdownSettings();setReaderDirection(next.direction);setTextAttachmentPosition(next.textAttachmentPosition);setReaderActionVisibility(next.readerActions)};window.addEventListener('komod-markdown-settings-changed',sync);return()=>window.removeEventListener('komod-markdown-settings-changed',sync)},[]);

    useEffect(()=>{
        const startEditing=(event:Event)=>{const requested=(event as CustomEvent<{fileId?:number}>).detail?.fileId;if(file&&textReader&&(!requested||requested===file.id)){if(textFirst)setDraft(file.description?.trim()||'');setEditorPreview(true);setEditing(true)}};
        window.addEventListener('komod-preview-edit',startEditing);
        return()=>window.removeEventListener('komod-preview-edit',startEditing);
    },[file, textFirst, textReader]);

    useEffect(() => {
        localStorage.setItem('komod-reader-font-size', String(readerFontSize));
        localStorage.setItem('komod-reader-line-height', String(readerLineHeight));
        localStorage.setItem('komod-reader-tone', readerTone);
        localStorage.setItem('komod-reader-font', readerFont);
        window.dispatchEvent(new Event('komod-reader-font-changed'));
        localStorage.setItem('komod-reader-wrap', readerWrap ? 'on' : 'off');
        localStorage.setItem('komod-reader-wide', readerWide ? 'on' : 'off');
        localStorage.setItem('komod-reader-align', readerAlign);
        localStorage.setItem('komod-reader-direction',readerDirection);
        localStorage.setItem('komod-reader-tools',readerToolsVisible?'visible':'hidden');
    }, [readerFontSize, readerLineHeight, readerTone, readerFont, readerWrap, readerWide, readerAlign, readerDirection, readerToolsVisible]);
    useEffect(()=>{if(!file)return;const settings=getMarkdownSettings();if(settings.rememberReaderLayout)saveMarkdownReaderLayout({header:readerHeaderVisible,actions:readerActionsVisible,display:readerToolsVisible,focus:readerChromeHidden})},[file,readerActionsVisible,readerChromeHidden,readerHeaderVisible,readerToolsVisible]);

    useEffect(() => {
        const syncFullscreen = () => {
            if (!document.fullscreenElement) setReaderFullscreen(false);
        };
        document.addEventListener('fullscreenchange', syncFullscreen);
        return () => document.removeEventListener('fullscreenchange', syncFullscreen);
    }, []);

    useEffect(() => {
        if (!show || !file || (!canPreviewText(file) && !textFirst)) return;
        let cancelled = false;
        const loadVersion = ++textLoadVersionRef.current;
        setLoading(true);
        setContent('');
        setError('');
        const loadText = async () => {
            if (textFirst) {
                const label = file.file_type === 'video' ? 'ویدیو' : file.file_type === 'audio' ? 'صدا' : 'فایل پیوست';
                const attachment = file.file_type === 'image'
                    ? `\n\n![تصویر پیوست](/api/stream/${file.id})`
                    : `\n\n[باز کردن ${label}](komod://file/${file.id})`;
                const description=file.description?.trim()||'';
                return textAttachmentPosition==='start' ? `${attachment.trim()}\n\n${description}` : `${description}${attachment}`;
            }
            const pending=file.id>0?localStorage.getItem(`komod-inline-pending:${file.user_id}:${file.id}`):null;
            if(pending!==null)return repairLegacyInlineStyles(pending);
            try {
                // Downloads already contain the complete text. Prefer that
                // local copy even while online so opening a Markdown note is instant.
                const cached = await getOfflineText(file.id);
                if (cached) return repairLegacyInlineStyles(cached.content);
                if (!navigator.onLine) throw new Error('این متن هنوز برای استفاده آفلاین ذخیره نشده است.');
                const { data } = await api.get<{ content: string }>(`/files/${file.id}/text`);
                const normalized=repairLegacyInlineStyles(data.content);
                void cacheTextFile(file, normalized).catch(()=>undefined);
                return normalized;
            } catch (err) {
                const cached = await getOfflineText(file.id);
                if (cached) return repairLegacyInlineStyles(cached.content);
                throw err;
            }
        };
        loadText()
            .then(text => { if (!cancelled && loadVersion === textLoadVersionRef.current) { const pending=!textFirst&&file.id>0?localStorage.getItem(`komod-inline-pending:${file.user_id}:${file.id}`):null;const visibleText=repairLegacyInlineStyles(pending??text);const editableText=textFirst ? file.description?.trim()||'' : visibleText;setContent(visibleText);setDraft(editableText);setSavedDraft(editableText);if(pending!==null){let job=inlineSaveJobs.current.get(file.id);if(!job){job={userId:file.user_id,latest:null,saving:false,timer:null,retries:0,promise:null};inlineSaveJobs.current.set(file.id,job)}job.latest=visibleText;if(job.timer!==null)window.clearTimeout(job.timer);job.timer=window.setTimeout(()=>void inlineFlushRef.current(file.id),650);setInlineSaving(true)} } })
            .catch((err) => { if (!cancelled && loadVersion === textLoadVersionRef.current) setError(err instanceof Error ? err.message : 'متن بارگذاری نشد.'); })
            .finally(() => { if (!cancelled && loadVersion === textLoadVersionRef.current) setLoading(false); });
        return () => { cancelled = true; };
    }, [file?.description, file?.id, show, textAttachmentPosition, textFirst]);

    useEffect(() => {
        if (!show) return;
        const onKeyDown = (event: KeyboardEvent) => {
            const store = useAppStore.getState();
            if (store.previewFile && !store.isPlayerMinimized) return;
            const target = event.target as HTMLElement;
            const isTyping = ['INPUT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable;
            if (event.key === 'Escape') {
                if (photoCaptionOpen) setPhotoCaptionOpen(false);
                else if (readerFullscreen) setReaderFullscreen(false);
                else setContentPreviewFile(null);
                return;
            }
            if (!photoCaptionOpen && !isTyping && file?.file_type === 'image' && !textFirst && imageIndex >= 0) {
                if (event.key === 'ArrowLeft' && imageIndex > 0) { event.preventDefault();imageNavigationRef.current=true;showImageAt(imageIndex-1);return; }
                if (event.key === 'ArrowRight' && imageIndex < imageItems.length-1) { event.preventDefault();imageNavigationRef.current=true;showImageAt(imageIndex+1);return; }
            }
            if (isTyping || !readerFullscreen) return;
            if (event.key === '+' || event.key === '=') setReaderFontSize(size => Math.min(24, size + 1));
            if (event.key === '-') setReaderFontSize(size => Math.max(13, size - 1));
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [file?.file_type, imageIndex, imageItems, photoCaptionOpen, readerFullscreen, show, setContentPreviewFile, textFirst]);

    if (!file || !show) { captureInlineSelectionRef.current=()=>undefined; return null; }
    const token = localStorage.getItem('access_token');
    const localUrl=file.offlineBlob&&file.offlineBlob===localSource?.blob ? localSource.url : undefined;
    const isBlob = Boolean(localUrl)||file.stream_url.startsWith('blob:');
    const separator = file.stream_url.includes('?') ? '&' : '?';
    const authorizedUrl = file.offlineBlob ? (localUrl||'') : isBlob ? file.stream_url : `${file.stream_url}${separator}token=${encodeURIComponent(token || '')}`;
    const url = imageRetry && !isBlob ? `${authorizedUrl}&retry=${imageRetry}` : authorizedUrl;
    const thumbnailUrl=file.thumbnail_url?(file.thumbnail_url.startsWith('blob:')?file.thumbnail_url:`${file.thumbnail_url}${file.thumbnail_url.includes('?')?'&':'?'}token=${encodeURIComponent(token||'')}`):'';
    const selectedImageUrl=imageQuality==='original'||!thumbnailUrl?url:thumbnailUrl;
    const downloadExternalFile=()=>{addToast('دانلود شروع شد؛ پیشرفت در مرکز انتقال‌ها نمایش داده می‌شود.','info');void downloadFileToDevice(file).then(mode=>addToast(mode==='browser'?'دانلود به مرورگر سپرده شد.':'دانلود کامل شد.'),error=>{if(error?.code!=='ERR_CANCELED')addToast(error?.response?.data?.detail||'دانلود انجام نشد.','error')})};
    const browserFileUrl=new URL(`${authorizedUrl}${authorizedUrl.includes('?')?'&':'?'}inline=1`,window.location.origin).toString();
    const extension=file.file_name.split('.').pop()?.toLowerCase()||'';
    const inferredMime:Record<string,string>={pdf:'application/pdf',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',ppt:'application/vnd.ms-powerpoint',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',epub:'application/epub+zip',zip:'application/zip'};
    const deviceMime=file.mime_type||inferredMime[extension]||'application/octet-stream';
    const openExternalFile=()=>{
        const telegramWebApp=(window as any).Telegram?.WebApp;
        if(typeof telegramWebApp?.openLink==='function'){
            telegramWebApp.openLink(browserFileUrl,{try_instant_view:false});
            return;
        }
        const anchor=document.createElement('a');
        anchor.href=browserFileUrl;anchor.target='_blank';anchor.rel='noopener noreferrer';
        document.body.appendChild(anchor);anchor.click();anchor.remove();
    };
    const openWithDevice=()=>{
        setOpeningExternal(true);
        try{
            if(/Android/i.test(navigator.userAgent)){
                const target=browserFileUrl.replace(/^https?:\/\//i,'');
                const mime=encodeURIComponent(deviceMime);
                const fallback=encodeURIComponent(browserFileUrl);
                window.location.href=`intent://${target}#Intent;scheme=https;action=android.intent.action.VIEW;type=${mime};S.browser_fallback_url=${fallback};end`;
                return;
            }
            openExternalFile();
            addToast('فایل برای بازشدن با نمایشگر یا برنامهٔ سازگار دستگاه فرستاده شد.','info');
        }finally{
            window.setTimeout(()=>setOpeningExternal(false),700);
        }
    };
    const saveText = async () => {
        if (saving || draft === savedDraft) return;
        setSaving(true);
        try {
            const inlineJob=inlineSaveJobs.current.get(file.id);
            if(inlineJob){
                if(inlineJob.timer!==null)window.clearTimeout(inlineJob.timer);
                if(inlineJob.latest!==null||inlineJob.saving)await flushInlineSave(file.id);
                if(inlineJob.latest!==null)throw new Error('ابتدا همگام‌سازی تغییر قبلی را دوباره امتحان کن.');
            }
            if (textFirst) {
                const description=draft.trim();
                syncDescription({...file,description});
                setEditing(false);
                void updateFile.mutateAsync({id:file.id,description}).catch(()=>{
                    const current=useAppStore.getState().contentPreviewFile;
                    if(current?.id===file.id&&current.description===description)syncDescription(file);
                    addToast('کپشن ذخیره نشد. اتصال و دسترسی را بررسی کن.','error');
                });
                return;
            }
            if (file.id < 0) {
                await updateOfflineTextDraft(file.id, draft);
                textLoadVersionRef.current += 1;
                setContent(draft); setDraft(draft); setSavedDraft(draft); setEditing(false); addToast('یادداشت آفلاین با موفقیت ذخیره شد.');
                return;
            }
            const { data } = await api.patch<{ content: string }>(`/files/${file.id}/text`, { content: draft });
            await cacheTextFile(file, data.content);
            textLoadVersionRef.current += 1;
            setContent(data.content); setDraft(data.content); setSavedDraft(data.content); setEditing(false);
            addToast('متن با موفقیت ذخیره شد.');
        } catch (reason: any) {
            const status=Number(reason?.response?.status||0);
            const detail=reason?.response?.data?.detail;
            const originUnavailable=[502,503,504,520,521,522,523,524].includes(status)||/origin web server|cloudflare|incomplete response/i.test(String(detail||''));
            addToast(originUnavailable?'ارتباط با سرور ذخیره‌سازی موقتاً قطع شد. متن پاک نشده؛ کمی بعد دوباره ذخیره کن.':(typeof detail==='string'&&detail.length<240?detail:reason?.message||'ذخیره متن انجام نشد. دوباره تلاش کن.'), 'error');
        } finally { setSaving(false); }
    };
    const toggleReaderFullscreen = async () => {
        const next = !readerFullscreen;
        setReaderFullscreen(next);
        try {
            if (next && previewRef.current?.requestFullscreen) await previewRef.current.requestFullscreen();
            else if (!next && document.fullscreenElement) await document.exitFullscreen();
        } catch {
            // Telegram WebView may reject the native Fullscreen API; the in-app
            // full-viewport reader still remains active.
        }
    };
    const minimizeReader=async()=>{if(document.fullscreenElement)await document.exitFullscreen().catch(()=>undefined);setReaderFullscreen(false);setReaderChromeHidden(false);setContentPreviewMinimized(true)};
    const restoreMinimizedReader=()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();try{const origin=JSON.parse(sessionStorage.getItem('komod-pack-preview-origin')||'null') as {packId?:number;fileId?:number}|null;if(origin?.packId&&origin.fileId===file.id){sessionStorage.removeItem('komod-pack-preview-origin');window.dispatchEvent(new CustomEvent('komod-pack-restore',{detail:{packId:origin.packId,fileId:origin.fileId}}));setContentPreviewFile(null);return}}catch{sessionStorage.removeItem('komod-pack-preview-origin')}setContentPreviewMinimized(false)};
    const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
    const insertMarkdown = (before: string, after = '', placeholder = 'متن', linePrefix = false) => {
        const editor = editorRef.current;
        if (!editor) return;
        const start = editor.selectionStart;
        const end = editor.selectionEnd;
        const selected = draft.slice(start, end) || placeholder;
        const prefix = linePrefix && start > 0 && draft[start - 1] !== '\n' ? '\n' : '';
        const alreadyWrapped = !linePrefix && start >= before.length && draft.slice(start-before.length,start)===before && draft.slice(end,end+after.length)===after;
        const replacement = alreadyWrapped ? selected : `${prefix}${before}${selected}${after}`;
        setDraft(alreadyWrapped ? `${draft.slice(0,start-before.length)}${selected}${draft.slice(end+after.length)}` : `${draft.slice(0, start)}${replacement}${draft.slice(end)}`);
        setEditorSelection(null);
        requestAnimationFrame(() => {
            editor.focus();
            const selectionStart = alreadyWrapped ? start-before.length : start + prefix.length + before.length;
            editor.setSelectionRange(selectionStart, selectionStart + selected.length);
        });
    };
    const setEditorHeading=(level:0|1|2|3|4|5|6)=>{
        const editor=editorRef.current;if(!editor)return;
        const start=draft.lastIndexOf('\n',Math.max(0,editor.selectionStart-1))+1;
        const end=draft.indexOf('\n',start);
        const lineEnd=end<0?draft.length:end;
        const line=draft.slice(start,lineEnd);
        const existing=/^#{1,6}\s*/.exec(line)?.[0]||'';
        const prefix=level?`${'#'.repeat(level)} `:'';
        setDraft(`${draft.slice(0,start)}${prefix}${line.slice(existing.length)}${draft.slice(lineEnd)}`);
        setEditorSelection(null);
        requestAnimationFrame(()=>{editor.focus();const cursor=Math.max(start+prefix.length,editor.selectionStart+prefix.length-existing.length);editor.setSelectionRange(cursor,cursor)});
    };
    const applyEditorStyle=(change:InlineStyleChange)=>{
        const editor=editorRef.current;
        if(!editor||editor.selectionStart===editor.selectionEnd)return;
        const start=editor.selectionStart,end=editor.selectionEnd;
        const parent=sourceStyleAt(draft,start,end);
        const next=updateInlineStyle(draft,{start,end,text:draft.slice(start,end),...(parent||{})},change);
        if(next===null){addToast('این انتخاب قالب‌بندی پیچیده‌ای دارد.','info');return}
        setDraft(next);setEditorSelection(null);
        requestAnimationFrame(()=>editor.focus());
    };
    const insertTemplate = (template: string) => {
        const editor = editorRef.current;
        if (!editor) return;
        const start = editor.selectionStart;
        const prefix = start > 0 && draft[start - 1] !== '\n' ? '\n' : '';
        setDraft(`${draft.slice(0, start)}${prefix}${template}${draft.slice(editor.selectionEnd)}`);
        requestAnimationFrame(() => editor.focus());
    };
    const uploadIntoText=async(input:File)=>{
        const editor=editorRef.current;
        const start=editor?.selectionStart??draft.length;
        const end=editor?.selectionEnd??start;
        try{
            const uploaded=await uploadAttachment.mutateAsync({file:input,folderId:file.folder_id,embedded:true});
            const label=input.name.replace(/[^\p{L}\p{N} ._-]/gu,'').trim()||'فایل پیوست';
            const markdown=input.type.startsWith('image/')?`![${label}](/api/stream/${uploaded.id})`:`[${label}](komod://file/${uploaded.id})`;
            setDraft(current=>`${current.slice(0,start)}${current.slice(0,start).endsWith('\n')?'':'\n'}${markdown}\n${current.slice(end)}`);
            addToast('پیوست در متن درج شد.');
        }catch{addToast('افزودن فایل انجام نشد. دوباره تلاش کن.','error')}
    };
    const captureEditorSelection=(clientX?:number,clientY?:number)=>{
        const editor=editorRef.current;
        if(!editor||editor.selectionStart===editor.selectionEnd){setEditorSelection(null);return}
        const rect=editor.getBoundingClientRect();
        const left=Math.min(window.innerWidth-155,Math.max(155,clientX??rect.left+rect.width/2));
        const pointerY=clientY??rect.top+55;
        const top=pointerY>340?pointerY-315:Math.min(window.innerHeight-335,pointerY+32);
        setEditorSelection({left,top});setEditorMenu('format');
    };
    const writeSelectedText=async(value:string)=>{
        try{
            if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(value);
            else throw new Error('Clipboard API unavailable');
            addToast('متن کپی شد.');return true;
        }catch{
            const helper=document.createElement('textarea');
            helper.value=value;helper.style.cssText='position:fixed;opacity:0;pointer-events:none;top:0;left:0';
            document.body.appendChild(helper);helper.select();
            let copied=false;try{copied=document.execCommand('copy')}catch{/* Clipboard access can be blocked by the WebView. */}helper.remove();
            if(editing){const editor=editorRef.current;editor?.focus({preventScroll:true})}
            else if(inlineSelection&&previewRef.current){
                const range=rangeForInlineSelection(previewRef.current,inlineContentRef.current,inlineSelection,inlineSelection.visibleText);
                const selection=window.getSelection();if(range&&selection){selection.removeAllRanges();selection.addRange(range)}
            }
            if(copied){addToast('متن کپی شد.');return true}
            addToast('دسترسی به کلیپ‌بورد فراهم نیست.','error');return false;
        }
    };
    const copyEditorSelection=()=>{const editor=editorRef.current;if(editor&&editor.selectionStart<editor.selectionEnd)void writeSelectedText(draft.slice(editor.selectionStart,editor.selectionEnd))};
    const cutEditorSelection=async()=>{
        const editor=editorRef.current;if(!editor||editor.selectionStart>=editor.selectionEnd)return;
        const start=editor.selectionStart,end=editor.selectionEnd;
        if(!await writeSelectedText(draft.slice(start,end)))return;
        setDraft(current=>current===draft?current.slice(0,start)+current.slice(end):current);setEditorSelection(null);
        requestAnimationFrame(()=>{editor.focus();editor.setSelectionRange(start,start)});
    };
    const selectAllEditor=()=>{const editor=editorRef.current;if(!editor)return;editor.focus();editor.select();captureEditorSelection()};
    const pasteEditorImage=(event:React.ClipboardEvent<HTMLTextAreaElement>)=>{
        const image=Array.from(event.clipboardData.files).find(item=>item.type.startsWith('image/'))
            ??Array.from(event.clipboardData.items).find(item=>item.type.startsWith('image/'))?.getAsFile();
        if(image){event.preventDefault();void uploadIntoText(image)}
    };
    const clearEditorFormatting=()=>{
        const editor=editorRef.current;if(!editor||editor.selectionStart===editor.selectionEnd)return;
        const start=editor.selectionStart,end=editor.selectionEnd,selected=draft.slice(start,end);
        const styled=sourceStyleAt(draft,start,end);
        if(styled){
            const raw=draft.slice(styled.styleStart,styled.styleEnd);
            const match=/^\[([^\]\n]*)\]\((komod-style:\/\/[^)]+)\)$/.exec(raw);
            if(match){const before=draft.slice(styled.styleStart+1,start),after=draft.slice(end,styled.styleStart+1+match[1].length);const wrap=(value:string)=>value?`[${value}](${match[2]})`:'';setDraft(`${draft.slice(0,styled.styleStart)}${wrap(before)}${selected}${wrap(after)}${draft.slice(styled.styleEnd)}`);setEditorSelection(null);return}
        }
        const wrappers:[string,string][]=[['**','**'],['*','*'],['~~','~~'],['`','`'],['$','$']];
        for(const [before,after] of wrappers){if(draft.slice(start-before.length,start)===before&&draft.slice(end,end+after.length)===after){setDraft(`${draft.slice(0,start-before.length)}${selected}${draft.slice(end+after.length)}`);setEditorSelection(null);return}}
    };
    const flushInlineSave=(fileId:number):Promise<void>=>{
        const job=inlineSaveJobs.current.get(fileId);
        if(!job)return Promise.resolve();
        if(job.saving)return job.promise||Promise.resolve();
        if(job.latest===null)return Promise.resolve();
        job.timer=null;job.saving=true;
        const operation=(async()=>{
            let failed=false,retrying=false;
            try{
            while(job.latest!==null){
                const next=job.latest;job.latest=null;
                try{await api.patch(`/files/${fileId}/text`,{content:next});job.retries=0;if(job.latest===null)try{localStorage.removeItem(`komod-inline-pending:${job.userId}:${fileId}`)}catch{/* Server save is complete. */}}
                catch{
                    if(job.latest===null)job.latest=next;
                    failed=true;
                    job.retries++;
                    if(navigator.onLine&&job.retries<=2){retrying=true;job.timer=window.setTimeout(()=>void flushInlineSave(fileId),1500*2**job.retries)}
                    else addToast('تغییر روی دستگاه محفوظ است. با برگشت اتصال، ذخیره روی سرور دوباره امتحان می‌شود.','error');
                    break;
                }
            }
            }finally{
                job.saving=false;
                if(useAppStore.getState().contentPreviewFile?.id===fileId)setInlineSaving(retrying||(!failed&&job.latest!==null));
            }
        })();
        job.promise=operation.finally(()=>{job.promise=null});
        return job.promise;
    };
    inlineFlushRef.current=flushInlineSave;
    const persistInline=(next:string)=>{
        if(next===inlineContentRef.current)return;
        inlineContentRef.current=next;
        textLoadVersionRef.current+=1;
        setContent(next);setDraft(next);setSavedDraft(next);
        if(file.id<0){void updateOfflineTextDraft(file.id,next).catch(()=>addToast('ذخیرهٔ تغییر آفلاین انجام نشد.','error'));return}
        try{localStorage.setItem(`komod-inline-pending:${file.user_id}:${file.id}`,next)}catch{/* IndexedDB still keeps the local copy. */}
        const cacheTimer=inlineCacheTimers.current.get(file.id);
        if(cacheTimer!==undefined)window.clearTimeout(cacheTimer);
        inlineCacheTimers.current.set(file.id,window.setTimeout(()=>{
            inlineCacheTimers.current.delete(file.id);
            void cacheTextFile(file,next).catch(()=>undefined);
        },250));
        let job=inlineSaveJobs.current.get(file.id);
        if(!job){job={userId:file.user_id,latest:null,saving:false,timer:null,retries:0,promise:null};inlineSaveJobs.current.set(file.id,job)}
        job.latest=next;
        job.retries=0;
        if(job.timer!==null)window.clearTimeout(job.timer);
        job.timer=window.setTimeout(()=>void flushInlineSave(file.id),3000);
        setInlineSaving(true);
    };
    const applyInlineStyle=(change:InlineStyleChange)=>{
        const activeSelection=inlineSelectionRef.current||inlineSelection;
        if(!activeSelection)return;
        if(activeSelection.all){addToast('برای قالب‌بندی کل یادداشت از حالت ویرایش استفاده کن.','info');return}
        const current=inlineContentRef.current;
        const browserSelection=window.getSelection();
        const liveRange=renderedInlineContentRef.current===current&&browserSelection?.rangeCount&&!browserSelection.isCollapsed&&previewRef.current?.contains(browserSelection.anchorNode)
            ?browserSelection.getRangeAt(0):null;
        const liveSelection=liveRange?resolveInlineSelection(current,liveRange):null;
        const restoredRange=!liveSelection&&renderedInlineContentRef.current===current&&previewRef.current
            ?rangeForInlineSelection(previewRef.current,current,activeSelection,activeSelection.visibleText):null;
        const restoredSelection=restoredRange?resolveInlineSelection(current,restoredRange):null;
        const selected=liveSelection
            ?{...activeSelection,...liveSelection,visibleText:browserSelection?.toString()||activeSelection.visibleText}
            :restoredSelection?{...activeSelection,...restoredSelection}:activeSelection;
        const result=applyInlineStyleChange(current,selected,change);
        if(result===null){addToast('انتخاب متن به‌روز نشد. دوباره متن را انتخاب کن.','info');return}
        const next=result.content;
        if(next===current)return;
        inlineUndo.current.push(current);inlineRedo.current=[];
        inlineRestoreRef.current={content:next,selection:result.selection,visibleText:selected.visibleText};
        const nextSelection={...result.selection,top:selected.top,left:selected.left,visibleText:selected.visibleText};
        inlineSelectionRef.current=nextSelection;
        setInlineSelection(nextSelection);
        persistInline(next);
    };
    const undoInline=()=>{const previous=inlineUndo.current.pop();if(previous===undefined)return;inlineRedo.current.push(inlineContentRef.current);setInlineSelection(null);persistInline(previous)};
    const redoInline=()=>{const next=inlineRedo.current.pop();if(next===undefined)return;inlineUndo.current.push(inlineContentRef.current);setInlineSelection(null);persistInline(next)};
    const copyInlineSelection=()=>{if(inlineSelection)void writeSelectedText(inlineSelection.visibleText)};
    const cutInlineSelection=async()=>{
        if(!inlineSelection||inlineSelection.mixed||!await writeSelectedText(inlineSelection.visibleText))return;
        const current=inlineContentRef.current;
        const next=inlineSelection.all?'\n':removeInlineSelection(current,inlineSelection);
        if(next===null){addToast('برای برش این انتخاب از حالت ویرایش استفاده کن.','info');return}
        if(next===current)return;
        inlineUndo.current.push(current);inlineRedo.current=[];
        window.getSelection()?.removeAllRanges();setInlineSelection(null);persistInline(next);
    };
    const selectAllInline=()=>{
        const article=previewRef.current?.querySelector('.markdown-article');
        if(!article||!inlineContentRef.current)return;
        const range=document.createRange();range.selectNodeContents(article);
        const selection=window.getSelection();selection?.removeAllRanges();selection?.addRange(range);
        const rect=article.getBoundingClientRect();
        setInlineMenu('format');
        setInlineSelection({start:0,end:inlineContentRef.current.length,text:inlineContentRef.current,visibleText:range.toString(),all:true,top:Math.max(12,rect.top+8),left:window.innerWidth<340?window.innerWidth/2:Math.min(window.innerWidth-165,Math.max(165,rect.left+rect.width/2))});
    };
    const captureInlineSelection=()=>{
        if(editing||!textReader||loading)return;
        const selection=window.getSelection();
        if(!selection?.rangeCount||selection.isCollapsed){setInlineSelection(null);return}
        const anchor=selection.anchorNode;
        if(!anchor||!previewRef.current?.contains(anchor))return;
        const range=selection.getRangeAt(0);
        const source=resolveInlineSelection(inlineContentRef.current,range);
        if(!source){setInlineSelection(null);return}
        if(inlineRestoreRef.current&&(source.start!==inlineRestoreRef.current.selection.start||source.end!==inlineRestoreRef.current.selection.end))inlineRestoreRef.current=null;
        if(inlineSelection&&source.start===inlineSelection.start&&source.end===inlineSelection.end&&source.text===inlineSelection.text)return;
        const rect=range.getBoundingClientRect();
        setInlineMenu('format');
        const viewportHeight=window.visualViewport?.height||window.innerHeight;
        const below=rect.bottom+(isTouchSelection?44:14);
        const above=rect.top-(isTouchSelection?140:110);
        const top=isTouchSelection
            ?below>viewportHeight-118?Math.max(64,above):Math.max(64,below)
            :Math.max(64,Math.min(below,viewportHeight-350));
        const nextSelection={...source,visibleText:selection.toString(),top:Math.max(12,top),left:window.innerWidth<340?window.innerWidth/2:Math.min(window.innerWidth-165,Math.max(165,rect.left+rect.width/2))};
        inlineSelectionRef.current=nextSelection;
        setInlineSelection(nextSelection);
    };
    captureInlineSelectionRef.current=captureInlineSelection;
    const openInlineContextMenu=(event:React.MouseEvent<HTMLDivElement>)=>{
        if(editing||!textReader||loading)return;
        const article=event.currentTarget.querySelector('.markdown-article');
        if(!article||!article.contains(event.target as Node))return;
        const selection=window.getSelection();
        if(!selection)return;
        if(!isTouchSelection){
            const selectedRect=selection.rangeCount&&!selection.isCollapsed&&Array.from(selection.getRangeAt(0).getClientRects()).some(rect=>event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom);
            if(!selectedRect){
                const caret=document.caretRangeFromPoint?.(event.clientX,event.clientY);
                const node=caret?.startContainer;
                if(node?.nodeType===Node.TEXT_NODE&&article.contains(node)){
                    const value=node.textContent||'';
                    let start=caret!.startOffset,end=start;
                    const wordChar=(character:string)=>/[\p{L}\p{N}_]/u.test(character);
                    while(start>0&&wordChar(value[start-1]))start--;
                    while(end<value.length&&wordChar(value[end]))end++;
                    if(start<end){const word=document.createRange();word.setStart(node,start);word.setEnd(node,end);selection.removeAllRanges();selection.addRange(word)}
                }
            }
        }
        if(selection.isCollapsed||!selection.anchorNode||!article.contains(selection.anchorNode))return;
        event.preventDefault();
        selectingTextRef.current=false;
        window.requestAnimationFrame(()=>captureInlineSelectionRef.current());
    };
    shortcutHandler.current=(event:KeyboardEvent)=>{
            if(!show||!textReader||!previewRef.current)return;
            if(!editing&&(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')){
                const selection=window.getSelection();
                if(selection&&!selection.isCollapsed&&selection.anchorNode&&previewRef.current.querySelector('.markdown-article')?.contains(selection.anchorNode)){
                    event.preventDefault();event.stopPropagation();
                    captureInlineSelection();
                }
                return;
            }
            const action=shortcutAction(event,'text');if(!action)return;
            if(!editing&&(!inlineSelection||inlineSelection.all||['saveText','previewText','codeBlock','heading1','heading2','heading3','heading4','heading5','heading6','normalText','quote','bulletedList','numberedList','checkList','webLink','cabinetLink','attachment','variable','divider','table'].includes(action)))return;
            event.preventDefault();event.stopPropagation();
            const style=(change:InlineStyleChange)=>{
                if(!editing){applyInlineStyle(change);return}
                if(editorRef.current?.selectionStart!==editorRef.current?.selectionEnd){applyEditorStyle(change);return}
                if(change.kind==='bold')insertMarkdown('**','**');
                else if(change.kind==='italic')insertMarkdown('*','*');
                else if(change.kind==='underline')insertMarkdown('<u>','</u>');
                else if(change.kind==='strike')insertMarkdown('~~','~~');
                else if(change.kind==='code')insertMarkdown('`','`','code');
                else if(change.kind==='equation')insertMarkdown('$','$','x^2 + y^2');
            };
            if(action==='bold')style({kind:'bold'});
            else if(action==='italic')style({kind:'italic'});
            else if(action==='underline')style({kind:'underline'});
            else if(action==='strike')style({kind:'strike'});
            else if(action==='inlineCode')style({kind:'code'});
            else if(action==='equation')style({kind:'equation'});
            else if(action==='highlight')style({kind:'highlight',value:'yellow'});
            else if(action==='highlightNone')style({kind:'highlight'});
            else if(action==='textColorDefault')style({kind:'color'});
            else if(action.startsWith('textColor:'))style({kind:'color',value:action.slice('textColor:'.length)});
            else if(action.startsWith('highlightColor:'))style({kind:'highlight',value:action.slice('highlightColor:'.length)});
            else if(action==='codeBlock'&&editing)insertMarkdown('```\n','\n```','code',true);
            else if(action==='heading1'&&editing)setEditorHeading(1);
            else if(action==='heading2'&&editing)setEditorHeading(2);
            else if(action==='heading3'&&editing)setEditorHeading(3);
            else if(action==='heading4'&&editing)setEditorHeading(4);
            else if(action==='heading5'&&editing)setEditorHeading(5);
            else if(action==='heading6'&&editing)setEditorHeading(6);
            else if(action==='normalText'&&editing)setEditorHeading(0);
            else if(action==='quote'&&editing)insertMarkdown('> ','','متن نقل‌قول',true);
            else if(action==='bulletedList'&&editing)insertMarkdown('- ','','مورد',true);
            else if(action==='numberedList'&&editing)insertMarkdown('1. ','','مورد',true);
            else if(action==='checkList'&&editing)insertMarkdown('- [ ] ','','کار',true);
            else if(action==='webLink'&&editing)insertMarkdown('[','](https://)','عنوان لینک');
            else if(action==='cabinetLink'&&editing)setShowInternalLinkPicker(true);
            else if(action==='attachment'&&editing)attachmentInput.current?.click();
            else if(action==='variable'&&editing)insertMarkdown('{{','}}','نام_متغیر');
            else if(action==='divider'&&editing)insertTemplate('---\n');
            else if(action==='table'&&editing)insertTemplate('| ستون ۱ | ستون ۲ |\n| --- | --- |\n| مقدار ۱ | مقدار ۲ |\n');
            if(action==='saveText'&&editing)void saveText();
            if(action==='previewText'&&editing)setEditorPreview(value=>!value);
    };
    const openAIEditor=()=>{const source=textFirst?(file.description?.trim()||''):content;setAIVersions([source]);setAIVersion(0);setAIText(source);setAIPrompt('');setAIStatus('');setAIError('');setShowAIEditor(true)};
    const copyReaderText=async()=>{try{await navigator.clipboard.writeText(editing?draft:textFirst ? file.description || '' : content);addToast('متن کپی شد 📋')}catch{addToast('کپی متن انجام نشد.')}};
    const applyAIInstruction=async()=>{if(!aiText.trim()||!aiPrompt.trim())return;setAIError('');setAIStatus('درخواست ویرایش در حال ثبت است…');try{const result=await refineText.mutateAsync({content:aiText,prompt:aiPrompt.trim(),onStatus:message=>setAIStatus(message)});const next=[...aiVersions.slice(0,aiVersion+1),result.content];setAIVersions(next);setAIVersion(next.length-1);setAIText(result.content);setAIPrompt('');setAIStatus('نسخه تازه آماده شد.')}catch(reason:any){setAIStatus('');setAIError(reason?.response?.data?.detail||reason?.message||'ویرایش متن انجام نشد.')}};
    const showAIVersion=(nextIndex:number)=>{const next=Math.max(0,Math.min(nextIndex,aiVersions.length-1));setAIVersion(next);setAIText(aiVersions[next]);setAIError('')};
    const saveAIResult=async()=>{if(!file||file.id<0||!aiText.trim())return;setAIError('');setAIStatus('در حال ذخیره در کمد…');try{if(textFirst){const updated=await updateFile.mutateAsync({id:file.id,description:aiText});syncDescription(updated);const description=updated.description?.trim()||'';const label=file.file_type==='video'?'ویدیو':file.file_type==='audio'?'صدا':'فایل پیوست';const attachment=file.file_type==='image'?`![تصویر پیوست](/api/stream/${file.id})`:`[باز کردن ${label}](komod://file/${file.id})`;const nextContent=textAttachmentPosition==='start'?`${attachment}\n\n${description}`:`${description}\n\n${attachment}`;textLoadVersionRef.current+=1;setContent(nextContent);setDraft(description)}else{const {data}=await api.patch<{content:string}>(`/files/${file.id}/text`,{content:aiText});await cacheTextFile(file,data.content);textLoadVersionRef.current+=1;setContent(data.content);setDraft(data.content)}setShowAIEditor(false);addToast('نسخه ویرایش‌شده ذخیره شد.')}catch(reason:any){setAIStatus('');setAIError(reason?.response?.data?.detail||'ذخیره متن انجام نشد.')}};

    const viewAttachment = () => {
        const store = useAppStore.getState();
        if (file.file_type === 'audio' || file.file_type === 'video') store.startQueue([file]);
        else if (contentPreviewHistory[contentPreviewHistory.length-1]?.id === file.id) goBackContentPreview();
        else store.openLinkedContentFile({...file, prefer_text_view:false});
    };
    const readPhoto = () => {
        if (contentPreviewHistory[contentPreviewHistory.length-1]?.id === file.id) goBackContentPreview();
        else useAppStore.getState().openLinkedContentFile({...file,prefer_text_view:true});
    };
    const copyCaption = async () => {
        try {
            await navigator.clipboard.writeText(imageCaption || '');
            addToast('متن کپی شد.');
        } catch { addToast('کپی متن انجام نشد.', 'error'); }
    };
    const photoActions = <>
        <button type="button" title="کپی متن" aria-label="کپی متن" className="btn-icon shrink-0" onClick={()=>void copyCaption()}><Copy size={16}/></button>
        <button type="button" aria-label="خواندن متن" onClick={readPhoto} className="hidden md:inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl bg-primary-500/10 px-2.5 text-xs font-medium text-primary-200"><BookOpen size={16}/>خواندن متن</button>
    </>;
    const photoControls = <>
        {thumbnailUrl&&<button type="button" onClick={()=>{setImageFailed(false);setImageScale(1);setImageQuality(value=>value==='original'?'optimized':'original')}} className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${imageQuality==='original'?'bg-primary-500/15 text-primary-200':'text-dark-300'}`} title={imageQuality==='original'?'نمایش نسخه بهینه':'نمایش کیفیت اصلی'} aria-label={imageQuality==='original'?'نمایش نسخه بهینه':'نمایش کیفیت اصلی'}>{imageQuality==='original'?<ImageIcon size={21}/>:<ImagePlus size={21}/>}</button>}
        <button type="button" onClick={() => void toggleReaderFullscreen()} className="btn-icon !h-11 !w-11" title={readerFullscreen?'خروج از تمام‌صفحه':'تمام‌صفحه'} aria-label={readerFullscreen?'خروج از تمام‌صفحه':'تمام‌صفحه'}>{readerFullscreen?<Minimize2 className="h-5 w-5"/>:<Maximize2 className="h-5 w-5"/>}</button>
    </>;
    const minimizedMediaPresent=Boolean(isPlayerMinimized&&previewFile&&(previewFile.file_type==='audio'||previewFile.file_type==='video'));
    if(isContentPreviewMinimized&&minimizedMediaPresent)return null;
    if(isContentPreviewMinimized)return <div ref={minimizedReaderRef} data-minimized-reader-badge dir="rtl" className="fixed bottom-[calc(5.75rem+env(safe-area-inset-bottom))] left-2.5 z-[235] flex h-14 w-[8.5rem] touch-none select-none items-center rounded-full border border-white/10 bg-dark-900/95 p-1 shadow-2xl backdrop-blur-xl md:bottom-3 md:left-3" style={readerBadgePosition?{left:readerBadgePosition.left,top:readerBadgePosition.top,bottom:"auto"}:undefined} onPointerDown={startReaderBadgeDrag} onPointerMove={moveReaderBadge} onPointerUpCapture={endReaderBadgeDrag} onPointerCancel={endReaderBadgeDrag} onClickCapture={event=>{if(suppressReaderBadgeClick.current){event.preventDefault();event.stopPropagation();suppressReaderBadgeClick.current=false}}}><button onClick={restoreMinimizedReader} className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-full text-right transition hover:bg-white/[.05]" title="بازکردن متن"><span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/10 bg-blue-500/15 text-blue-300"><FileText className="h-5 w-5"/></span><strong dir="auto" className="min-w-0 flex-1 truncate text-start text-[11px]">{file.file_name}</strong><Maximize2 className="ml-1 h-4 w-4 shrink-0 text-dark-300"/></button><button className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full border border-white/15 bg-dark-950 text-dark-300 shadow-lg transition hover:text-red-300" title="بستن متن" aria-label="بستن متن" onClick={()=>setContentPreviewFile(null)}><X className="h-3 w-3"/></button></div>;

    return (
        <div className={`fixed inset-0 z-[220] flex items-center justify-center bg-black/85 backdrop-blur-md ${readerFullscreen ? 'p-0' : file.file_type==='image'&&!textFirst?'sm:p-6':'p-3 sm:p-8'}`} onPointerDown={event=>{backdropPointerStartedRef.current=event.target===event.currentTarget}} onClick={event=>{const startedOnBackdrop=backdropPointerStartedRef.current;backdropPointerStartedRef.current=false;if(startedOnBackdrop&&event.target===event.currentTarget&&!window.getSelection()?.toString().trim())setContentPreviewFile(null)}}>
            <section ref={previewRef} className={`relative flex w-full flex-col overflow-hidden border border-white/10 bg-dark-900 shadow-2xl ${readerFullscreen ? 'h-dvh max-h-none max-w-none rounded-none border-0' : file.file_type==='image'&&!textFirst ? 'h-dvh max-w-6xl pt-[env(safe-area-inset-top)] sm:rounded-3xl sm:pt-0 sm:h-[min(90dvh,56rem)]' : 'max-h-full max-w-5xl rounded-2xl'}`} onClick={(event) => event.stopPropagation()}>
                {(!readerChromeHidden||!textReader)&&(textReader?(readerHeaderVisible||readerActionsVisible?<header dir="rtl" className="relative shrink-0 border-b border-white/10 px-2 py-2 sm:px-4">
                    {readerHeaderVisible&&<div className="flex min-h-10 items-center gap-2">
                        <button onClick={() => setContentPreviewFile(null)} className="btn-icon shrink-0" title="بستن"><X className="h-5 w-5" /></button>
                        <h2 dir="auto" className="min-w-0 flex-1 truncate text-start font-semibold" title={file.file_name}>{file.file_name}</h2>
                        {textFirst && !editing && <button type="button" onClick={viewAttachment}
                            className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl bg-primary-500/10 px-3 text-xs font-medium text-primary-200">
                            {file.file_type==='image'?<ImageIcon size={16}/>:<FileBox size={16}/>}
                            {file.file_type==='image'?'دیدن عکس':file.file_type==='audio'||file.file_type==='video'?'پخش پیوست':'باز کردن پیوست'}
                        </button>}
                        <button onClick={()=>{setReaderToolsVisible(false);setReaderActionsVisible(value=>!value)}} className={`btn-icon shrink-0 ${readerActionsVisible?'bg-white/[.06] text-white':''}`} title={readerActionsVisible?'بستن دکمه‌ها':'نمایش دکمه‌ها'}><MoreVertical className="h-5 w-5"/></button>
                        {contentPreviewHistory.length>0&&<button onClick={goBackContentPreview} className="btn-icon shrink-0" title="برگشت به فایل قبلی"><ArrowRight className="h-5 w-5"/></button>}
                    </div>}
                    {readerActionsVisible&&<nav aria-label="ابزارهای متن" className={`${readerHeaderVisible?'mt-1.5':''} grid grid-flow-col auto-cols-fr gap-1 overflow-x-auto overscroll-x-contain rounded-2xl border border-white/[.07] bg-black/15 p-1`}>
                        {readerActionVisibility.edit&&<button onClick={() => {if(!editing){if(textFirst)setDraft(file.description?.trim()||'');setEditorPreview(true)}setEditing(value => !value)}} className={`flex min-w-12 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[10px] transition hover:bg-white/[.06] ${editing?'bg-primary-500/15 text-primary-200':'text-dark-300'}`} title={editing?'بازگشت به حالت مطالعه':'ویرایش متن'}>{editing?<BookOpen className="h-[18px] w-[18px]"/>:<Pencil className="h-[18px] w-[18px]"/>}<span>{editing?'مطالعه':'ویرایش'}</span></button>}
                        {readerActionVisibility.copy&&<button onClick={()=>void copyReaderText()} className="flex min-w-12 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[10px] text-dark-300 transition hover:bg-white/[.06] hover:text-white" title="کپی همه متن"><Copy className="h-[18px] w-[18px]"/><span>کپی</span></button>}
                        {readerActionVisibility.display&&<button onClick={()=>setReaderToolsVisible(value=>!value)} className={`flex min-w-12 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[10px] transition hover:bg-white/[.06] ${readerToolsVisible?'bg-white/[.06] text-white':'text-dark-300'}`} title={readerToolsVisible?'بستن تنظیمات نمایش':'تنظیمات نمایش متن'}><Settings2 className="h-[18px] w-[18px]"/><span>نمایش</span></button>}
                        {readerActionVisibility.ai&&<button onClick={openAIEditor} disabled={file.id<0||loading} className="flex min-w-12 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[10px] text-dark-300 transition hover:bg-white/[.06] hover:text-white disabled:opacity-30" title="ویرایش با هوش مصنوعی"><Sparkles className="h-[18px] w-[18px]"/><span>هوش مصنوعی</span></button>}
                        {readerActionVisibility.fullscreen&&<button onClick={()=>void toggleReaderFullscreen()} className="flex min-w-12 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[10px] text-dark-300 transition hover:bg-white/[.06] hover:text-white" title={readerFullscreen?'خروج از تمام‌صفحه':'نمایش تمام‌صفحه'}>{readerFullscreen?<Minimize2 className="h-[18px] w-[18px]"/>:<Maximize2 className="h-[18px] w-[18px]"/>}<span>{readerFullscreen?'کوچک‌کردن':'تمام‌صفحه'}</span></button>}
                        {readerActionVisibility.focus&&readerFullscreen&&<button onClick={()=>setReaderChromeHidden(true)} className="flex min-w-12 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[10px] text-dark-300 transition hover:bg-white/[.06] hover:text-white" title="پنهان کردن همه نوارها و نمایش فقط متن"><EyeOff className="h-[18px] w-[18px]"/><span>فقط متن</span></button>}
                        {readerActionVisibility.minimize&&<button onClick={()=>void minimizeReader()} className="flex min-w-12 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[10px] text-dark-300 transition hover:bg-white/[.06] hover:text-white" title="مینیمایز کردن متن"><PanelBottomClose className="h-[18px] w-[18px]"/><span>مینیمایز</span></button>}
                    </nav>}
                </header>:null):<header className="relative flex min-h-14 items-center gap-2 border-b border-white/10 px-2 py-2 sm:px-4">
                    <button onClick={() => setContentPreviewFile(null)} className="btn-icon shrink-0" title="بستن"><X className="h-5 w-5" /></button>
                    <div className="min-w-0 flex-1"><h2 dir="auto" className="truncate text-start font-semibold" title={file.file_name}>{file.file_name}</h2>{file.description&&file.file_type!=='image'&&<p dir="auto" className="mt-0.5 truncate text-start text-xs text-dark-400" title={file.description}>{file.description}</p>}</div>
                    {contentPreviewHistory.length>0&&<button className="btn-icon" title="برگشت به فایل قبلی" onClick={goBackContentPreview}><ArrowRight size={18}/></button>}
                    {file.file_type==='image' && <div className="hidden items-center md:flex">{photoControls}</div>}
                </header>)}
                {(readerChromeHidden||(textReader&&!readerHeaderVisible&&!readerActionsVisible))&&<button type="button" onClick={()=>{if(readerChromeHidden)setReaderChromeHidden(false);else setReaderHeaderVisible(true)}} className="absolute left-2 top-[max(.35rem,env(safe-area-inset-top))] z-20 flex h-8 w-8 items-center justify-center rounded-full border border-white/[.05] bg-black/25 text-white/25 backdrop-blur-md transition hover:bg-black/50 hover:text-white/70 focus:bg-black/50 focus:text-white/70" title="نمایش نوارها" aria-label="نمایش نوارها"><Eye className="h-4 w-4"/></button>}
                {file.file_type === 'image' && !textFirst ? (
                    <div dir="ltr" className="flex min-h-0 flex-1 flex-col md:flex-row">
                        <div dir="rtl" className="flex min-h-0 min-w-0 flex-1 flex-col">
                        <div className="relative min-h-0 flex-1 overflow-hidden bg-black/30">
                            {imageFailed ? <div className="flex h-full flex-col items-center justify-center"><p className="text-sm text-dark-400">نمایش عکس انجام نشد.</p><button className="btn-secondary mt-4" onClick={() => { setImageFailed(false); setImageRetry(Date.now()); }}>تلاش دوباره</button></div> : <div ref={photoFrame} className="absolute inset-0"><ZoomableImage key={selectedImageUrl} src={selectedImageUrl} previewSrc={imageQuality==='original'?thumbnailUrl:''} alt={file.file_name} scale={imageScale} onScaleChange={setImageScale} onSwipe={direction=>{if(imageScale>1)return;
                                if(direction==='down'||direction==='up'){
                                    if(chatPhoto)stepChatMedia(file.id,direction==='up'?1:-1);
                                    else if(direction==='down' && window.innerWidth<768)setContentPreviewFile(null);
                                    return;
                                }
                                if(imageIndex>=0)showImageAt(imageIndex+(direction==='right'?1:-1))}}/></div>}
                            {imageItems.length>1&&<><button type="button" disabled={imageIndex<=0} onClick={()=>showImageAt(imageIndex-1)} className="absolute left-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 dark-media-overlay bg-black/60 text-white shadow-lg backdrop-blur-sm transition hover:bg-black/80 disabled:pointer-events-none disabled:opacity-0 sm:left-4" aria-label="عکس قبلی" title="عکس قبلی"><ChevronLeft className="h-6 w-6"/></button><button type="button" disabled={imageIndex<0||imageIndex>=imageItems.length-1} onClick={()=>showImageAt(imageIndex+1)} className="absolute right-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 dark-media-overlay bg-black/60 text-white shadow-lg backdrop-blur-sm transition hover:bg-black/80 disabled:pointer-events-none disabled:opacity-0 sm:right-4" aria-label="عکس بعدی" title="عکس بعدی"><ChevronRight className="h-6 w-6"/></button></>}
                        </div>
                        <div className="max-h-[40dvh] shrink-0 overflow-y-auto bg-dark-900 px-3 pt-2 pb-[max(.5rem,env(safe-area-inset-bottom))] sm:px-5">
                            <div className="flex min-h-11 items-center gap-1 md:hidden">
                                {imageCaption&&<button type="button" aria-haspopup="dialog" aria-label="نمایش توضیحات عکس"
                                    className="min-h-11 min-w-0 flex-1 truncate text-right text-sm font-semibold" onClick={()=>setPhotoCaptionOpen(true)}>
                                    <bdi dir="auto">{imageCaption.split(/\r?\n/)[0]}{imageCaption.includes('\n')?'…':''}</bdi>
                                </button>}
                                <div className="ms-auto flex shrink-0 items-center gap-1">{photoControls}</div>
                            </div>
                            <SheetPresence>{photoCaptionOpen&&imageCaption&&<div className="absolute inset-0 z-30 flex items-end bg-black/55 md:hidden" onClick={()=>setPhotoCaptionOpen(false)}>
                                <section role="dialog" aria-label="توضیحات عکس" aria-modal="true" data-mobile-sheet
                                    className="flex max-h-[65%] w-full flex-col rounded-t-3xl bg-dark-900 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3"
                                    onClick={event=>event.stopPropagation()}>
                                    <header className="mb-2 flex shrink-0 items-center gap-2">
                                        <strong className="min-w-0 flex-1 truncate" dir="auto">{file.file_name}</strong>
                                        {photoActions}
                                        <button type="button" autoFocus className="btn-icon" aria-label="بستن توضیحات" onClick={()=>setPhotoCaptionOpen(false)}><X size={20}/></button>
                                    </header>
                                    <p dir="auto" className="overflow-y-auto overscroll-contain whitespace-pre-wrap text-right leading-8 [overflow-wrap:anywhere]">{imageCaption}</p>
                                </section>
                            </div>}</SheetPresence>
                            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1">
                            <div className="hidden items-center justify-center gap-1 rounded-full bg-primary-500/10 px-1 md:flex"><button type="button" onClick={()=>setImageScale(value=>Math.max(1,Number((value-.25).toFixed(2))))} className="btn-icon h-9 w-9" title="کوچک‌نمایی" aria-label="کوچک‌نمایی"><ZoomOut className="h-4 w-4"/></button><button dir="ltr" onClick={()=>setImageScale(1)} title="بازنشانی زوم" className="photo-zoom min-h-10 min-w-14 text-center text-sm tabular-nums text-primary-200">{imageScale.toLocaleString('fa-IR',{style:'percent'})}</button><button type="button" onClick={()=>setImageScale(value=>Math.min(6,Number((value+.25).toFixed(2))))} className="btn-icon h-9 w-9" title="بزرگ‌نمایی" aria-label="بزرگ‌نمایی"><ZoomIn className="h-4 w-4"/></button>{imageCaption&&!imageDescriptionVisible&&<span className="hidden md:inline-flex"><button type="button" onClick={()=>setImageDescriptionVisible(true)} className="btn-icon h-9 w-9" title="نمایش توضیحات عکس" aria-label="نمایش توضیحات عکس"><Eye className="h-4 w-4"/></button></span>}</div>
                            {imageIndex>=0&&imageItems.length>1&&<div dir="ltr" className="flex items-center gap-1.5 overflow-x-auto p-1 ![direction:ltr]" aria-label="عکس‌های نزدیک">{imageItems.slice(Math.max(0,imageIndex-2),imageIndex+3).map(candidate=>{const source=candidate.thumbnail_url||candidate.stream_url;const thumb=source.startsWith('blob:')?source:`${source}${source.includes('?')?'&':'?'}token=${encodeURIComponent(token||'')}`;return <button type="button" key={candidate.id} onClick={()=>showImageAt(imageItems.findIndex(item=>item.id===candidate.id))} className={`h-11 w-11 shrink-0 overflow-hidden rounded-xl border transition ${candidate.id===file.id?'border-primary-300 ring-2 ring-primary-500/30':'border-white/10 opacity-70 hover:opacity-100'}`} title={candidate.file_name} aria-label={`نمایش ${candidate.file_name}`} aria-current={candidate.id===file.id?'true':undefined}><img src={thumb} loading="lazy" decoding="async" alt="" className="h-full w-full object-cover"/></button>})}</div>}
                            </div>
                        </div>
                        </div>
                        {imageCaption&&imageDescriptionVisible&&<aside dir="rtl" className="relative hidden min-h-0 min-w-60 flex-col border-l border-white/[.08] bg-dark-950/65 md:flex md:shrink-0" style={{width:`min(${imageDescriptionWidth}px, calc(100% - 340px))`}}>
                            <div role="separator" aria-label="تغییر عرض توضیحات عکس" aria-orientation="vertical" aria-valuemin={240} aria-valuemax={maxImageDescriptionWidth()} aria-valuenow={Math.min(imageDescriptionWidth,maxImageDescriptionWidth())} tabIndex={0} className="absolute -left-2 top-0 z-10 flex h-full w-4 cursor-col-resize touch-none select-none items-center justify-center outline-none focus-visible:bg-primary-500/15" onPointerDown={startImageDescriptionResize} onPointerMove={moveImageDescriptionResize} onPointerUp={endImageDescriptionResize} onPointerCancel={endImageDescriptionResize} onLostPointerCapture={()=>{imageDescriptionDrag.current=null}} onDoubleClick={()=>setImageDescriptionWidth(320)} onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();resizeImageDescription(imageDescriptionWidth+(event.key==='ArrowLeft'?24:-24))}else if(event.key==='Home'){event.preventDefault();resizeImageDescription(240)}else if(event.key==='End'){event.preventDefault();resizeImageDescription(maxImageDescriptionWidth())}}}><span className="flex h-12 w-4 items-center justify-center rounded-full border border-white/10 bg-dark-800 text-dark-300 shadow-md hover:border-primary-400/40 hover:text-primary-200"><MoveHorizontal className="h-3 w-3"/></span></div>
                            <div className="flex shrink-0 items-center gap-2 border-b border-white/[.07] px-5 py-3"><h3 className="min-w-0 flex-1 text-sm font-bold text-primary-100">توضیحات عکس</h3><button type="button" onClick={()=>setImageDescriptionVisible(false)} className="btn-icon h-8 w-8 !min-h-8 !min-w-8" title="پنهان کردن توضیحات عکس" aria-label="پنهان کردن توضیحات عکس"><EyeOff className="h-4 w-4"/></button></div>
                            <div dir="auto" key={file.id} className="image-description-text min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap px-5 py-4 text-[15px] leading-8 text-dark-100 [overflow-wrap:anywhere]"><MarkdownInline content={imageCaption}/></div>
                            <div className="flex items-center justify-end gap-2 border-t border-white/[.07] p-3">{photoActions}</div>
                        </aside>}
                    </div>
                ) : (canPreviewText(file) || textFirst) ? (
                    <>
                        {readerToolsVisible&&!readerChromeHidden&&<div className="flex shrink-0 items-center gap-2 overflow-x-auto overscroll-x-contain border-b border-white/[.06] bg-dark-950/70 px-3 py-2 sm:flex-wrap sm:px-5">
                            <div className="min-w-40 shrink-0"><CustomSelect value={readerFont} onChange={setReaderFont} options={readerFonts}/></div>
                            <div className="min-w-36 shrink-0"><CustomSelect value={readerTone} onChange={setReaderTone} options={readerToneOptions}/></div>
                            <div className="flex shrink-0 items-center rounded-xl border border-white/[.07] bg-dark-800/70 p-1">
                                <button className="flex h-8 w-8 items-center justify-center rounded-lg text-dark-300 hover:bg-white/[.06] hover:text-white disabled:opacity-30" disabled={readerFontSize <= 13} onClick={() => setReaderFontSize(size => Math.max(13, size - 1))} title="کوچک‌تر کردن متن"><Minus className="h-4 w-4"/></button>
                                <span dir="ltr" className="min-w-12 text-center text-xs text-dark-300">{readerFontSize.toLocaleString('fa-IR')} پیکسل</span>
                                <button className="flex h-8 w-8 items-center justify-center rounded-lg text-dark-300 hover:bg-white/[.06] hover:text-white disabled:opacity-30" disabled={readerFontSize >= 24} onClick={() => setReaderFontSize(size => Math.min(24, size + 1))} title="بزرگ‌تر کردن متن"><Plus className="h-4 w-4"/></button>
                            </div>
                            <span className="hidden shrink-0 text-xs text-dark-500 sm:block">{wordCount.toLocaleString('fa-IR')} واژه</span>
                            {!editing&&textReader&&!textFirst&&<div className="flex shrink-0 items-center gap-1"><button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={!inlineUndo.current.length} title="لغو آخرین تغییر متن" onClick={undoInline}><Undo2 className="h-4 w-4"/></button><button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={!inlineRedo.current.length} title="بازانجام تغییر متن" onClick={redoInline}><Redo2 className="h-4 w-4"/></button></div>}
                            <div className="mr-auto flex shrink-0 items-center gap-1">
                                <div className="flex shrink-0 items-center rounded-xl border border-white/[.07] bg-dark-800/70 p-1">
                                    {([['right', AlignRight], ['center', AlignCenter], ['left', AlignLeft], ['justify', AlignJustify]] as const).map(([value, Icon]) => <button key={value} onClick={() => setReaderAlign(value)} className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg p-0 leading-none ${readerAlign === value ? 'bg-primary-500/20 text-primary-200' : 'text-dark-400 hover:text-white'}`} title={value === 'right' ? 'راست‌چین' : value === 'left' ? 'چپ‌چین' : value === 'center' ? 'وسط‌چین' : 'تراز دوطرفه'}><Icon className="block h-4 w-4"/></button>)}
                                </div>
                                {readerAlign==='justify'&&<div className="flex shrink-0 items-center rounded-xl border border-white/[.07] bg-dark-800/70 p-1"><button onClick={()=>setReaderDirection('rtl')} className={`h-8 rounded-lg px-2 text-[10px] ${readerDirection==='rtl'?'bg-primary-500/20 text-primary-100':'text-dark-400'}`}>از راست</button><button onClick={()=>setReaderDirection('ltr')} className={`h-8 rounded-lg px-2 text-[10px] ${readerDirection==='ltr'?'bg-primary-500/20 text-primary-100':'text-dark-400'}`}>از چپ</button></div>}
                                <div className="flex h-10 items-center rounded-xl border border-white/[.07] bg-dark-800/70 p-1" title="فاصله بین خط‌ها"><button className="flex h-8 w-8 items-center justify-center rounded-lg text-dark-300 hover:bg-white/[.06] disabled:opacity-30" disabled={readerLineHeight<=1.4} onClick={()=>setReaderLineHeight(value=>Math.max(1.4,Number((value-.1).toFixed(1))))}><Minus className="h-4 w-4"/></button><span dir="ltr" className="min-w-10 text-center text-[10px] text-dark-300">{readerLineHeight.toLocaleString('fa-IR', {minimumFractionDigits:1, maximumFractionDigits:1})}</span><button className="flex h-8 w-8 items-center justify-center rounded-lg text-dark-300 hover:bg-white/[.06] disabled:opacity-30" disabled={readerLineHeight>=2.8} onClick={()=>setReaderLineHeight(value=>Math.min(2.8,Number((value+.1).toFixed(1))))}><Plus className="h-4 w-4"/></button></div>
                                <button onClick={() => setReaderWrap(value => !value)} className={`btn-icon h-10 w-10 ${readerWrap ? 'text-primary-200' : ''}`} title={readerWrap ? 'خاموش‌کردن شکستن خط‌ها' : 'شکستن خودکار خط‌ها'}><WrapText className="h-4 w-4"/></button>
                                <button onClick={() => setReaderWide(value => !value)} className={`btn-icon h-10 w-10 ${readerWide ? 'text-primary-200' : ''}`} title={readerWide ? 'عرض مناسب مطالعه' : 'استفاده از تمام عرض'}><MoveHorizontal className="h-4 w-4"/></button>
                                <button onClick={() => setReaderTone(tone => tone === 'dark' ? 'white' : 'dark')} className="btn-icon h-10 w-10" title="جابجایی سریع حالت شب و روز">{readerTone === 'dark' ? <Sun className="h-4 w-4"/> : <Moon className="h-4 w-4"/>}</button>
                            </div>
                        </div>}
                        {editing&&<div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/10 bg-dark-900 px-4 py-2"><button className="btn-icon h-9 w-9" disabled={uploadAttachment.isPending} title="افزودن تصویر یا فایل" aria-label="افزودن تصویر یا فایل" onClick={()=>attachmentInput.current?.click()}><ImageIcon className="h-4 w-4"/></button><button className="btn-secondary min-h-9 text-xs" onClick={()=>setEditorPreview(value=>!value)}>{editorPreview?'بستن پیش‌نمایش':'پیش‌نمایش خواندن'}</button><button className="btn-icon h-8 w-8" title="هایلایت زرد" onClick={()=>applyEditorStyle({kind:'highlight',value:'yellow'})}><span className="rounded bg-yellow-300/70 px-1 text-slate-950">A</span></button><button className="btn-icon h-8 w-8" title="رنگ متن بنفش" onClick={()=>applyEditorStyle({kind:'color',value:'purple'})}><span className="text-purple-300">A</span></button><div className="mr-auto flex gap-1 sm:hidden"><button className="btn-icon h-8 w-8" title="لغو ویرایش" aria-label="لغو ویرایش" onClick={()=>{setDraft(savedDraft);setEditing(false)}}><X className="h-4 w-4"/></button><button className="btn-icon h-8 w-8 text-primary-200" title="ذخیره متن" aria-label="ذخیره متن" disabled={saving||draft===savedDraft} onClick={()=>void saveText()}><Check className="h-4 w-4"/></button></div></div>}
                        <div onPointerDown={()=>{selectingTextRef.current=true;if(isTouchSelection)setInlineSelection(null)}} onPointerUp={()=>{selectingTextRef.current=false;window.setTimeout(()=>captureInlineSelectionRef.current(),isTouchSelection?240:30)}} onPointerCancel={()=>{selectingTextRef.current=false}} onTouchEnd={()=>window.setTimeout(()=>captureInlineSelectionRef.current(),240)} onKeyUp={captureInlineSelection} onContextMenu={openInlineContextMenu} className={`markdown-reader-surface markdown-reader-surface--${readerTone} komod-custom-selection min-h-0 flex-1 overflow-auto p-4 transition-colors sm:p-8 ${readerChromeHidden?'pt-12 sm:pt-12':''} ${editing&&editorPreview?'sm:grid sm:grid-cols-2 sm:items-start sm:gap-4':''}`}>
                            {loading ? <p className="text-dark-400">در حال بارگذاری متن…</p> : error ? <p className="text-red-400">{error}</p> : editing ? <div className={`mx-auto ${readerWide?'max-w-none':'max-w-5xl'}`}><div className="markdown-editor-toolbar mb-2 grid grid-cols-6 gap-1 rounded-2xl border p-1.5 sm:flex sm:flex-wrap"><EditorTool title="سرتیتر" onClick={()=>insertMarkdown('# ','','عنوان',true)}><Heading1/></EditorTool><EditorTool title="بولد" onClick={()=>insertMarkdown('**','**')}><Bold/></EditorTool><EditorTool title="ایتالیک" onClick={()=>insertMarkdown('*','*')}><Italic/></EditorTool><EditorTool title="زیرخط" onClick={()=>insertMarkdown('<u>','</u>')}><Underline/></EditorTool><EditorTool title="خط‌خورده" onClick={()=>insertMarkdown('~~','~~')}><Strikethrough/></EditorTool><EditorTool title="کد کوتاه" onClick={()=>insertMarkdown('`','`','code')}><Code2/></EditorTool><EditorTool title="کدبلاک" onClick={()=>insertMarkdown('```\n','\n```','code',true)}><Code2/></EditorTool><EditorTool title="فرمول ریاضی" onClick={()=>insertMarkdown('$','$','x^2 + y^2')}><Sigma/></EditorTool><EditorTool title="متغیر" onClick={()=>insertMarkdown('{{','}}','نام_متغیر')}><Braces/></EditorTool><EditorTool title="لینک وب" onClick={()=>insertMarkdown('[','](https://)','عنوان لینک')}><Link/></EditorTool><EditorTool title="لینک به فایل کمد" onClick={()=>setShowInternalLinkPicker(true)}><Link2/></EditorTool><EditorTool title="تصویر" onClick={()=>insertMarkdown('![','](https://)','توضیح تصویر')}><ImageIcon/></EditorTool><EditorTool title="نقل‌قول" onClick={()=>insertMarkdown('> ','','متن نقل‌قول',true)}><Quote/></EditorTool><EditorTool title="فهرست" onClick={()=>insertMarkdown('- ','','مورد',true)}><List/></EditorTool><EditorTool title="فهرست شماره‌ای" onClick={()=>insertMarkdown('1. ','','مورد',true)}><ListOrdered/></EditorTool><EditorTool title="چک‌لیست" onClick={()=>insertMarkdown('- [ ] ','','کار',true)}><ListChecks/></EditorTool><EditorTool title="خط جداکننده" onClick={()=>insertTemplate('---\n')}><Minus/></EditorTool><EditorTool title="جدول" onClick={()=>insertTemplate('| ستون ۱ | ستون ۲ |\n| --- | --- |\n| مقدار ۱ | مقدار ۲ |\n')}><Table2/></EditorTool></div><div className="sm:hidden"><EmbeddedImageStrip content={draft}/></div><AutoTextarea ref={editorRef} dir="auto" value={draft} onChange={event => setDraft(event.target.value)} onPaste={pasteEditorImage} onContextMenu={event=>{if(isTouchSelection&&event.currentTarget.selectionStart!==event.currentTarget.selectionEnd){event.preventDefault();window.setTimeout(()=>captureEditorSelection(),80)}}} onMouseUp={event=>captureEditorSelection(event.clientX,event.clientY)} onKeyUp={()=>captureEditorSelection()} onSelect={()=>captureEditorSelection()} className={`markdown-editor markdown-font--${readerFont} min-h-[65vh] w-full rounded-2xl border p-4 caret-primary-300 outline-none selection:bg-primary-500/30 focus:border-primary-400`} style={{ fontSize: readerFontSize, lineHeight: readerLineHeight }}/><div className="mt-3 flex justify-end gap-2"><button className="btn-secondary" onClick={() => { setDraft(savedDraft); setEditing(false); }}>لغو</button><button disabled={saving||draft===savedDraft} className={`flex items-center gap-2 ${draft===savedDraft?'btn-secondary cursor-default text-dark-500':'btn-primary'} disabled:opacity-60`} onClick={() => void saveText()}><Check className="h-4 w-4"/> {saving ? 'در حال ذخیره…' : draft===savedDraft ? 'بدون تغییر' : 'ذخیره متن'}</button></div></div> : <MarkdownContent content={content} fontSize={readerFontSize} lineHeight={readerLineHeight} theme={readerTone} fontFamily={readerFont} wrap={readerWrap} wide={readerWide} align={readerAlign} direction={readerDirection} />}
                            {editing&&editorPreview&&<div className="mt-5 min-w-0 border-t border-white/10 pt-5 sm:sticky sm:top-0 sm:mt-0 sm:max-h-[75dvh] sm:overflow-y-auto sm:border-t-0 sm:pt-0"><p className="mb-3 text-xs text-dark-400">پیش‌نمایش با ظاهر مطالعه</p><MarkdownContent content={draft} fontSize={readerFontSize} lineHeight={readerLineHeight} theme={readerTone} fontFamily={readerFont} wrap={readerWrap} wide={readerWide} align={readerAlign} direction={readerDirection}/></div>}
                        </div>
                    </>
                ) : (
                    <div className="flex min-h-[26rem] flex-1 items-center justify-center overflow-y-auto p-4 sm:p-8" dir="rtl">
                        <div className="w-full max-w-lg rounded-3xl border border-white/[.08] bg-dark-950/35 p-5 text-center shadow-inner sm:p-8">
                            <span className="mx-auto flex h-20 w-20 items-center justify-center rounded-3xl border border-primary-400/20 bg-primary-500/10 text-primary-200"><FileBox className="h-10 w-10"/></span>
                            <h3 dir="auto" className="mt-5 break-words text-lg font-bold">{file.file_name}</h3>
                            <p className="mt-2 text-sm leading-7 text-dark-400">این فایل داخل مرورگر پیش‌نمایش مستقیمی ندارد. می‌توانی آن را با برنامه‌های نصب‌شده روی دستگاه باز کنی.</p>
                            <div className="mt-6 grid gap-2 sm:grid-cols-2">
                                <button disabled={openingExternal} onClick={openWithDevice} className="btn-primary flex min-h-12 items-center justify-center gap-2 disabled:opacity-50"><Smartphone className="h-4 w-4"/>{openingExternal?'در حال باز کردن…':'باز کردن با برنامه دستگاه'}</button>
                                <button onClick={openExternalFile} className="btn-secondary flex min-h-12 items-center justify-center gap-2"><ExternalLink className="h-4 w-4"/>باز کردن در مرورگر</button>
                                <button onClick={downloadExternalFile} className="btn-secondary flex min-h-11 items-center justify-center gap-2 sm:col-span-2"><Download className="h-4 w-4"/>دانلود فایل</button>
                            </div>
                            <p className="mt-4 text-[11px] leading-6 text-dark-500">نمایش فهرست برنامه‌ها به مرورگر و سیستم‌عامل دستگاه بستگی دارد.</p>
                        </div>
                    </div>
                )}
            </section>
            {showInternalLinkPicker&&<InternalFileLinkPicker onClose={()=>setShowInternalLinkPicker(false)} onSelect={linkedFile=>{insertMarkdown('[',`](komod://file/${linkedFile.id})`,linkedFile.file_name);setShowInternalLinkPicker(false)}}/>}
            <input ref={attachmentInput} type="file" className="hidden" onChange={event=>{const selected=event.target.files?.[0];event.target.value='';if(selected)void uploadIntoText(selected)}}/>
            {inlineSelection&&!editing&&<div dir="rtl" role="toolbar" aria-label="ویرایش متن انتخاب‌شده" onMouseDown={event=>event.preventDefault()} onClick={event=>event.stopPropagation()} className="note-selection-toolbar fixed z-[305] w-72 max-h-[calc(100dvh-5rem)] max-w-[calc(100vw-1rem)] -translate-x-1/2 overflow-y-auto rounded-2xl border border-white/15 bg-dark-900/95 p-1.5 shadow-2xl backdrop-blur-xl" style={{top:Math.max(64,Math.min(inlineSelection.top,(window.visualViewport?.height||window.innerHeight)-(inlineMenu==='color'?340:100))),left:inlineSelection.left}}>
                <div className="flex items-center justify-between gap-1">
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={inlineSelection.all} title="بولد" onClick={()=>applyInlineStyle({kind:'bold'})}><Bold className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={inlineSelection.all} title="ایتالیک" onClick={()=>applyInlineStyle({kind:'italic'})}><Italic className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={inlineSelection.all} title="زیرخط" onClick={()=>applyInlineStyle({kind:'underline'})}><Underline className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={inlineSelection.all} title="خط‌خورده" onClick={()=>applyInlineStyle({kind:'strike'})}><Strikethrough className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={inlineSelection.all||Boolean(inlineSelection.mixed)} title="علامت‌گذاری به‌صورت کد" onClick={()=>applyInlineStyle({kind:'code'})}><Code2 className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={inlineSelection.all||Boolean(inlineSelection.mixed)} title="علامت‌گذاری به‌صورت فرمول" onClick={()=>applyInlineStyle({kind:'equation'})}><Sigma className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={inlineSelection.all} title="رنگ متن و هایلایت" onClick={()=>setInlineMenu(value=>value==='color'?'format':'color')}><span className="font-bold underline decoration-amber-300 decoration-2 underline-offset-4">A</span></button>
                </div>
                <div className="mt-1 flex items-center justify-between gap-1 border-t border-white/10 pt-1">
                    <button className="btn-icon h-8 w-8" title="کپی" aria-label="کپی" onClick={copyInlineSelection}><Copy className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={Boolean(inlineSelection.mixed)} title="برش" aria-label="برش" onClick={()=>void cutInlineSelection()}><Scissors className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={inlineSelection.all} title="پاک‌کردن همهٔ قالب‌بندی انتخاب" aria-label="پاک‌کردن همهٔ قالب‌بندی انتخاب" onClick={()=>applyInlineStyle({kind:'resetFormatting'})}><RemoveFormatting className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8" title="انتخاب همه" aria-label="انتخاب همه" onClick={selectAllInline}><ScanText className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={!inlineUndo.current.length} title="لغو تغییر" onClick={undoInline}><Undo2 className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8 disabled:opacity-30" disabled={!inlineRedo.current.length} title="بازانجام" onClick={redoInline}><Redo2 className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8" title="بستن ابزار" onClick={()=>setInlineSelection(null)}><X className="h-4 w-4"/></button>
                </div>
                {inlineMenu==='color'&&<div className="max-h-64 overflow-y-auto border-t border-white/10 p-2 text-[11px]"><p className="mb-1.5 text-dark-400">رنگ متن</p><div className="grid grid-cols-5 gap-1"><button className="flex h-6 items-center justify-center rounded-md border border-white/10 bg-white/[.04] text-dark-200" title="رنگ اصلی متن" aria-label="رنگ اصلی متن" onClick={()=>applyInlineStyle({kind:'color'})}><RemoveFormatting className="h-4 w-4"/></button>{textColors.map(color=><button key={color.id} className="h-6 rounded-md border border-white/10 bg-white/[.04] text-sm font-bold" style={{color:color.foreground}} title={`رنگ متن ${color.label}`} onClick={()=>applyInlineStyle({kind:'color',value:color.id})}>A</button>)}</div><p className="mb-1.5 mt-3 text-dark-400">هایلایت</p><div className="grid grid-cols-5 gap-1"><button className="flex h-6 items-center justify-center rounded-md border border-white/10 bg-white/[.04] text-dark-200" title="بدون هایلایت" aria-label="بدون هایلایت" onClick={()=>applyInlineStyle({kind:'highlight'})}><Eraser className="h-4 w-4"/></button>{highlightColors.map(color=><button key={color.id} className="h-6 rounded-md border border-white/10" style={{backgroundColor:color.background}} title={`هایلایت ${color.label}`} onClick={()=>applyInlineStyle({kind:'highlight',value:color.id})}/>)}</div><button type="button" className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 px-2 py-1.5 text-dark-300 hover:bg-white/[.06]" onClick={()=>applyInlineStyle({kind:'resetColors'})}><Eraser className="h-3.5 w-3.5"/>پاک‌کردن رنگ و هایلایت انتخاب</button></div>}
                {inlineSaving&&<span role="status" className="block px-2 py-1 text-[10px] text-dark-500">ذخیره در پس‌زمینه…</span>}
            </div>}
            {editing&&editorSelection&&<div dir="rtl" role="toolbar" aria-label="قالب‌بندی متن انتخاب‌شده" onMouseDown={event=>event.preventDefault()} onClick={event=>event.stopPropagation()} className="note-selection-toolbar fixed z-[305] w-max max-h-[calc(100dvh-5rem)] max-w-[calc(100vw-1rem)] -translate-x-1/2 overflow-y-auto rounded-2xl border border-white/15 bg-dark-800 p-1.5 text-dark-100 shadow-2xl" style={{top:Math.max(8,Math.min(editorSelection.top,window.innerHeight-(editorMenu==='format'?120:310))),left:editorSelection.left}}>
                <div className="flex items-center gap-0.5">
                    <button className="btn-icon h-8 px-2 text-xs" title="نوع متن" onClick={()=>setEditorMenu(value=>value==='block'?'format':'block')}>متن <ChevronLeft className="h-3 w-3"/></button>
                    <span className="mx-1 h-5 w-px bg-white/10"/>
                    <button className="btn-icon h-8 w-8" title="رنگ متن و هایلایت" onClick={()=>setEditorMenu(value=>value==='color'?'format':'color')}><span className="font-bold underline decoration-amber-400 decoration-2 underline-offset-4">A</span></button>
                    <button className="btn-icon h-8 w-8" title="بولد" onClick={()=>applyEditorStyle({kind:'bold'})}><Bold className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8" title="ایتالیک" onClick={()=>applyEditorStyle({kind:'italic'})}><Italic className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8" title="زیرخط" onClick={()=>applyEditorStyle({kind:'underline'})}><Underline className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8" title="پاک‌کردن قالب" onClick={clearEditorFormatting}><span className="text-xs">T×</span></button>
                </div>
                <div className="mt-0.5 flex items-center justify-center gap-0.5 border-t border-white/10 pt-1">
                    <button className="btn-icon h-8 w-8" title="پیوند" onClick={()=>insertMarkdown('[','](https://)','عنوان پیوند')}><Link className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8" title="خط‌خورده" onClick={()=>applyEditorStyle({kind:'strike'})}><Strikethrough className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8" title="کد" onClick={()=>applyEditorStyle({kind:'code'})}><Code2 className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8" title="فرمول" onClick={()=>applyEditorStyle({kind:'equation'})}><Sigma className="h-4 w-4"/></button>
                    <button className="btn-icon h-8 w-8" title="گزینه‌های بیشتر" onClick={()=>setEditorMenu('block')}><MoreVertical className="h-4 w-4"/></button>
                </div>
                {isTouchSelection&&<div className="mt-1 flex items-center justify-center gap-2 border-t border-white/10 pt-1"><button className="btn-icon h-8 w-8" title="کپی" aria-label="کپی" onClick={copyEditorSelection}><Copy className="h-4 w-4"/></button><button className="btn-icon h-8 w-8" title="برش" aria-label="برش" onClick={()=>void cutEditorSelection()}><Scissors className="h-4 w-4"/></button><button className="btn-icon h-8 w-8" title="انتخاب همه" aria-label="انتخاب همه" onClick={selectAllEditor}><ScanText className="h-4 w-4"/></button></div>}
                {editorMenu==='color'&&<div className="max-h-64 overflow-y-auto border-t border-white/10 p-2 text-xs"><p className="mb-2 text-dark-400">رنگ متن</p><div className="grid grid-cols-5 gap-2"><button title="رنگ اصلی متن" aria-label="رنگ اصلی متن" className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/[.04]" onClick={()=>applyEditorStyle({kind:'color'})}><RemoveFormatting className="h-4 w-4"/></button>{textColors.map(color=><button key={color.id} title={`رنگ متن ${color.label}`} className="h-8 w-8 rounded-lg border border-white/15 bg-white/[.04] font-bold" style={{color:color.foreground}} onClick={()=>applyEditorStyle({kind:'color',value:color.id})}>A</button>)}</div><p className="mb-2 mt-3 text-dark-400">رنگ پس‌زمینه</p><div className="grid grid-cols-5 gap-2"><button title="بدون هایلایت" aria-label="بدون هایلایت" className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/[.04]" onClick={()=>applyEditorStyle({kind:'highlight'})}><Eraser className="h-4 w-4"/></button>{highlightColors.map(color=><button key={color.id} title={`هایلایت ${color.label}`} className="h-8 w-8 rounded-lg border border-white/15" style={{backgroundColor:color.background}} onClick={()=>applyEditorStyle({kind:'highlight',value:color.id})}/>)}</div></div>}
                {editorMenu==='block'&&<div className="max-h-56 min-w-48 overflow-y-auto border-t border-white/10 py-1 text-xs">{([['متن معمولی','',''],['عنوان ۱','# ',''],['عنوان ۲','## ',''],['عنوان ۳','### ',''],['نقل‌قول','> ',''],['فهرست','- ',''],['کدبلاک','```\n','\n```']] as const).map(([label,before,after])=><button key={label} className="flex w-full rounded-lg px-3 py-2 text-right hover:bg-white/10" onClick={()=>insertMarkdown(before,after,'متن',true)}>{label}</button>)}</div>}
            </div>}
            <SheetPresence>{showAIEditor&&<div className="fixed inset-0 z-[310] flex items-end justify-center bg-black/75 p-0 backdrop-blur-md sm:items-center sm:p-5" onClick={()=>setShowAIEditor(false)}><section data-mobile-sheet dir="rtl" className="flex h-[94dvh] w-full max-w-5xl flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-dark-900 shadow-2xl sm:h-[88dvh] sm:rounded-3xl" onClick={event=>event.stopPropagation()}><header className="flex items-center gap-3 border-b border-white/[.07] p-4"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-500/15 text-primary-200"><Sparkles className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="truncate font-bold">ویرایش فایل با هوش مصنوعی</h2><p className="mt-1 text-[11px] text-dark-400">هر دستور یک نسخه تازه می‌سازد و نسخه اصلی تا زمان ذخیره تغییر نمی‌کند.</p></div><button className="btn-icon" onClick={()=>setShowAIEditor(false)}><X className="h-5 w-5"/></button></header><div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(17rem,.75fr)] sm:overflow-hidden sm:p-4"><div className="flex min-h-[18rem] flex-col overflow-hidden rounded-2xl border border-white/[.07] bg-dark-950/35"><div className="flex items-center gap-2 border-b border-white/[.06] p-2"><button disabled={aiVersion===0} onClick={()=>showAIVersion(aiVersion-1)} className="btn-icon h-9 w-9 disabled:opacity-30" title="نسخه قبلی"><Undo2 className="h-4 w-4"/></button><button disabled={aiVersion===aiVersions.length-1} onClick={()=>showAIVersion(aiVersion+1)} className="btn-icon h-9 w-9 disabled:opacity-30" title="نسخه بعدی"><Redo2 className="h-4 w-4"/></button><span className="mr-auto rounded-lg bg-white/[.05] px-2 py-1 text-[10px] text-dark-400">نسخه {(aiVersion+1).toLocaleString('fa-IR')} از {aiVersions.length.toLocaleString('fa-IR')}</span></div><textarea dir="auto" value={aiText} onChange={event=>setAIText(event.target.value)} className="min-h-[18rem] flex-1 resize-none bg-transparent p-4 text-sm leading-8 text-dark-100 outline-none [overflow-wrap:anywhere]"/></div><aside className="space-y-3 sm:min-h-0 sm:overflow-y-auto"><div className="rounded-2xl border border-white/[.07] bg-dark-950/35 p-3"><p className="text-xs font-semibold text-dark-200">چه تغییری بدم؟</p><div className="mt-2 flex flex-wrap gap-1.5">{[['خلاصه','متن را خلاصه کن و نکته‌های مهم را نگه دار.'],['روان‌تر','متن را روان و خوش‌خوان بازنویسی کن، بدون تغییر معنی.'],['عنوان‌بندی','متن را با عنوان‌ها و زیرعنوان‌های مناسب Markdown ساختاربندی کن.'],['پاک‌سازی','تکرارها و عبارت‌های زائد را حذف و متن را ویرایش کن.']].map(([label,prompt])=><button key={label} onClick={()=>setAIPrompt(prompt)} className="rounded-full border border-primary-400/15 bg-primary-500/[.07] px-2.5 py-1.5 text-[11px] text-primary-200">{label}</button>)}</div><AutoTextarea value={aiPrompt} onChange={event=>setAIPrompt(event.target.value)} className="input mt-3 min-h-28 w-full resize-none text-right leading-6" placeholder="دستور دلخواهت را بنویس…" maxLength={4000}/><button disabled={!aiPrompt.trim()||!aiText.trim()||refineText.isPending} onClick={()=>void applyAIInstruction()} className="btn-primary mt-2 flex min-h-11 w-full items-center justify-center gap-2 disabled:opacity-40"><Wand2 className="h-4 w-4"/>{refineText.isPending?(aiStatus||'در حال ویرایش…'):'اعمال روی متن'}</button>{aiStatus&&!refineText.isPending&&<p className="mt-2 rounded-xl bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">{aiStatus}</p>}{aiError&&<p className="mt-2 rounded-xl bg-red-500/10 px-3 py-2 text-xs leading-6 text-red-300">{aiError}</p>}</div><button disabled={!aiText.trim()||refineText.isPending} onClick={()=>void saveAIResult()} className="btn-primary flex min-h-11 w-full items-center justify-center gap-2 disabled:opacity-40"><Check className="h-4 w-4"/>ذخیره روی همین فایل</button></aside></div></section></div>}</SheetPresence>
        </div>
    );
}
function EditorTool({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
    return <button type="button" title={title} aria-label={title} onClick={onClick} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition hover:bg-white/[.07] hover:text-primary-200 [&>svg]:h-4 [&>svg]:w-4">{children}</button>;
}
