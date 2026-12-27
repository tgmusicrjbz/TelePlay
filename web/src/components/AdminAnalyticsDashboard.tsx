import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import CustomSelect from './CustomSelect';
import { CalendarDays, Search, ArrowDown, ArrowUp, ChevronDown, Activity, AlertTriangle, FilePlus2, HardDrive, RefreshCw, Users } from 'lucide-react';
import { api, formatFileSize, formatPersianDate } from '../lib/api';

type Day = { date:string; files:number; bytes:number; jobs:number; errors:number };
type Person = { user_id:number; name:string; telegram_id:number; current_files:number; current_bytes:number; added_files:number; added_bytes:number; file_types:Record<string,number>; features:Record<string,number>; downloads:number; sources:Record<string,number>; failed_jobs:number };
type Analytics = { days:number; start_date:string; end_date:string; daily:Day[]; users:Person[] };
const featureNames:Record<string,string> = { link:'دریافت از لینک', drive:'گوگل درایو', tts:'تبدیل متن به گفتار', stt:'تبدیل گفتار به متن', telegram_file_link:'لینک فایل تلگرام', drive_export:'ارسال به درایو', folder_created:'ساخت کشو', playlist_created:'ساخت پلی‌لیست', pack_created:'ساخت جعبه', monitor_created:'ساخت پایش', room_created:'ساخت هم‌پخش', login_success:'ورود', public_view:'بازدید از پیوندهای عمومی کاربر', public_link_created:'ساخت پیوند عمومی', workspace_grant_updated:'اشتراک‌گذاری کمد' };
const fileTypeNames:Record<string,string> = { video:'ویدیو', audio:'صوت', image:'تصویر', document:'سند', text:'متن' };
const utcDate=(offset=0)=>{const date=new Date();date.setUTCDate(date.getUTCDate()+offset);return date.toISOString().slice(0,10)};

