import { ChevronUp, Columns2, Eye, Minus, Rows2, Upload, X } from 'lucide-react';
import FloatingTransferPanel from './FloatingTransferPanel';

export type UploadPanelMode = 'open' | 'collapsed' | 'column' | 'hidden';
export type UploadProgress = {
    name: string;
    index: number;
    total: number;
    percent: number;
    phase: 'uploading' | 'processing';
};

type Props = {
    progress: UploadProgress | null;
    mode: UploadPanelMode;
    onModeChange: (mode: UploadPanelMode) => void;
    onCancel: () => void;
};

export default function UploadProgressPanel({ progress, mode, onModeChange, onCancel }: Props) {
    if (!progress || mode === 'hidden') return null;
    const percent = Math.min(100, Math.max(0, progress.percent));
    const processing = progress.phase === 'processing';

    if (mode === 'collapsed' || mode === 'column') {
        return (
            <FloatingTransferPanel id="وضعیت آپلود" side="right" compact>
                <div className={`flex items-center gap-1 rounded-2xl border border-primary-500/25 bg-dark-900/95 p-1.5 text-xs shadow-2xl backdrop-blur-xl ${mode === 'column' ? 'w-24 flex-col pt-3' : 'min-h-12 rounded-full pl-2'}`}>
                    <button onClick={() => onModeChange('open')} className={`flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-white/[.05] ${mode === 'column' ? 'w-full flex-col' : ''}`} title="نمایش جزئیات آپلود"><Upload className="h-4 w-4 shrink-0 animate-pulse text-primary-300" /><span className="whitespace-nowrap">{progress.index.toLocaleString('fa-IR')}/{progress.total.toLocaleString('fa-IR')}</span><span dir="ltr" className="font-bold text-primary-200">{processing ? '…' : `${percent}%`}</span><ChevronUp className="h-3.5 w-3.5 shrink-0" /></button>
                    <button className="btn-icon h-7 w-7 shrink-0" onClick={() => onModeChange(mode === 'column' ? 'collapsed' : 'column')} title={mode === 'column' ? 'نمای تک‌سطری' : 'نمای تک‌ستونی'} aria-label={mode === 'column' ? 'نمای تک‌سطری' : 'نمای تک‌ستونی'}>{mode === 'column' ? <Rows2 className="h-3.5 w-3.5" /> : <Columns2 className="h-3.5 w-3.5" />}</button>
                </div>
            </FloatingTransferPanel>
        );
    }

    return (
        <FloatingTransferPanel id="وضعیت آپلود" side="right" compact={false}><section aria-label="وضعیت آپلود" className="rounded-2xl border border-primary-500/25 bg-dark-900/95 p-3 shadow-2xl backdrop-blur-xl">
            <div className="flex items-center gap-3">
                <Upload className="h-5 w-5 text-primary-300" />
                <div className="min-w-0 flex-1">
                    <div className="flex justify-between gap-2 text-xs"><span className="truncate">{progress.name}</span><span dir="ltr">{progress.index}/{progress.total} · {processing ? '…' : `${percent}%`}</span></div>
                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-dark-700" role="progressbar" aria-label="پیشرفت آپلود" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><div className="h-full rounded-full bg-primary-500 transition-[width]" style={{ width: `${percent}%` }} /></div>
                    <p className="mt-1 text-[10px] text-dark-500">{processing ? 'ارسال تمام شد؛ در حال ذخیره نهایی…' : 'در حال ارسال فایل جاری'}</p>
                </div>
                <button className="btn-icon h-8 w-8" onClick={() => onModeChange('collapsed')} title="نمایش خیلی کوچک"><Minus className="h-4 w-4" /></button>
                <button className="btn-icon h-8 w-8" onClick={() => onModeChange('column')} title="نمای تک‌ستونی"><Columns2 className="h-4 w-4" /></button>
                <button className="btn-icon h-8 w-8" onClick={() => onModeChange('hidden')} title="بستن وضعیت"><Eye className="h-4 w-4" /></button>
                <button onClick={onCancel} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-500/10 text-red-300 hover:bg-red-500/20" title="لغو آپلود"><X className="h-4 w-4" /></button>
            </div>
        </section></FloatingTransferPanel>
    );
}
