import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { GripVertical } from 'lucide-react';

type Point = { x: number; y: number };
type Props = { id: string; side: 'left' | 'right'; compact: boolean; children: ReactNode; dockContent?: ReactNode };

export default function FloatingTransferPanel({ id, side, compact, children, dockContent }: Props) {
    const panelRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{ pointerId: number; x: number; y: number; origin: Point } | null>(null);
    const draggedRef = useRef(false);
    const positionKey = `komod-floating-transfer-${side}`;
    const [position, setPosition] = useState<Point | null>(() => {
        try {
            const saved = JSON.parse(localStorage.getItem(positionKey) || 'null');
            return Number.isFinite(saved?.x) && Number.isFinite(saved?.y) ? saved : null;
        } catch { return null; }
    });
    const [dock,setDock]=useState<Element|null>(null);
    useEffect(()=>{
        if(!compact)return;
        const sync=()=>setDock(document.getElementById('komod-transfer-dock'));
        sync();
        const observer=new MutationObserver(sync);
        observer.observe(document.body,{childList:true,subtree:true});
        return()=>{observer.disconnect();setDock(null)};
    },[compact]);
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

    const startDrag = (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0 && event.pointerType === 'mouse') return;
        const rect = panelRef.current?.getBoundingClientRect();
        if (!rect) return;
        if (!compact) event.preventDefault();
        draggedRef.current = false;
        dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, origin: { x: rect.left, y: rect.top } };
        if (!compact) event.currentTarget.setPointerCapture(event.pointerId);
    };
    const moveDrag = (event: PointerEvent<HTMLElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (Math.hypot(event.clientX-drag.x,event.clientY-drag.y)>5 && !draggedRef.current) {
            draggedRef.current=true;
            event.currentTarget.setPointerCapture(event.pointerId);
        }
        if (draggedRef.current) setPosition(clamp({ x: drag.origin.x + event.clientX - drag.x, y: drag.origin.y + event.clientY - drag.y }));
    };
    const stopDrag = (event: PointerEvent<HTMLElement>) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };

    if(compact&&dock&&dockContent)return createPortal(dockContent,dock);
    return <div ref={panelRef} onPointerDownCapture={compact?startDrag:undefined} onPointerMove={compact?moveDrag:undefined} onPointerUp={compact?stopDrag:undefined} onPointerCancel={compact?stopDrag:undefined} onClickCapture={event=>{if(draggedRef.current){event.preventDefault();event.stopPropagation();draggedRef.current=false}}} className={`fixed z-[175] ${side === 'left' ? 'bottom-24 left-3' : 'bottom-40 right-3 sm:bottom-24'} ${compact ? 'w-max max-w-[calc(100vw-1.5rem)] touch-none' : 'w-[min(22rem,calc(100vw-1.5rem))]'}`} style={position ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto' } : undefined}>
        <div className="relative">
            {children}
            {!compact&&<button type="button" aria-label={`جابه‌جایی ${id}`} title="برای جابه‌جایی بکشید" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={stopDrag} onPointerCancel={stopDrag} className="absolute -top-3 left-3 z-10 flex h-6 w-9 touch-none items-center justify-center rounded-full border border-white/15 bg-dark-800 text-dark-300 shadow-lg cursor-grab active:cursor-grabbing"><GripVertical className="h-3.5 w-3.5 rotate-90" /></button>}
        </div>
    </div>;
}
