import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { motionEnabled, settleSheet, stopSheet } from './SheetPresence';

type Expansion = { expanded: boolean; change: (value: boolean) => void };
type Drag = {
    id: number; x: number; y: number; target: Element; active: boolean;
    origin: number; lastY: number; lastTime: number; velocity: number; animate: boolean;
};

// A gesture that starts in scrollable content stays there until the finger lifts.
function canScroll(target: Element, panel: HTMLElement, dy: number) {
    for (let node: Element | null = target; node; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) {
            if (dy > 0 ? node.scrollTop > 1 : node.scrollTop + node.clientHeight < node.scrollHeight - 1) return true;
        }
        if (node === panel) break;
    }
    return false;
}

function offsetY(panel: HTMLElement) {
    const transform = getComputedStyle(panel).transform;
    return transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m42 : 0;
}

export function useSheetDrag(
    ref: RefObject<HTMLElement>, enabled: boolean, dismiss: () => void,
    expansion?: Expansion, headerOnly = false,
) {
    const [fullHeight, setFullHeight] = useState(false);
    expansion ??= {expanded:fullHeight, change:setFullHeight};
    const expanded = expansion.expanded;
    useLayoutEffect(() => {
        if (!enabled) {
            setFullHeight(false);
            return;
        }
        const panel = ref.current;
        panel?.toggleAttribute('data-sheet-expanded', expanded);
        return () => panel?.removeAttribute('data-sheet-expanded');
    }, [enabled, expanded, ref]);
    const actions = useRef({dismiss, expansion});
    const previousTop = useRef<number>();
    const footerMotion = useRef<Animation>();
    const toggle = useCallback(() => {
        const panel = ref.current;
        const more = actions.current.expansion;
        if (!more) return;
        if (panel && enabled) {
            previousTop.current = panel.getBoundingClientRect().top;
            footerMotion.current?.cancel();
        }
        more.change(!more.expanded);
    }, [ref, enabled]);
    useLayoutEffect(() => { actions.current = {dismiss, expansion}; });
    useLayoutEffect(() => {
        const panel = ref.current;
        const top = previousTop.current;
        previousTop.current = undefined;
        if (!panel || !enabled || top == null) return;
        stopSheet(panel);
        const delta = top - panel.getBoundingClientRect().top;
        settleSheet(panel, delta);
        // Keep the bottom actions anchored while the top edge changes height.
        const footer = panel.querySelector<HTMLElement>('.context-footer');
        if (footer && delta && motionEnabled() && footer.animate) {
            footerMotion.current = footer.animate([{transform: `translateY(${-delta}px)`}, {transform:'none'}],
                {duration:220, easing:'cubic-bezier(.32,.72,0,1)'});
        }
    }, [enabled, expansion?.expanded, ref]);

    useLayoutEffect(() => {
        const panel = ref.current;
        if (!enabled || !panel) return;
        return bindSheetDrag(panel, actions, toggle, headerOnly);
    }, [enabled, headerOnly, ref, toggle]);
    return toggle;
}

// Forms rendered through portals can mount independently of SheetPresence.
// Bind once during capture so the panel receives this same touchstart.
const boundForms = new WeakSet<HTMLElement>();
export function prepareMobileSheet(event: TouchEvent) {
    if (!(event.target instanceof Element)) return;
    const panel = event.target.closest<HTMLElement>('[data-mobile-sheet]');
    if (!panel || boundForms.has(panel)) return;
    boundForms.add(panel);
    const expansion = {
        expanded:false,
        change(value:boolean) {
            const top = panel.getBoundingClientRect().top;
            stopSheet(panel);
            this.expanded = value;
            panel.toggleAttribute('data-sheet-expanded', value);
            settleSheet(panel, top - panel.getBoundingClientRect().top);
        },
    };
    bindSheetDrag(panel, {current:{expansion, dismiss:()=>expansion.change(false)}},
        ()=>expansion.change(!expansion.expanded), false);
}

