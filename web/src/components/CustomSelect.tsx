import { Check } from './Checks';
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search } from 'lucide-react';

interface Option<T extends string | number | null> { value: T; label: string; color?: string; icon?: ReactNode; }

export default function CustomSelect<T extends string | number | null>({ value, options, onChange, label, className = '', menuMinWidth=0, showCheck=true, placeholder, ariaLabel, searchLabel="جست‌وجوی کشو", placement = 'bottom', searchable = false, disabled = false }: { value: T; options: Option<T>[]; onChange: (value: T) => void; label?: string; className?: string; menuMinWidth?:number; showCheck?:boolean; placeholder?:string; ariaLabel?:string; searchLabel?:string; placement?: 'top' | 'bottom'; searchable?: boolean; disabled?: boolean }) {
    const [open, setOpen] = useState(false);
    const listboxId = useId();
    const [query, setQuery] = useState('');
    const triggerRef = useRef<HTMLButtonElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const visibleOptions = query.trim()
        ? options.filter(option => option.label.toLocaleLowerCase('fa').includes(query.trim().toLocaleLowerCase('fa')))
        : options;
    const [highlighted, setHighlighted] = useState(() => Math.max(0, options.findIndex(option => option.value === value)));
    const ref = useRef<HTMLDivElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
    const selected = options.find(option => option.value === value) || (placeholder ? undefined : options[0]);
    const positionMenu = useCallback(() => {
        if (!ref.current) return;
        const rect = ref.current.getBoundingClientRect();
        const labelOffset = label ? 22 : 0;
        const triggerTop = rect.top + labelOffset;
        const triggerHeight = Math.max(44, rect.height - labelOffset);
        const spaceBelow = window.innerHeight - (triggerTop + triggerHeight) - 12;
        const openAbove = placement === 'top' || spaceBelow < 220;
        const maxHeight = Math.max(120, Math.min(224, openAbove ? triggerTop - 12 : spaceBelow));
        const width = Math.min(Math.max(menuMinWidth, rect.width), window.innerWidth - 16);
        setMenuStyle({
            position: 'fixed',
            zIndex: 100000,
            right: Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - width - 8)),
            top: openAbove ? undefined : triggerTop + triggerHeight + 8,
            bottom: openAbove ? window.innerHeight - triggerTop + 8 : undefined,
            width,
            maxHeight,
        });
    }, [label, menuMinWidth, placement]);
    useEffect(() => {
        if (!open) return;
        const close = (event: PointerEvent) => {
            const target = event.target as Node;
            if (!ref.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
        };
        document.addEventListener('pointerdown', close);
        return () => document.removeEventListener('pointerdown', close);
    }, [open]);
    useEffect(() => {
        if (!open) return;
        positionMenu();
        const update = () => positionMenu();
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        return () => { window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); };
    }, [open, positionMenu]);
    useEffect(() => {
        if (open && searchable) searchRef.current?.focus({ preventScroll: true });
    }, [open, searchable]);
    const openMenu = () => {
        setQuery('');
        setHighlighted(Math.max(0, options.findIndex(option => option.value === value)));
        setOpen(true);
    };
    const focusTrigger = () => triggerRef.current?.focus({ preventScroll: true });
    const choose = (index: number) => {
        const option = visibleOptions[index];
        if (!option || disabled) return;
        onChange(option.value);
        setOpen(false);
        if (searchable) focusTrigger();
    };
    const step = (direction: number) => {
        if (visibleOptions.length) setHighlighted(current => (current + direction + visibleOptions.length) % visibleOptions.length);
    };
    const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            focusTrigger();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            step(event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            choose(highlighted);
        }
    };
    const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (event.key === 'Escape') { setOpen(false); return; }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!options.length) return;
            if (!open) { openMenu(); return; }
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            step(direction);
        }
        if ((event.key === 'Enter' || event.key === ' ') && open) { event.preventDefault(); choose(highlighted); }
    };
    return <div ref={ref} className={`relative ${className}`}>
        {label && <span className="mb-1.5 block text-xs text-dark-400">{label}</span>}
        <button ref={triggerRef} type="button" dir="rtl" disabled={disabled} aria-label={ariaLabel||label} aria-haspopup="listbox" aria-expanded={open} aria-controls={listboxId} aria-activedescendant={open&&!searchable&&visibleOptions[highlighted]?`${listboxId}-${highlighted}`:undefined} onKeyDown={handleKeyDown} onClick={() => open ? setOpen(false) : openMenu()} className="select-trigger flex h-11 w-full items-center justify-between rounded-xl px-3 text-sm text-dark-100 outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-50 hover:border-white/15 focus:border-primary-500/50 focus:ring-2 focus:ring-primary-500/20">
            <span className="flex min-w-0 items-center gap-2">{selected?.color&&<span className="h-4 w-4 shrink-0 rounded-full border border-white/20" style={{backgroundColor:selected.color}}/>}{selected?.icon}<bdi dir="auto" className="truncate text-right">{selected?.label ?? placeholder}</bdi></span><ChevronDown className={`h-4 w-4 shrink-0 text-dark-400 transition-transform ${open ? 'rotate-180' : ''}`}/>
        </button>
        {open && !disabled && createPortal(<div ref={menuRef} dir="rtl" style={menuStyle} className="select-popover flex min-w-0 flex-col overflow-hidden rounded-2xl p-1.5">
            {searchable&&<div className="relative mb-1.5 shrink-0">
                <Search aria-hidden="true" className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-dark-400"/>
                <input ref={searchRef} role="combobox" aria-label={searchLabel} aria-expanded="true" aria-controls={listboxId} aria-activedescendant={visibleOptions[highlighted]?`${listboxId}-${highlighted}`:undefined} autoComplete="off" value={query} onChange={event=>{setQuery(event.target.value);setHighlighted(0)}} onKeyDown={handleSearchKeyDown} placeholder={searchLabel} className="input h-9 w-full !pr-8 text-xs"/>
            </div>}
            <div id={listboxId} role="listbox" aria-label={ariaLabel||label} className="min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain">
            {visibleOptions.map((option,index) => <button id={`${listboxId}-${index}`} type="button" role="option" aria-selected={option.value === value} key={String(option.value)} onPointerMove={()=>setHighlighted(index)} onClick={() => choose(index)} className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-right text-sm transition-colors ${option.value === value ? 'bg-primary-500/15 text-primary-200' : highlighted===index?'bg-white/[.06] text-white':'text-dark-300'}`}><span className="flex min-w-0 flex-1 items-center gap-2">{option.color&&<span className="h-4 w-4 shrink-0 rounded-full border border-white/20" style={{backgroundColor:option.color}}/>}{option.icon}<bdi dir="auto" className="truncate text-right">{option.label}</bdi></span>{showCheck && option.value === value && <Check className="h-4 w-4 shrink-0"/>}</button>)}
            </div>
            {!visibleOptions.length&&<p className="px-2 py-2 text-xs text-dark-300">گزینه‌ای پیدا نشد.</p>}
        </div>, document.fullscreenElement || document.body)}
    </div>;
}
