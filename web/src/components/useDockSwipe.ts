import { useEffect, useRef, type RefObject } from 'react';
import type { Tab } from '../lib/appearance';

const localGesture = [
    '[data-touch-swipe]', '[data-filter-slide]', '[data-swipe-ignore]', '[data-mobile-sheet]',
    '[role=dialog]', '[role=menu]', '[role=listbox]', '[role=slider]', '[contenteditable=true]',
    'input', 'textarea', 'select', 'audio', 'video', 'iframe', '.touch-none', '.komod-player',
].join(',');

function handlesOwnTouch(target: Element, main: HTMLElement) {
    if (target.closest(localGesture)) return true;
    for (let node: Element | null = target; node && node !== main; node = node.parentElement) {
        const css = getComputedStyle(node);
        if (css.position === 'fixed' || css.touchAction === 'none') return true;
        if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(css.overflowX)) return true;
    }
    return false;
}

// Passive tracking leaves native scrolling (including nested horizontal lists)
// and browser zoom enabled. Only suppress the tap after a horizontal drag.
export function useDockSwipe(mainRef: RefObject<HTMLElement> | undefined, tabs: Tab[],
    current: Tab, select: (tab: Tab) => void, disabled: boolean) {
    const dockRef = useRef<HTMLElement>(null);
    useEffect(() => {
        const dock = dockRef.current;
        const main = mainRef?.current;
        const index = tabs.indexOf(current);
        if (!dock || disabled || index < 0) return;
        let start: { x: number; y: number; id: number; horizontal: boolean } | undefined;
        const content=main?.querySelector<HTMLElement>('[data-main-scroll]');
        const motion=!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        let preview: HTMLElement | null = null;
        const reset = () => {
            if(content?.style.translate){
                const translate=content.style.translate;
                content.style.removeProperty('translate');
                if(!content.dataset.enterOffset)content.animate?.([{translate},{translate:'0px'}],
                    {duration:160,easing:'cubic-bezier(.23,1,.32,1)'});
            }
            start = undefined;
            preview?.removeAttribute('data-swipe-target');
            preview = null;
        };
        const begin = (event: TouchEvent) => {
            reset();
            if (event.touches.length !== 1 || event.defaultPrevented || getComputedStyle(dock).display === 'none') return;
            const point = event.touches[0];
            if (point.clientX < 20 || point.clientX > window.innerWidth - 20) return;
            if (main && event.target instanceof Element && main.contains(event.target) &&
                (window.getSelection()?.toString() || handlesOwnTouch(event.target, main))) return;
            start = {x:point.clientX, y:point.clientY, id:point.identifier, horizontal:false};
        };
        const destination = (point: Touch) => {
            if (!start || point.identifier !== start.id) return;
            const dx = point.clientX - start.x;
            const dy = point.clientY - start.y;
            if (!start.horizontal) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) < 12) return;
                if (Math.abs(dx) < Math.abs(dy) * 1.5) return reset();
                start.horizontal = true;
            }
            if (Math.abs(dx) < Math.max(52, Math.min(90, window.innerWidth * .16)) ||
                Math.abs(dx) < Math.abs(dy) * 1.5) return;
            // The next item in an RTL dock is on the left.
            return tabs[index + (dx > 0 ? 1 : -1)];
        };
        const move = (event: TouchEvent) => {
            if (!start) return;
            if (event.touches.length !== 1 || event.defaultPrevented) return reset();
            const tab = destination(event.touches[0]);
            if(content&&motion&&start?.horizontal){
                const dx=event.touches[0].clientX-start.x;
                content.style.translate=(Math.tanh(dx/100)*24)+'px';
            }
            if (preview?.dataset.section === tab) return;
            preview?.removeAttribute('data-swipe-target');
            preview = tab ? dock.querySelector<HTMLElement>(`[data-section="${tab}"]`) : null;
            preview?.setAttribute('data-swipe-target','');
        };
        const end = (event: TouchEvent) => {
            if (!start || event.touches.length || event.defaultPrevented || !event.changedTouches.length) return reset();
            const tab = destination(event.changedTouches[0]);
            if (start?.horizontal && event.cancelable) event.preventDefault();
            if(tab&&content)content.dataset.enterOffset=String(tabs.indexOf(tab)>index?-28:28);
            reset();
            if (tab) select(tab);
        };
        const surfaces = main ? [main,dock] : [dock];
        for (const node of surfaces) {
            node.addEventListener('touchstart',begin,{passive:true});
            node.addEventListener('touchmove',move,{passive:true});
            node.addEventListener('touchend',end,{passive:false});
            node.addEventListener('touchcancel',reset);
        }
        return () => {
            reset();
            for (const node of surfaces) {
                node.removeEventListener('touchstart',begin);
                node.removeEventListener('touchmove',move);
                node.removeEventListener('touchend',end);
                node.removeEventListener('touchcancel',reset);
            }
        };
    }, [mainRef,tabs,current,select,disabled]);
    return dockRef;
}
