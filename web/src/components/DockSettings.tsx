import { visibleSection } from '../lib/features';
import { ArrowDown, ArrowUp, Lock, RotateCcw, X } from 'lucide-react';
import { defaultDock, tabLabels, updateAppearance, useAppearance, type Tab } from '../lib/appearance';
import CustomSelect from './CustomSelect';

const tabOption = (id: Tab) => ({value:id, label:tabLabels[id]});

export default function DockSettings(){
    const {dock:savedDock,dockStyle}=useAppearance(s=>s.prefs);
    const dock=savedDock.filter(visibleSection);
    const available=(Object.keys(tabLabels) as Tab[]).filter(visibleSection).filter(id=>!dock.includes(id));
    function move(i:number,to:number){
        const next=dock.slice();
        [next[i],next[to]]=[next[to],next[i]];
        updateAppearance({dock:next});
    }
    return <div className="mt-4 text-sm">
        <CustomSelect label="سبک نمایش" value={dockStyle} className="sm:max-w-xs"
            options={[{value:'morph',label:'برچسب متحرک'},{value:'classic',label:'کلاسیک'}]}
            onChange={style=>updateAppearance({dockStyle:style})}/>
        <div className="mt-5 flex items-center justify-between gap-2 text-xs text-dark-300">
            <p>ترتیب بخش‌ها از راست به چپ است.</p>
            <span className="shrink-0">{dock.length.toLocaleString('fa-IR')} از ۵</span>
        </div>
        <ol className="my-2 divide-y divide-white/[.08]">
            {dock.map((id,i)=>{
                const label=tabLabels[id];
                const required=id==='settings'||id==='files';
                return <li key={id} className="flex min-h-14 items-center gap-1">
                    <span className="hidden w-5 text-dark-400 sm:block">{(i+1).toLocaleString('fa-IR')}</span>
                    {required ? <strong className="flex min-w-0 flex-1 items-center gap-2 px-2">
                        <Lock size={15} aria-label="ثابت" className="text-dark-400"/>{label}
                    </strong> : <>
                        <CustomSelect<Tab> ariaLabel={'جایگزینی '+label} className="min-w-0 flex-1" menuMinWidth={190}
                            value={id} options={[id,...available].map(tabOption)}
                            onChange={next=>updateAppearance({dock:dock.map(k=>k===id?next:k)})}/>
                        <button className="btn-icon shrink-0 hover:text-red-300" aria-label={'حذف '+label}
                            onClick={()=>updateAppearance({dock:dock.filter(k=>k!==id)})}><X size={18}/></button>
                    </>}
                    <button className="btn-icon shrink-0 disabled:opacity-30" disabled={!i} aria-label={'بالا بردن '+label} onClick={()=>move(i,i-1)}><ArrowUp size={18}/></button>
                    <button className="btn-icon shrink-0 disabled:opacity-30" disabled={i===dock.length-1} aria-label={'پایین بردن '+label} onClick={()=>move(i,i+1)}><ArrowDown size={18}/></button>
                </li>;
            })}
        </ol>
        {dock.length<5&&<CustomSelect<Tab|null> ariaLabel="افزودن بخش" placeholder="افزودن بخش…" value={null}
            options={available.map(tabOption)} onChange={next=>{if(next)updateAppearance({dock:[...dock,next]})}}/>}
        <button className="mt-2 flex min-h-11 items-center gap-2 text-xs text-primary-200"
            onClick={()=>updateAppearance({dock:defaultDock,dockStyle:'morph'})}><RotateCcw size={16}/>بازنشانی نوار پایین</button>
    </div>;
}
