import { useLayoutEffect, useRef } from 'react';

export function revealSettingsTab(tab:HTMLElement|null) {
    if(!tab)return;
    const row=tab.parentElement;
    if(!row || row.scrollWidth<=row.clientWidth) return;
    const box=tab.getBoundingClientRect();
    const bounds=row.getBoundingClientRect();
    if(box.right>bounds.right || box.left<bounds.left)
        row.scrollLeft+=box.left+box.width/2-bounds.left-bounds.width/2;
}
type TabItem<T> = {id:T; label:string; className?:string};
export default function SectionJumpNav<T extends string>({items,active,onChange,neutral=false,reading=false}:{
    items:TabItem<T>[];
    active:T|null;
    onChange:(id:T)=>void;
    neutral?:boolean;
    reading?:boolean;
}){
    const nav = useRef<HTMLElement>(null);
    const pending = useRef(0);
    useLayoutEffect(()=>{
        const row = nav.current;
        const tab = row?.querySelector<HTMLElement>('[aria-current]');
        if (!row || !tab) return;
        revealSettingsTab(tab);
        const scroll = row.closest<HTMLElement>('[data-main-scroll]');
        const content = row.nextElementSibling;
        let animation:Animation|undefined;
        if (pending.current && content instanceof HTMLElement) {
            // A shorter tab should always open with its first row visible.
            if (scroll && scroll.scrollTop>0) {
                const delta=content.getBoundingClientRect().top-row.getBoundingClientRect().bottom;
                if (delta<0) scroll.scrollTop+=delta;
            }
            const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
            const from=reduced?{opacity:.86}:{opacity:.78,transform:`translate3d(${pending.current*14}px,0,0)`};
            animation=content.animate?.([from,{transform:'none',opacity:1}],{duration:170,easing:'cubic-bezier(.23,1,.32,1)'});
        }
        pending.current=0;
        if (typeof ResizeObserver === 'undefined') return ()=>animation?.cancel();
        const observer = new ResizeObserver(() => revealSettingsTab(tab));
        observer.observe(row);
        observer.observe(tab);
        return () => {observer.disconnect();animation?.cancel()};
    },[active]);
    return <nav ref={nav} className="settings-tabs sticky top-0 z-10 mb-5 flex gap-1 overflow-x-auto border-b border-white/10 bg-dark-950" aria-label={reading?'بخش‌های مطالعه':'بخش‌های همین صفحه'}>
        {items.map(item=><button data-guide-tab={item.id} data-reading-tab={reading?item.id:undefined} aria-pressed={reading?active===item.id:undefined} key={item.id} type="button" aria-current={active===item.id?'page':undefined}
            onClick={event=>{
                if(item.id===active)return;
                pending.current=event.detail===0?0:Math.sign(items.findIndex(t=>t.id===active)-items.indexOf(item));
                onChange(item.id);
            }}
            className={`${item.className||''} min-h-12 shrink-0 border-b-2 px-4 text-sm font-semibold transition-colors ${active===item.id?(neutral?'border-dark-100 text-dark-100':'border-primary-400 text-primary-200'):'border-transparent text-dark-300 hover:bg-white/[.05]'}`}>
            {item.label}
        </button>)}
    </nav>;
}
