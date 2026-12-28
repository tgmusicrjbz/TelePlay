import { useState } from 'react';
import { ArrowRight, ChevronLeft, HelpCircle, Search } from 'lucide-react';
import ModalShell from './ModalShell';
import { guidesDisabled, setGuidesDisabled } from './guidePreferences';

type Topic = { title: string; run: () => void; keywords?: string };
type Group = { title: string; topics: Topic[] };

function normalize(text: string) {
    return text.toLowerCase().replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/[\s‌]+/g,'');
}

export default function GuidePicker({current, groups, close, openHelp}: {
    current: Topic; groups: Group[]; close: () => void; openHelp: () => void;
}) {
    const [disabled, setDisabled] = useState(guidesDisabled);
    const [query, setQuery] = useState('');
    const [group, setGroup] = useState<number | null>(null);
    const term = normalize(query);
    const results = term ? groups.flatMap(item=>item.topics).filter(topic=>
        normalize(topic.title+' '+(topic.keywords || '')).includes(term)) : groups[group ?? -1]?.topics;
    const row = 'flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 text-right text-sm hover:bg-white/[.06] focus-visible:bg-primary-500/10';
    return <ModalShell title="راهنمای تعاملی" icon={<HelpCircle/>} onClose={close} fitVisualViewport width="sm">
        {!disabled && <>
            <label className="relative mb-2 block text-dark-300">
                <Search size={17} className="pointer-events-none absolute right-3 top-3.5"/>
                <input type="search" aria-label="جست‌وجوی آموزش" placeholder="مثلاً دانلود یا تغییر حساب" value={query}
                    onChange={event=>setQuery(event.target.value)} className="input h-11 w-full !pr-10 text-base"/>
            </label>
            {results ? <>
                <button type="button" className={row+' text-primary-200'} onClick={()=>{setQuery('');setGroup(null)}}>
                    <span className="flex items-center gap-2"><ArrowRight size={16}/>بازگشت</span>
                </button>
                <div className="max-h-[38dvh] overflow-y-auto overscroll-contain">
                    {results.map((topic,i)=><button key={topic.title+i} type="button" className={row} onClick={topic.run}>{topic.title}</button>)}
                    {!results.length && <p role="status" className="p-3 text-sm text-dark-300">آموزشی پیدا نشد. عبارت کوتاه‌تری بنویس.</p>}
                </div>
            </> : <>
                <button type="button" className={row+' bg-primary-500/10 font-semibold text-primary-200'} onClick={current.run}>{current.title}</button>
                {groups.map(({title},i)=><button type="button" className={row} key={title} onClick={()=>setGroup(i)}>
                    {title}<ChevronLeft size={16} className="text-dark-400"/>
                </button>)}
            </>}
        </>}
        {disabled && <p className="px-3 py-2 text-sm leading-7 text-dark-300">راهنمای تعاملی برای این حساب روی این دستگاه خاموش است. راهنمای متنی همیشه در دسترس است.</p>}
        <div className="mt-2 flex flex-wrap items-center justify-between border-t border-white/10 pt-1 text-xs">
            <button type="button" className="min-h-11 px-2 text-primary-200" onClick={openHelp}>راهنمای متنی کمد</button>
            <button type="button" className="min-h-11 px-2 text-dark-300 hover:text-white"
                onClick={()=>{setGuidesDisabled(!disabled);setDisabled(!disabled)}}>
                {disabled ? 'فعال کردن راهنما' : 'غیرفعال کردن راهنما'}
            </button>
        </div>
    </ModalShell>;
}
