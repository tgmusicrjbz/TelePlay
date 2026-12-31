import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertCircle, CheckCircle2, ChevronDown, Clock3, RefreshCw, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { toPersianDigits } from '../lib/uiText';

type Step = { stage: string; reason: string; part: number; offset: number };
export type Report = {
    id: string; state: string; elapsed: number; queue: number | null; audio: number;
    created_at?: string; download?: number | null; active_seconds?: Record<string, number>;
    progress: number; idle: number; completed: number; total: number;
    active: Record<string, string>; events: Step[]; last_issue?: Step;
};

const labels: Record<string, string> = {
    queued: 'در صف', done: 'تکمیل شد', cancelled: 'لغو شد', error: 'ناموفق',
};
const seconds = (n: number) => n.toLocaleString('fa-IR', {maximumFractionDigits: 1}) + ' ثانیه';
const digits = (n: number) => n.toLocaleString('fa-IR');

function stepLabel(step: Step) {
    return (step.part ? 'قطعهٔ ' + digits(step.part) + ' · ' : '') + toPersianDigits(step.stage);
}

export function ReportRow({ item }: { item: Report }) {
    const last = item.events[item.events.length - 1];
    const running = !labels[item.state];
    const pending = running || item.state === 'queued';
    const stale = running && item.idle >= 60;
    const active = Object.entries(item.active);
    const phase = item.state === 'downloading' ? 'دریافت فایل' : item.state === 'saving' ? 'آماده‌سازی متن' : 'رونویسی';
    const StatusIcon = item.state === 'error' ? AlertCircle : item.state === 'done' ? CheckCircle2 :
        item.state === 'cancelled' ? XCircle : item.state === 'queued' ? Clock3 : Activity;
    const statusColor = item.state === 'error' ? 'text-red-300' :
        item.state === 'done' ? 'text-emerald-300' : 'text-primary-200';
    const lastIsIssue = last && item.last_issue && last.stage === item.last_issue.stage &&
        last.part === item.last_issue.part && last.reason === item.last_issue.reason;
    return <details className="group rounded-xl bg-dark-950/50 text-xs leading-6">
        <summary className="flex cursor-pointer list-none items-center gap-2 p-3 [&::-webkit-details-marker]:hidden">
            <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2">
                    <strong className={'inline-flex items-center gap-1.5 ' + statusColor}>
                        <StatusIcon className="h-3.5 w-3.5" aria-hidden="true"/>
                        {labels[item.state] || phase}
                        {running && (' · ' + digits(item.state === 'downloading' ? item.download ?? item.progress : item.progress) + '٪')}
                    </strong>
                    <bdi dir="ltr" className="font-mono text-dark-400">#{item.id}</bdi>
                    <span className="text-dark-300">{seconds(item.elapsed)}</span>
                    {item.created_at && <time className="text-dark-400" dateTime={item.created_at}>
                        {new Date(item.created_at).toLocaleString('fa-IR', {
                            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
                        })}
                    </time>}
                </div>
                {item.total > 0 && <div>تکمیل {digits(item.completed)} از {digits(item.total)} قطعه</div>}
                {running && active.map(([index, stage]) =>
                    <div key={index} className={(item.active_seconds?.[index] ?? 0) >= 60 ? 'text-amber-300' : 'text-primary-200'}>
                        <span>قطعهٔ {toPersianDigits(index)} · {toPersianDigits(stage)}</span>
                        {item.active_seconds?.[index] != null && <span> · {seconds(item.active_seconds[index])}</span>}
                    </div>)}
                {running && !active.length && last && !lastIsIssue && <div className="break-words text-dark-100">{stepLabel(last)}</div>}
                {stale && <div className="text-amber-300">
                    {seconds(item.idle)} بدون تغییر مرحله
                </div>}
                {item.last_issue && <div className="break-words text-amber-300">
                    {item.state === 'error' ? 'علت خطا' : 'آخرین مشکل'} · {stepLabel(item.last_issue)} · <bdi>{item.last_issue.reason}</bdi>
                </div>}
            </div>
            <ChevronDown className="h-4 w-4 shrink-0 text-dark-400 group-open:rotate-180"/>
        </summary>
        <div className="border-t border-white/[.06] p-3 text-dark-300">
            <div className="flex flex-wrap gap-x-3">
                {item.queue != null && <>
                    <span>صف {seconds(item.queue)}</span>
                    <span>پردازش {seconds(Math.max(0, item.elapsed - item.queue))}</span>
                </>}
                {item.audio > 0 && <span>طول صوت {seconds(item.audio)}</span>}
            </div>
            {!last && !pending && <p>جزئیات مراحل این درخواست ثبت نشده است.</p>}
            <ol className="mt-2 max-h-56 space-y-1 overflow-y-auto overscroll-contain">
                {(lastIsIssue ? item.events.slice(0, -1) : item.events).map((event, index) => <li key={index} className="flex items-baseline gap-2">
                    <span className="shrink-0 tabular-nums text-dark-400">{seconds(event.offset)}</span>
                    <span className="min-w-0 break-words">{stepLabel(event)}
                        {event.reason && <bdi className="text-amber-300"> · {event.reason}</bdi>}
                    </span>
                </li>)}
            </ol>
        </div>
    </details>;
}

export default function STTDiagnostics({userId}: {userId: number}) {
    const [open, setOpen] = useState(false);
    const reports = useQuery({
        queryKey: ['admin-stt-diagnostics', userId],
        queryFn: async () => (await api.get<Report[]>('/admin/stt/diagnostics')).data,
        enabled: open, refetchInterval: open ? 4000 : false, retry: 1, gcTime: 0,
    });
    return <section dir="rtl" className="mb-3 rounded-2xl border border-white/[.07] bg-dark-900/70 p-3">
        <button type="button" className="flex min-h-10 w-full items-center gap-2 text-start text-sm font-semibold"
            aria-expanded={open} onClick={() => setOpen(value => !value)}>
            <Activity className="h-4 w-4 text-primary-300"/>پایش تبدیل صدا به متن
            <ChevronDown className={'ms-auto h-4 w-4 ' + (open ? 'rotate-180' : '')}/>
        </button>
        {open && <div className="mt-2 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs text-dark-300">
                <span>درخواست‌های اخیر</span>
                <button type="button" aria-label="به‌روزرسانی گزارش" className="btn-icon shrink-0"
                    disabled={reports.isFetching} onClick={() => void reports.refetch()}>
                    <RefreshCw className={'h-4 w-4 ' + (reports.isFetching ? 'animate-spin' : '')}/>
                </button>
            </div>
            {reports.isError ? <p className="text-xs text-red-300">گزارش به‌روز نشد.</p> :
                reports.isPending ? <p className="text-xs">در حال دریافت گزارش…</p> :
                reports.data.length === 0 ? <p className="text-xs text-dark-400">هنوز گزارشی ثبت نشده است.</p> :
                reports.data.map(item => <ReportRow item={item} key={item.id}/>)}
        </div>}
    </section>;
}
