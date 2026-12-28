import { AudioLines, Cloud, FileAudio, FolderPlus, Link2, StickyNote, Upload } from 'lucide-react';
import {readShortcuts,ShortcutId} from '../lib/keyboardShortcuts';
import {useDesktopShortcuts} from '../lib/desktopShortcuts';
import ModalShell from './ModalShell';

type Props = {
    open: boolean;
    onClose: () => void;
    onUpload: () => void;
    onUploadKashoob?: () => void;
    onCreateText: () => void;
    onCreateFolder: () => void;
    onImportLink: () => void;
    onImportDrive: () => void;
    onOpenTTS: () => void;
    onOpenSTT: () => void;
    onWatchTogether: () => void;
};

export default function AddToolsMenu({ open, onClose, onUpload, onUploadKashoob, onCreateText, onCreateFolder, onImportLink, onImportDrive, onOpenTTS, onOpenSTT }: Props) {
    const showShortcuts=useDesktopShortcuts();
    if (!open) return null;
    const shortcuts=showShortcuts?readShortcuts():null;
    const contentItems: { id?: ShortcutId; label: string; icon: React.ReactNode; action: () => void }[] = [
        { id:'upload' as ShortcutId,label: 'آپلود فایل', icon: <Upload className="h-5 w-5" />, action: onUpload },
        { id:'note' as ShortcutId,label: 'یادداشت متنی', icon: <StickyNote className="h-5 w-5" />, action: onCreateText },
        { id:'folder' as ShortcutId,label: 'ساخت کشو', icon: <FolderPlus className="h-5 w-5" />, action: onCreateFolder },
        { id:'link' as ShortcutId,label: 'ذخیره از لینک', icon: <Link2 className="h-5 w-5" />, action: onImportLink },
        { id:'drive' as ShortcutId,label: 'از گوگل درایو', icon: <Cloud className="h-5 w-5" />, action: onImportDrive },
    ];
    if (onUploadKashoob) contentItems.push({ label: 'مداحی با متن کاشوب', icon: <FileAudio className="h-5 w-5" />, action: onUploadKashoob });
    const toolItems = [
        { id:'tts' as ShortcutId,label: 'ساخت صدا از متن', icon: <AudioLines className="h-5 w-5" />, action: onOpenTTS },
        { id:'stt' as ShortcutId,label: 'استخراج متن از صدا', icon: <FileAudio className="h-5 w-5" />, action: onOpenSTT },
    ];
    const renderItems = (items: typeof contentItems) => <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-3">{items.map(item => <button key={item.label} aria-label={item.label} className="group relative flex min-h-20 flex-col items-center justify-center gap-2 rounded-2xl border border-white/[.07] bg-dark-800/60 px-3 text-center text-xs transition hover:-translate-y-0.5 hover:border-primary-400/25 hover:bg-primary-500/[.08] sm:min-h-24" onClick={() => { onClose(); item.action(); }}><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-500/10 text-primary-300 transition group-hover:bg-primary-500/15">{item.icon}</span><span>{item.label}</span>{item.id&&shortcuts?.[item.id]&&<kbd dir="ltr" className="absolute left-2 top-2 rounded border border-white/[.07] bg-dark-950/70 px-1.5 py-0.5 font-mono text-[9px] leading-none tracking-tight text-dark-500 transition-colors group-hover:text-dark-300">{shortcuts[item.id]}</kbd>}</button>)}</div>;
    return <ModalShell title="افزودن و ابزارها" width="xl" zIndex={260} onClose={onClose} bodyClassName="pb-[max(1rem,env(safe-area-inset-bottom))]">
        <p className="px-1 text-xs font-semibold text-dark-400">افزودن به کمد</p>
        {renderItems(contentItems)}
        <div className="my-4 border-t border-white/[.07]" />
        <p className="px-1 text-xs font-semibold text-dark-400">ابزارها</p>
        {renderItems(toolItems)}
    </ModalShell>;
}
