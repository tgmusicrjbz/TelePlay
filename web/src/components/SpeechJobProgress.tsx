import { toPersianDigits } from '../lib/uiText';
import { AlertCircle, CheckCircle2, Clock3, PauseCircle, XCircle } from 'lucide-react';
import { clampSpeechProgress, SpeechJobState } from '../lib/speechJobs';

interface SpeechJobProgressProps {
    progress: number | null | undefined;
    state: SpeechJobState;
    message?: string | null;
    className?: string;
}

export default function SpeechJobProgress({ progress, state, message, className = 'mt-3' }: SpeechJobProgressProps) {
    const value = clampSpeechProgress(progress);
    const detail = toPersianDigits(message?.trim() || '');
    const badges = {
        queued: { Icon: Clock3, label: 'در صف', color: 'text-dark-300' },
        paused: { Icon: PauseCircle, label: 'متوقف شده', color: 'text-amber-300' },
        done: { Icon: CheckCircle2, label: 'آماده', color: 'text-emerald-300' },
        error: { Icon: AlertCircle, label: 'ناموفق', color: 'text-red-300' },
        cancelled: { Icon: XCircle, label: 'لغو شد', color: 'text-dark-300' },
    };
    if (state in badges) {
        const failedDelivery = state === 'done' && detail.includes('ناموفق');
        const { Icon, label, color } = failedDelivery
            ? { ...badges.error, color: 'text-amber-300' }
            : badges[state as keyof typeof badges];
        return <div className={className + ' flex items-start gap-1.5 text-xs leading-5 [overflow-wrap:anywhere] ' + color}>
            <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true"/>{detail || label}
        </div>;
    }

    const label=value.toLocaleString('fa-IR')+'٪';
    return <div className={className}>
        {detail && <p className="mb-1 text-xs leading-5 text-dark-300 [overflow-wrap:anywhere]">{detail}</p>}
        <div className="flex items-center gap-2">
            <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-dark-950" role="progressbar"
                aria-label="پیشرفت پردازش" aria-valuemin={0} aria-valuemax={100}
                aria-valuenow={value} aria-valuetext={label}>
                <div className="h-full rounded-full bg-primary-500" style={{ width: `${value}%` }} />
            </div>
            <span aria-hidden="true" className="text-xs tabular-nums text-primary-200">{label}</span>
        </div>
    </div>;
}
