import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { defaultDock, tabLabels, updateAppearance, useAppearance, type Tab } from '../lib/appearance';

export default function DockSettings(){
    const {dock,dockStyle}=useAppearance(s=>s.prefs);
    const available=(Object.keys(tabLabels) as Tab[]).filter(id=>!dock.includes(id));
    function move(i:number,to:number){
        const next=dock.slice();
        [next[i],next[to]]=[next[to],next[i]];
        updateAppearance({dock:next});
    }
    return <div className="mt-4 text-sm">
        <div className="mb-4 grid grid-cols-2 gap-1 rounded-2xl bg-dark-950 p-1">
            {(['morph','classic'] as const).map(style=><button key={style} aria-pressed={style===dockStyle}
                className="min-h-11 rounded-xl aria-pressed:bg-primary-500/20 aria-pressed:text-primary-200"
                onClick={()=>updateAppearance({dockStyle:style})}>{style==='morph'?'برچسب متحرک':'کلاسیک'}</button>)}
        </div>
        <p className="mb-2 text-xs text-dark-300">ترتیب از راست به چپ است. تا پنج بخش انتخاب کن.</p>
        {dock.map((id,i)=>{
            const label=tabLabels[id];
            return <div key={id} className="flex min-h-14 items-center gap-1 border-b border-white/[.06]">
                <span className="w-5 text-dark-400">{(i+1).toLocaleString('fa-IR')}</span>
                {id==='settings'||id==='files'?<strong className="flex-1">{label}</strong>:<>
                    <select aria-label={'جایگزینی '+label} className="min-h-11 min-w-0 flex-1 rounded-xl bg-dark-800 px-2" value={id}
                        onChange={e=>updateAppearance({dock:dock.map(k=>k===id?e.target.value as Tab:k)})}>
                        {[id,...available].map(k=><option key={k} value={k}>{tabLabels[k]}</option>)}
                    </select>
                    <button className="btn-icon" aria-label={'حذف '+label} onClick={()=>updateAppearance({dock:dock.filter(k=>k!==id)})}><X size={18}/></button>
                </>}
                <button className="btn-icon disabled:opacity-30" disabled={!i} aria-label={'بالا بردن '+label} onClick={()=>move(i,i-1)}><ArrowUp size={18}/></button>
                <button className="btn-icon disabled:opacity-30" disabled={i===dock.length-1} aria-label={'پایین بردن '+label} onClick={()=>move(i,i+1)}><ArrowDown size={18}/></button>
            </div>;
        })}
        {dock.length<5&&<select aria-label="افزودن بخش" className="input mt-3 w-full" value="" onChange={e=>updateAppearance({dock:[...dock,e.target.value as Tab]})}>
            <option value="" disabled>افزودن بخش…</option>
            {available.map(k=><option key={k} value={k}>{tabLabels[k]}</option>)}
        </select>}
        <button className="mt-3 min-h-11 text-primary-200" onClick={()=>updateAppearance({dock:defaultDock,dockStyle:'morph'})}>بازنشانی نوار پایین</button>
    </div>;
}
