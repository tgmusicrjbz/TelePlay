import { motionEnabled } from './SheetPresence';
import { useLayoutEffect, useRef, type PointerEvent } from 'react';

type Drag = { id: number; x: number; y: number; time: number; origin: number; width: number; lastX: number; lastTime: number; velocity: number };

export function useCoverSwipe(entry: string, enabled: boolean, previous: boolean, next: boolean,
    navigate: (direction: number) => boolean) {
    const rail = useRef<HTMLDivElement>(null);
    const drag = useRef<Drag>();
    const landing = useRef(0);
    const travel = useRef(.25);
    const width = useRef(1);

    function move(x: number, immediate = false, blend = true) {
        const node = rail.current;
        if (!node) return;
        node.style.transition = immediate ? 'none' : '';
        node.style.transform = `translate3d(${x * travel.current}px,0,0)`;
        // Blend the neighboring covers over a short distance. The track
        // change still uses the full gesture distance, independent of motion.
        for (let i=0; i<node.children.length; i++) {
            const art = node.children[i] as HTMLElement;
            const step = Number(art.dataset.coverStep);
            art.style.transition = immediate ? 'none' : '';
            art.style.opacity = String(Math.max(0, 1 - Math.abs(step + (blend ? x / width.current : 0))));
            art.style.transform = `translate3d(${step * travel.current * 100}%,0,0)`;
        }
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
        if (available) return Math.max(-width, Math.min(width, dx));
        return Math.sign(dx) * Math.min(width * .18, 54 * Math.tanh(Math.abs(dx) / 100));
    }

    return { rail, handlers: {
        onPointerDown(event: PointerEvent<HTMLDivElement>) {
            if (!enabled || !event.isPrimary || event.button !== 0 || !rail.current) return;
            const node = event.currentTarget;
            node.setPointerCapture(event.pointerId);
            travel.current = motionEnabled() ? .25 : 0;
            width.current = node.clientWidth || 1;
            const shift = rail.current.getBoundingClientRect().left - node.getBoundingClientRect().left - node.clientLeft;
            const origin = travel.current ? shift / travel.current : 0;
            drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, origin, width:width.current, lastX:event.clientX, lastTime:event.timeStamp, velocity:0 };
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
            move(offset(dx + start.origin, start.width), true, dx + start.origin < 0 ? next : previous);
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
