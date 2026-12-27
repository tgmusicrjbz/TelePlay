import { drawerIconChoices } from './DrawerIcon';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAppStore } from '../lib/store';
import { TelegramFile, Folder, api, canPreviewText, sendFilesToTelegram, useCreateTTSJob, useTextFirstMode, useUpdateFile, useUpdateFolder, useUploadFile } from '../lib/api';
import { Play, Download, DownloadCloud, Link, Edit, FolderInput, Trash2, Globe, ShieldOff, HardDriveDownload, Eye, EyeOff, AlignLeft, ListPlus, Heart, Info, Pin, Tags, ChevronDown, ChevronUp, X, AudioLines, Send, Palette, Image as ImageIcon, Boxes, BookOpen, Sparkles, UploadCloud } from 'lucide-react';
import { saveFileOffline } from '../lib/offline';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { downloadFileToDevice } from '../lib/deviceDownload';

export default function GlobalContextMenu({activeContextMenu}: {activeContextMenu: NonNullable<ReturnType<typeof useAppStore.getState>['activeContextMenu']>}) {
    const { setActiveContextMenu, setPreviewFile, setContentPreviewFile, setDetailsFile, setAIToolsFile, setMoveItems, setMoveFiles, setDeleteConfirm, setRenameFile, setRenameFolder, setDescriptionItem, selectedFileIds, selectedFiles, setPlaylistFile, setActiveSection, addToast } = useAppStore();
    const updateFile = useUpdateFile();
    const textFirstMode = useTextFirstMode();
    const queryClient=useQueryClient();
    const updateFolder = useUpdateFolder();
    const uploadFile = useUploadFile();
    const createTTS = useCreateTTSJob();
    const menuRef = useRef<HTMLDivElement>(null);
    const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 639px)').matches);
    const [position, setPosition] = useState({ left: 10, top: 10 });
    useEffect(() => {
        const media = window.matchMedia('(max-width: 639px)');
        const sync = () => setIsMobile(media.matches);
        media.addEventListener('change', sync);
        return () => media.removeEventListener('change', sync);
    }, []);
    useLayoutEffect(() => {
        const panel = menuRef.current;
        if (!activeContextMenu || !panel) return;
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const place = () => {
            const edge = 10;
            setPosition({
                left: Math.max(edge, Math.min(activeContextMenu.x, window.innerWidth - panel.offsetWidth - edge)),
                top: Math.max(edge, Math.min(activeContextMenu.y, window.innerHeight - panel.offsetHeight - edge)),
            });
        };
        const observer = new ResizeObserver(place);
        observer.observe(panel);
        window.addEventListener('resize', place);
        place();
        panel.focus({ preventScroll: true });
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', place);
            if (panel.contains(document.activeElement)) previous?.focus({ preventScroll: true });
        };
    }, [activeContextMenu]);
    const readOnlyWorkspace = Boolean(localStorage.getItem('komod-active-workspace')) && localStorage.getItem('komod-active-workspace-permission') === 'read';
    const folderId = activeContextMenu?.type === 'folder' ? activeContextMenu.item.id : null;
    const listedShare = activeContextMenu?.type === 'folder' ? activeContextMenu.item.has_active_share : null;
    const folderShare = useQuery({
        queryKey: ['folder-share-status', folderId],
        queryFn: async () => (await api.get<{ active: boolean }>(`/shares/folder/${folderId}/status`)).data,
        enabled: folderId !== null && !readOnlyWorkspace && listedShare == null,
        staleTime: 30_000,
        retry: false,
    });
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const [showMore, setShowMore] = useState(false);
    const extraActions = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (showMore) extraActions.current?.scrollIntoView({ block: 'nearest' });
    }, [showMore]);
    const [showFolderAppearance, setShowFolderAppearance] = useState(false);
    const [showShareSettings, setShowShareSettings] = useState(false);
    const savedShareDefaults = (() => {
        try { return JSON.parse(localStorage.getItem('komod-public-share-defaults') || '{}') as { expiry?: number | null; allowDownload?: boolean; viewLimit?: string }; }
        catch { return {}; }
    })();
    const [shareExpiry, setShareExpiry] = useState<number | null>(savedShareDefaults.expiry === undefined ? 168 : savedShareDefaults.expiry);
    const [sharePassword, setSharePassword] = useState('');
    const [shareAllowDownload, setShareAllowDownload] = useState(savedShareDefaults.allowDownload ?? true);
    const [shareViewLimit, setShareViewLimit] = useState(savedShareDefaults.viewLimit || '');
    const [sharing, setSharing] = useState(false);

    useEffect(() => { setShowMore(false); setShowFolderAppearance(false); setShowShareSettings(false); }, [activeContextMenu?.type, activeContextMenu?.item.id]);
    useEffect(() => {
        localStorage.setItem('komod-public-share-defaults', JSON.stringify({ expiry: shareExpiry, allowDownload: shareAllowDownload, viewLimit: shareViewLimit }));
    }, [shareAllowDownload, shareExpiry, shareViewLimit]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                setActiveContextMenu(null);
            } else if (event.key === 'Tab' && menuRef.current) {
                const panel = menuRef.current;
                const controls = Array.from(panel.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href]'));
                const atStart = document.activeElement === controls[0] || document.activeElement === panel;
                if (event.shiftKey && atStart) {
                    event.preventDefault();
                    controls[controls.length - 1]?.focus();
                } else if (!event.shiftKey && document.activeElement === controls[controls.length - 1]) {
                    event.preventDefault();
                    controls[0]?.focus();
                }
            }
        };
        if (activeContextMenu) {
            document.addEventListener('keydown', handleKeyDown);
        }
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [activeContextMenu, setActiveContextMenu]);

    if (!activeContextMenu) return null;
    const isMultiSelect = selectedFileIds.size > 1 && activeContextMenu.type === 'file' && selectedFileIds.has(activeContextMenu.item.id);
    const handleAction = (action: () => void) => {
        action();
        setActiveContextMenu(null);
    };

    const handleSendToDrive=(files:TelegramFile[])=>{
        window.dispatchEvent(new CustomEvent('komod-upload-to-drive',{detail:{fileIds:files.map(item=>item.id),files}}));
        setActiveContextMenu(null);
    };

    const handleCopy = async (text: string, id: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedId(id);
            setActiveContextMenu(null);
            addToast('پیوند کپی شد.');
            setTimeout(() => setCopiedId(null), 2000);
        } catch (err) {
            console.error('کپی‌کردن انجام نشد:', err);
            addToast('کپی‌کردن انجام نشد.', 'error');
        }
    };

    // --- File Actions ---
    const handlePlay = (file: TelegramFile) => {
        setPreviewFile(file);
    };

    const publicPageUrl = (file: TelegramFile) => file.public_hash
        ? `${window.location.origin}/s/${file.public_hash}`
        : '';

    const handleShare = async (file: TelegramFile) => {
        setSharing(true);
        try {
            const limit = Number.parseInt(shareViewLimit, 10);
            const { data } = await api.post<TelegramFile>(`/files/${file.id}/share`, {
                expires_in_hours: shareExpiry,
                password: sharePassword.trim() || null,
                allow_download: shareAllowDownload,
                view_limit: Number.isFinite(limit) && limit > 0 ? limit : null,
            });
            if (activeContextMenu?.type === 'file') setActiveContextMenu({ ...activeContextMenu, item: data });
            setShowShareSettings(false);
            const url = publicPageUrl(data);
            if (url) await navigator.clipboard.writeText(url).catch(() => undefined);
            addToast('پیوند عمومی ساخته شد.');
        } catch (error) {
            console.error('Failed to share file:', error);
            addToast('ساخت پیوند انجام نشد.', 'error');
        } finally { setSharing(false); }
    };

    const handleRevokeShare = async (file: TelegramFile) => {
        setActiveContextMenu(null);
        addToast('در حال لغو پیوند…', 'info');
        try {
            await api.delete<TelegramFile>(`/files/${file.id}/share`);
            await Promise.all([queryClient.invalidateQueries({queryKey:['files']}),queryClient.invalidateQueries({queryKey:['public-shares']})]);
            addToast('پیوند عمومی لغو شد.');
        } catch (error) {
            console.error('Failed to revoke share:', error);
            addToast('لغو پیوند انجام نشد.', 'error');
        }
    };

    const copyPrivateFileLink = async (file:TelegramFile, mode:'play'|'download') => {
        try {
            const {data}=await api.post<{play_url:string;download_url:string}>(`/shares/file/${file.id}/private-links`);
            const raw=mode==='play'?data.play_url:data.download_url;
            await handleCopy(`${window.location.origin}${raw}`,mode);
        } catch(error:any) { addToast(error?.response?.data?.detail||'ساخت پیوند موقت انجام نشد.','error'); }
    };

    const changeFolderShare = async (id: number, revoke: boolean) => {
        if (sharing) return;
        setSharing(true);
        try {
            const path = `/shares/folder/${id}`;
            // A POST rotates the public URL. Recheck stale listings before creating one.
            const alreadyShared = !revoke && (await api.get<{ active: boolean }>(`${path}/status`)).data.active;
            if (alreadyShared) {
                addToast('این کشو از قبل پیوند فعال دارد.', 'info');
            } else if (revoke) {
                const { data } = await api.delete<{ revoked: boolean }>(path);
                addToast(data.revoked ? 'پیوند عمومی لغو شد.' : 'پیوند فعالی برای این کشو نبود.', 'info');
            } else {
                const { data } = await api.post<{ url: string }>(path, { expires_in_hours: 168, allow_download: true });
                try {
                    await navigator.clipboard.writeText(`${window.location.origin}${data.url}`);
                    addToast('پیوند عمومی ساخته و کپی شد.');
                } catch { addToast('پیوند ساخته شد ولی کپی نشد.', 'error'); }
            }
            queryClient.setQueryData(['folder-share-status', id], { active: !revoke });
            queryClient.setQueriesData<Folder[]>({ queryKey: ['folders'] }, items =>
                items?.map(item => item.id === id ? { ...item, has_active_share: !revoke } : item));
            void queryClient.invalidateQueries({ queryKey: ['folders'] });
            void queryClient.invalidateQueries({ queryKey: ['public-shares'] });
            if (useAppStore.getState().activeContextMenu === activeContextMenu) setActiveContextMenu(null);
        } catch (error: any) {
            addToast(error?.response?.data?.detail || 'تغییر پیوند کشو انجام نشد.', 'error');
        } finally { setSharing(false); }
    };

    const handleDownload = async (file: TelegramFile) => {
        setActiveContextMenu(null);
        addToast('دانلود شروع شد؛ پیشرفت در مرکز انتقال‌ها نمایش داده می‌شود.', 'info');
        try {
            const mode=await downloadFileToDevice(file);
            addToast(mode==='browser'?'دانلود به مرورگر سپرده شد.':'دانلود کامل شد.');
        } catch (error:any) {
            if(error?.code!=='ERR_CANCELED')addToast(error?.response?.data?.detail||'دانلود انجام نشد.','error');
        }
    };

    const handleOfflineSave = (file: TelegramFile) => {
        setActiveContextMenu(null);
        addToast('به صف ذخیره آفلاین اضافه شد…', 'info');
        void saveFileOffline(file).then(
            () => addToast('فایل برای پخش آفلاین ذخیره شد 📥'),
            error => addToast(error instanceof Error ? error.message : 'ذخیره آفلاین انجام نشد', 'error'),
        );
    };

    const handleTextToSpeech = async (file: TelegramFile) => {
        setActiveContextMenu(null);
        addToast('متن در حال آماده‌سازی است…', 'info');
        try {
            const { data } = await api.get<{content:string}>(`/files/${file.id}/text`);
            const title = file.file_name.replace(/\.(txt|md|markdown|json|csv|log|xml|ya?ml)$/i, '').trim() || 'صدای ساخته‌شده';
            await createTTS.mutateAsync({ text: data.content, title, output_mode:'save' });
            addToast('متن به صف ساخت صدا اضافه شد.');
        } catch (error: any) {
            addToast(error?.response?.data?.detail || 'تبدیل متن به صدا شروع نشد.', 'error');
        }
    };
    const handleSpeechToText = (file:TelegramFile) => {
        localStorage.setItem('komod-stt-source-file',String(file.id));
        localStorage.setItem('komod-stt-source-title',`رونویسی ${file.file_name.replace(/\.[^.]+$/,'')}`);
        localStorage.setItem('komod-settings-target','tts');
        localStorage.setItem('komod-speech-mode','stt');
        setActiveContextMenu(null);
        setActiveSection('settings');
    };
    const handleSendToTelegram = async (files:TelegramFile[]) => {
        setActiveContextMenu(null);
        addToast('در حال ارسال به تلگرام…', 'info');
        try {
            const result = await sendFilesToTelegram(files.map(item=>item.id));
            addToast(result.failed.length ? `${result.sent.toLocaleString('fa-IR')} فایل فرستاده شد؛ بعضی موارد ناموفق بود.` : `${result.sent.toLocaleString('fa-IR')} فایل به تلگرام فرستاده شد.`);
        } catch (error:any) { addToast(error?.response?.data?.detail||'ارسال به تلگرام انجام نشد.','error'); }
    };

    const fileMenu = activeContextMenu.type === 'file' ? activeContextMenu : null;
    const file = fileMenu?.item ?? null;
    const folder = activeContextMenu.type === 'folder' ? activeContextMenu.item as Folder : null;
    const previewable = Boolean(file && (file.file_type === 'image' || file.file_type === 'document' || canPreviewText(file)));
    const playable = Boolean(file && (file.file_type === 'video' || file.file_type === 'audio'));
    const previewLabel = file?.file_type === 'image' ? 'نمایش عکس' : file?.file_type === 'document' ? 'باز کردن فایل' : 'پیش‌نمایش';

    const shareSettingsForm = file && showShareSettings&&<div className="mt-3 rounded-2xl border border-primary-400/15 bg-primary-500/[.06] p-3">
                                <p className="mb-2 text-xs font-bold text-primary-100">تنظیم پیوند امن</p>
                                <div className="grid grid-cols-4 gap-1.5">{[[24,'۱ روز'],[168,'۱ هفته'],[720,'۱ ماه'],[null,'همیشگی']].map(([hours,label])=><button key={String(hours)} onClick={()=>setShareExpiry(hours as number|null)} className={`rounded-xl px-1 py-2 text-[10px] ${shareExpiry===hours?'app-control-selected':'bg-dark-800 text-dark-300'}`}>{label}</button>)}</div>
                                <div className="mt-2 grid grid-cols-2 gap-2"><input value={sharePassword} onChange={event=>setSharePassword(event.target.value)} className="input min-w-0 text-right text-xs" placeholder="رمز (اختیاری)"/><input inputMode="numeric" value={shareViewLimit} onChange={event=>setShareViewLimit(event.target.value.replace(/\D/g,''))} className="input min-w-0 text-right text-xs" placeholder="سقف مشاهده"/></div>
                                <label className="mt-2 flex cursor-pointer items-center gap-2 rounded-xl bg-dark-800/70 px-3 py-2 text-xs"><input type="checkbox" checked={shareAllowDownload} onChange={event=>setShareAllowDownload(event.target.checked)} className="accent-primary-500"/><span>اجازه دانلود فایل</span></label>
                                <div className="mt-3 grid grid-cols-2 gap-2"><button onClick={()=>setShowShareSettings(false)} className="btn-secondary min-h-10 text-xs">انصراف</button><button disabled={sharing} onClick={()=>void handleShare(file)} className="btn-primary min-h-10 text-xs disabled:opacity-50">{sharing?'در حال ساخت…':'ساخت و کپی'}</button></div>
    </div>;
    const shareActive = folder && (listedShare ?? folderShare.data?.active);
    const folderShareAction = folder && <ActionTile disabled={sharing}
        icon={shareActive ? <ShieldOff/> : <Globe/>} danger={Boolean(shareActive)}
        label={shareActive ? 'لغو پیوند کشو' : shareActive === false ? 'ساخت پیوند کشو' : 'پیوند کشو'}
        onClick={() => {
            if (shareActive == null) {
                void folderShare.refetch().then(result => {
                    if (result.isError) addToast('وضعیت پیوند در دسترس نیست. دوباره تلاش کن.', 'error');
                });
            } else void changeFolderShare(folder.id, shareActive);
        }}/>;
    const deletion = !readOnlyWorkspace && (file || folder) && <ActionTile danger icon={<Trash2/>} label={folder ? 'حذف کشو' : isMultiSelect ? 'حذف فایل‌های انتخاب‌شده' : 'حذف فایل'} onClick={() => handleAction(() => {
            if (folder) setDeleteConfirm({ type: 'folder', items: [folder] });
            else if (file) setDeleteConfirm({ type: 'file', items: isMultiSelect ? selectedFiles : [file] });
        })}/>;
    return <>
        <div className={`fixed inset-0 z-[99998] ${isMobile ? 'bg-black/60 backdrop-blur-sm' : ''}`} onClick={event => { event.stopPropagation(); setActiveContextMenu(null); }}/>
        <div ref={menuRef} dir="rtl" role="dialog" aria-modal="true" tabIndex={-1} aria-label={file ? 'گزینه‌های فایل' : 'گزینه‌های کشو'}
            className={`cabinet-context-menu fixed z-[99999] flex max-h-[76dvh] flex-col overflow-hidden text-right outline-none ${isMobile ? 'action-sheet inset-x-0 bottom-0 rounded-t-[2rem] pb-[env(safe-area-inset-bottom)]' : 'w-[min(340px,calc(100vw-1.25rem))] animate-scale-in rounded-2xl'} motion-reduce:animate-none`}
            style={isMobile ? undefined : { ...position, transformOrigin: 'top left' }}
            onClick={event => event.stopPropagation()} onContextMenu={event => event.preventDefault()}>
            <header className="flex shrink-0 items-center gap-3 border-b border-white/[.07] px-4 py-3">
                <div className="min-w-0 flex-1 pt-1"><p className="text-[10px] text-dark-500">{file?'گزینه‌های فایل':'گزینه‌های کشو'}</p><strong dir="auto" className="block truncate text-right text-sm">{file?.file_name||folder?.name}</strong></div>
                <button className="btn-icon h-9 w-9" aria-label="بستن منو" onClick={()=>setActiveContextMenu(null)}><X className="h-4 w-4"/></button>
            </header>
            <div className="min-h-0 overflow-y-auto p-3">
                {isMultiSelect ? <div className="space-y-3"><p className="rounded-xl bg-primary-500/10 px-3 py-2 text-sm text-primary-200">{selectedFileIds.size.toLocaleString('fa-IR')} فایل انتخاب شده</p><div className="grid grid-cols-2 gap-2"><ActionTile icon={<Send/>} label="ارسال به تلگرام" onClick={()=>void handleSendToTelegram(selectedFiles)}/>{!readOnlyWorkspace&&<><ActionTile icon={<UploadCloud/>} label="ارسال به گوگل درایو" onClick={()=>handleSendToDrive(selectedFiles)}/><ActionTile icon={<Boxes/>} label="افزودن به جعبه" onClick={()=>{window.dispatchEvent(new CustomEvent('komod-add-to-pack',{detail:{fileIds:[...selectedFileIds]}}));setActiveContextMenu(null)}}/><ActionTile icon={<FolderInput/>} label="جابه‌جایی" onClick={()=>handleAction(()=>setMoveFiles(selectedFiles))}/></>}</div></div> : file ? <>
                    <div className="grid grid-cols-2 gap-2">
                        {playable&&<ActionTile icon={<Play/>} label="پخش" onClick={()=>handleAction(()=>handlePlay(file))}/>}
                        {previewable&&<ActionTile icon={<Eye/>} label={previewLabel} onClick={()=>handleAction(()=>setContentPreviewFile({...file,prefer_text_view:false}))}/>}
                        {file.description?.trim() && (playable || file.file_type==='image') &&
                            <ActionTile icon={<BookOpen/>} label="خواندن متن" onClick={()=>handleAction(()=>setContentPreviewFile({...file,prefer_text_view:true}))}/>}
                        <ActionTile icon={<Download/>} label="دانلود" onClick={()=>{void handleDownload(file);setActiveContextMenu(null);}}/>
                        <ActionTile icon={<DownloadCloud/>} label="ذخیره آفلاین" onClick={()=>handleOfflineSave(file)}/>
                        <ActionTile icon={<Send/>} label="ارسال به تلگرام" onClick={()=>void handleSendToTelegram([file])}/>
                        {!readOnlyWorkspace&&<ActionTile icon={<UploadCloud/>} label="ارسال به گوگل درایو" onClick={()=>handleSendToDrive([file])}/>}
                        {!readOnlyWorkspace&&playable&&<ActionTile icon={<ListPlus/>} label="افزودن به پلی‌لیست" onClick={()=>handleAction(()=>setPlaylistFile(file))}/>}
                        {fileMenu?.packId&&fileMenu?.packItemId&&<ActionTile icon={<X/>} label="برداشتن از جعبه" onClick={()=>{window.dispatchEvent(new CustomEvent('komod-pack-confirm-remove',{detail:{packId:fileMenu?.packId,itemId:fileMenu?.packItemId}}));setActiveContextMenu(null)}}/>}
                        {!readOnlyWorkspace&&<>
                            <ActionTile icon={<Boxes/>} label={fileMenu?.packId?'افزودن به جعبهٔ دیگر':'افزودن به جعبه'} onClick={()=>{window.dispatchEvent(new CustomEvent('komod-add-to-pack',{detail:{fileIds:[file.id]}}));setActiveContextMenu(null)}}/>
                            <ActionTile icon={<FolderInput/>} label="جابه‌جایی" onClick={()=>handleAction(()=>setMoveItems({files:[file],folders:[]}))}/>
                            {file.description?.trim() && ['image','video','audio','document'].includes(file.file_type) && <ActionTile
                                icon={file.prefer_text_view ? <EyeOff/> : <BookOpen/>}
                                label={file.prefer_text_view ? 'اول فایل باز شود' : 'اول متن باز شود'}
                                onClick={async()=>{setActiveContextMenu(null);try{await textFirstMode.mutateAsync({id:file.id,enabled:!file.prefer_text_view});addToast(file.prefer_text_view?'از این پس خود فایل باز می‌شود.':'از این پس متن کپشن باز می‌شود.');}catch(error:any){addToast(error?.response?.data?.detail||'تغییر حالت نمایش انجام نشد.','error');}}}
                            />}
                            <ActionTile icon={<Edit/>} label="تغییر نام" onClick={()=>handleAction(()=>setRenameFile(file))}/>
                        </>}
                    </div>

                    {showMore&&<div ref={extraActions} className="mt-3 space-y-3 border-t border-white/[.07] pt-3">
                            <div className="grid grid-cols-2 gap-2">
                                {!readOnlyWorkspace&&<><ActionTile icon={<Heart className={file.is_favorite?'fill-current text-pink-400':''}/>} label={file.is_favorite?'برداشتن نشان':'نشان کردن'} onClick={async()=>{setActiveContextMenu(null);await updateFile.mutateAsync({id:file.id,is_favorite:!file.is_favorite});addToast(file.is_favorite?'نشان برداشته شد.':'فایل نشان شد ⭐');}}/><ActionTile icon={<Pin className={file.is_pinned?'fill-current text-primary-300':''}/>} label={file.is_pinned?'برداشتن پین':'پین بالای کمد'} onClick={async()=>{setActiveContextMenu(null);await updateFile.mutateAsync({id:file.id,is_pinned:!file.is_pinned});addToast(file.is_pinned?'پین برداشته شد.':'فایل پین شد 📌');}}/></>}
                                <ActionTile icon={<Info/>} label="جزئیات فایل" onClick={()=>handleAction(()=>setDetailsFile(file))}/>
                                {file.description&&!playable&&file.file_type!=='image'&&<ActionTile icon={<BookOpen/>} label="پیش‌نمایش توضیحات" onClick={()=>handleAction(()=>setDescriptionItem({type:'file',item:file,mode:'preview'}))}/>}
                                <ActionTile icon={<Sparkles/>} label="ابزارهای هوش مصنوعی" onClick={()=>handleAction(()=>setAIToolsFile(file))}/>
                                {!readOnlyWorkspace&&<>
                                    {canPreviewText(file)&&<ActionTile icon={<AudioLines/>} label="تبدیل به صوت" onClick={()=>void handleTextToSpeech(file)}/>}
                                    {playable&&<ActionTile icon={<AudioLines/>} label="تبدیل صدا به متن" onClick={()=>handleSpeechToText(file)}/>}
                                    <ActionTile icon={<AlignLeft/>} label={file.description?'ویرایش توضیحات':'افزودن توضیحات'} onClick={()=>handleAction(()=>setDescriptionItem({type:'file',item:file}))}/>
                                    <ActionTile icon={<Tags/>} label="ویرایش تگ‌ها" onClick={()=>handleAction(()=>setDetailsFile(file))}/>
                                    <ActionTile icon={file.is_blurred?<Eye/>:<EyeOff/>} label={file.is_blurred?'برداشتن محوشدگی':'محو کردن کارت'} onClick={async()=>{setActiveContextMenu(null);await updateFile.mutateAsync({id:file.id,is_blurred:!file.is_blurred});addToast(file.is_blurred?'کارت فایل واضح شد.':'کارت فایل محو شد.');}}/>
                                    <ActionTile icon={file.is_hidden?<Eye/>:<EyeOff/>} label={file.is_hidden?'خروج از گاوصندوق':'مخفی کردن'} onClick={async()=>{setActiveContextMenu(null);try{await updateFile.mutateAsync({id:file.id,is_hidden:!file.is_hidden});addToast(file.is_hidden?'فایل از گاوصندوق بیرون آمد.':'فایل مخفی شد 🔒');}catch(error:any){addToast(error?.response?.data?.detail||'ابتدا برای گاوصندوق رمز تعیین کن.','error');}}}/>
                                </>}
                            </div>
                            {!readOnlyWorkspace&&<><div className="rounded-2xl border border-white/[.07] bg-dark-950/40 p-2"><p className="mb-2 px-1 text-[10px] font-medium text-dark-500">پیوندها</p><div className="grid grid-cols-2 gap-2">
                                <ActionTile icon={<Link/>} label={copiedId==='play'?'کپی شد':'پیوند موقت پخش'} onClick={()=>void copyPrivateFileLink(file,'play')}/>
                                <ActionTile icon={<HardDriveDownload/>} label={copiedId==='download'?'کپی شد':'پیوند موقت دانلود'} onClick={()=>void copyPrivateFileLink(file,'download')}/>
                                {file.public_stream_url?<>
                                    <ActionTile icon={<Globe className="text-emerald-400"/>} label="پیوند عمومی" onClick={()=>handleCopy(publicPageUrl(file),'public')}/>
                                    <ActionTile icon={<ShieldOff/>} label="لغو پیوند عمومی" onClick={()=>handleRevokeShare(file)}/>
                                    <ActionTile icon={<ShieldOff className="text-primary-300"/>} label="تنظیم دوباره" onClick={()=>setShowShareSettings(true)}/>
                                </>:<ActionTile icon={<Globe/>} label="ساخت پیوند عمومی" onClick={()=>setShowShareSettings(true)}/>}
                            </div>
                            {shareSettingsForm}
                            </div>
                            </>}
                        </div>}
                    {readOnlyWorkspace&&<p className="mt-3 rounded-xl bg-amber-500/[.08] px-3 py-2 text-xs text-amber-200">این کمد با دسترسی فقط مشاهده باز شده است.</p>}
                </> : folder ? <>
                    {readOnlyWorkspace?<p className="rounded-xl bg-amber-500/[.08] px-3 py-3 text-sm text-amber-200">این کمد با دسترسی فقط مشاهده باز شده است.</p>:<>
                        <div className="grid grid-cols-2 gap-2">
                            {!shareActive && folderShareAction}
                            <ActionTile icon={<Heart className={folder.is_favorite?'fill-current text-pink-400':''}/>} label={folder.is_favorite?'برداشتن نشان':'نشان کردن'} onClick={async()=>{setActiveContextMenu(null);await updateFolder.mutateAsync({id:folder.id,is_favorite:!folder.is_favorite});addToast(folder.is_favorite?'نشان برداشته شد.':'کشو نشان شد ⭐');}}/>
                            <ActionTile icon={<Pin className={folder.is_pinned?'fill-current text-primary-300':''}/>} label={folder.is_pinned?'برداشتن پین':'پین بالای کمد'} onClick={async()=>{setActiveContextMenu(null);await updateFolder.mutateAsync({id:folder.id,is_pinned:!folder.is_pinned});addToast(folder.is_pinned?'پین برداشته شد.':'کشو پین شد 📌');}}/>
                            <ActionTile icon={<Edit/>} label="تغییر نام" onClick={()=>handleAction(()=>setRenameFolder(folder))}/>
                            <ActionTile icon={<FolderInput/>} label="جابه‌جایی" onClick={()=>handleAction(()=>setMoveItems({files:[],folders:[folder]}))}/>
                            {folder.description&&<ActionTile icon={<BookOpen/>} label="پیش‌نمایش توضیحات" onClick={()=>handleAction(()=>setDescriptionItem({type:'folder',item:folder,mode:'preview'}))}/>}
                        </div>

                        {showMore&&<div ref={extraActions} className="mt-3 border-t border-white/[.07] pt-3"><div className="grid grid-cols-2 gap-2"><ActionTile icon={<Palette/>} label="ظاهر کشو" onClick={()=>setShowFolderAppearance(value=>!value)}/><ActionTile icon={<AlignLeft/>} label={folder.description?'ویرایش توضیحات':'افزودن توضیحات'} onClick={()=>handleAction(()=>setDescriptionItem({type:'folder',item:folder}))}/><ActionTile icon={folder.is_blurred?<Eye/>:<EyeOff/>} label={folder.is_blurred?'برداشتن محوشدگی':'محو کردن کارت'} onClick={async()=>{setActiveContextMenu(null);await updateFolder.mutateAsync({id:folder.id,is_blurred:!folder.is_blurred});addToast(folder.is_blurred?'کارت کشو واضح شد.':'کارت کشو محو شد.');}}/><ActionTile icon={folder.is_hidden?<Eye/>:<EyeOff/>} label={folder.is_hidden?'خروج از گاوصندوق':'مخفی کردن'} onClick={async()=>{setActiveContextMenu(null);try{await updateFolder.mutateAsync({id:folder.id,is_hidden:!folder.is_hidden});addToast(folder.is_hidden?'کشو از گاوصندوق بیرون آمد.':'کشو مخفی شد 🔒');}catch(error:any){addToast(error?.response?.data?.detail||'ابتدا برای گاوصندوق رمز تعیین کن.','error');}}}/></div>{showFolderAppearance&&<FolderAppearanceEditor folder={folder} pending={updateFolder.isPending||uploadFile.isPending} onUpdate={async data=>{await updateFolder.mutateAsync({id:folder.id,...data});addToast('ظاهر کشو ذخیره شد.');}} onUpload={async file=>{const uploaded=await uploadFile.mutateAsync({file,folderId:null});await updateFolder.mutateAsync({id:folder.id,cover_file_id:uploaded.id});addToast('کاور کشو عوض شد.');}}/>}</div>}
                    </>}
                </> : null}
            </div>
            {(!readOnlyWorkspace || (file && !isMultiSelect)) && <div className="context-footer grid shrink-0 grid-cols-2 gap-2 border-t border-white/[.08] p-3">
                    {!isMultiSelect && <ActionTile icon={showMore ? <ChevronUp/> : <ChevronDown/>}
                        label={showMore?'بستن گزینه‌های بیشتر':'گزینه‌های بیشتر'} expanded={showMore}
                        onClick={() => setShowMore(value => !value)}/>}
                    {shareActive && folderShareAction}
                    {deletion}
            </div>}
        </div>
    </>;
}

