import { useLayoutEffect, useRef, type PointerEvent } from 'react';

type Drag = { id: number; x: number; y: number; time: number; origin: number; width: number; lastX: number; lastTime: number; velocity: number };

export function useCoverSwipe(entry: string, enabled: boolean, previous: boolean, next: boolean,
    navigate: (direction: number) => boolean) {
    const rail = useRef<HTMLDivElement>(null);
    const drag = useRef<Drag>();
    const landing = useRef(0);

    function move(x: number, immediate = false) {
        const node = rail.current;
        if (!node) return;
        node.style.transition = immediate ? 'none' : '';
        node.style.transform = `translate3d(${x}px,0,0)`;
    }

    useLayoutEffect(() => {
        drag.current = undefined;
        // Once the queue advances, the incoming slide is at the center of
        // the new rail. Preserve its screen position before settling it.
        move(landing.current, true);
        if (landing.current && rail.current) rail.current.getBoundingClientRect();
        landing.current = 0;
        move(0);
    }, [entry, enabled]);

    function cancel(event: PointerEvent) {
        if (drag.current?.id !== event.pointerId) return;
        drag.current = undefined;
        move(0);
    }

    function offset(dx: number, width: number) {
        const available = dx < 0 ? next : previous;
        return available ? Math.max(-width, Math.min(width, dx)) : Math.sign(dx) * (Math.abs(dx)<=80?Math.abs(dx)*.2:16+14*Math.tanh((Math.abs(dx)-80)/90));
    }

    return { rail, handlers: {
        onPointerDown(event: PointerEvent<HTMLDivElement>) {
            if (!enabled || !event.isPrimary || event.button !== 0 || !rail.current) return;
            const node = event.currentTarget;
            node.setPointerCapture(event.pointerId);
            const origin = rail.current.getBoundingClientRect().left - node.getBoundingClientRect().left;
            drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, origin, width:node.clientWidth, lastX:event.clientX, lastTime:event.timeStamp, velocity:0 };
            move(origin, true);
        },
        onPointerMove(event: PointerEvent<HTMLDivElement>) {
            const start = drag.current;
            if (!start || start.id !== event.pointerId) return;
            const dx = event.clientX - start.x;
            if (Math.abs(event.clientY - start.y) > Math.max(10, Math.abs(dx))) return cancel(event);
            const dt=event.timeStamp-start.lastTime;
            if(dt>0){
                start.velocity=.3*start.velocity+.7*(event.clientX-start.lastX)/dt;
                start.lastX=event.clientX;
                start.lastTime=event.timeStamp;
            }
            move(offset(dx + start.origin, start.width), true);
        },
        onPointerUp(event: PointerEvent<HTMLDivElement>) {
            const start = drag.current;
            if (!start || start.id !== event.pointerId) return;
            drag.current = undefined;
            const dx = event.clientX - start.x, dy = event.clientY - start.y;
            const width = start.width;
            const distance = Math.abs(dx);
            if (Math.hypot(dx, dy) >= 12) event.stopPropagation();
            const speed = start.lastTime===start.time ? dx/Math.max(1,event.timeStamp-start.time)
                : event.timeStamp-start.lastTime<85?start.velocity:0;
            const flick = distance>20 && speed*Math.sign(dx)>.45;
            if (enabled && (dx < 0 ? next : previous) && distance > Math.abs(dy) * 1.4 &&
                (flick || distance > Math.max(40, width * .23))) {
                const direction = dx < 0 ? 1 : -1;
                landing.current = offset(dx + start.origin, width) + direction * width;
                if (navigate(direction)) return;
                landing.current = 0;
            }
            move(0);
        },
        onLostPointerCapture: cancel,
        onPointerCancel: cancel,
    }};
}
