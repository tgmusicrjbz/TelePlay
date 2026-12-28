import { clampSpeechProgress, SpeechJobState } from '../lib/speechJobs';

interface SpeechJobProgressProps {
    progress: number | null | undefined;
    state: SpeechJobState;
    className?: string;
}

export default function SpeechJobProgress({ progress, state, className = 'mt-3' }: SpeechJobProgressProps) {
    const value = clampSpeechProgress(progress);
    const color = state === 'error' ? 'bg-red-500' : state === 'cancelled' ? 'bg-dark-500' : 'bg-primary-500';

    const label=value.toLocaleString('fa-IR')+'٪';
    return <div className={className+' flex items-center gap-2'}>
        <div
        className={`min-w-0 flex-1 h-1.5 overflow-hidden rounded-full bg-dark-950`}
        role="progressbar"
        aria-label="پیشرفت پردازش"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value} aria-valuetext={label}
    >
        <div className={`h-full rounded-full transition-[width] ${color}`} style={{ width: `${value}%` }} />
        </div>
        <span aria-hidden="true" className="text-xs tabular-nums text-primary-200">{label}</span>
    </div>;
}