export default function AdminAnalyticsDashboard({people=false}:{people?:boolean}) {
    const queryClient=useQueryClient();
    const [days,setDays]=useState(30);
    const [custom,setCustom]=useState(false);
    const [startDate,setStartDate]=useState(()=>utcDate(-29));
    const [endDate,setEndDate]=useState(()=>utcDate());
    const [query,setQuery]=useState('');
    const [sort,setSort]=useState<Sort>('current_bytes');
    const [descending,setDescending]=useState(true);
    const [expanded,setExpanded]=useState<number|null>(null);
    const validRange=!custom||(Boolean(startDate&&endDate)&&startDate<=endDate&&(Date.parse(endDate)-Date.parse(startDate))/86400000<366);
    const { data, isLoading, isFetching, refetch, isError } = useQuery({queryKey:['adminAnalytics',custom,days,startDate,endDate],queryFn:async()=>(await api.get<Analytics>('/admin/analytics',{params:custom?{start_date:startDate,end_date:endDate}:{days}})).data,enabled:validRange,staleTime:60_000});
    const daily=useMemo(()=>{if(!data)return [];const byDate=new Map(data.daily.map(item=>[item.date,item]));return Array.from({length:data.days},(_,index)=>{const date=new Date(`${data.start_date}T00:00:00Z`);date.setUTCDate(date.getUTCDate()+index);const key=date.toISOString().slice(0,10);return byDate.get(key)||{date:key,files:0,bytes:0,jobs:0,errors:0}})},[data]);
    const maxFiles=Math.max(1,...daily.map(day=>day.files));
    const users=(data?.users||[]).filter(user=>`${user.name} ${user.telegram_id}`.toLocaleLowerCase().includes(query.trim().replace(/[۰-۹]/g,d=>String(d.charCodeAt(0)-1776)).toLocaleLowerCase()))
        .sort((a,b)=>(descending?-1:1)*(a[sort]-b[sort])||a.user_id-b.user_id);
    const totalAdded=data?.users.reduce((sum,user)=>sum+user.added_files,0)||0;
    const totalBytes=data?.users.reduce((sum,user)=>sum+user.added_bytes,0)||0;
    const totalJobs=daily.reduce((sum,day)=>sum+day.jobs,0);
    const errors=daily.reduce((sum,day)=>sum+day.errors,0);
    return <section className="min-w-0 rounded-2xl border border-white/[.08] bg-dark-900/70 p-3 sm:p-5">
        <header className="flex items-center gap-2">
            <span className="hidden h-10 w-10 items-center justify-center rounded-xl bg-primary-500/10 text-primary-300 sm:flex">
                {people?<Users size={20}/>:<Activity size={20}/>}
            </span>
            <div className="min-w-0 flex-1">
                <h2 className="text-sm font-bold sm:text-base">{people?'مصرف و دانلودهای کاربران':'روند استفاده از کمدها'}</h2>
                {!people&&<p className="mt-1 text-xs text-dark-400">فایل‌های افزوده‌شده و کارهای پردازشی در بازهٔ انتخابی</p>}
            </div>
            <button type="button" className="btn-icon h-11 w-11" disabled={isFetching||!validRange}
                onClick={()=>{void refetch();if(people)void queryClient.invalidateQueries({queryKey:['adminFileActivity']})}}
                aria-label="تازه‌سازی آمار" title="تازه‌سازی آمار"><RefreshCw className={`h-4 w-4 ${isFetching?'animate-spin':''}`}/></button>
        </header>
        {people&&<details className="text-xs leading-6 text-dark-400">
            <summary className="cursor-pointer">دانلودها چطور شمرده می‌شوند؟</summary>
            <p className="py-2">حجم و تعداد فایل‌ها وضعیت فعلی کمد را نشان می‌دهند. در بازهٔ انتخابی، دریافت از لینک یا درایو، دانلود روی دستگاه و ذخیرهٔ آفلاین شمرده می‌شوند. پخش آنلاین در این آمار نمی‌آید.</p>
        </details>}
        <div className="mt-3 grid grid-cols-[repeat(4,minmax(0,1fr))_2.75rem] gap-0.5 rounded-xl bg-dark-950/60 p-1 sm:max-w-md" role="group" aria-label="بازهٔ گزارش">
            {[1,7,30,90].map(value=><button type="button" key={value} aria-pressed={!custom&&days===value} onClick={()=>{setDays(value);setCustom(false)}}
                className={`min-h-11 rounded-lg text-xs ${!custom&&days===value?'app-control-selected':'text-dark-300 hover:bg-white/5'}`}>
                {value===1?'امروز':`${fa(value)} روز`}
            </button>)}
            <button type="button" aria-label="بازهٔ دلخواه" title="بازهٔ دلخواه" aria-pressed={custom} onClick={()=>setCustom(true)}
                className={`flex min-h-11 items-center justify-center rounded-lg ${custom?'app-control-selected':'text-dark-300 hover:bg-white/5'}`}><CalendarDays size={17}/></button>
        </div>
        {custom&&<div className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 text-dark-300">از تاریخ<input type="date" value={startDate} max={endDate||undefined} onChange={event=>setStartDate(event.target.value)} className="input min-h-11 w-full min-w-0" aria-label="تاریخ شروع پایش"/></label>
            <label className="grid min-w-0 gap-1 text-dark-300">تا تاریخ<input type="date" value={endDate} min={startDate||undefined} onChange={event=>setEndDate(event.target.value)} className="input min-h-11 w-full min-w-0" aria-label="تاریخ پایان پایش"/></label>
            {!validRange&&<span role="alert" className="text-amber-300 sm:col-span-2">بازه باید بین ۱ تا ۳۶۶ روز باشد.</span>}
        </div>}
        {isError&&<p className="mt-4 rounded-xl bg-red-500/10 p-3 text-sm text-red-200">دریافت آمار انجام نشد.</p>}
        {isLoading&&validRange?<div className="mt-4 h-48 animate-pulse rounded-2xl bg-white/[.04]"/>:data&&validRange&&<>
            {!people ? <>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4"><Metric icon={<FilePlus2/>} label="فایل افزوده‌شده" value={totalAdded.toLocaleString('fa-IR')}/><Metric icon={<HardDrive/>} label="حجم افزوده‌شده" value={formatFileSize(totalBytes)}/><Metric icon={<Activity/>} label="کارهای پردازشی" value={totalJobs.toLocaleString('fa-IR')}/><Metric icon={<AlertTriangle/>} label="کارهای ناموفق" value={errors.toLocaleString('fa-IR')} warning={errors>0}/></div>
            <div className="mt-4 rounded-2xl border border-white/[.06] bg-dark-950/45 p-4"><div className="flex items-center justify-between"><h3 className="text-sm font-bold">روند افزودن فایل</h3><span className="text-[10px] text-dark-500">هر ستون یک روز</span></div><div className="mt-4 overflow-x-auto"><div className={`flex h-36 items-end gap-1 ${daily.length>1?'min-w-[32rem]':''}`} role="img" aria-label="نمودار تعداد فایل افزوده شده در هر روز">{daily.map(day=><div key={day.date} className={`group relative flex h-full min-w-0 flex-1 flex-col justify-end ${daily.length===1?'max-w-20':''}`} title={`${new Date(`${day.date}T12:00:00Z`).toLocaleDateString('fa-IR')}: ${day.files.toLocaleString('fa-IR')} فایل، ${formatFileSize(day.bytes)}، ${day.errors.toLocaleString('fa-IR')} خطا`}><div className={`w-full rounded-t-md bg-gradient-to-t ${day.errors?'from-primary-600 to-amber-300':'from-primary-700 to-primary-300'} transition-all group-hover:brightness-125`} style={{height:`${Math.max(day.files?8:2,day.files/maxFiles*100)}%`}}/></div>)}</div><div className="mt-2 flex min-w-[32rem] justify-between text-[10px] text-dark-500"><span>{new Date(`${daily[0]?.date}T12:00:00Z`).toLocaleDateString('fa-IR')}</span><span>{new Date(`${daily[daily.length-1]?.date}T12:00:00Z`).toLocaleDateString('fa-IR')}</span></div></div></div>
            </> : <>
                <div className="mt-4 grid gap-2 border-t border-white/10 pt-4 lg:grid-cols-2">
                    <div className="relative min-w-0">
                        <Search size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-dark-400"/>
                        <input type="search" value={query} onChange={event=>setQuery(event.target.value)} className="input h-11 w-full min-w-0 !pr-10 text-sm" placeholder="نام یا شناسهٔ کاربر" aria-label="جست‌وجوی کاربر"/>
                    </div>
                    <div className="flex min-w-0 items-center gap-2" role="group" aria-label="مرتب‌سازی کاربران">
                        <span className="shrink-0 text-xs text-dark-400">ترتیب</span>
                        <CustomSelect<Sort> className="min-w-0 flex-1" value={sort} ariaLabel="مرتب‌سازی بر اساس"
                            options={sortOptions.map(([value,label])=>({value,label}))} onChange={key=>{setSort(key);setDescending(true)}}/>
                        <button type="button" aria-label={descending?'مرتب‌سازی صعودی':'مرتب‌سازی نزولی'} title={descending?'مرتب‌سازی صعودی':'مرتب‌سازی نزولی'}
                            className="btn-icon h-11 w-11 shrink-0 border border-white/10 text-primary-300" onClick={()=>setDescending(!descending)}>
                            {descending?<ArrowDown size={18}/>:<ArrowUp size={18}/>}
                        </button>
                    </div>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-1 text-xs text-dark-400">
                    <span>{fa(users.length)} کاربر</span><span>دانلود در {fa(data.days)} روز</span>
                </div>
                <div className="mt-2 space-y-2">
                    {users.map(user=><article key={user.user_id} className="min-w-0 rounded-2xl border border-white/10 bg-dark-950/25 px-2.5 sm:px-3">
                        <button type="button" aria-expanded={expanded===user.user_id} onClick={()=>setExpanded(expanded===user.user_id?null:user.user_id)}
                            className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl py-3 text-right hover:bg-white/[.04] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.65fr)_auto] lg:px-0">
                            <span className="min-w-0">
                                <strong dir="auto" className="block truncate text-right text-sm" title={user.name}>{user.name}</strong>
                                <bdi dir="ltr" className="block truncate text-right text-xs text-dark-400">{user.telegram_id}</bdi>
                            </span>
                            <span className="col-span-2 row-start-2 grid grid-cols-[1.45fr_1fr_1fr] rounded-xl bg-dark-950/50 text-center text-xs lg:col-span-1 lg:col-start-2 lg:row-start-1">
                                {sortOptions.map(([key,label])=><span key={key} className={`min-w-0 rounded-xl px-1 py-2 ${sort===key?'bg-primary-500/10 text-primary-200':'text-dark-300'}`}>
                                    {key==='current_bytes'?'حجم فعلی':key==='current_files'?'فایل‌ها':label}
                                    <b className="mt-1 block tabular-nums leading-5 [overflow-wrap:anywhere]">{key==='current_bytes'?formatFileSize(user[key]).replace('\u00a0',' '):fa(user[key])}</b>
                                </span>)}
                            </span>
                            <ChevronDown size={17} className={expanded===user.user_id?'rotate-180 text-primary-300':'text-dark-400'}/>
                        </button>
                        {expanded===user.user_id&&<UserHistory key={data.start_date+data.end_date} user={user} start={data.start_date} end={data.end_date}/>}
                    </article>)}
                    {!users.length&&<p className="py-6 text-center text-sm text-dark-400">کاربری پیدا نشد.</p>}
                </div>
            </>}
        </>}
    </section>;
}

