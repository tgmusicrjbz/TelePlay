import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export default function CabinetPopover({ anchor, label, onClose, children, above = false, compact = false, centered = false, toolbar = false, panelClassName = '', focusKey }: {
    anchor: HTMLElement | { left: number; right: number; top: number; bottom: number };
    label: string;
    onClose: () => void;
    children: ReactNode;
    above?: boolean;
    compact?: boolean;
    centered?: boolean;
    toolbar?: boolean;
    panelClassName?: string;
    focusKey?: string;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const closeRef = useRef(onClose);
    const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
    const positioned = position !== null;
    useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);
    useLayoutEffect(() => {
        const panel = ref.current;
        if (!panel) return;
        const trigger = anchor instanceof HTMLElement ? anchor : null;
        const previous = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
        const place = () => {
            const rect = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor;
            const { offsetWidth: width, offsetHeight: height } = panel;
            const edge = 8;
            if (trigger && !trigger.isConnected) { closeRef.current(); return; }
            if (compact && (rect.bottom <= 0 || rect.top >= innerHeight)) {
                closeRef.current();
                return;
            }
            const aligned = centered ? (rect.left + rect.right - width) / 2 : toolbar ? (innerWidth - width) / 2 : compact && rect.left + width <= innerWidth - edge ? rect.left : rect.right - width;
            const below = rect.bottom + (centered ? 4 : edge);
            const upper = rect.top - height - edge;
            const preferred = above ? upper : below;
            const alternate = above ? below : upper;
            const fits = (top: number) => top >= edge && top + height <= innerHeight - edge;
            setPosition({
                left: Math.max(edge, Math.min(aligned, innerWidth - width - edge)),
                top: Math.max(edge, Math.min(fits(preferred) ? preferred : fits(alternate) ? alternate : preferred, innerHeight - height - edge)),
            });
        };
        const observer = new ResizeObserver(place);
        observer.observe(panel);
        place();
        const outside = (event: PointerEvent) => {
            if (event.target instanceof Node && !panel.contains(event.target) && !trigger?.contains(event.target)) closeRef.current();
        };
        const keyboard = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                closeRef.current();
            }
        };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', keyboard, true);
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            observer.disconnect();
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', keyboard, true);
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
            if (panel.contains(document.activeElement)) previous?.focus({ preventScroll: true });
        };
    }, [anchor, above, compact, centered, toolbar]);
    useLayoutEffect(() => {
        if (positioned) ref.current?.focus({ preventScroll: true });
    }, [anchor, focusKey, positioned]);

    return createPortal(<div ref={ref} dir="rtl" role="dialog" aria-label={label} tabIndex={-1}
        className={`${panelClassName} fixed !transition-none !animate-none max-h-[calc(100dvh-1rem)] overflow-y-auto overscroll-contain rounded-2xl text-right outline-none ${compact
            ? 'playlist-menu z-[2147483000] w-[min(12rem,calc(100vw-1rem))] p-1'
            : toolbar ? 'cabinet-context-menu z-[310] w-[min(28rem,calc(100vw-1.5rem))] border border-white/[.08] p-1.5 shadow-xl'
            : 'cabinet-context-menu z-[310] w-[min(18rem,calc(100vw-1rem))] border border-white/[.08] p-1.5 shadow-2xl'}`}
        onPointerDown={event => event.stopPropagation()}
        style={position ?? { visibility: 'hidden', left: 0, top: 0 }}
        onClick={event => event.stopPropagation()}>
        {children}
    </div>, document.body);
}
