import { drawerIconChoices } from './DrawerIcon';

const colors=['#8B5CF6','#EC4899','#F59E0B','#10B981','#06B6D4','#3B82F6','#EF4444'];

export default function FolderAppearanceFields({icon,color,onIcon,onColor}:{icon:string;color:string;onIcon:(value:string)=>void;onColor:(value:string)=>void}){
 return <div className="space-y-3 rounded-2xl border border-white/[.07] bg-dark-950/35 p-3">
  <div><p className="mb-2 text-xs text-dark-300">آیکون کشو</p><div className="flex flex-wrap gap-1.5">{drawerIconChoices.map(({value,label,Icon})=><button type="button" key={value} onClick={()=>onIcon(icon===value?'':value)} aria-label={`آیکون ${label}`} aria-pressed={icon===value} className={`flex h-9 w-9 items-center justify-center rounded-xl border text-lg ${icon===value?'border-primary-400 bg-primary-500/20':'border-white/[.08] bg-white/[.03]'}`}><Icon aria-hidden="true" className="h-5 w-5"/></button>)}<input value={icon} onChange={event=>onIcon(Array.from(event.target.value).slice(0,4).join(''))} className="input h-9 w-20 text-center text-base" aria-label="آیکون دلخواه" placeholder="ایموجی"/></div></div>
  <div><p className="mb-2 text-xs text-dark-300">رنگ کشو</p><div className="flex flex-wrap items-center gap-2">{colors.map(value=><button type="button" key={value} onClick={()=>onColor(color===value?'':value)} aria-label={`رنگ ${value}`} aria-pressed={color===value} className={`h-8 w-8 rounded-full border-2 ${color===value?'border-white ring-2 ring-primary-400/40':'border-white/20'}`} style={{backgroundColor:value}}/>)}<input type="color" value={color||'#8B5CF6'} onChange={event=>onColor(event.target.value)} aria-label="رنگ دلخواه" className="h-9 w-10 cursor-pointer rounded-lg border-0 bg-transparent p-0"/></div></div>
 </div>
}
