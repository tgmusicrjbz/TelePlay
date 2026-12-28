import './chat.css';
import { Check } from 'lucide-react';
import {chatPapers, updateAppearance, useAppearance} from '../lib/appearance';

export function PaperChoices({value,choose}:{value:string;choose:(value:keyof typeof chatPapers)=>void}){
    return <div className="grid grid-cols-4 gap-2 py-2">
        {(Object.keys(chatPapers) as (keyof typeof chatPapers)[]).map(key=>
            <button type="button" key={key} aria-label={chatPapers[key]} title={chatPapers[key]} aria-pressed={key===value}
                className="chat-history grid h-16 place-items-center rounded-xl border border-white/10 bg-dark-950 aria-pressed:ring-2 aria-pressed:ring-primary-400" data-paper={key} onClick={()=>choose(key)}>
                {key===value&&<Check size={24} className="rounded-full bg-dark-900 p-1 text-dark-100"/>}
            </button>)}
    </div>;
}

export default function ChatAppearance(){
    const {chatPaper,chatStyle,chatColor}=useAppearance(s=>s.prefs);
    return <div className="mt-4 space-y-4 text-sm">
        <div data-paper={chatPaper} data-style={chatStyle} className="chat-history rounded-2xl bg-dark-950 p-5"
            style={{'--bubble':chatColor} as React.CSSProperties}>
            <div className="chat-message w-fit rounded-2xl rounded-br-sm bg-dark-800 px-4 py-3">
                <p>پیام‌ها این‌طور دیده می‌شوند.</p>
                <small className="mt-1 block text-left text-dark-300">۱۰:۳۰</small>
            </div>
        </div>
        <fieldset><legend>پس‌زمینهٔ پیش‌فرض</legend>
            <PaperChoices value={chatPaper} choose={paper=>updateAppearance({chatPaper:paper})}/>
            <p className="text-xs leading-6 text-dark-300">از صفحهٔ مشخصات هر چت می‌توانی پس‌زمینهٔ جداگانه انتخاب کنی.</p>
        </fieldset>
        <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="w-full sm:w-auto">رنگ حباب‌ها</span>
            {['#3b82f6','#10b981','#a855f7','#f472b6'].map(color=>
                <button type="button" key={color} aria-label={'رنگ '+color} aria-pressed={color===chatColor} onClick={()=>updateAppearance({chatColor:color})}
                    className="h-8 w-8 rounded-full border-2 border-dark-900 aria-pressed:ring-2 aria-pressed:ring-primary-300" style={{backgroundColor:color}}/>)}
            <input type="color" className="h-9 w-9 cursor-pointer rounded-md bg-transparent" value={chatColor||'#3b82f6'} aria-label="رنگ دلخواه حباب" onChange={e=>updateAppearance({chatColor:e.currentTarget.value})}/>
            <button type="button" className="min-h-10 text-xs text-primary-200" onClick={()=>updateAppearance({chatColor:undefined})}>رنگ تم</button>
        </div>
        <div className="grid grid-cols-3 rounded-xl bg-dark-950/60 p-1">
            {([['round','گرد'],['compact','فشرده'],['square','گوشه‌دار']] as const).map(([value,label])=>
                <button key={value} aria-pressed={chatStyle===value} className="min-h-11 rounded-lg aria-pressed:bg-primary-500/15 aria-pressed:text-primary-200" onClick={()=>updateAppearance({chatStyle:value})}>{label}</button>)}
        </div>
    </div>;
}
