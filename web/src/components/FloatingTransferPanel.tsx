import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { GripVertical } from 'lucide-react';

type Point = { x: number; y: number };
type Props = { id: string; side: 'left' | 'right'; compact: boolean; children: ReactNode };

export default function FloatingTransferPanel({ id, side, compact, children }: Props) {
    const panelRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{ pointerId: number; x: number; y: number; origin: Point } | null>(null);
    const positionKey = `komod-floating-transfer-${side}`;
    const [position, setPosition] = useState<Point | null>(() => {
        try {
            const saved = JSON.parse(localStorage.getItem(positionKey) || 'null');
            return Number.isFinite(saved?.x) && Number.isFinite(saved?.y) ? saved : null;
        } catch { return null; }
    });
    const clamp = useCallback((point: Point): Point => {
        const rect = panelRef.current?.getBoundingClientRect();
        return {
            x: Math.max(8, Math.min(point.x, window.innerWidth - (rect?.width || 0) - 8)),
            y: Math.max(8, Math.min(point.y, window.innerHeight - (rect?.height || 0) - 8)),
        };
    }, []);
    useEffect(() => {
        const onResize = () => setPosition(current => current ? clamp(current) : null);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, [clamp]);
    useEffect(() => { setPosition(current => current ? clamp(current) : null); }, [compact, clamp]);
    useEffect(() => { if (position) localStorage.setItem(positionKey, JSON.stringify(position)); }, [position, positionKey]);

    const startDrag = (event: PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0 && event.pointerType === 'mouse') return;
        const rect = panelRef.current?.getBoundingClientRect();
        if (!rect) return;
        event.preventDefault();
        dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, origin: { x: rect.left, y: rect.top } };
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        setPosition(clamp({ x: drag.origin.x + event.clientX - drag.x, y: drag.origin.y + event.clientY - drag.y }));
    };
    const stopDrag = (event: PointerEvent<HTMLButtonElement>) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };

    return <div ref={panelRef} className={`fixed z-[175] ${side === 'left' ? 'bottom-24 left-3' : 'bottom-40 right-3 sm:bottom-24'} ${compact ? 'w-max max-w-[calc(100vw-1.5rem)]' : 'w-[min(22rem,calc(100vw-1.5rem))]'}`} style={position ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto' } : undefined}>
        <div className="relative">
            {children}
            <button type="button" aria-label={`جابه‌جایی ${id}`} title="برای جابه‌جایی بکشید" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={stopDrag} onPointerCancel={stopDrag} className="absolute -top-3 left-3 z-10 flex h-6 w-9 touch-none items-center justify-center rounded-full border border-white/15 bg-dark-800 text-dark-300 shadow-lg cursor-grab active:cursor-grabbing"><GripVertical className="h-3.5 w-3.5 rotate-90" /></button>
        </div>
    </div>;
}
