import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const sheetSelector = '.komod-popover[data-menu-kind="speed"], .komod-popover[data-menu-kind="sleep"], .komod-sheet, .komod-queue-panel, .portrait-sheet, .action-sheet, .public-speed-sheet, [data-mobile-sheet]';

export function motionEnabled() {
    return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

const panelMotions = new WeakMap<HTMLElement, Animation>();
const drawerCurve = 'cubic-bezier(.32,.72,0,1)';

export function stopSheet(panel: HTMLElement) {
    panelMotions.get(panel)?.cancel();
    panelMotions.delete(panel);
    if (panel.hasAttribute('data-sheet-dragging')) {
        panel.style.removeProperty('transform');
        panel.removeAttribute('data-sheet-dragging');
    }
}

export function settleSheet(panel: HTMLElement, offset: number) {
    stopSheet(panel);
    if (!offset || !motionEnabled() || !panel.animate) return;
    const timing = {duration: 220, easing: drawerCurve};
    const motion = panel.animate([{transform: `translate3d(0,${offset}px,0)`}, {transform: 'none'}], timing);
    panelMotions.set(panel, motion);
}

// Retarget from the visible position. Reversing an ease-out animation makes
// the exit stall at the top and accelerate just as the sheet disappears.
export function slideSheet(panel: HTMLElement, open: boolean, previous?: Animation) {
    const running = panelMotions.get(panel);
    const style=(previous || panel.hasAttribute('data-sheet-dragging') || running?.playState==='running') ? getComputedStyle(panel) : undefined;
    const current=style?.transform;
    const interrupted=style&&previous?.playState==='running'
        ?{opacity:style.opacity,translate:style.translate,scale:style.scale}:undefined;
    previous?.cancel();
    stopSheet(panel);
    if (!panel.animate) return;
    if (!motionEnabled()) {
        if (!panel.matches('.action-sheet, .modal-surface, .komod-sheet, .portrait-sheet, .komod-queue-panel')) return;
        return panel.animate([{opacity:interrupted?.opacity ?? (open?0:1)}, {opacity:open?1:0}],
            {duration:120, easing:'ease-out', fill:open?'backwards':'both'});
    }
    if(panel.matches('.komod-popover:not(.komod-sheet):is([data-menu-kind="speed"],[data-menu-kind="sleep"])')){
        const hidden={opacity:0,translate:'0 6px',scale:'.97'};
        const shown={opacity:1,translate:'0 0',scale:'1'};
        return panel.animate([interrupted??(open?hidden:shown),open?shown:hidden],{
            duration:open?175:130,
            easing:'cubic-bezier(.23,1,.32,1)',fill:open?'backwards':'both'
        });
    }
    const drawer = panel.classList.contains('komod-queue-panel') && getComputedStyle(panel).top === '0px';
    const outside = drawer ? 'translate3d(-100%,0,0)' : 'translate3d(0,calc(100% + 32px),0)';
    const inside = 'translate3d(0,0,0)';
    const motion = panel.animate([
        { transform: current || (open ? outside : inside) },
        { transform: open ? inside : outside },
    ], { duration: open ? 280 : 220, easing: drawerCurve, fill: open ? 'backwards' : 'both' });
    panelMotions.set(panel, motion);
    return motion;
}

// Keep the last committed contents mounted through dismissal.
export default function SheetPresence({ children, variant }: { children: ReactNode; variant?:string|null }) {
    const host = useRef<HTMLDivElement>(null);
    const last = useRef<ReactNode>(null);
    const motion = useRef<Animation>();
    const fade = useRef<Animation>();
    const previousHeight=useRef(0);
    const [visible, setVisible] = useState(false);
    const open = Boolean(children);
    useLayoutEffect(() => () => {
        motion.current?.cancel();
        motion.current = undefined;
        fade.current?.cancel();
        fade.current = undefined;
        previousHeight.current=0;
    }, []);
    useLayoutEffect(() => {
        if (children) last.current = children;
    }, [children]);

    const activeVariant=open?variant:null;
    useLayoutEffect(() => {
        const root = host.current;
        if (!root) return;
        root.inert = !open;
        const panel = root.querySelector<HTMLElement>(sheetSelector);
        const desktop = panel?.matches('.public-speed-sheet, [data-mobile-sheet]:not([data-mobile-sheet="always"])') && window.innerWidth >= 640;
        const fromHeight=previousHeight.current;
        previousHeight.current=open&&panel?.classList.contains('komod-sheet')?panel.offsetHeight:0;
        if (!panel?.getClientRects().length || desktop) {
            motion.current?.cancel();
            motion.current = undefined;
        } else {
            if(open&&fromHeight&&previousHeight.current&&motionEnabled()&&typeof panel.animate==='function'){
                // A submenu replaces the previous sheet in place, keeping its
                // top edge continuous instead of restarting below the viewport.
                const delta = panel.offsetHeight - fromHeight;
                const live = getComputedStyle(panel).transform;
                const offset = live && live !== 'none' ? new DOMMatrixReadOnly(live).m42 : 0;
                motion.current?.cancel();
                stopSheet(panel);
                motion.current=panel.animate([{transform:'translateY('+(delta+offset)+'px)'},{transform:'none'}],
                    {duration:220,easing:drawerCurve});
                panelMotions.set(panel, motion.current);
                panel.lastElementChild?.animate([{opacity:.25},{opacity:1}],{duration:160,easing:'ease-out'});
            }else motion.current = slideSheet(panel, open, motion.current);
            const backdrop = root.firstElementChild;
            if (motion.current && backdrop && backdrop !== panel && panel.matches('.action-sheet, [data-mobile-sheet]')) {
                const opacity = fade.current ? getComputedStyle(backdrop).opacity : open ? '0' : '1';
                fade.current?.cancel();
                // Hold the final frame until React unmounts the exiting tree.
                fade.current = backdrop.animate([{ opacity }, { opacity: open ? 1 : 0 }],
                    {duration: motionEnabled() ? (open ? 180 : 220) : 120, easing:'ease-out', fill: open ? 'backwards' : 'both'});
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
            fade.current = undefined;
            last.current = null;
            setVisible(false);
        };
        if (!animation) { done(); return; }
        animation.onfinish = done;
        return () => { animation.onfinish = null; };
    }, [open,activeVariant]);

    if (!open && !visible) return null;
    return <div ref={host} style={{ display: 'contents' }} aria-hidden={!open || undefined} data-sheet-exiting={!open || undefined}>
        {open ? children : last.current}
    </div>;
}
