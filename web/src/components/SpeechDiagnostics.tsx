import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertCircle, CheckCircle2, ChevronDown, Clock3, RefreshCw, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { toPersianDigits } from '../lib/uiText';

type Step = { stage: string; reason: string; part: number; offset: number };
export type Report = {
    id: string; state: string; elapsed: number; queue: number | null; audio: number;
    delivery_failed?: boolean; created_at?: string; download?: number | null; active_seconds?: Record<string, number>;
    progress: number; idle: number; completed: number; total: number;
    active: Record<string, string>; events: Step[]; last_issue?: Step;
};

const labels: Record<string, string> = {
    queued: 'در صف', done: 'تکمیل شد', cancelled: 'لغو شد', error: 'ناموفق',
};
const phases: Record<string,string> = {
    downloading: 'دریافت فایل', saving: 'آماده‌سازی متن', transcribing: 'رونویسی',
    synthesizing: 'ساخت صدا', merging: 'اتصال قطعه‌های صدا', uploading: 'ارسال صدا', paused: 'متوقف شده',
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
    const stale = running && item.state !== 'paused' && item.idle >= 60;
    const active = Object.entries(item.active);
    const phase = phases[item.state] ?? 'در حال پردازش';
    const StatusIcon = item.state === 'error' || item.delivery_failed ? AlertCircle : item.state === 'done' ? CheckCircle2 :
        item.state === 'cancelled' ? XCircle : item.state === 'queued' ? Clock3 : Activity;
    const statusColor = item.state === 'error' || item.delivery_failed ? 'text-red-300' :
        item.state === 'done' ? 'text-emerald-300' : 'text-primary-200';
    const lastIsIssue = last && item.last_issue && last.stage === item.last_issue.stage &&
        last.part === item.last_issue.part && last.reason === item.last_issue.reason;
    return <details className="group rounded-xl bg-dark-950/50 text-xs leading-6">
        <summary className="flex cursor-pointer list-none items-center gap-2 p-3 [&::-webkit-details-marker]:hidden">
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center gap-x-2">
                    <strong className={'inline-flex items-center gap-1.5 ' + statusColor}>
                        <StatusIcon className="h-3.5 w-3.5" aria-hidden="true"/>
                        {item.delivery_failed ? 'ارسال ناموفق' : labels[item.state] || phase}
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

type Props = {userId: number; mode: 'tts' | 'stt'};

export function SpeechDiagnostics({userId, mode, embedded = false}: Props & {embedded?: boolean}) {
    const reports = useQuery({
        queryKey: ['admin-speech-diagnostics', mode, userId],
        queryFn: async ({signal}) => (await api.get<Report[]>(`/admin/${mode}/diagnostics`, {signal})).data,
        refetchInterval: 4000, retry: false, gcTime: 0,
    });
    const title = mode === 'tts' ? 'پایش تبدیل متن به صدا' : 'پایش تبدیل صدا به متن';
    return <section dir="rtl" aria-label={title} className="rounded-2xl border border-white/[.07] bg-dark-900/70 p-3 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
            {embedded ? <span className="text-xs text-dark-300">درخواست‌های اخیر</span> : <h2 className="flex items-center gap-2 text-sm font-bold">
                <Activity className="h-4 w-4 text-primary-300" aria-hidden/>{title}
            </h2>}
            <button type="button" aria-label="به‌روزرسانی گزارش" className="btn-icon shrink-0"
                disabled={reports.isFetching} onClick={() => void reports.refetch()}>
                <RefreshCw className={'h-4 w-4 ' + (reports.isFetching ? 'animate-spin' : '')}/>
            </button>
        </div>
        <div className="space-y-2">
            {reports.isError ? <p className="text-xs text-red-300">گزارش به‌روز نشد.</p> :
                reports.isPending ? <p className="text-xs">در حال دریافت گزارش…</p> :
                reports.data.length === 0 ? <p className="text-xs text-dark-400">هنوز گزارشی ثبت نشده است.</p> :
                reports.data.map(item => <ReportRow item={item} key={item.id}/>)}
        </div>
    </section>;
}

export default function TransferDiagnostics({userId}: {userId:number}) {
    const [open, setOpen] = useState(false);
    return <div className="mb-3">
        <button type="button" className="flex min-h-12 w-full items-center gap-2 rounded-xl bg-dark-900/70 px-3 text-start text-sm font-semibold"
            aria-expanded={open} onClick={() => setOpen(value => !value)}>
            <Activity className="h-4 w-4 text-primary-300" aria-hidden/>پایش تبدیل صدا به متن
            <ChevronDown className={'ms-auto h-4 w-4 ' + (open ? 'rotate-180' : '')}/>
        </button>
        {open && <SpeechDiagnostics userId={userId} mode="stt" embedded/>}
    </div>;
}

export type SpeechPanel = 'input' | 'output' | 'settings' | 'history' | 'monitor';

type NavigationProps = {
    mode: Props['mode']; desktop: boolean; adminId?: number; hasActiveJobs: boolean;
    panel: SpeechPanel; onChange: (panel: SpeechPanel) => void;
};

export function SpeechNavigation({mode, desktop, adminId, panel, onChange, hasActiveJobs}: NavigationProps) {
    const admin = adminId != null;
    const input = mode === 'tts' ? (desktop ? 'ساخت صدا' : 'متن') : (desktop ? 'رونویسی' : 'ورودی');
    const items = [
        {value:'input', label:input}, {value:'output', label:'خروجی'}, {value:'history', label:'تاریخچه'},
        {value:'settings', label:'تنظیمات'}, {value:'monitor', label:'پایش'},
    ] as const;
    return <>
        <div role="group" aria-label="مسیر کار" className={'settings-segments grid ' +
            (admin ? 'grid-cols-5 lg:grid-cols-4' : 'grid-cols-4 lg:grid-cols-3')}>
            {items.map(({value,label}) => {
                if ((desktop && value === 'output') || (!admin && value === 'monitor')) return null;
                const active = panel === value || (desktop && value === 'input' && panel === 'output');
                return <button type="button" key={value} aria-pressed={active} onClick={() => onChange(value)}
                    className={'relative flex min-h-10 items-center justify-center gap-1 rounded-xl text-xs ' +
                        (active ? 'app-control-selected' : 'text-dark-400 hover:bg-white/[.04]')}>
                    {label}
                    {value === 'history' && hasActiveJobs &&
                        <span aria-label="پردازش فعال" className="absolute end-1 top-1 h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400"/>}
                </button>;
            })}
        </div>
        {admin && panel === 'monitor' && <SpeechDiagnostics key={mode} userId={adminId} mode={mode}/>}
    </>;
}
