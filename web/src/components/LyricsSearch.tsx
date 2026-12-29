import { useEffect, useRef, useState } from 'react';
import { AudioLines, Search } from 'lucide-react';
import { api, type AudioInfo } from '../lib/api';

type Track = {artist:string; title:string};
type Candidate = Track & {lyrics:string; url?:string; source:keyof typeof labels};
type Result = {tracks:Track[]; matches:Candidate[]; partial:boolean};
type Mode = 'recognize'|'search'|'kashoob';
const labels = {lrclib:'LRCLIB', library:'کمد من', kashoob:'کاشوب', musictag:'موزیک‌تگ', songday:'ترانه روز'};

export default function LyricsSearch({id,info,choose}:{id:number;info?:AudioInfo;choose:(text:string)=>void}){
    const [artist,setArtist]=useState(info?.artist||'');
    const [title,setTitle]=useState('');
    const [keys,setKeys]=useState(false);
    const [busy,setBusy]=useState<Mode>();
    const [result,setResult]=useState<Result>();
    const [error,setError]=useState('');
    const controller=useRef<AbortController>();
    const userKey=useRef<HTMLInputElement>(null);
    const appKey=useRef<HTMLInputElement>(null);

    useEffect(()=>()=>controller.current?.abort(),[]);
    async function search(mode:Mode, track?:Track){
        if(busy)return;
        setBusy(mode);
        setError('');
        setResult(undefined);
        const cancel=new AbortController();
        controller.current=cancel;
        const input=track??(title.trim()||artist.trim()!==(info?.artist||'')?{artist:artist.trim(),title:title.trim()}:{});
        try{
            const keys=mode==='recognize'?{user_key:userKey.current?.value.trim(),app_key:appKey.current?.value.trim()}:undefined;
            const {data}=await api.post<Result>('/stream/'+id+'/lyrics-search',{mode,...input,...keys},
                {signal:cancel.signal,timeout:mode==='recognize'?75000:48000});
            if(cancel.signal.aborted)return;
            setResult(data);
            if(data.tracks.length){
                setArtist(data.tracks[0].artist);
                setTitle(data.tracks[0].title);
            }
            setKeys(false);
        }catch(reason){
            if(cancel.signal.aborted)return;
            const detail=(reason as {response?:{data?:{detail?:unknown}}}).response?.data?.detail;
            setError(typeof detail==='string'?detail:'جست‌وجو کامل نشد. دوباره تلاش کن.');
        }finally{
            if(!cancel.signal.aborted)setBusy(undefined);
        }
    }

    return <section className="space-y-3 border-y border-white/10 py-3 text-sm leading-6" aria-label="جست‌وجوی متن آهنگ">
        <p className="text-dark-300">برای جست‌وجو در منابع فارسی و LRCLIB، عنوان را خالی بگذار تا مشخصات فایل بررسی شود یا نام‌ها را به فارسی یا فینگلیش بنویس.</p>
        <div className="grid grid-cols-2 gap-2">
            <label>عنوان آهنگ<input dir="auto" className="input mt-1 w-full text-right" maxLength={180} value={title} onChange={event=>setTitle(event.target.value)} placeholder="تشخیص خودکار" onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void search('search')}}}/></label>
            <label>خواننده<input dir="auto" className="input mt-1 w-full text-right" maxLength={180} value={artist} onChange={event=>setArtist(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void search('search')}}}/></label>
        </div>
        <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary flex min-h-11 flex-1 items-center justify-center gap-2" disabled={!!busy} onClick={()=>void search('search')}><Search size={16}/>جست‌وجو</button>
            {info?.can_attach_kashoob&&<button type="button" className="btn-secondary min-h-11" disabled={!!busy} onClick={()=>void search('kashoob')}>کاشوب</button>}
            <button type="button" className="btn-secondary flex min-h-11 items-center gap-1" aria-expanded={keys} disabled={!!busy} onClick={()=>setKeys(!keys)}><AudioLines size={16}/>تشخیص از صدا</button>
        </div>
        {keys&&<div className="space-y-2 rounded-xl bg-primary-500/10 p-3">
            <p>فقط اثر انگشت و مدت آهنگ به AcoustID فرستاده می‌شود. کلیدها در کمد ذخیره نمی‌شوند.</p>
            {!info?.acoustid_configured&&<label className="block"><a target="_blank" rel="noopener noreferrer" href="https://acoustid.org/new-application" className="text-primary-200 underline">کلید برنامهٔ AcoustID</a>
                <input ref={appKey} type="password" autoComplete="off" dir="ltr" maxLength={128} className="input mt-1 w-full" onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}/></label>}
            <label className="block"><a target="_blank" rel="noopener noreferrer" href="https://acoustid.org/api-key" className="text-primary-200 underline">کلید شخصی AcoustID</a>
                <input ref={userKey} type="password" autoComplete="off" dir="ltr" maxLength={128} className="input mt-1 w-full" onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}/></label>
            <button type="button" className="btn-primary min-h-11 w-full" disabled={!!busy} onClick={()=>void search('recognize')}>شناسایی و جست‌وجوی متن</button>
        </div>}
        {busy&&<p role="status">{busy==='recognize'?'در حال شناسایی آهنگ از روی صدا…':'در حال بررسی متن‌های مشابه…'}</p>}
        {error&&<p role="alert" className="text-red-300">{error}</p>}
        {result&&<>
            {result.tracks.length>1&&result.tracks.map((track,i)=><button type="button" key={i} className="btn-secondary min-h-11 w-full" onClick={()=>void search('search',track)}>{track.artist} · {track.title}</button>)}
            {!result.matches.length&&<p role="status">{result.partial?'منبع متن در دسترس نبود. دوباره تلاش کن.':result.tracks.length?'متن منطبقی پیدا نشد. املای دیگری را امتحان کن یا رونوشت صدا بگیر.':'آهنگ شناسایی نشد. عنوان را وارد کن.'}</p>}
            {result.matches.map((item,index)=><details key={index} className="rounded-xl border border-white/10 p-3" open={result.matches.length===1}>
                <summary className="min-h-11 cursor-pointer [overflow-wrap:anywhere]"><bdi>{item.artist}</bdi> · <bdi>{item.title}</bdi>
                    <span className="block text-xs text-dark-300">{labels[item.source]}</span>
                </summary>
                <p dir="auto" className="my-2 max-h-40 overflow-y-auto whitespace-pre-wrap text-right [overflow-wrap:anywhere]">{item.lyrics}</p>
                <button type="button" className="btn-secondary min-h-11 w-full" onClick={()=>choose(item.lyrics)}>انتقال به پیش‌نویس</button>
            </details>)}
        </>}
    </section>;
}
