import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export default function CabinetPopover({ anchor, label, onClose, children, above = false, restoreFocus = true }: {
    anchor: HTMLElement | { left: number; right: number; top: number; bottom: number };
    label: string;
    onClose: () => void;
    children: ReactNode;
    above?: boolean;
    restoreFocus?: boolean;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const closeRef = useRef(onClose);
    const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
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
            const below = rect.bottom + edge;
            const upper = rect.top - height - edge;
            const preferred = above ? upper : below;
            const alternate = above ? below : upper;
            const fits = (top: number) => top >= edge && top + height <= innerHeight - edge;
            setPosition({
                left: Math.max(edge, Math.min(rect.right - width, innerWidth - width - edge)),
                top: Math.max(edge, Math.min(fits(preferred) ? preferred : fits(alternate) ? alternate : preferred, innerHeight - height - edge)),
            });
        };
        const observer = new ResizeObserver(place);
        observer.observe(panel);
        place();
        const frame = requestAnimationFrame(() => panel.focus({ preventScroll: true }));
        const outside = (event: PointerEvent) => {
            if (event.target instanceof Node && !panel.contains(event.target) && !trigger?.contains(event.target)) closeRef.current();
        };
        const keyboard = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && panel.contains(document.activeElement)) {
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
            cancelAnimationFrame(frame);
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', keyboard, true);
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
            if (restoreFocus && panel.contains(document.activeElement)) previous?.focus({ preventScroll: true });
        };
    }, [anchor, above, restoreFocus]);

    return createPortal(<div ref={ref} dir="rtl" role="dialog" aria-label={label} tabIndex={-1}
        className="black-glass-menu fixed z-[310] max-h-[calc(100dvh-1rem)] w-[min(18rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain rounded-2xl border border-white/[.08] p-1.5 text-right shadow-2xl outline-none"
        style={position ?? { visibility: 'hidden', left: 0, top: 0 }}
        onClick={event => event.stopPropagation()}>
        {children}
    </div>, document.body);
}
