import { useEffect, useRef, type PointerEvent } from 'react';

// All three library card types select on hold. A scroll, a second finger or a
// press on a nested action must never select a card or open it on release.
export function useCardHold(onSelect?: (multi: boolean) => void) {
    const held = useRef(false);
    const pending = useRef<{x: number; y: number; timer: number}>();
    const cancel = () => {
        if (pending.current) window.clearTimeout(pending.current.timer);
        pending.current = undefined;
    };
    useEffect(() => cancel, []);
    const handlers = {
        onPointerDown(event: PointerEvent) {
            cancel();
            held.current = false;
            if (!onSelect || event.isPrimary === false || event.button > 0 ||
                (event.target as Element).closest('button, a, input, textarea, select')) return;
            pending.current = {x:event.clientX, y:event.clientY, timer:window.setTimeout(() => {
                pending.current = undefined;
                held.current = true;
                onSelect(true);
            }, 460)};
        },
        onPointerMove(event: PointerEvent) {
            const point = pending.current;
            if (point && Math.hypot(event.clientX-point.x, event.clientY-point.y)>10) cancel();
        },
        onPointerUp: cancel,
        onPointerLeave: cancel,
        onPointerCancel: cancel,
        onDragStartCapture: cancel,
    };
    return {held, handlers, cancel};
}
