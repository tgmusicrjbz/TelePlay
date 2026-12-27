import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

type Hint = { text: string; x: number; y: number; below: boolean };

// Text labels and navigation tabs explain themselves. Only icon controls with
// less obvious behavior get the richer desktop hint.
const usefulLabel = /مرتب|فیلتر|نما|جهت|تکرار|سرعت|صدا|صف|پیوسته|تایمر|قفل|چرخش|تصویر|حالت|انتخاب|ویرایش|گزینه|همگام|اشتراک|آفلاین|انتقال|جست‌وجو|تازه‌سازی|رنگ|تم|پوسته|بازکردن همه|بستن همه/;

export default function ContextualTooltip() {
    const [hint, setHint] = useState<Hint | null>(null);

    useEffect(() => {
        let current: HTMLButtonElement | null = null;
        let timer: number | null = null;
        const clear = () => { if (timer !== null) window.clearTimeout(timer); timer = null; setHint(null); };
        const restoreTitle = (button: HTMLButtonElement | null) => {
            if (!button?.hasAttribute('data-suppressed-title')) return;
            button.setAttribute('title', button.getAttribute('data-suppressed-title') || '');
            button.removeAttribute('data-suppressed-title');
        };
        const leave = (event: PointerEvent) => {
            if (!current || (event.relatedTarget instanceof Node && current.contains(event.relatedTarget))) return;
            restoreTitle(current);
            current = null;
            clear();
        };
        const enter = (event: PointerEvent) => {
            if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
            const button = event.target.closest('button');
            if (!(button instanceof HTMLButtonElement) || button === current) return;
            restoreTitle(current);
            clear();
            current = button;
            const selectionAction = button.closest('[data-selection-action-menu]');
            const label = button.getAttribute('aria-label') || button.getAttribute('title') || (selectionAction && button.textContent?.trim()) || '';
            const suppress = button.closest('.cabinet-command-bar') !== null;
            const rich = !suppress && button.querySelector('svg') && (selectionAction || button.hasAttribute('data-contextual-tooltip') || (!button.textContent?.trim() && usefulLabel.test(label)));
            if (!button.textContent?.trim() && !button.hasAttribute('aria-label') && label) button.setAttribute('aria-label', label);
            if ((suppress || rich) && button.hasAttribute('title')) {
                button.setAttribute('data-suppressed-title', button.getAttribute('title') || '');
                button.removeAttribute('title');
            }
            if (!rich || !label) return;
            timer = window.setTimeout(() => {
                const rect = button.getBoundingClientRect();
                const placement = button.getAttribute('data-tooltip-placement');
                const below = placement === 'bottom' || (placement !== 'top' && rect.top < 56);
                setHint({ text: label, x: rect.left + rect.width / 2, y: below ? rect.bottom + 8 : rect.top - 8, below });
            }, 380);
        };
        const dismiss = () => clear();
        document.addEventListener('pointerover', enter);
        document.addEventListener('pointerout', leave);
        document.addEventListener('pointerdown', dismiss, true);
        document.addEventListener('scroll', dismiss, true);
        window.addEventListener('blur', dismiss);
        return () => { restoreTitle(current); clear(); document.removeEventListener('pointerover', enter); document.removeEventListener('pointerout', leave); document.removeEventListener('pointerdown', dismiss, true); document.removeEventListener('scroll', dismiss, true); window.removeEventListener('blur', dismiss); };
    }, []);

    return hint && <ControlHint {...hint}/>;
}

export function ControlHint({text,x,y,below=false}:{text:string;x:number;y:number;below?:boolean}) {
    return createPortal(<div role="tooltip"
        className={`pointer-events-none fixed z-[350] w-max max-w-[min(16rem,calc(100vw-1rem))] -translate-x-1/2 rounded-xl border border-primary-400/25 bg-dark-800 px-3 py-2 text-center text-xs text-white shadow-xl ${below?'':'-translate-y-full'}`}
        style={{top:y,left:x,overflowWrap:'anywhere'}}
        ref={node=>{
            if(!node) return;
            const inset=node.offsetWidth/2+8;
            node.style.left=`${Math.max(inset,Math.min(x,window.innerWidth-inset))}px`;
            if(!below && y<node.offsetHeight+8) node.style.top=`${y+node.offsetHeight+56}px`;
        }}>{text}</div>,document.body);
}