function Metric({icon,label,value,warning=false}:{icon:ReactNode;label:string;value:string;warning?:boolean}){return <div className={`rounded-2xl border p-3 ${warning?'border-amber-400/15 bg-amber-500/[.06]':'border-white/[.05] bg-dark-800/50'}`}><span className={`[&>svg]:h-4 [&>svg]:w-4 ${warning?'text-amber-300':'text-primary-300'}`}>{icon}</span><strong className="mt-3 block text-lg">{value}</strong><span className="text-[11px] text-dark-400">{label}</span></div>}

const sortOptions = [['current_bytes','حجم فایل‌ها'],['current_files','تعداد فایل‌ها'],['downloads','دانلودها']] as const;
type Sort = typeof sortOptions[number][0];
const fa = (value:number) => value.toLocaleString('fa-IR');
const sources: Record<string,string> = {
    youtube:'یوتیوب', instagram:'اینستاگرام', pinterest:'پینترست', castbox:'کست‌باکس', generic:'وب',
    telegram:'ربات تلگرام', channel:'کانال تلگرام', drive:'گوگل درایو', upload:'آپلود', studio:'استودیوی رسانه', tts:'متن به گفتار',
    stt:'گفتار به متن', device:'کمد به دستگاه', offline:'ذخیرهٔ آفلاین', unknown:'منبع نامشخص',
};
const actions = {add:'افزودن', import:'دانلود و افزودن', delivery:'دانلود برای تلگرام', download:'دانلود'};
type Entry = {id:number; name:string|null; file_type:string; bytes:number; created_at:string; kind:keyof typeof actions; source:string; storage:'public'|'personal'|'group'};

