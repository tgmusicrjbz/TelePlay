import { useRef, type MouseEvent, type PointerEvent } from 'react';

// Slide directly to a filter in an RTL or LTR strip. Preview while moving,
// then invoke the same action as a tap only once, on release.
export function useFilterSlide() {
    const gesture = useRef<{ id: number; x: number; y: number; active: boolean; over?: HTMLButtonElement }>();
    const cancel = () => {
        gesture.current?.over?.removeAttribute('data-sliding');
        gesture.current = undefined;
    };
    const ignoreClick = useRef(false);
    return {
        'data-filter-slide': true,
        onPointerDown(event: PointerEvent<HTMLElement>) {
            cancel();
            ignoreClick.current = false;
            if (event.pointerType !== 'touch' || !event.isPrimary) return;
            gesture.current = {id:event.pointerId, x:event.clientX, y:event.clientY, active:false};
        },
        onPointerMove(event: PointerEvent<HTMLElement>) {
            const point = gesture.current;
            if (!point || point.id !== event.pointerId) return;
            if (!point.active) {
                const dx = Math.abs(event.clientX - point.x), dy = Math.abs(event.clientY - point.y);
                if (Math.max(dx, dy) < 10) return;
                if (dx < dy * 1.4) return cancel();
                point.active = true;
                ignoreClick.current = true;
                event.currentTarget.setPointerCapture(event.pointerId);
            }
            const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('button');
            point.over?.removeAttribute('data-sliding');
            point.over = target && event.currentTarget.contains(target) ? target : undefined;
            point.over?.setAttribute('data-sliding', '');
        },
        onPointerCancel: cancel,
        onLostPointerCapture(event: PointerEvent<HTMLElement>) {
            if (event.target === event.currentTarget) cancel();
        },
        onPointerUp(event: PointerEvent<HTMLElement>) {
            const point = gesture.current;
            if (!point || point.id !== event.pointerId) return;
            const selected = point.over;
            cancel();
            selected?.click();
        },
        onClickCapture(event: MouseEvent<HTMLElement>) {
            if (ignoreClick.current && event.detail > 0) {
                event.stopPropagation();
                event.preventDefault();
            }
        },
    };
}
