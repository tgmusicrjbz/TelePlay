import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const sheetSelector = '.komod-sheet, .komod-queue-panel, .portrait-sheet, .action-sheet, .public-speed-sheet, .modal-surface';

export function motionEnabled() {
    return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export function enterSheet(panel: HTMLElement, sideways = false) {
    if (!panel.animate || !motionEnabled()) return;
    return panel.animate([
        { transform: sideways ? 'translate3d(-100%,0,0)' : 'translate3d(0,calc(100% + 12px),0)' },
        { transform: 'translate3d(0,0,0)' },
    ], { duration: 320, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'both' });
}

// Keep the last committed contents through dismissal. Reversing the active
// animation also handles a dismissal halfway through the entrance.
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
        if (open) {
            if (!panel || !panel.getClientRects().length) return;
            const drawer = panel.classList.contains('komod-queue-panel') && getComputedStyle(panel).top === '0px';
            if (panel.classList.contains('public-speed-sheet') && window.innerWidth >= 640) return;
            if (motion.current?.playbackRate && motion.current.playbackRate < 0 && motion.current.effect instanceof KeyframeEffect && motion.current.effect.target === panel) {
                motion.current.reverse();
            } else {
                motion.current = enterSheet(panel, drawer);
            }
            setVisible(Boolean(motion.current));
        } else {
            const animation = motion.current;
            if (!animation) { last.current = null; return; }
            const done = () => {
                motion.current = undefined;
                last.current = null;
                setVisible(false);
            };
            animation.onfinish = done;
            animation.reverse();
            animation.updatePlaybackRate(-1.2);
            return () => { animation.onfinish = null; };
        }
    }, [open]);

    if (!open && !visible) return null;
    return <div ref={host} style={{ display: 'contents' }} aria-hidden={!open || undefined} data-sheet-exiting={!open || undefined}>
        {open ? children : last.current}
    </div>;
}