function UserHistory({user,start,end}:{user:Person;start:string;end:string}) {
    const [offset,setOffset] = useState(0);
    const [showFiles,setShowFiles]=useState(false);
    const history=useQuery({
        enabled:showFiles,
        queryKey:['adminFileActivity',user.user_id,start,end,offset],
        queryFn:async()=>(await api.get<{items:Entry[];has_more:boolean}>(`/admin/analytics/users/${user.user_id}`,{params:{start_date:start,end_date:end,offset}})).data,
    });
    return <div className="mb-4 min-w-0 text-xs leading-6">
        <div role="group" aria-label="جزئیات کاربر" className="mb-3 grid grid-cols-2 border-b border-white/10">
            {['خلاصهٔ مصرف','تاریخچهٔ فایل‌ها'].map((label,index)=><button key={label} type="button" aria-pressed={showFiles===Boolean(index)}
                onClick={()=>setShowFiles(Boolean(index))} className={`min-h-11 border-b-2 ${showFiles===Boolean(index)?'border-primary-400 font-bold text-primary-200':'border-transparent text-dark-400'}`}>{label}</button>)}
        </div>
        {!showFiles?<div className="space-y-4">
            <dl className="grid gap-1 px-1">
                <div className="flex justify-between gap-3"><dt className="text-dark-400">فایل‌های افزوده‌شده</dt><dd>{fa(user.added_files)}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-dark-400">حجم افزوده‌شده</dt><dd>{formatFileSize(user.added_bytes)}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-dark-400">خطای پردازش</dt><dd className={user.failed_jobs?'text-red-300':''}>{fa(user.failed_jobs)}</dd></div>
            </dl>
            <div className="grid items-start gap-4 lg:grid-cols-3">
                <UsageGroup counts={user.sources} names={sources} label="مبدأ و مقصد"/>
                <UsageGroup counts={user.file_types} names={fileTypeNames} label="نوع فایل‌های افزوده"/>
                <UsageGroup counts={user.features} names={featureNames} label="استفاده از امکانات"/>
            </div>
            {user.sources?.unknown>0&&<p className="text-dark-300">برای فایل‌های قدیمی فقط افزودن به کمد ثبت شده است. دانلودهای قبلی در آمار نیستند.</p>}
        </div>:<>
        {history.isLoading&&<p role="status">در حال دریافت تاریخچه…</p>}
        {history.isError&&<button onClick={()=>void history.refetch()} className="text-red-300">دریافت تاریخچه ناموفق بود. تلاش دوباره</button>}
        {history.data&&!history.data.items.length&&<p className="text-dark-400">در این بازه فایلی ثبت نشده است.</p>}
        <ol className="divide-y divide-white/10">{history.data?.items.map(item=><li key={item.id} className="space-y-1 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-2">
                <strong className="text-primary-200">{actions[item.kind]} · {sources[item.source]||item.source}</strong>
                <time dateTime={item.created_at} className="text-dark-400">{formatPersianDate(item.created_at)}</time>
            </div>
            <bdi dir="auto" className="block text-start text-sm leading-6 [overflow-wrap:anywhere]">{item.name||fileTypeNames[item.file_type]||'فایل'}</bdi>
            <div className="flex flex-wrap justify-between gap-x-2 text-dark-400">
                <span>{item.storage==='public'?'کانال عمومی':item.storage==='group'?'کمد گروه':'فضای شخصی'}</span><span>{formatFileSize(item.bytes)}</span>
            </div>
        </li>)}</ol>
        {(offset>0||history.data?.has_more)&&<div className="flex justify-between">
            <button className="btn-secondary p-2" disabled={!offset} onClick={()=>setOffset(offset-30)}>جدیدتر</button>
            <button className="btn-secondary p-2" disabled={!history.data?.has_more} onClick={()=>setOffset(offset+30)}>قدیمی‌تر</button>
        </div>}
        </>}
    </div>;
}

function UsageGroup({counts,names,label}:{counts:Record<string,number>;names:Record<string,string>;label:string}) {
    const entries=Object.entries(counts||{}).sort((a,b)=>b[1]-a[1]);
    if(!entries.length)return null;
    const total=entries.reduce((sum,[,n])=>sum+n,0);
    return <section className="min-w-0">
        <h3 className="mb-2 font-bold">{label}</h3>
        <dl className="space-y-2">
            {entries.map(([key,count])=><div key={key} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2">
                <dt className="text-dark-300 [overflow-wrap:anywhere]">{names[key]||key}</dt>
                <dd className="tabular-nums">{fa(count)}</dd>
                <dd aria-hidden className="col-span-2 h-1 overflow-hidden rounded-full bg-dark-700/50">
                    <div className="h-full rounded-full bg-primary-400" style={{width:`${total?100*count/total:0}%`}}/>
                </dd>
            </div>)}
        </dl>
    </section>;
}
