import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Activity, AlertTriangle, FilePlus2, HardDrive, RefreshCw, Users } from 'lucide-react';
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
    const users=(data?.users||[]).filter(user=>`${user.name} ${user.telegram_id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
        .sort((a,b)=>(descending?-1:1)*(a[sort]-b[sort])||a.user_id-b.user_id);
    const totalAdded=data?.users.reduce((sum,user)=>sum+user.added_files,0)||0;
    const totalBytes=data?.users.reduce((sum,user)=>sum+user.added_bytes,0)||0;
    const totalJobs=daily.reduce((sum,day)=>sum+day.jobs,0);
    const errors=daily.reduce((sum,day)=>sum+day.errors,0);
    return <section className="rounded-3xl border border-white/[.08] bg-gradient-to-bl from-primary-500/[.08] via-dark-900/90 to-dark-950 p-4 shadow-xl sm:p-5">
        <div className="flex flex-wrap items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-500/15 text-primary-200">{people?<Users className="h-5 w-5"/>:<Activity className="h-5 w-5"/>}</span><div className="min-w-0 flex-1"><h2 className="font-bold">{people?'مصرف و دانلودهای کاربران':'روند استفاده از کمدها'}</h2><p className="mt-1 text-xs text-dark-400">{people?'حجم و تعداد فعلی کمد، همراه فعالیت در بازهٔ انتخابی':'فایل‌های افزوده‌شده و کارهای پردازشی در بازهٔ انتخابی'}</p></div><button type="button" className="btn-icon" disabled={isFetching||!validRange} onClick={()=>{void refetch();if(people)void queryClient.invalidateQueries({queryKey:['adminFileActivity']})}} aria-label="تازه‌سازی آمار" title="تازه‌سازی آمار"><RefreshCw className={`h-4 w-4 ${isFetching?'animate-spin':''}`}/></button></div>
        <div className="mt-4 flex gap-1.5 overflow-x-auto">{[1,7,30,90].map(value=><button type="button" key={value} onClick={()=>{setDays(value);setCustom(false)}} className={`min-h-10 shrink-0 rounded-xl px-2 text-xs ${!custom&&days===value?'app-control-selected':'bg-white/[.05] text-dark-300 hover:bg-white/[.09]'}`}>{value.toLocaleString('fa-IR')} روز</button>)}<button type="button" onClick={()=>setCustom(true)} className={`min-h-10 shrink-0 rounded-xl px-2 text-xs ${custom?'app-control-selected':'bg-white/[.05] text-dark-300 hover:bg-white/[.09]'}`}>بازهٔ دلخواه</button></div>
        {custom&&<div className="mt-3 flex flex-wrap items-end gap-3 text-xs"><label className="flex flex-col gap-1.5 text-dark-300">از تاریخ<input type="date" value={startDate} max={endDate||undefined} onChange={event=>setStartDate(event.target.value)} className="input min-h-10" aria-label="تاریخ شروع پایش"/></label><label className="flex flex-col gap-1.5 text-dark-300">تا تاریخ<input type="date" value={endDate} min={startDate||undefined} onChange={event=>setEndDate(event.target.value)} className="input min-h-10" aria-label="تاریخ پایان پایش"/></label>{!validRange&&<span className="pb-2 text-amber-300">بازه باید بین ۱ تا ۳۶۶ روز باشد.</span>}</div>}
        {isError&&<p className="mt-4 rounded-xl bg-red-500/10 p-3 text-sm text-red-200">دریافت آمار انجام نشد.</p>}
        {isLoading&&validRange?<div className="mt-4 h-48 animate-pulse rounded-2xl bg-white/[.04]"/>:data&&validRange&&<>
            {!people ? <>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4"><Metric icon={<FilePlus2/>} label="فایل افزوده‌شده" value={totalAdded.toLocaleString('fa-IR')}/><Metric icon={<HardDrive/>} label="حجم افزوده‌شده" value={formatFileSize(totalBytes)}/><Metric icon={<Activity/>} label="کارهای پردازشی" value={totalJobs.toLocaleString('fa-IR')}/><Metric icon={<AlertTriangle/>} label="کارهای ناموفق" value={errors.toLocaleString('fa-IR')} warning={errors>0}/></div>
            <div className="mt-4 rounded-2xl border border-white/[.06] bg-dark-950/45 p-4"><div className="flex items-center justify-between"><h3 className="text-sm font-bold">روند افزودن فایل</h3><span className="text-[10px] text-dark-500">هر ستون یک روز</span></div><div className="mt-4 overflow-x-auto"><div className={`flex h-36 items-end gap-1 ${daily.length>1?'min-w-[32rem]':''}`} role="img" aria-label="نمودار تعداد فایل افزوده شده در هر روز">{daily.map(day=><div key={day.date} className={`group relative flex h-full min-w-0 flex-1 flex-col justify-end ${daily.length===1?'max-w-20':''}`} title={`${new Date(`${day.date}T12:00:00Z`).toLocaleDateString('fa-IR')}: ${day.files.toLocaleString('fa-IR')} فایل، ${formatFileSize(day.bytes)}، ${day.errors.toLocaleString('fa-IR')} خطا`}><div className={`w-full rounded-t-md bg-gradient-to-t ${day.errors?'from-primary-600 to-amber-300':'from-primary-700 to-primary-300'} transition-all group-hover:brightness-125`} style={{height:`${Math.max(day.files?8:2,day.files/maxFiles*100)}%`}}/></div>)}</div><div className="mt-2 flex min-w-[32rem] justify-between text-[10px] text-dark-500"><span>{new Date(`${daily[0]?.date}T12:00:00Z`).toLocaleDateString('fa-IR')}</span><span>{new Date(`${daily[daily.length-1]?.date}T12:00:00Z`).toLocaleDateString('fa-IR')}</span></div></div></div>
            </> : <>
                <div className="mt-5 flex flex-wrap items-center gap-2">
                    <input type="search" value={query} onChange={event=>setQuery(event.target.value)} className="input min-w-0 flex-[1_1_12rem] text-sm" placeholder="نام یا شناسهٔ کاربر" aria-label="جست‌وجوی کاربر"/>
                    <div className="flex grow items-center gap-1 sm:grow-0" role="group" aria-label="مرتب‌سازی کاربران">
                        {sortOptions.map(([key,label])=><button key={key} type="button" aria-pressed={sort===key}
                            className={`flex min-h-11 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl px-2 text-xs ${sort===key?'app-control-selected':'text-dark-300 hover:bg-white/5'}`}
                            onClick={()=>{if(sort===key)setDescending(!descending);else{setSort(key);setDescending(true)}}}>
                            {label}{sort===key&&(descending?<ArrowDown size={14} aria-label="نزولی"/>:<ArrowUp size={14} aria-label="صعودی"/>)}
                        </button>)}
                    </div>
                </div>
                <p className="mt-3 text-xs leading-6 text-dark-400">هر فایل دریافتی از لینک یا درایو و هر بار دانلود روی دستگاه یا ذخیرهٔ آفلاین یک دانلود است. پخش آنلاین شمرده نمی‌شود.</p>
                <div className="mt-3 divide-y divide-white/10">
                    {users.map(user=><article key={user.user_id}>
                        <button type="button" aria-expanded={expanded===user.user_id} onClick={()=>setExpanded(expanded===user.user_id?null:user.user_id)}
                            className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl px-1 py-4 text-right hover:bg-white/[.04] sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:px-3">
                            <span className="min-w-0"><strong dir="auto" className="block truncate text-right text-sm">{user.name}</strong><bdi dir="ltr" className="text-xs text-dark-400">{user.telegram_id}</bdi></span>
                            <span className="col-span-2 row-start-2 grid grid-cols-3 gap-1 text-xs sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:w-80">
                                {sortOptions.map(([key,label])=><span key={key} className="text-dark-400">{label}<b className={`mt-1 block ${sort===key?'text-primary-200':'text-dark-100'}`}>{key==='current_bytes'?formatFileSize(user[key]):fa(user[key])}</b></span>)}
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
    const history=useQuery({
        queryKey:['adminFileActivity',user.user_id,start,end,offset],
        queryFn:async()=>(await api.get<{items:Entry[];has_more:boolean}>(`/admin/analytics/users/${user.user_id}`,{params:{start_date:start,end_date:end,offset}})).data,
    });
    return <div className="space-y-3 rounded-xl bg-dark-950/50 p-3 text-xs leading-6">
        <p>افزوده‌های این بازه • {fa(user.added_files)} فایل، {formatFileSize(user.added_bytes)} · {fa(user.failed_jobs)} خطای پردازش</p>
        {([[user.sources,sources,'مبدأ و مقصد'],[user.file_types,fileTypeNames,'نوع فایل‌های افزوده'],[user.features,featureNames,'استفاده از امکانات']] as const).map(([counts,names,label])=>
            Object.keys(counts||{}).length>0&&<div key={label} className="flex flex-wrap items-center gap-1.5">
                <span className="ml-1 text-dark-400">{label}</span>
                {Object.entries(counts).sort((a,b)=>b[1]-a[1]).map(([key,count])=><span key={key} className="rounded-lg bg-primary-500/10 px-2 text-primary-200">{names[key]||key} · {fa(count)}</span>)}
            </div>)}
        {user.sources?.unknown>0&&<p className="text-dark-300">برای فایل‌های قدیمی فقط افزودن به کمد ثبت شده است. دانلودهای قبلی در آمار نیستند.</p>}
        <h3 className="pt-2 font-bold">تاریخچهٔ فایل‌ها</h3>
        {history.isLoading&&<p role="status">در حال دریافت تاریخچه…</p>}
        {history.isError&&<button onClick={()=>void history.refetch()} className="text-red-300">دریافت تاریخچه ناموفق بود. تلاش دوباره</button>}
        {history.data&&!history.data.items.length&&<p className="text-dark-400">در این بازه فایلی ثبت نشده است.</p>}
        <ol className="divide-y divide-white/[.07]">{history.data?.items.map(item=><li key={item.id} className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3"><strong className="text-primary-200">{actions[item.kind]} · {sources[item.source]||item.source}</strong>
                <time dateTime={item.created_at} className="text-dark-300">{formatPersianDate(item.created_at)}</time></div>
            <div className="flex flex-wrap gap-x-3"><bdi className="min-w-0 flex-[1_1_10rem] truncate text-right" title={item.name||undefined}>{item.name||fileTypeNames[item.file_type]||'فایل'}</bdi>
                <span>{formatFileSize(item.bytes)}</span><span className="text-dark-300">{item.storage==='public'?'کانال عمومی':item.storage==='group'?'کمد گروه':'فضای شخصی'}</span></div>
        </li>)}</ol>
        {(offset>0||history.data?.has_more)&&<div className="flex justify-between">
            <button className="btn-secondary p-2" disabled={!offset} onClick={()=>setOffset(offset-30)}>جدیدتر</button>
            <button className="btn-secondary p-2" disabled={!history.data?.has_more} onClick={()=>setOffset(offset+30)}>قدیمی‌تر</button>
        </div>}
    </div>;
}
