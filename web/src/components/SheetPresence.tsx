import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const sheetSelector = '.komod-sheet, .komod-queue-panel, .portrait-sheet, .action-sheet, .public-speed-sheet, [data-mobile-sheet]';

export function motionEnabled() {
    return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

// Retarget from the visible position. Reversing an ease-out animation makes
// the exit stall at the top and accelerate just as the sheet disappears.
export function slideSheet(panel: HTMLElement, open: boolean, previous?: Animation) {
    const current = previous && getComputedStyle(panel).transform;
    previous?.cancel();
    if (!panel.animate || !motionEnabled()) return;
    const drawer = panel.classList.contains('komod-queue-panel') && getComputedStyle(panel).top === '0px';
    const outside = drawer ? 'translate3d(-100%,0,0)' : 'translate3d(0,calc(100% + 24px + env(safe-area-inset-bottom, 0px)),0)';
    const inside = 'translate3d(0,0,0)';
    return panel.animate([
        { transform: current || (open ? outside : inside) },
        { transform: open ? inside : outside },
    ], { duration: open ? 340 : 280, easing: 'cubic-bezier(.32,0,.2,1)', fill: open ? 'backwards' : 'both' });
}

// Keep the last committed contents mounted through dismissal.
export default function SheetPresence({ children }: { children: ReactNode }) {
    const host = useRef<HTMLDivElement>(null);
    const last = useRef<ReactNode>(null);
    const motion = useRef<Animation>();
    const [visible, setVisible] = useState(false);
    const open = Boolean(children);
    useLayoutEffect(() => () => {
        motion.current?.cancel();
        motion.current = undefined;
    }, []);
    useLayoutEffect(() => {
        if (children) last.current = children;
    }, [children]);

    useLayoutEffect(() => {
        const root = host.current;
        if (!root) return;
        root.inert = !open;
        const panel = root.querySelector<HTMLElement>(sheetSelector);
        const desktop = panel?.matches('.public-speed-sheet, [data-mobile-sheet]:not([data-mobile-sheet="always"])') && window.innerWidth >= 640;
        if (!panel?.getClientRects().length || desktop) {
            motion.current?.cancel();
            motion.current = undefined;
        } else {
            motion.current = slideSheet(panel, open, motion.current);
            const backdrop = root.firstElementChild;
            if (motion.current && backdrop && backdrop !== panel && panel.matches('.action-sheet, [data-mobile-sheet]')) {
                backdrop.animate([{ opacity: open ? 0 : 1 }, { opacity: open ? 1 : 0 }],
                    {duration: open ? 180 : 280, easing:'ease-out'});
            }
        }
        const animation = motion.current;
        if (open) {
            setVisible(Boolean(animation));
            if (!animation) last.current = null;
            return;
        }
        const done = () => {
            motion.current = undefined;
            last.current = null;
            setVisible(false);
        };
        if (!animation) { done(); return; }
        animation.onfinish = done;
        return () => { animation.onfinish = null; };
    }, [open]);

    if (!open && !visible) return null;
    return <div ref={host} style={{ display: 'contents' }} aria-hidden={!open || undefined} data-sheet-exiting={!open || undefined}>
        {open ? children : last.current}
    </div>;
}
