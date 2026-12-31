import { AlertCircle, CheckCircle2, XCircle } from 'lucide-react';
import { clampSpeechProgress, SpeechJobState } from '../lib/speechJobs';

interface SpeechJobProgressProps {
    progress: number | null | undefined;
    state: SpeechJobState;
    className?: string;
}

export default function SpeechJobProgress({ progress, state, className = 'mt-3' }: SpeechJobProgressProps) {
    const value = clampSpeechProgress(progress);
    const terminal = {
        done: { Icon: CheckCircle2, label: 'آماده', color: 'text-emerald-300' },
        error: { Icon: AlertCircle, label: 'ناموفق', color: 'text-red-300' },
        cancelled: { Icon: XCircle, label: 'لغو شد', color: 'text-dark-300' },
    };
    if (state === 'done' || state === 'error' || state === 'cancelled') {
        const { Icon, label, color } = terminal[state];
        return <div className={className + ' inline-flex items-center gap-1.5 text-xs ' + color}>
            <Icon className="h-3.5 w-3.5" aria-hidden="true"/>{label}
        </div>;
    }

    const label=value.toLocaleString('fa-IR')+'٪';
    return <div className={className+' flex items-center gap-2'}>
        <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-dark-950" role="progressbar"
            aria-label="پیشرفت پردازش" aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={value} aria-valuetext={label}>
            <div className="h-full rounded-full bg-primary-500" style={{ width: `${value}%` }} />
        </div>
        <span aria-hidden="true" className="text-xs tabular-nums text-primary-200">{label}</span>
    </div>;
}
