import { motionEnabled, slideSheet } from './SheetPresence';
import { useSheetDrag } from './useSheetDrag';
import { useLayoutEffect, useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Minimize2, X } from 'lucide-react';
import { useVisualViewport } from '../lib/useVisualViewport';

type ModalShellProps = {
    title: ReactNode;
    children: ReactNode;
    onClose: () => void;
    onDismissChild?: () => void;
    icon?: ReactNode;
    subtitle?: ReactNode;
    footer?: ReactNode;
    width?: 'sm' | 'md' | 'lg' | 'xl' | 'fullscreen';
    danger?: boolean;
    bodyClassName?: string;
    zIndex?: number;
    fitVisualViewport?: boolean;
    back?: boolean;
    headerActions?: ReactNode;
};

const widths = { sm: 'max-w-sm', md: 'max-w-md', lg: 'max-w-lg', xl: 'max-w-4xl', fullscreen: 'h-dvh max-h-dvh max-w-none' };

export default function ModalShell({ title, children, onClose, onDismissChild, icon, subtitle, footer, width = 'md', danger = false, bodyClassName = '', zIndex = 180, fitVisualViewport = false, back = false, headerActions }: ModalShellProps) {
    const viewport = useVisualViewport(fitVisualViewport);
    const dialogRef = useRef<HTMLElement>(null);
    const closeRef = useRef(onClose);
    const dismissChildRef = useRef(onDismissChild);
    const slide = useRef<Animation>();
    const fullscreen = width === 'fullscreen';
    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog || fullscreen || window.innerWidth >= 640) return;
        slide.current = slideSheet(dialog, true);
        return () => {
            slide.current?.cancel();
            slide.current = undefined;
        };
    }, [fullscreen]);

    const dismiss = () => {
        const dialog = dialogRef.current;
        if (dismissChildRef.current) {
            if (dialog?.hasAttribute('data-sheet-dragging')) slide.current = slideSheet(dialog, true, slide.current);
            dismissChildRef.current();
            return;
        }
        if (!dialog || !slide.current) { closeRef.current(); return; }
        if (dialog.inert) return;
        slide.current = slideSheet(dialog, false, slide.current);
        if (!slide.current) { closeRef.current(); return; }
        dialog.inert = true;
        const backdrop = dialog.parentElement;
        if (backdrop) backdrop.animate([{opacity:getComputedStyle(backdrop).opacity},{opacity:0}], {duration:motionEnabled() ? 220 : 120, fill:'both'});
        slide.current.onfinish = () => closeRef.current();
    };
    useSheetDrag(dialogRef, !fullscreen && window.innerWidth < 640, dismiss, undefined, true);
    const titleId = useId();
    const subtitleId = useId();
    useLayoutEffect(() => {
        closeRef.current = onClose;
        dismissChildRef.current = onDismissChild;
    }, [onClose, onDismissChild]);
    useEffect(() => {
        const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const dialog = dialogRef.current;
        const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        const focusFirst = () => (dialog?.querySelector<HTMLElement>('[autofocus]') || dialog?.querySelector<HTMLElement>(focusableSelector) || dialog)?.focus();
        const frame = window.requestAnimationFrame(focusFirst);
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); dismiss(); return; }
            if (event.key !== 'Tab' || !dialog) return;
            const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter(element => element.offsetParent !== null);
            if (!focusable.length) { event.preventDefault(); dialog.focus(); return; }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        };
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            window.cancelAnimationFrame(frame);
            document.removeEventListener('keydown', handleKeyDown);
            document.body.style.overflow = previousOverflow;
            previouslyFocused?.focus({ preventScroll: true });
        };
    }, []);

    const closeLabel = back?'بازگشت':fullscreen ? 'خروج از تمام‌صفحه' : 'بستن پنجره';
    const modal = (
        <div className={`modal-backdrop fixed inset-0 flex items-end justify-center ${fullscreen ? '' : 'sm:items-center sm:p-4'}`} style={viewport ? { zIndex, top: viewport.top, bottom: 'auto', height: viewport.height } : { zIndex }} onMouseDown={dismiss}>
            <section ref={dialogRef} tabIndex={-1} dir="rtl" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={subtitle ? subtitleId : undefined} className={`modal-surface flex w-full ${widths[width]} flex-col overflow-hidden outline-none ${fullscreen ? '' : 'max-h-[92dvh] rounded-t-3xl sm:rounded-3xl'} ${viewport ? '!max-h-full' : ''}`} onMouseDown={event => event.stopPropagation()}>
                {danger && <div className="h-1 shrink-0 bg-gradient-to-l from-red-400 via-red-500 to-orange-400" />}
                {!fullscreen && <div data-sheet-handle aria-hidden="true" className="flex h-5 shrink-0 items-center justify-center sm:hidden"><span className="h-1 w-10 rounded-full bg-white/15"/></div>}
                <header className="flex shrink-0 items-center gap-3 border-b border-white/[.07] px-4 py-3 sm:px-5 sm:py-3.5" style={back?{paddingTop:'calc(.75rem + env(safe-area-inset-top))'}:undefined}>
                    {icon && <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${danger ? 'bg-red-500/10 text-red-300' : 'bg-primary-500/10 text-primary-300'} [&>svg]:h-5 [&>svg]:w-5`}>{icon}</span>}
                    <span className="min-w-0 flex-1"><strong id={titleId} className={`line-clamp-2 block break-words text-base leading-6 sm:truncate ${danger ? 'text-red-300' : 'text-white'}`}>{title}</strong>{subtitle && <small id={subtitleId} className="mt-0.5 line-clamp-2 block break-words text-xs leading-5 text-dark-400 sm:mt-1">{subtitle}</small>}</span>
                    {headerActions}
                    <button type="button" className={back?'btn-icon order-first h-11 w-11 shrink-0':'btn-icon h-9 w-9 shrink-0'} onClick={dismiss} aria-label={closeLabel} title={fullscreen ? closeLabel : undefined}>{back?<ArrowRight size={22}/>:fullscreen ? <Minimize2 className="h-4 w-4"/> : <X className="h-4 w-4" />}</button>
                </header>
                <div className={`modal-scroll-body min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 ${bodyClassName}`}>{children}</div>
                {footer && <footer className="modal-footer grid shrink-0 gap-2 border-t border-white/[.07] px-3 pb-[max(.75rem,env(safe-area-inset-bottom))] pt-3 sm:flex sm:justify-end sm:px-5 sm:pb-3">{footer}</footer>}
            </section>
        </div>
    );
    return createPortal(modal, document.fullscreenElement || document.body);
}