function bindSheetDrag(panel:HTMLElement, actions:{current:{dismiss:()=>void; expansion:Expansion}},
    toggle:()=>void, headerOnly:boolean) {
    let drag: Drag | undefined;
    let ignoreClickUntil = 0;
    const closing = () => panel.inert || panel.closest('[data-sheet-exiting]');
    const cancel = () => {
        if (drag?.active && !closing()) settleSheet(panel, offsetY(panel));
        drag = undefined;
    };
    const start = (event: TouchEvent) => {
        cancel();
        ignoreClickUntil = 0;
        const target = event.target;
        if (panel.hasAttribute('data-mobile-sheet') && (window.innerWidth >= 640 ||
            !(target instanceof Element) || target.closest('[data-mobile-sheet]') !== panel ||
            target.closest('button,audio,video'))) return;
        if (event.touches.length !== 1 || !(target instanceof Element) || closing() ||
            target.closest('input,textarea,select,a,[contenteditable=true],[role=slider]')) return;
        // The visual handle can be a ::before pseudo-element on the panel.
        const onHandle = target === panel && event.touches[0].clientY - panel.getBoundingClientRect().top <= 32;
        if (headerOnly && !onHandle && (!target.closest('header,[data-sheet-handle]') || target.closest('button'))) return;
        if (!actions.current.expansion?.expanded && panel.classList.contains('komod-queue-panel') && getComputedStyle(panel).top === '0px') return;
        const t = event.touches[0];
        drag = {id:t.identifier, x:t.clientX, y:t.clientY, target, active:false,
            origin:0, lastY:t.clientY, lastTime:event.timeStamp, velocity:0, animate:motionEnabled()};
    };
    const move = (event: TouchEvent) => {
        if (!drag) return;
        const t = event.touches[0];
        if (event.touches.length !== 1 || t.identifier !== drag.id || !event.cancelable || closing()) return cancel();
        const dy = t.clientY - drag.y;
        if (!drag.active) {
            const dx = t.clientX - drag.x;
            if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
            if (Math.abs(dy) < Math.abs(dx)*1.25 || (drag.y - panel.getBoundingClientRect().top > 32 && canScroll(drag.target, panel, dy)) ||
                (dy < 0 && (!actions.current.expansion || actions.current.expansion.expanded))) return cancel();
            drag.active = true;
            drag.origin = offsetY(panel);
            if (drag.animate) {
                stopSheet(panel);
                panel.setAttribute('data-sheet-dragging','');
            }
        }
        event.preventDefault();
        const dt = event.timeStamp - drag.lastTime;
        if (dt > 0) drag.velocity = (t.clientY - drag.lastY) / dt;
        drag.lastTime = event.timeStamp;
        drag.lastY = t.clientY;
        const y = dy < 0 ? -32 * (1 - Math.exp(dy/58)) : dy;
        if (drag.animate) panel.style.transform = `translate3d(0,${drag.origin+y}px,0)`;
    };
    const end = (event: TouchEvent) => {
        if (!drag?.active || event.touches.length || closing()) return cancel();
        const dy = drag.lastY - drag.y;
        const velocity = event.timeStamp - drag.lastTime < 90 ? drag.velocity : 0;
        drag = undefined;
        ignoreClickUntil = performance.now() + 400;
        if (event.cancelable) event.preventDefault();
        const threshold = Math.min(84, Math.max(44, panel.offsetHeight * .16));
        const commit = dy < 0
            ? -dy >= Math.max(80, threshold)
            : dy >= threshold || (dy >= 32 && velocity > .55);
        const more = actions.current.expansion;
        if (commit && more && ((dy < 0 && !more.expanded) || (dy > 0 && more.expanded && dy < threshold*2))) {
            toggle();
        } else if (commit && dy > 0) {
            actions.current.dismiss();
        } else settleSheet(panel, offsetY(panel));
    };
    const click = (event: MouseEvent) => {
        if (event.detail && performance.now() < ignoreClickUntil) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    };
    panel.addEventListener('touchstart', start, {passive:true});
    panel.addEventListener('touchmove', move, {passive:false});
    panel.addEventListener('touchend', end, {passive:false});
    panel.addEventListener('touchcancel', cancel);
    panel.addEventListener('click', click, true);
    return () => {
        panel.removeEventListener('touchstart', start);
        panel.removeEventListener('touchmove', move);
        panel.removeEventListener('touchend', end);
        panel.removeEventListener('touchcancel', cancel);
        panel.removeEventListener('click', click, true);
    };
}
