import { createPortal } from 'react-dom';
import { AudioLines, Cloud, FileAudio, FolderPlus, Link2, StickyNote, Upload, UsersRound, X } from 'lucide-react';
import {readShortcuts,ShortcutId} from '../lib/keyboardShortcuts';
import {useDesktopShortcuts} from '../lib/desktopShortcuts';

type Props = {
    open: boolean;
    onClose: () => void;
    onUpload: () => void;
    onCreateText: () => void;
    onCreateFolder: () => void;
    onImportLink: () => void;
    onImportDrive: () => void;
    onOpenTTS: () => void;
    onOpenSTT: () => void;
    onWatchTogether: () => void;
};

export default function AddToolsMenu({ open, onClose, onUpload, onCreateText, onCreateFolder, onImportLink, onImportDrive, onOpenTTS, onOpenSTT, onWatchTogether }: Props) {
    const showShortcuts=useDesktopShortcuts();
    if (!open) return null;
    const shortcuts=showShortcuts?readShortcuts():null;
    const contentItems = [
        { id:'upload' as ShortcutId,label: 'آپلود فایل', icon: <Upload className="h-5 w-5" />, action: onUpload },
        { id:'note' as ShortcutId,label: 'یادداشت متنی', icon: <StickyNote className="h-5 w-5" />, action: onCreateText },
        { id:'folder' as ShortcutId,label: 'ساخت کشو', icon: <FolderPlus className="h-5 w-5" />, action: onCreateFolder },
        { id:'link' as ShortcutId,label: 'ذخیره از لینک', icon: <Link2 className="h-5 w-5" />, action: onImportLink },
        { id:'drive' as ShortcutId,label: 'از گوگل درایو', icon: <Cloud className="h-5 w-5" />, action: onImportDrive },
    ];
    const toolItems = [
        { id:'tts' as ShortcutId,label: 'ساخت صدا از متن', icon: <AudioLines className="h-5 w-5" />, action: onOpenTTS },
        { id:'stt' as ShortcutId,label: 'استخراج متن از صدا', icon: <FileAudio className="h-5 w-5" />, action: onOpenSTT },
        { id:'watch' as ShortcutId,label: 'هم‌پخش', icon: <UsersRound className="h-5 w-5" />, action: onWatchTogether },
    ];
    const renderItems = (items: typeof contentItems) => <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">{items.map(item => <button key={item.label} aria-label={item.label} className="group relative flex min-h-20 flex-col items-center justify-center gap-2 rounded-2xl border border-white/[.07] bg-dark-800/60 px-3 text-center text-xs transition hover:-translate-y-0.5 hover:border-primary-400/25 hover:bg-primary-500/[.08] sm:min-h-24" onClick={() => { onClose(); item.action(); }}><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-500/10 text-primary-300 transition group-hover:bg-primary-500/15">{item.icon}</span><span>{item.label}</span>{shortcuts?.[item.id]&&<kbd dir="ltr" className="absolute left-2 top-2 rounded border border-white/[.07] bg-dark-950/70 px-1.5 py-0.5 font-mono text-[9px] leading-none tracking-tight text-dark-500 transition-colors group-hover:text-dark-300">{shortcuts[item.id]}</kbd>}</button>)}</div>;
    return createPortal(
        <div className="fixed inset-0 z-[260] flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-5" onClick={onClose}>
            <section role="dialog" aria-modal="true" aria-label="افزودن و ابزارها" className="max-h-[min(86vh,42rem)] w-full max-w-3xl overflow-y-auto rounded-t-3xl border border-white/10 bg-dark-900 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-3xl sm:p-5" onClick={event => event.stopPropagation()}>
                <div className="mx-auto mb-4 h-1 w-12 rounded-full bg-white/20 sm:hidden" />
                <div className="flex items-center justify-between"><h2 className="font-bold">افزودن و ابزارها</h2><button className="btn-icon" onClick={onClose} title="بستن"><X className="h-5 w-5" /></button></div>
                <div className="mt-4"><p className="px-1 text-xs font-semibold text-dark-400">افزودن به کمد</p>{renderItems(contentItems)}<div className="my-4 border-t border-white/[.07]"/><p className="px-1 text-xs font-semibold text-dark-400">ابزارها</p>{renderItems(toolItems)}</div>
            </section>
        </div>,
        document.body,
    );
}