function FolderAppearanceEditor({folder,pending,onUpdate,onUpload}:{folder:Folder;pending:boolean;onUpdate:(data:{color?:string|null;icon?:string|null;cover_file_id?:number|null})=>Promise<void>;onUpload:(file:File)=>Promise<void>}){

    const colors=['#8B5CF6','#EC4899','#F59E0B','#10B981','#06B6D4','#3B82F6','#EF4444'];
    const [customIcon,setCustomIcon]=useState(folder.icon||'');
    const [customColor,setCustomColor]=useState(folder.color||'#8B5CF6');
    useEffect(()=>{setCustomIcon(folder.icon||'');setCustomColor(folder.color||'#8B5CF6')},[folder.id,folder.icon,folder.color]);
    return <div className="mt-3 space-y-3 rounded-2xl border border-white/[.07] bg-dark-950/55 p-3"><div className="flex items-center justify-between"><p className="text-xs font-medium text-dark-300">آیکون کشو</p>{folder.icon&&<button disabled={pending} onClick={()=>{setCustomIcon('');void onUpdate({icon:null})}} className="text-[10px] text-red-300">حذف آیکون</button>}</div><div className="grid grid-cols-8 gap-1.5">{drawerIconChoices.map(({value:icon,label,Icon})=><button key={icon} aria-label={`آیکون ${label}`} aria-pressed={folder.icon===icon} disabled={pending} onClick={()=>{setCustomIcon(icon);void onUpdate({icon})}} className={`flex aspect-square items-center justify-center rounded-xl border text-lg ${folder.icon===icon?'border-primary-400 bg-primary-500/15':'border-white/[.06] bg-white/[.03]'}`}><Icon aria-hidden="true" className="h-4 w-4"/></button>)}</div><div className="flex items-center gap-2"><input value={customIcon} onChange={event=>setCustomIcon(Array.from(event.target.value).slice(0,4).join(''))} className="input h-10 min-w-0 flex-1 text-center text-lg" inputMode="text" placeholder="ایموجی دلخواه" aria-label="ایموجی دلخواه کشو"/><button disabled={pending||!customIcon.trim()||customIcon.trim()===folder.icon} onClick={()=>void onUpdate({icon:customIcon.trim()})} className="h-10 shrink-0 rounded-xl bg-primary-500/15 px-3 text-xs text-primary-200 disabled:opacity-40">ثبت</button></div><div className="flex items-center justify-between"><p className="text-xs font-medium text-dark-300">رنگ کشو</p>{folder.color&&<button disabled={pending} onClick={()=>void onUpdate({color:null})} className="text-[10px] text-red-300">حذف رنگ</button>}</div><div className="flex flex-wrap items-center gap-2">{colors.map(color=><button key={color} disabled={pending} aria-label={`رنگ ${color}`} onClick={()=>void onUpdate({color})} className={`h-8 w-8 rounded-full border-2 ${folder.color===color?'border-white ring-2 ring-primary-400/40':'border-white/20'}`} style={{backgroundColor:color}}/>)}<input dir="ltr" type="color" value={customColor} disabled={pending} onChange={event=>setCustomColor(event.target.value)} className="h-8 w-10 cursor-pointer rounded-lg border-0 bg-transparent p-0" title="رنگ دلخواه"/><button disabled={pending||customColor===folder.color} onClick={()=>void onUpdate({color:customColor})} className="h-9 rounded-xl bg-primary-500/15 px-3 text-[11px] text-primary-200 disabled:opacity-40">ثبت رنگ</button></div><div className="grid grid-cols-2 gap-2"><label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary-500/10 text-xs text-primary-200"><ImageIcon className="h-4 w-4"/>انتخاب کاور<input type="file" accept="image/*" className="hidden" disabled={pending} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void onUpload(file)}}/></label><button disabled={pending||!folder.cover_file_id} onClick={()=>void onUpdate({cover_file_id:null})} className="min-h-11 rounded-xl bg-white/[.04] text-xs text-dark-300 disabled:opacity-40">حذف کاور</button></div><button disabled={pending} onClick={()=>{setCustomIcon('');setCustomColor('#8B5CF6');void onUpdate({icon:null,color:null,cover_file_id:null})}} className="w-full text-center text-[11px] text-dark-500 hover:text-white">بازگشت کامل به ظاهر پیش‌فرض</button></div>;
}

function ActionTile({icon,label,onClick,danger=false,disabled=false,expanded}:{expanded?:boolean;disabled?:boolean;icon:React.ReactElement;label:string;onClick:()=>void|Promise<void>;danger?:boolean}){
    const tone = danger || icon.type === ShieldOff ? 'danger'
        : [Download, DownloadCloud, HardDriveDownload, Play].includes(icon.type as typeof Play) ? 'green'
        : [Edit, Boxes, FolderInput, Pin, Tags].includes(icon.type as typeof Play) ? 'gold'
        : [Heart, Sparkles, AudioLines, Palette].includes(icon.type as typeof Play) ? 'pink'
        : [Send, Link, Globe, UploadCloud].includes(icon.type as typeof Play) ? 'blue' : 'theme';
    return <button data-tone={tone} disabled={disabled} aria-expanded={expanded} onClick={()=>void onClick()} className={`context-action-tile disabled:opacity-60 flex min-h-14 min-w-0 items-center gap-2 rounded-2xl border px-3 py-2 text-right text-xs transition-colors ${danger?'border-red-500/20 bg-dark-800/55 text-red-400 hover:bg-red-500/10':'border-primary-400/15 bg-dark-800/55 text-dark-200 hover:border-primary-400/30 hover:bg-primary-500/10'}`}><span className={`context-action-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${danger?'bg-red-500/10':'bg-primary-500/15 text-[rgb(var(--accent-ink,var(--primary-300)))]'} [&>svg]:h-4 [&>svg]:w-4`}>{icon}</span><span className="min-w-0 leading-5">{label}</span></button>;
}
