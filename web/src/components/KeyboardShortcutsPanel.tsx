import { roomsEnabled } from '../lib/features';
import {useState} from 'react';
import {Keyboard,RotateCcw,Search,X} from 'lucide-react';
import {readShortcuts,saveShortcuts,shortcutActions,shortcutConflict,shortcutFromEvent,ShortcutId} from '../lib/keyboardShortcuts';

const shortcutGroups = [
  {label:'کمد',items:shortcutActions.slice(0,10).filter(item=>roomsEnabled||item.id!=='watch')},
  {label:'ویرایش یادداشت',items:shortcutActions.slice(10).filter(item=>!item.id.startsWith('textColor:')&&!item.id.startsWith('highlightColor:'))},
  {label:'رنگ متن',items:shortcutActions.filter(item=>item.id.startsWith('textColor:'))},
  {label:'رنگ هایلایت',items:shortcutActions.filter(item=>item.id.startsWith('highlightColor:'))},
];

export default function KeyboardShortcutsPanel(){
  const [values,setValues]=useState(readShortcuts);
  const [capturing,setCapturing]=useState<ShortcutId|null>(null);
  const [message,setMessage]=useState('');
  const [query,setQuery]=useState('');
  const change=(id:ShortcutId,key:string)=>{
    const conflict=key?shortcutConflict(key):'';
    if(conflict){setMessage(conflict);return}
    if(key&&Object.entries(values).some(([other,value])=>other!==id&&value===key)){setMessage('این میان‌بر قبلاً برای کار دیگری تعریف شده است.');return}
    const next={...values,[id]:key};setValues(next);saveShortcuts(next);setMessage('میان‌بر ذخیره شد.');setCapturing(null);
  };
  return <section dir="rtl" className="space-y-4 rounded-3xl border border-white/10 bg-dark-900 p-4 sm:p-6">
    <div className="flex items-center gap-3"><Keyboard className="h-6 w-6 text-primary-300"/><div className="min-w-0 flex-1"><h2 className="font-bold">میان‌برهای صفحه‌کلید</h2><p className="text-xs leading-6 text-dark-400">در دسکتاپ فعال‌اند. برای تغییر، روی کلید هر کار بزن و ترکیب تازه را فشار بده.</p></div><button type="button" className="btn-secondary flex min-h-10 shrink-0 items-center gap-1.5 px-3 text-xs" onClick={()=>{localStorage.removeItem('komod-keyboard-shortcuts-v1');const defaults=readShortcuts();setValues(defaults);window.dispatchEvent(new Event('komod-shortcuts-changed'))}}><RotateCcw aria-hidden="true" className="h-4 w-4"/>بازنشانی پیش‌فرض‌ها</button></div>
    <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-dark-950/40 px-3"><Search aria-hidden="true" className="h-4 w-4 text-dark-400"/><input aria-label="جست‌وجوی میان‌برها" value={query} onChange={event=>setQuery(event.target.value)} className="min-h-10 min-w-0 flex-1 bg-transparent text-sm outline-none" placeholder="جست‌وجوی کار یا کلید…"/>{query&&<button type="button" title="پاک‌کردن جست‌وجو" aria-label="پاک‌کردن جست‌وجو" className="btn-icon h-8 w-8 text-dark-100" onClick={()=>setQuery('')}><X aria-hidden="true" className="h-4 w-4"/></button>}</div>
    {shortcutGroups.map(group=>{const items=group.items.filter(item=>item.label.includes(query.trim()));return items.length?<div key={group.label}><h3 className="mb-2 text-xs font-semibold text-primary-200">{group.label}</h3><div className="grid gap-2 sm:grid-cols-2">{items.map(item=><div key={item.id} className="flex min-h-12 items-center justify-between gap-2 rounded-xl border border-white/[.07] bg-dark-950/30 px-3"><span className="min-w-0 text-xs">{item.label}</span><div className="flex shrink-0 gap-1"><button className="rounded-lg border border-white/10 bg-white/[.05] px-2 py-1 font-mono text-xs" onClick={()=>{setCapturing(item.id);setMessage('ترکیب دلخواه را فشار بده.')}} onKeyDown={event=>{if(capturing!==item.id)return;event.preventDefault();event.stopPropagation();if(event.key==='Escape'){setCapturing(null);return}const key=shortcutFromEvent(event);if(key)change(item.id,key)}}>{capturing===item.id?'…':values[item.id]||'تعریف نشده'}</button><button type="button" className="btn-icon h-8 w-8 text-dark-200 hover:bg-red-500/10 hover:text-red-300" title="پاک‌کردن میان‌بر" aria-label={`پاک‌کردن میان‌بر ${item.label}`} disabled={!values[item.id]} onClick={()=>change(item.id,'')}><X aria-hidden="true" className="h-4 w-4"/></button></div></div>)}</div></div>:null})}
    {message&&<p role="status" className="text-xs text-primary-200">{message}</p>}
  </section>;
}
