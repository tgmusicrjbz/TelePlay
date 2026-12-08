import { ReactNode, useState } from 'react';
import { CardDisplayPreferences, getCardDisplayPreferences, saveCardDisplayPreferences } from '../lib/cardDisplay';

const options:Array<[keyof CardDisplayPreferences,string]>=[
 ['fileDescription','توضیحات فایل'],['fileType','نوع فایل'],['fileSize','حجم فایل'],['fileDuration','مدت پخش'],['fileProgress','پیشرفت پخش'],['folderCount','تعداد فایل‌های کشو'],['folderDescription','توضیحات کشو'],['statusBadges','نشان‌ها'],
];
export default function CardDisplaySettings({children}:{children?:ReactNode}){const [prefs,setPrefs]=useState(getCardDisplayPreferences);const toggle=(key:keyof CardDisplayPreferences)=>{const next={...prefs,[key]:!prefs[key]};setPrefs(next);saveCardDisplayPreferences(next)};return <div className="mt-4 grid gap-2 sm:grid-cols-2">{children}{options.map(([key,label])=><button type="button" key={key} onClick={()=>toggle(key)} className="flex items-center gap-3 rounded-2xl border border-white/[.07] bg-dark-800/45 p-3 text-right transition hover:bg-dark-800/70"><span className={`relative h-7 w-12 shrink-0 rounded-full p-1 transition ${prefs[key]?'bg-primary-500':'bg-dark-700'}`}><span className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${prefs[key]?'-translate-x-5':'translate-x-0'}`}/></span><strong className="text-sm">{label}</strong></button>)}</div>}
