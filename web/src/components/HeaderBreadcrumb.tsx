import { createPortal } from 'react-dom';
import { ChevronLeft } from 'lucide-react';

export default function HeaderBreadcrumb({ target, root, current, onRootClick }: {
    target?: HTMLElement | null;
    root: string;
    current?: string;
    onRootClick?: () => void;
}) {
    if (!target) return null;
    return createPortal(
        <nav dir="rtl" aria-label="مسیر صفحه" className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
            {current && onRootClick ? <>
                <button type="button" className="shrink-0 rounded-md text-dark-400 hover:text-white" onClick={onRootClick}>{root}</button>
                <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-dark-500" />
                <span dir="auto" aria-current="page" className="truncate text-right text-white">{current}</span>
            </> : <span aria-current="page" className="truncate text-white">{root}</span>}
        </nav>,
        target,
    );
}
