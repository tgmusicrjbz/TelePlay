import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const sheetSelector = '.komod-popover[data-menu-kind="speed"], .komod-popover[data-menu-kind="sleep"], .komod-sheet, .komod-queue-panel, .portrait-sheet, .action-sheet, .public-speed-sheet, [data-mobile-sheet]';

export function motionEnabled() {
    return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

// Retarget from the visible position. Reversing an ease-out animation makes
// the exit stall at the top and accelerate just as the sheet disappears.
export function slideSheet(panel: HTMLElement, open: boolean, previous?: Animation) {
    const style=previous&&getComputedStyle(panel);
    const current=style?.transform;
    const interrupted=style&&previous?.playState==='running'
        ?{opacity:style.opacity,translate:style.translate,scale:style.scale}:undefined;
    previous?.cancel();
    if (!panel.animate || !motionEnabled()) return;
    if(panel.matches('.komod-popover:is([data-menu-kind="speed"],[data-menu-kind="sleep"])')){
        const sheet=panel.classList.contains('komod-sheet');
        const hidden={opacity:sheet ? .45 : 0,translate:sheet?'0 100%':'0 6px',scale:sheet?'1':'.97'};
        const shown={opacity:1,translate:'0 0',scale:'1'};
        return panel.animate([interrupted??(open?hidden:shown),open?shown:hidden],{
            duration:open?(sheet?245:175):(sheet?180:130),
            easing:open?'cubic-bezier(.22,.8,.25,1)':'cubic-bezier(.4,0,.8,.4)',fill:open?'backwards':'both'
        });
    }
    const drawer = panel.classList.contains('komod-queue-panel') && getComputedStyle(panel).top === '0px';
    const outside = drawer ? 'translate3d(-100%,0,0)' : 'translate3d(0,calc(100% + 24px + env(safe-area-inset-bottom, 0px)),0)';
    const inside = 'translate3d(0,0,0)';
    return panel.animate([
        { transform: current || (open ? outside : inside) },
        { transform: open ? inside : outside },
    ], { duration: open ? 340 : 280, easing: 'cubic-bezier(.32,0,.2,1)', fill: open ? 'backwards' : 'both' });
}

// Keep the last committed contents mounted through dismissal.
export default function SheetPresence({ children, variant }: { children: ReactNode; variant?:string|null }) {
    const host = useRef<HTMLDivElement>(null);
    const last = useRef<ReactNode>(null);
    const motion = useRef<Animation>();
    const previousHeight=useRef(0);
    const [visible, setVisible] = useState(false);
    const open = Boolean(children);
    useLayoutEffect(() => () => {
        motion.current?.cancel();
        motion.current = undefined;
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
                motion.current?.cancel();
                const delta=panel.offsetHeight-fromHeight;
                motion.current=panel.animate([{transform:'translateY('+delta+'px)'},{transform:'none'}],
                    {duration:210,easing:'cubic-bezier(.22,.8,.25,1)'});
                panel.lastElementChild?.animate([{opacity:.25},{opacity:1}],{duration:160,easing:'ease-out'});
            }else motion.current = slideSheet(panel, open, motion.current);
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
    }, [open,activeVariant]);

    if (!open && !visible) return null;
    return <div ref={host} style={{ display: 'contents' }} aria-hidden={!open || undefined} data-sheet-exiting={!open || undefined}>
        {open ? children : last.current}
    </div>;
}
