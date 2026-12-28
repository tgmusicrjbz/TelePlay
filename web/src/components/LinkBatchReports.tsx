import { CheckCircle2 } from './Checks';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, AlertTriangle, Clock3, ExternalLink, List, RefreshCw } from 'lucide-react';
import { api, formatPersianDate } from '../lib/api';

type BatchItem = { title: string; url: string; state: 'done' | 'error' | 'cancelled'; message: string; saved: number };
type BatchReport = { id: string; state: string; created_at: string; message: string; items: BatchItem[]; sent_to_bot: boolean };

export default function LinkBatchReports() {
    const { data = [], isLoading, refetch, isFetching } = useQuery({
        queryKey: ['linkBatchReports'],
        queryFn: async () => (await api.get<BatchReport[]>('/files/import-link/batch/reports')).data,
        staleTime: 30_000,
        refetchOnMount: 'always',
        refetchInterval: query => query.state.data?.some(report => report.state === 'queued') ? 15_000 : false,
    });
    return <section className="settings-surface settings-panel">
        <div className="settings-heading"><span><List size={20}/></span><div className="min-w-0 flex-1"><h2 className="font-bold">گزارش افزودن با لینک</h2><p className="mt-1 text-xs text-dark-400">نتیجهٔ افزودن لینک‌های تکی و دسته‌ای و وضعیت ارسال گزارش به ربات</p></div><button type="button" className="btn-icon" title="تازه‌سازی گزارش‌ها" aria-label="تازه‌سازی گزارش‌ها" disabled={isFetching} onClick={() => void refetch()}><RefreshCw className={`h-4 w-4 ${isFetching?'animate-spin':''}`}/></button></div>
        <div className="mt-4 space-y-3">{data.map(report => {const done=report.items.filter(item=>item.state==='done').length;const failed=report.items.length-done;return <details key={report.id} className="group rounded-2xl border border-white/[.07] bg-dark-800/45 p-3.5"><summary className="flex cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden"><span aria-hidden="true" className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${report.state==='queued'||failed?'bg-amber-500/10 text-amber-300':done?'bg-emerald-500/10 text-emerald-300':'bg-white/[.06] text-dark-300'}`}>{report.state==='queued'?<Clock3 className="h-4 w-4"/>:failed?<AlertTriangle className="h-4 w-4"/>:done?<CheckCircle2 className="h-4 w-4"/>:<List className="h-4 w-4"/>}</span><span className="min-w-0 flex-1"><strong className="block text-sm">{formatPersianDate(report.created_at)}</strong><small className="mt-1 block text-xs text-dark-400">{report.state==='queued'?'در حال پردازش':`${done.toLocaleString('fa-IR')} موفق · ${failed.toLocaleString('fa-IR')} ناموفق`}</small></span><span className="rounded-lg bg-white/[.07] px-2 py-1 text-xs font-semibold text-dark-100 group-hover:bg-white/[.11]">جزئیات</span><ChevronDown aria-hidden="true" className="inline h-4 w-4 shrink-0 text-dark-400 transition-transform group-open:rotate-180" /></summary><div className="mt-3 space-y-2 border-t border-white/[.07] pt-3">{report.items.map((item,index)=><div key={`${item.url}-${index}`} className="flex items-start gap-2 rounded-xl bg-dark-950/45 p-2.5">{item.state==='done'?<CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300"/>:<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300"/>}<div className="min-w-0 flex-1"><a href={item.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 break-all text-xs text-primary-200 hover:underline"><bdi dir={item.title === item.url ? "ltr" : "auto"} className="inline-block text-right">{item.title}</bdi><ExternalLink className="h-3 w-3 shrink-0"/></a>{item.state!=='done'&&<small className="mt-1 block text-[11px] text-amber-200">{item.message}</small>}</div></div>)}{report.state!=='queued'&&<p className={`text-xs ${report.sent_to_bot?'text-emerald-300':'text-amber-300'}`}>{report.sent_to_bot?'گزارش در ربات فرستاده شد.':report.message}</p>}</div></details>})}{!data.length&&<p className="rounded-xl bg-dark-800/50 p-5 text-center text-sm text-dark-400">{isLoading?'در حال دریافت گزارش‌ها…':'هنوز گزارشی ثبت نشده است.'}</p>}</div>
    </section>;
}
