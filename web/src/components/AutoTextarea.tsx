import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react';

export const AutoTextarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<'textarea'>>(
    function AutoTextarea({className='', ...props}, ref) {
        const field = useRef<HTMLTextAreaElement>(null);
        useImperativeHandle(ref, () => field.current!, []);
        useLayoutEffect(() => {
            const el = field.current;
            if (!el || globalThis.CSS?.supports?.('field-sizing', 'content')) return;
            // Older WebViews need to measure wrapped lines after value or width changes.
            const fit = () => {
                el.style.height = 'auto';
                const border = el.offsetHeight - el.clientHeight;
                el.style.height = (el.scrollHeight + border) + 'px';
            };
            fit();
            if (typeof ResizeObserver === 'undefined') return;
            let width = el.clientWidth;
            const observer = new ResizeObserver(() => {
                if (width === el.clientWidth) return;
                width = el.clientWidth;
                fit();
            });
            observer.observe(el);
            return () => observer.disconnect();
        }, [props.value, className]);
        return <textarea ref={field} {...props} className={'auto-textarea '+className}/>;
    }
);
