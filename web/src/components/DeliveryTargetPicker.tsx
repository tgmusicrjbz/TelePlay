import { useEffect, useState } from 'react';
import { Megaphone, Search, User, Users } from 'lucide-react';
import { api } from '../lib/api';

type Destination = {id:number; name:string; chat_id:number; chat_type:string; is_default:boolean; enabled:boolean};
type Props = {
    value:number[];
    onChange:(ids:number[])=>void;
    destinations?:Destination[];
    onReady?:(ready:boolean)=>void;
};

export default function DeliveryTargetPicker({value,onChange,destinations,onReady}:Props) {
    const [loaded,setLoaded] = useState<Destination[]>();
    const [failed,setFailed] = useState(false);
    const [retry,setRetry] = useState(0);
    const [query,setQuery] = useState('');
    useEffect(()=>{
        if(destinations)return;
        let active=true;
        setFailed(false);
        void api.get<Destination[]>('/delivery/destinations').then(({data})=>{
            if(active)setLoaded(data);
        }).catch(()=>{if(active)setFailed(true)});
        return ()=>{active=false};
    },[destinations,retry]);
    const items=(destinations || loaded || []).filter(item=>item.enabled);
    const selected=items.filter(item=>value.includes(item.id));
    const fallback=items.find(item=>item.is_default);
    const ready=!!(destinations || loaded) && selected.length===value.length;
    useEffect(()=>{onReady?.(ready); return ()=>onReady?.(false)},[onReady,ready]);
    const term=query.trim().toLowerCase();
    const visible=items.filter(item=>item.name.toLowerCase().includes(term)||String(item.chat_id).includes(term));
    if(failed)return <button className="btn-secondary mt-3 w-full text-xs" type="button" onClick={()=>setRetry(retry+1)}>دریافت مقصدها ناموفق بود. تلاش دوباره</button>;
    if(!destinations&&!loaded)return <p className="mt-4 text-xs text-dark-300">در حال دریافت مقصدها…</p>;
    return <fieldset className="mt-4 min-w-0 text-xs">
        <legend className="mb-2 font-bold">ارسال به تلگرام</legend>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-primary-500/10 px-3 py-2 leading-6 text-primary-200">
            <span className="min-w-0 flex-1 break-words" aria-live="polite">{!ready?'یک مقصد دیگر در دسترس نیست. انتخاب را پاک کن.':
                selected.length?selected.length.toLocaleString('fa-IR')+' مقصد · '+selected.map(item=>item.name).join('، '):
                fallback?'پیش‌فرض · '+fallback.name:'گفت‌وگوی خودم با ربات'}</span>
            {!!value.length&&<button type="button" className="min-h-8 px-1 underline" onClick={()=>onChange([])}>بازنشانی</button>}
        </div>
        {items.length>4&&<label className="relative mt-2 block">
            <Search className="absolute right-3 top-3 text-dark-400" size={16}/>
            <input type="search" aria-label="جست‌وجوی مقصد" placeholder="نام یا شناسهٔ مقصد" className="input w-full !pr-9" value={query} onChange={event=>setQuery(event.target.value)}/>
        </label>}
        <div className="mt-2 max-h-[32dvh] divide-y divide-white/[.06] overflow-y-auto overscroll-contain">
            {visible.map(item=>{
                const checked=value.includes(item.id);
                const Icon=item.chat_type==='channel'?Megaphone:item.chat_type==='private'?User:Users;
                return <label key={item.id} className={'flex min-h-14 cursor-pointer items-center gap-3 px-2 '+(checked?'bg-primary-500/10':'hover:bg-white/[.04]')}>
                    <Icon size={17} className="shrink-0 text-dark-300"/>
                    <span className="min-w-0 flex-1">
                        <bdi className="block truncate text-right font-semibold">{item.name}</bdi>
                        <span className="mt-1 block text-[11px] text-dark-400">{item.chat_type==='channel'?'کانال':item.chat_type==='private'?'شخص':'گروه'} · <bdi dir="ltr">{item.chat_id}</bdi></span>
                    </span>
                    {item.is_default&&<span className="text-primary-300">پیش‌فرض</span>}
                    <input type="checkbox" aria-label={item.name} checked={checked} disabled={!checked&&value.length>=20}
                        onChange={()=>onChange(checked?value.filter(id=>id!==item.id):[...value,item.id])}
                        className="h-4 w-4 shrink-0 accent-primary-500"/>
                </label>;
            })}
            {!visible.length&&<p className="py-3 text-dark-400">{items.length?'مقصدی پیدا نشد.':'برای افزودن گروه یا کانال، «مقصدهای ارسال» را در تنظیمات باز کن.'}</p>}
        </div>
    </fieldset>;
}
