import { Check } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { X, AlertCircle, Info } from 'lucide-react';
import { useAppStore } from '../lib/store';

export default function Toasts() {
    const toasts = useAppStore(state=>state.toasts);
    const removeToast = useAppStore(state=>state.removeToast);
    const isPlayerMinimized = useAppStore(state=>state.isPlayerMinimized);
    const previewFile = useAppStore(state=>state.previewFile);
    const playerVisible = isPlayerMinimized && previewFile && (previewFile.file_type === 'audio' || previewFile.file_type === 'video');

    return (
        <div className={`pointer-events-none fixed inset-x-3 top-[calc(env(safe-area-inset-top)+.75rem)] z-[100010] mx-auto flex max-w-md flex-col gap-2 md:inset-x-auto md:left-5 md:top-auto md:w-[22rem] ${playerVisible ? 'md:bottom-24' : 'md:bottom-5'}`}>
            {toasts.map((toast) => (
                <ToastItem key={toast.id} toast={toast} onDismiss={() => removeToast(toast.id)} />
            ))}
        </div>
    );
}

function ToastItem({ toast, onDismiss }: { toast: { id: string; message: string; type: 'success' | 'error' | 'info' }; onDismiss: () => void }) {
    const [leaving, setLeaving] = useState(false);
    const [dragX, setDragX] = useState(0);
    const duration = Math.max(toast.type === 'error' ? 5600 : toast.type === 'info' ? 3400 : 2300, Math.min(12000, toast.message.length * 85));
    const dragRef = useRef<{ pointerId: number; startX: number; startedAt: number; currentX: number } | null>(null);
    const dismissRef = useRef(onDismiss);
    const dismissedRef = useRef(false);
    const timerRef = useRef<number | null>(null);
    const timerStartedAtRef = useRef(0);
    const remainingRef = useRef(duration);
    const pauseReasonsRef = useRef(new Set<string>());
    useEffect(() => { dismissRef.current = onDismiss; }, [onDismiss]);
    const dismiss = useCallback(() => {
        if (dismissedRef.current) return;
        dismissedRef.current = true;
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        setLeaving(true);
        timerRef.current = window.setTimeout(() => dismissRef.current(), 180);
    }, []);
    const scheduleDismiss = useCallback(() => {
        if (dismissedRef.current || pauseReasonsRef.current.size) return;
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerStartedAtRef.current = performance.now();
        timerRef.current = window.setTimeout(dismiss, remainingRef.current);
    }, [dismiss]);
    useEffect(() => {
        remainingRef.current = duration;
        pauseReasonsRef.current.clear();
        scheduleDismiss();
        return () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); };
    }, [duration, scheduleDismiss, toast.id]);
    const pauseDismiss = useCallback((reason: string) => {
        if (dismissedRef.current || pauseReasonsRef.current.has(reason)) return;
        const wasRunning = pauseReasonsRef.current.size === 0;
        pauseReasonsRef.current.add(reason);
        if (wasRunning) {
            remainingRef.current = Math.max(0, remainingRef.current - (performance.now() - timerStartedAtRef.current));
            if (timerRef.current !== null) window.clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    }, []);
    const resumeDismiss = useCallback((reason: string) => {
        pauseReasonsRef.current.delete(reason);
        if (!pauseReasonsRef.current.size && !dismissedRef.current) {
            scheduleDismiss();
        }
    }, [scheduleDismiss]);

    const Icon = toast.type==='error'?AlertCircle:toast.type==='success'?Check:Info;
    const startSwipe = (event: React.PointerEvent<HTMLDivElement>) => {
        if ((event.target as HTMLElement).closest('button')) return;
        pauseDismiss('drag');
        dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startedAt: performance.now(), currentX: 0 };
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    const moveSwipe = (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        drag.currentX = event.clientX - drag.startX;
        setDragX(drag.currentX);
    };
    const finishSwipe = (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        const elapsed = Math.max(1, performance.now() - drag.startedAt);
        const velocity = Math.abs(drag.currentX) / elapsed;
        if (Math.abs(drag.currentX) >= 72 || (Math.abs(drag.currentX) >= 28 && velocity > .45)) dismiss();
        else setDragX(0);
        resumeDismiss('drag');
    };

    return (
        <div dir="rtl" role={toast.type === 'error' ? 'alert' : 'status'} aria-atomic="true" onMouseEnter={() => pauseDismiss('hover')} onMouseLeave={() => resumeDismiss('hover')} onFocusCapture={() => pauseDismiss('focus')} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) resumeDismiss('focus'); }} onPointerDown={startSwipe} onPointerMove={moveSwipe} onPointerUp={finishSwipe} onPointerCancel={finishSwipe}
            data-kind={toast.type} data-leaving={leaving}
            style={{transform:dragX?'translateX('+dragX+'px)':undefined, opacity:leaving?0:Math.max(.2,1-Math.abs(dragX)/240),transition:dragRef.current?'none':undefined}}
            className="app-toast pointer-events-auto flex min-h-14 select-none items-center gap-3 py-2 pl-2 pr-3">
            <span aria-hidden="true" className="toast-symbol grid h-9 w-9 shrink-0 place-items-center rounded-full"><Icon size={20} strokeWidth={2.3}/></span>
            <p dir="auto" className="min-w-0 flex-1 whitespace-pre-line text-right text-sm font-medium leading-6 [overflow-wrap:anywhere]">{toast.message}</p>
            <button onClick={dismiss} aria-label="بستن اعلان" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-dark-300 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-primary-400">
                <X size={17}/>
            </button>
        </div>
    );
}
