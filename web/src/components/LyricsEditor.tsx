import { toPersianDigits } from '../lib/uiText';
import { AutoTextarea } from './AutoTextarea';
import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, Mic2, Pause, Play, Timer } from 'lucide-react';
import { api, formatDuration, useCreateSTTJob, useSTTJobs, type AudioInfo, type TelegramFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import { alignWithTranscript } from '../lib/alignTranscript';
import { parseLines, stamp } from '../lib/timedText';

const LyricsSearch=lazy(()=>import('./LyricsSearch'));

type Playback={
    time:number; duration:number; playing:boolean;
    now:()=>number; toggle:()=>void; seek:(value:number)=>void;
};

function transcriptError(detail:unknown, status?:number) {
    const reason = typeof detail === 'string' ? detail.trim() : '';
    if (status===429 || /quota|rate.?limit/i.test(reason)) return 'سهمیهٔ تبدیل صدا به متن تمام شده یا تعداد درخواست‌ها زیاد است. کمی بعد دوباره تلاش کن.';
    if (/api.?key|کلید Gemini/i.test(reason)) return 'کلید جمنای در دسترس نیست یا اعتبار ندارد. در تنظیمات گفتار، کلید را بررسی کن.';
    if (status===403 || status===401) return 'برای تبدیل صدا به متن دسترسی لازم را نداری.';
    if (status===404) return 'فایل صوتی پیدا نشد. دسترسی به فایل را بررسی کن.';
    if (status===413) return 'حجم فایل برای تبدیل صدا به متن زیاد است.';
    if (/timeout|timed out/i.test(reason)) return 'پاسخ سرویس طول کشید. دوباره تلاش کن.';
    if (reason.length<=240 && /^[آ-ی]/.test(reason) && !/[a-z<>]/i.test(reason)) return toPersianDigits(reason);
    return 'تبدیل صدا به متن انجام نشد. اتصال اینترنت و تنظیمات سرویس گفتار را بررسی کن.';
}

function Transcript({file,draft,insert}:{file:TelegramFile;draft:string;insert:(text:string)=>void}){
    const create=useCreateSTTJob();
    const [lyricsMode,setLyricsMode]=useState(false);
    const jobs=useSTTJobs();
    const job=jobs.data?.find(entry=>entry.source_file_id===file.id&&entry.output_mode!=='save'&&
        (!create.data||entry.id===create.data.job_id));
    const aligned=useMemo(()=>alignWithTranscript(draft,job?.content,file.duration??undefined),[draft,job?.content,file.duration]);
    const running=job&&!['done','cancelled','error'].includes(job.state);
    const response=(create.error as {response?:{status?:number;data?:{detail?:unknown}}}|null)?.response;
    return <section className="space-y-2 border-b border-white/10 pb-3 text-xs leading-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="flex items-center gap-2 text-sm"><Mic2 size={17}/>رونوشت صدا</strong>
            {running?<span role="status">{toPersianDigits(job.message||'')} · {job.progress.toLocaleString('fa-IR')}٪</span>:
                <button type="button" className="btn-secondary min-h-11" disabled={create.isPending||jobs.isLoading}
                    onClick={()=>create.mutate({file_id:file.id,lyrics_mode:lyricsMode,title:('رونوشت '+file.file_name).slice(0,180),output_mode:'temporary'})}>
                    {create.isPending?'در حال ثبت…':'تبدیل گفتار به متن'}
                </button>}
        </div>
        {!file.is_hidden&&!!file.duration&&file.duration<=480&&<label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={lyricsMode} disabled={!!running||create.isPending}
            onChange={event=>setLyricsMode(event.target.checked)} className="h-5 w-5 accent-primary-500"/>تقویت صدای خواننده و درخواست زمان‌بندی سطرها</label>}
        {jobs.isError&&<button type="button" className="text-primary-200" onClick={()=>void jobs.refetch()}>دریافت وضعیت انجام نشد. تلاش دوباره</button>}
        {create.isError&&<p role="alert" className="text-red-300">{transcriptError(response?.data?.detail,response?.status)}</p>}
        {job?.state==='error'&&<p role="alert" className="text-red-300">{transcriptError(job.message)}</p>}
        {job?.state==='done'&&job.content&&<>
            <p dir="auto" className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded-xl bg-dark-800 p-2 [overflow-wrap:anywhere]">{job.content}</p>
            {aligned!==draft&&<button type="button" className="btn-secondary w-full" onClick={()=>insert(aligned)}>همگام‌سازی خودکار پیش‌نویس با رونوشت</button>}
            <button type="button" className="min-h-11 text-primary-200" onClick={()=>insert(job.content!)}>جایگزینی پیش‌نویس با رونوشت</button>
        </>}
        <p className="text-dark-300">تبدیل با سهمیهٔ گفتار به متن انجام می‌شود. رونوشت بعد از تأیید و ذخیره به همین صدا اضافه می‌شود.</p>
    </section>;
}

function TimingEditor({playback,text,change}:{playback:Playback;text:string;change:(text:string)=>void}){
    const lines=useMemo(()=>parseLines(text),[text]);
    const [next,setNext]=useState(0);
    const list=useRef<HTMLDivElement>(null);
    function mark(index:number){
        const time=playback.now();
        const rows=text.split(/\r?\n/);
        rows[index]=stamp(time)+lines[index].text;
        change(rows.join('\n'));
        const following=lines.findIndex((line,i)=>i>index&&line.text.trim());
        setNext(following);
        list.current?.children[following]?.scrollIntoView?.({block:'nearest'});
    }
    return <div className="space-y-2">
        <p className="text-xs leading-6 text-dark-300">وقتی هر سطر شروع شد روی آن بزن. برای اصلاح زمان، پخش را عقب ببر و دوباره همان سطر را بزن.</p>
        <div className="flex items-center gap-3">
            <button type="button" className="btn-icon" onClick={()=>playback.toggle()} aria-label={playback.playing?'مکث':'پخش'}>{playback.playing?<Pause/>:<Play/>}</button>
            <input type="range" aria-label="موقعیت پخش" className="min-w-0 flex-1 accent-primary-500" dir="ltr" min="0" max={playback.duration} step=".01"
                value={playback.time} onChange={event=>playback.seek(Number(event.target.value))}/>
            <bdi dir="ltr" className="text-xs tabular-nums">{formatDuration(playback.time)||'۰:۰۰'}</bdi>
        </div>
        <div ref={list} className="max-h-[32dvh] overflow-y-auto overscroll-contain">
            {lines.map((line,index)=><button key={index} type="button" disabled={!line.text.trim()}
                aria-current={next===index?'step':undefined} onClick={()=>mark(index)}
                className="flex min-h-11 w-full items-center gap-3 rounded-xl px-2 py-2 text-right text-sm aria-[current=step]:bg-primary-500/15 disabled:hidden">
                <bdi dir="ltr" className="shrink-0 text-xs tabular-nums text-primary-200">{line.time===null?'–':formatDuration(line.time)||'۰:۰۰'}</bdi>
                <bdi className="min-w-0 [overflow-wrap:anywhere]">{line.text}</bdi>
            </button>)}
        </div>
        <button type="button" className="min-h-11 text-xs text-dark-200" onClick={()=>{change(lines.map(line=>line.text).join('\n'));setNext(0)}}>پاک کردن زمان‌ها</button>
    </div>;
}

export default function LyricsEditor({file,info,onSaved,onCancel,playback,caption=file.description,startSearch=false}:{file:TelegramFile;startSearch?:boolean;caption?:string|null;info?:AudioInfo;onSaved?:()=>void;onCancel?:()=>void;playback?:Playback}){
    const [edited,setDraft]=useState<string|null>(null);
    const draft=edited??(playback?info?.lyrics||'':null);
    const [timing,setTiming]=useState(false);
    const [searching,setSearching]=useState(startSearch);
    const [transcribing,setTranscribing]=useState(false);
    const client=useQueryClient();
    const toast=useAppStore(state=>state.addToast);
    const picker=useRef<HTMLInputElement>(null);
    const [reading,setReading]=useState(false);
    async function importText(source:File){
        if(source.size>250_000){toast('حجم فایل متنی بیش از حد مجاز است.','error');return}
        setReading(true);
        try{
            const text=(await source.text()).trim();
            if(!text||text.includes('�')||text.includes('\0'))throw new Error();
            setDraft(text);
        }catch{toast('فایل خوانده نشد. متن را با کدگذاری UTF-8 ذخیره کن.','error')}
        finally{setReading(false)}
    }
    const save=useMutation({
        mutationFn:(lyrics:string|null)=>api.patch('/files/'+file.id,{lyrics}),
        onSuccess:async(_,lyrics)=>{
            const key=['audio-info',localStorage.getItem('komod-current-account'),file.user_id,file.id];
            await client.cancelQueries({queryKey:key});
            client.setQueriesData<AudioInfo>({queryKey:key},old=>({...old,source_url:undefined,artist:old?.artist||file.artist||null,lyrics,custom:Boolean(lyrics)}));
            void client.invalidateQueries({queryKey:key});
            toast(lyrics?'متن صدا ذخیره شد.':'متن دستی حذف شد.');
            setDraft(null);
            onSaved?.();
        },
    });
    if(draft===null)return <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm text-primary-200">
        <button type="button" className="flex min-h-11 items-center gap-2" onClick={()=>{save.reset();setTranscribing(false);setDraft(info?.lyrics||'')}}>
            <FileText size={17}/>{info?.lyrics?'ویرایش متن آهنگ':'افزودن متن آهنگ'}
        </button>
        <button type="button" className="flex min-h-11 items-center gap-2" onClick={()=>{save.reset();setTranscribing(true);setDraft(info?.lyrics||'')}}>
            <Mic2 size={17}/>رونوشت صدا
        </button>
    </div>;
    const tooLong=draft.trim().length>50000;
    return <form className="lyrics-editor space-y-3 py-3" onSubmit={e=>{e.preventDefault();if(!searching&&!tooLong)save.mutate(draft.trim()||null)}}>
        {!timing&&!file.is_hidden&&file.id>0&&<button type="button" className="btn-secondary min-h-11 w-full text-sm"
            aria-expanded={searching} onClick={()=>{setSearching(!searching);setTranscribing(false)}}>
            {searching?'بازگشت به ویرایش':'جست‌وجوی متن و تشخیص آهنگ'}</button>}
        {searching?<Suspense fallback={<p role="status">در حال آماده‌سازی جست‌وجو…</p>}>
            <LyricsSearch id={file.id} info={info} choose={text=>{setDraft(text);setSearching(false)}}/>
        </Suspense>:<>
        {!timing&&<div className="lyrics-actions grid grid-cols-2 gap-2 text-sm">
            <button type="button" aria-expanded={transcribing} className={`btn-secondary flex min-h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap ${transcribing?'app-control-selected':''}`}
                onClick={()=>setTranscribing(value=>!value)}><Mic2 size={16}/>رونوشت صدا</button>
            <input hidden ref={picker} type="file" accept=".txt,.lrc,text/plain" onChange={event=>{
                const source=event.target.files?.[0];
                event.target.value='';
                if(source)void importText(source);
            }}/>
            <button type="button" disabled={reading||save.isPending} className="btn-secondary min-h-11 flex-1 whitespace-nowrap" onClick={()=>picker.current?.click()}>ورود فایل TXT یا LRC</button>
            {caption?.trim()&&<button type="button" className="btn-secondary min-h-11 flex-1 whitespace-nowrap" disabled={reading||save.isPending} onClick={()=>setDraft(caption.trim())}>استفاده از کپشن</button>}
            {edited!==null&&<button type="button" className="min-h-11 flex-1 whitespace-nowrap text-primary-200" disabled={reading||save.isPending} onClick={()=>setDraft(info?.lyrics||'')}>بازگشت به متن اصلی</button>}
        </div>}
        {!timing&&transcribing&&<Transcript file={file} draft={draft} insert={setDraft}/>}
        {playback&&<button type="button" className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary-500/10 text-sm text-primary-200 disabled:opacity-50"
            disabled={!draft.trim()&&!timing} onClick={()=>setTiming(value=>!value)}>
            <Timer size={17}/>{timing?'بازگشت به ویرایش متن':'همگام‌سازی سطرها با پخش'}
        </button>}
        {timing&&playback?<TimingEditor playback={playback} text={draft} change={setDraft}/>:
            <label className="block text-sm">متن آهنگ
                <AutoTextarea dir={draft?"auto":"rtl"} className="input mt-2 block !min-h-[min(9rem,30dvh)] !max-h-[32dvh] w-full text-right text-base leading-8" rows={6}
                    disabled={reading||save.isPending} value={draft} onChange={e=>setDraft(e.target.value)} placeholder="هر بند را در یک خط بنویس…"/>
            </label>}
        {tooLong&&<p role="alert" className="text-xs text-red-300">متن با زمان‌ها باید حداکثر ۵۰٬۰۰۰ نویسه باشد.</p>}
        {info?.custom&&!draft.trim()&&<p className="text-xs leading-6">با حذف متن دستی، اگر فایل متن داخلی داشته باشد دوباره نمایش داده می‌شود.</p>}
        {save.isError&&<p role="alert" className="text-sm text-red-300">ذخیره نشد. اتصال و دسترسی را بررسی کن.</p>}
        <div className="flex gap-2">
            <button type="submit" className="btn-primary flex-1" disabled={reading||save.isPending||tooLong||(!draft.trim()&&!info?.custom)}>{draft.trim()||!info?.custom?'ذخیره متن':'حذف متن دستی'}</button>
            <button type="button" className="btn-secondary" disabled={save.isPending} onClick={()=>{setDraft(null);onCancel?.()}}>انصراف</button>
        </div>
        </>}
    </form>;
}
