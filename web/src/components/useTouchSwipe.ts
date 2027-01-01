import { useRef, type MouseEvent, type PointerEvent } from 'react';
import { motionEnabled } from './SheetPresence';

type Direction = 'left' | 'right' | 'up';
type Actions = Partial<Record<Direction, (node: HTMLElement) => void>>;
const triggerDistance = 48;
type Swipe = {
    id: number;
    x: number;
    y: number;
    node: HTMLElement;
    axis?: 'x' | 'y';
    animate: boolean;
};

// Leave scrolling and pinching to the browser. Only the mini player opts in
// to vertical swipes. A list can share one gesture across all its rows.
export function useTouchSwipe(actions: Actions, rowSelector?: string) {
    const swipe = useRef<Swipe>();
    const ignoreClickUntil = useRef(0);
    const rebound = useRef<Animation>();

    function reset(entering=false) {
        const point = swipe.current;
        swipe.current = undefined;
        if (!point?.axis) return;
        ignoreClickUntil.current = performance.now() + 400;
        const node = point.node;
        delete node.dataset.swipeReady;
        const translate = node.style.translate;
        if (!translate) return;
        node.style.removeProperty('translate');
        if(entering)return;
        rebound.current = node.animate?.([{translate}, {translate:'0px 0px'}],
            {duration:170, easing:'cubic-bezier(.23,1,.32,1)'});
    }
    function cancel(event: PointerEvent<HTMLElement>) {
        if (swipe.current?.id === event.pointerId) reset();
    }
    function direction(dx: number, dy: number): Direction | undefined {
        if (Math.abs(dx) > Math.abs(dy) * 1.5) return dx < 0 ? 'left' : 'right';
        if (-dy > Math.abs(dx) * 1.5) return 'up';
    }
    function ready(point: Swipe, dx: number, dy: number) {
        const way = direction(dx,dy);
        if (!way || !actions[way] || (way === 'up') !== (point.axis === 'y')) return;
        if (Math.abs(point.axis === 'x' ? dx : dy) >= triggerDistance) return way;
    }
    return {
        'data-touch-swipe': actions.up ? 'player' : 'horizontal',
        onPointerDown(event: PointerEvent<HTMLElement>) {
            reset();
            rebound.current?.cancel();
            ignoreClickUntil.current = 0;
            if (event.pointerType !== 'touch' || !event.isPrimary || event.clientX < 18 ||
                event.clientX > window.innerWidth - 18) return;
            const target = event.target as Element;
            if (target.closest('a,input,textarea,select,[contenteditable=true],[role=slider],[data-swipe-ignore]')) return;
            const node = rowSelector ? target.closest<HTMLElement>(rowSelector) : event.currentTarget;
            if (!node || !event.currentTarget.contains(node) || window.getSelection()?.toString()) return;
            swipe.current = {id:event.pointerId, x:event.clientX, y:event.clientY, node, animate:motionEnabled()};
        },
        onPointerMove(event: PointerEvent<HTMLElement>) {
            const point = swipe.current;
            if (!point || point.id !== event.pointerId) return;
            const dx = event.clientX - point.x, dy = event.clientY - point.y;
            if (!point.axis) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
                const way = direction(dx, dy);
                if (!way || !actions[way]) {
                    if (way) ignoreClickUntil.current = performance.now() + 400;
                    return reset();
                }
                point.axis = way === 'up' ? 'y' : 'x';
                rebound.current?.cancel();
            }
            const cue = ready(point,dx,dy);
            if (cue !== point.node.dataset.swipeReady) {
                if (cue) point.node.dataset.swipeReady = cue;
                else delete point.node.dataset.swipeReady;
            }
            if (!point.animate) return;
            const distance = point.axis === 'x' ? dx : dy;
            const shift = Math.tanh(distance / 85) * (actions.up ? 16 : 36);
            point.node.style.translate = point.axis === 'x' ? shift+'px 0px' : '0px '+shift+'px';
        },
        onPointerUp(event: PointerEvent<HTMLElement>) {
            const point = swipe.current;
            if (!point || point.id !== event.pointerId) return;
            if (!point.axis || !event.currentTarget.contains(point.node))return reset();
            const dx = event.clientX - point.x, dy = event.clientY - point.y;
            const way = ready(point,dx,dy);
            reset(Boolean(way&&point.node.hasAttribute('data-chat-tabs')));
            if (way) actions[way]?.(point.node);
        },
        onPointerCancel: cancel,
        onLostPointerCapture: cancel,
        onClickCapture(event: MouseEvent<HTMLElement>) {
            if (event.detail && performance.now() < ignoreClickUntil.current) {
                event.preventDefault();
                event.stopPropagation();
            }
        },
    };
}

// In an RTL strip the following tab enters from the left as the finger moves right.
export function useRtlTabSwipe<T extends string>(keys: readonly T[], active: T | undefined, select: (value: T) => void) {
    const index = active === undefined ? -1 : keys.indexOf(active);
    return useTouchSwipe({
        left: index > 0 ? () => select(keys[index - 1]) : undefined,
        right: index >= 0 && index < keys.length - 1 ? () => select(keys[index + 1]) : undefined,
    });
}
