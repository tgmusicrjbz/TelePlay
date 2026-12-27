import type { LucideIcon } from 'lucide-react';

interface Props {
    value: string;
    label: string;
    icon: LucideIcon;
    active: boolean;
    count?: number;
    onClick: () => void;
}

export default function FileTypePill({ value, label, icon: Icon, active, count, onClick }: Props) {
    return <button type="button" data-filter={value} aria-label={label} aria-pressed={active} onClick={onClick}
        title={count === undefined ? label : `${label} (${count.toLocaleString('fa-IR')})`}
        className="file-type-pill flex h-11 min-w-0 items-center justify-center rounded-full">
        <span className="flex h-8 w-full items-center justify-center gap-1.5 rounded-full md:h-9 md:px-3">
            <Icon aria-hidden="true" className="h-4 w-4 shrink-0"/>
            <span className="hidden whitespace-nowrap text-xs md:inline">{label}</span>
        </span>
    </button>;
}
