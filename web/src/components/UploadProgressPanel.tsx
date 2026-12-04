import { ChevronUp, Eye, Minus, Upload, X } from 'lucide-react';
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
            <FloatingTransferPanel id="وضعیت آپلود" side="right" compact dockContent={<button type="button" className="flex h-9 min-w-9 items-center justify-center gap-1 rounded-xl bg-primary-500/10 px-2 text-[10px] text-primary-200" title={`آپلود ${processing?'در حال ذخیره':`${percent} درصد`}`} aria-label="نمایش وضعیت آپلود" onClick={()=>onModeChange('open')}><Upload className="h-4 w-4"/><span>{processing?'…':`${percent}%`}</span></button>}>
                <div className="flex min-h-12 items-center rounded-full border border-primary-500/25 bg-dark-900/95 p-1.5 pl-2 text-xs shadow-2xl backdrop-blur-xl">
                    <button onClick={() => onModeChange('open')} className="flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-white/[.05]" title="نمایش جزئیات آپلود"><Upload className="h-4 w-4 shrink-0 animate-pulse text-primary-300" /><span className="whitespace-nowrap">{progress.index.toLocaleString('fa-IR')}/{progress.total.toLocaleString('fa-IR')}</span><span dir="ltr" className="font-bold text-primary-200">{processing ? '…' : `${percent}%`}</span><ChevronUp className="h-3.5 w-3.5 shrink-0" /></button>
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
                <button className="btn-icon h-8 w-8" onClick={() => onModeChange('hidden')} title="بستن وضعیت"><Eye className="h-4 w-4" /></button>
                <button onClick={onCancel} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-500/10 text-red-300 hover:bg-red-500/20" title="لغو آپلود"><X className="h-4 w-4" /></button>
            </div>
        </section></FloatingTransferPanel>
    );
}
