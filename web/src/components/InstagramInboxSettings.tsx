import { Check, CheckCircle2 } from './Checks';
import { CalendarDays, ChevronDown, Copy, Instagram, KeyRound, Link2, Loader2, MapPin, MessageCircleMore, RefreshCcw, RefreshCw, Save, Settings2, UserRound, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { AdminUser, InstagramInboxSender, formatPersianDate, useAdminUsers, useInstagramInboxSenders, useInstagramInboxStatus, useRefreshInstagramToken, useResetInstagramDailyUsage, useRetryInstagramPairingMessage, useUpdateInstagramDefaults, useUpdateInstagramInboxSender } from '../lib/api';
import { useAppStore } from '../lib/store';
import CustomSelect from './CustomSelect';

function userLabel(user:AdminUser){
    const name=user.display_name||[user.first_name,user.last_name].filter(Boolean).join(' ')||user.username||`کاربر ${user.id}`;
    return `${name} · ${user.telegram_id}`;
}

function LimitField({label,value,onChange}:{label:string;value:number;onChange:(value:number)=>void}){
    return <label className="block min-w-0 text-xs font-medium text-dark-300">
        {label}
        <input dir="ltr" type="number" min="0" max="100000" value={value} onChange={event=>onChange(Math.max(0,Number(event.target.value)||0))} className="input mt-1.5 h-10 w-full text-center text-sm font-semibold"/>
    </label>;
}

function UsageCard({label,used,limit}:{label:string;used:number;limit:number}){
    const percent=limit?Math.min(100,Math.round(used/limit*100)):0;
    return <div className="rounded-2xl border border-white/[.06] bg-dark-950/35 p-3"><div className="flex items-center justify-between text-xs"><span className="text-dark-400">{label}</span><strong>{used.toLocaleString('fa-IR')} از {limit?limit.toLocaleString('fa-IR'):'∞'}</strong></div><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-dark-800"><div className="h-full rounded-full bg-gradient-to-l from-primary-500 to-orange-400" style={{width:`${percent}%`}}/></div></div>;
}

function SenderCard({sender,users}:{sender:InstagramInboxSender;users:AdminUser[]}){
    const update=useUpdateInstagramInboxSender();
    const retry=useRetryInstagramPairingMessage();
    const resetDaily=useResetInstagramDailyUsage();
    const addToast=useAppStore(state=>state.addToast);
    const [userId,setUserId]=useState<number>(sender.telegram_user_id||0);
    const [expanded,setExpanded]=useState(false);
    const [hourlyLimit,setHourlyLimit]=useState(sender.hourly_limit);
    const [dailyLimit,setDailyLimit]=useState(sender.daily_limit);
    const [monthlyLimit,setMonthlyLimit]=useState(sender.monthly_limit);
    const [displayName,setDisplayName]=useState(sender.display_name||'');
    useEffect(()=>setUserId(sender.telegram_user_id||0),[sender.telegram_user_id]);
    useEffect(()=>{setHourlyLimit(sender.hourly_limit);setDailyLimit(sender.daily_limit);setMonthlyLimit(sender.monthly_limit)},[sender.hourly_limit,sender.daily_limit,sender.monthly_limit]);
    useEffect(()=>setDisplayName(sender.display_name||''),[sender.display_name]);
    const save=async(payload:Parameters<typeof update.mutateAsync>[0],message='تنظیمات فرستنده ذخیره شد.')=>{
        try{await update.mutateAsync(payload);addToast(message,'success')}
        catch(error:any){addToast(error?.response?.data?.detail||'ذخیره تنظیمات انجام نشد.','error')}
    };
    const reset=async()=>{try{await resetDaily.mutateAsync(sender.id);addToast('مصرف امروز این حساب صفر شد.','success')}catch(error:any){addToast(error?.response?.data?.detail||'ریست سهمیه انجام نشد.','error')}};
    const copyCode=async()=>{await navigator.clipboard.writeText(`/instagram ${sender.pairing_code}`);addToast('کد اتصال تلگرام کپی شد.','success')};
    const title=sender.display_name||(sender.username?`@${sender.username}`:`فرستنده ${sender.instagram_user_id}`);
    const subTitle=sender.telegram_name||(sender.username?`@${sender.username}`:'هنوز به تلگرام وصل نشده');
    const status=sender.blocked?'مسدود':sender.approved&&sender.telegram_user_id?'فعال':'منتظر اتصال یا تأیید';
    return <article className={`overflow-hidden rounded-3xl border transition ${expanded?'border-primary-400/20 bg-gradient-to-b from-primary-500/[.07] to-dark-950/55 shadow-xl':'border-white/[.07] bg-dark-950/35 hover:border-white/[.13]'}`}>
        <button type="button" onClick={()=>setExpanded(value=>!value)} className="flex w-full items-center gap-3 p-3.5 text-right">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-primary-500/25 to-orange-500/15 text-primary-200 shadow-inner"><UserRound className="h-5 w-5"/></span>
            <span className="min-w-0 flex-1"><strong className="block truncate text-sm">{title}</strong><span className="mt-1 block truncate text-[11px] text-dark-500">{subTitle} · {sender.forwarded_count.toLocaleString('fa-IR')} ارسال</span></span>
            <span className={`rounded-full px-2.5 py-1 text-[11px] ${sender.blocked?'bg-red-500/10 text-red-300':sender.approved&&sender.telegram_user_id?'bg-emerald-500/10 text-emerald-300':'bg-amber-500/10 text-amber-300'}`}>{status}</span>
            <ChevronDown className={`h-4 w-4 shrink-0 text-dark-400 transition ${expanded?'rotate-180':''}`}/>
        </button>
        {expanded&&<div className="border-t border-white/[.06] p-4 pt-3">
            <div className="grid gap-2 sm:grid-cols-3"><UsageCard label="یک ساعت اخیر" used={sender.hourly_used} limit={sender.hourly_limit}/><UsageCard label="امروز" used={sender.daily_used} limit={sender.daily_limit}/><UsageCard label="این ماه" used={sender.monthly_used} limit={sender.monthly_limit}/></div>
            <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto]"><label className="text-[10px] text-dark-400">نام نمایشی<input value={displayName} onChange={event=>setDisplayName(event.target.value)} maxLength={120} className="input mt-1.5 w-full" placeholder="مثلاً مهدی"/></label><button disabled={update.isPending||displayName.trim()===(sender.display_name||'')} onClick={()=>void save({id:sender.id,display_name:displayName.trim()},'نام حساب ذخیره شد.')} className="btn-primary mt-auto min-h-11 px-4 text-xs disabled:opacity-40"><Save className="ml-1 inline h-4 w-4"/>ذخیره نام</button></div>
            <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto]"><CustomSelect value={userId} onChange={setUserId} label="حساب تلگرام مقصد" options={[{value:0,label:'هنوز متصل نشده'},...users.filter(user=>user.is_active&&user.telegram_id>0).map(user=>({value:user.id,label:userLabel(user)}))]}/><button disabled={!userId||update.isPending} onClick={()=>void save({id:sender.id,telegram_user_id:userId})} className="btn-primary mt-auto flex h-11 items-center justify-center gap-2 px-4 disabled:opacity-40"><Save className="h-4 w-4"/> اتصال</button></div>
            <div className="mt-3 rounded-2xl border border-white/[.06] bg-dark-950/40 p-3"><div className="mb-3 flex items-center gap-2 text-xs text-dark-300"><CalendarDays className="h-4 w-4 text-primary-300"/>سهمیه ارسال پست</div><div className="grid grid-cols-3 gap-2"><LimitField label="سقف ساعتی" value={hourlyLimit} onChange={setHourlyLimit}/><LimitField label="سقف روزانه" value={dailyLimit} onChange={setDailyLimit}/><LimitField label="سقف ماهانه" value={monthlyLimit} onChange={setMonthlyLimit}/></div><div className="mt-3 grid grid-cols-2 gap-2"><button disabled={update.isPending} onClick={()=>void save({id:sender.id,hourly_limit:hourlyLimit,daily_limit:dailyLimit,monthly_limit:monthlyLimit})} className="btn-primary flex min-h-10 items-center justify-center gap-2 text-xs"><Save className="h-4 w-4"/>ذخیره سهمیه</button><button disabled={resetDaily.isPending||sender.daily_used===0} onClick={()=>void reset()} className="btn-secondary flex min-h-10 items-center justify-center gap-2 text-xs text-amber-200 disabled:opacity-40"><RefreshCcw className="h-4 w-4"/>ریست امروز</button></div></div>
            <div className="mt-3 rounded-2xl border border-white/[.06] bg-dark-950/40 p-3"><div className="flex items-center gap-2"><MapPin className="h-4 w-4 text-primary-300"/><div className="min-w-0 flex-1"><strong className="block text-xs">مقصد انتخاب‌شده در دایرکت</strong><span className="mt-1 block truncate text-[10px] text-dark-500">{sender.selected_destination_name||'گفت‌وگوی خصوصی تلگرام'}</span></div></div><p className="mt-2 text-[10px] leading-5 text-dark-400">فرستنده می‌تواند در دایرکت بنویسد «مقصد» و بعد با «مقصد 1» یکی از مقصدهای فعال حساب تلگرامش را انتخاب کند.</p></div>
            <div className="mt-3 flex flex-wrap gap-2"><button onClick={()=>void copyCode()} className="btn-secondary flex min-h-10 items-center gap-2 px-3 text-xs"><Copy className="h-4 w-4"/><span>کپی کد اتصال تلگرام</span></button><button disabled={retry.isPending} onClick={async()=>{try{await retry.mutateAsync(sender.id);addToast('پیام اتصال در اینستاگرام ارسال شد.','success')}catch(error:any){addToast(error?.response?.data?.detail||'ارسال پیام انجام نشد.','error')}}} className="btn-secondary flex min-h-10 items-center gap-2 px-3 text-xs disabled:opacity-40"><MessageCircleMore className="h-4 w-4"/>ارسال دوباره پیام اتصال</button></div>
            <div className="mt-4 grid gap-2 sm:grid-cols-3"><button disabled={update.isPending} onClick={()=>void save({id:sender.id,approved:!sender.approved,blocked:false})} className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-xs transition ${sender.approved?'border-emerald-400/30 bg-emerald-500/10 text-emerald-200':'border-white/[.08] bg-dark-800/60 text-dark-300'}`}><CheckCircle2 className="h-4 w-4"/>{sender.approved?'تأیید شده':'تأیید دسترسی'}</button><button disabled={update.isPending} onClick={()=>void save({id:sender.id,save_to_library:!sender.save_to_library})} className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-xs transition ${sender.save_to_library?'border-primary-400/30 bg-primary-500/10 text-primary-200':'border-white/[.08] bg-dark-800/60 text-dark-300'}`}><Link2 className="h-4 w-4"/>{sender.save_to_library?'ارسال و ذخیره در کمد':'فقط ارسال تلگرام'}</button><button disabled={update.isPending} onClick={()=>void save({id:sender.id,blocked:!sender.blocked})} className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-xs transition ${sender.blocked?'border-red-400/30 bg-red-500/10 text-red-200':'border-white/[.08] bg-dark-800/60 text-dark-300'}`}><XCircle className="h-4 w-4"/>{sender.blocked?'رفع مسدودی':'مسدود کردن'}</button></div>
        </div>}
    </article>;
}

export default function InstagramInboxSettings(){
    const {data:status,isLoading:statusLoading,isError:statusError,refetch:refetchStatus}=useInstagramInboxStatus(true);
    const {data:senders=[],isLoading,isError,refetch}=useInstagramInboxSenders(true);
    const {data:users=[]}=useAdminUsers(true);
    const updateDefaults=useUpdateInstagramDefaults();
    const resetDaily=useResetInstagramDailyUsage();
    const refreshToken=useRefreshInstagramToken();
    const addToast=useAppStore(state=>state.addToast);
    const [hourlyDefault,setHourlyDefault]=useState(2);
    const [dailyDefault,setDailyDefault]=useState(5);
    const [monthlyDefault,setMonthlyDefault]=useState(50);
    useEffect(()=>{if(status){setHourlyDefault(status.default_hourly_limit);setDailyDefault(status.default_daily_limit);setMonthlyDefault(status.default_monthly_limit)}},[status]);
    const sorted=useMemo(()=>[...senders].sort((a,b)=>Number(a.approved)-Number(b.approved)||Number(b.last_message_at?new Date(b.last_message_at):0)-Number(a.last_message_at?new Date(a.last_message_at):0)),[senders]);
    const copyCallback=async()=>{
        if(!status?.callback_url)return;
        try {
            await navigator.clipboard.writeText(status.callback_url);
            addToast('آدرس وب‌هوک کپی شد.','success');
        } catch {
            addToast('کپی آدرس وب‌هوک انجام نشد.','error');
        }
    };
    const saveDefaults=async()=>{try{await updateDefaults.mutateAsync({hourly_limit:hourlyDefault,daily_limit:dailyDefault,monthly_limit:monthlyDefault});addToast('سهمیه پیش‌فرض ذخیره شد.','success')}catch(error:any){addToast(error?.response?.data?.detail||'ذخیره سهمیه پیش‌فرض انجام نشد.','error')}};
    const resetAll=async()=>{try{await resetDaily.mutateAsync(undefined);addToast('مصرف امروز همه حساب‌ها صفر شد.','success')}catch(error:any){addToast(error?.response?.data?.detail||'ریست سهمیه‌ها انجام نشد.','error')}};
    const handleRefreshToken=async()=>{try{const result=await refreshToken.mutateAsync();if(result.refreshed)addToast('توکن اینستاگرام با موفقیت تمدید و ذخیره شد.','success');else addToast(result.error||'تمدید توکن انجام نشد.','error')}catch(error:any){addToast(error?.response?.data?.detail||'تمدید توکن انجام نشد.','error')}};
    const tokenStatus=status?.token_status;
    const health=status?.connection_health;
    const healthOk=Boolean(health?.token_ok&&health.account_matches&&health.messages_subscribed&&!health.error);
    const connectionFailed=statusError||Boolean(
        tokenStatus?.last_error ||
        (tokenStatus?.expires_at&&Date.parse(tokenStatus.expires_at)<=Date.now()) ||
        (health&&!healthOk) ||
        (status?.configured&&!status.reply_configured)
    );
    let connectionLabel='هنوز بررسی نشده';
    let connectionColor='text-dark-300';
    if(statusLoading) connectionLabel='در حال بررسی…';
    else if(connectionFailed) {
        connectionLabel='قطع / نیازمند بررسی';
        connectionColor='bg-red-500/10 text-red-300';
    } else if(!status?.configured) {
        connectionLabel='تنظیمات ناقص';
        connectionColor='bg-amber-500/10 text-amber-300';
    } else if(healthOk) {
        connectionLabel='متصل';
        connectionColor='bg-emerald-500/10 text-emerald-300';
    }
    return <div className="space-y-4">
        <section className="settings-surface settings-panel">
            <div className="settings-heading flex-wrap"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-500/10 text-primary-300"><Instagram className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="text-sm font-bold">دریافت پست از دایرکت اینستاگرام</h2><div className="mt-1 flex flex-wrap gap-2 text-[10px]"><span role="status" className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 ${connectionColor}`}><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current"/>{connectionLabel}</span><span className="text-dark-500">{(status?.total_senders||0).toLocaleString('fa-IR')} فرستنده</span>{Boolean(status?.pending_senders)&&<span className="text-amber-300">{status?.pending_senders.toLocaleString('fa-IR')} منتظر تأیید</span>}</div></div><button onClick={()=>void Promise.all([refetch(),refetchStatus()])} className="btn-icon h-9 w-9" title="تازه‌سازی"><RefreshCw className="h-4 w-4"/></button></div>
            {status?.callback_url&&<div className="mt-3">
                <label htmlFor="instagram-webhook-url" className="text-xs text-dark-300">آدرس وب‌هوک</label>
                <div dir="ltr" className="mt-1.5 flex w-full items-center overflow-hidden rounded-xl border border-white/[.08] bg-dark-950/35 focus-within:border-primary-400/40">
                    <input id="instagram-webhook-url" dir="ltr" value={status.callback_url} readOnly onFocus={event=>event.currentTarget.select()} className="h-11 min-w-0 flex-1 bg-transparent px-3 text-left text-xs text-dark-200 outline-none"/>
                    <button type="button" dir="rtl" onClick={()=>void copyCallback()} aria-label="کپی آدرس وب‌هوک" className="flex h-11 shrink-0 items-center gap-1.5 border-l border-white/[.08] px-3 text-xs text-primary-200 hover:bg-white/[.06]"><Copy aria-hidden="true" className="h-4 w-4"/>کپی</button>
                </div>
            </div>}
            {status&&!status.reply_configured&&<p className="mt-2 rounded-lg bg-amber-500/[.07] px-2.5 py-2 text-[10px] text-amber-200">ارسال پاسخ دایرکت هنوز تنظیم نشده است.</p>}
            {status?.connection_health&&<div className={`mt-2 rounded-xl border px-3 py-2.5 text-[10px] ${healthOk?'border-emerald-400/15 bg-emerald-500/[.06] text-emerald-200':'border-red-400/15 bg-red-500/[.07] text-red-200'}`}><div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span>{status.connection_health.token_ok?<><Check className="inline h-3 w-3"/> توکن معتبر</>:'✕ توکن نامعتبر'}</span><span>{status.connection_health.account_matches?<><Check className="inline h-3 w-3"/> حساب درست</>:'✕ شناسه حساب'}</span><span>{status.connection_health.messages_subscribed?'✓ دریافت پیام فعال':'✕ دریافت پیام غیرفعال'}</span></div>{status.connection_health.error&&<p className="mt-1.5 leading-5 text-current/80">{status.connection_health.error}</p>}</div>}
            {tokenStatus&&<div className="mt-2.5 rounded-xl border border-white/[.07] bg-dark-950/35 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-dark-200"><KeyRound className="h-4 w-4 text-primary-300"/><span>وضعیت توکن اینستاگرام</span></div>
                    <button type="button" disabled={!tokenStatus.has_token||refreshToken.isPending} onClick={()=>void handleRefreshToken()} className="btn-secondary flex min-h-10 items-center gap-1.5 px-3 text-xs disabled:opacity-40"><RefreshCw className={`h-3.5 w-3.5 ${refreshToken.isPending?'animate-spin':''}`}/>{refreshToken.isPending?'در حال تمدید…':'تمدید دستی توکن'}</button>
                </div>
                <div className="mt-2.5 grid gap-2 text-[11px] sm:grid-cols-2">
                    <div className="rounded-xl bg-white/[.03] px-3 py-2"><span className="block text-[10px] text-dark-500">تاریخ انقضا</span><strong className="mt-0.5 block text-dark-100">{tokenStatus.expires_at?formatPersianDate(tokenStatus.expires_at):'نامشخص (منتظر اولین تمدید)'}</strong>{tokenStatus.days_remaining!=null&&<small className={`mt-0.5 block text-[10px] ${tokenStatus.needs_refresh?'text-amber-300':'text-emerald-300'}`}>{tokenStatus.days_remaining.toLocaleString('fa-IR')} روز باقی‌مانده</small>}</div>
                    <div className="rounded-xl bg-white/[.03] px-3 py-2"><span className="block text-[10px] text-dark-500">آخرین تمدید موفق</span><strong className="mt-0.5 block text-dark-100">{tokenStatus.last_refreshed_at?formatPersianDate(tokenStatus.last_refreshed_at):'هنوز انجام نشده'}</strong><small className="mt-0.5 block text-[10px] text-dark-500">{tokenStatus.source==='database'?'ذخیره‌شدهٔ رمزگذاری‌شده در دیتابیس':tokenStatus.source==='env'?'توکن اولیه از متغیر محیطی':'تنظیم نشده'}</small></div>
                </div>
                {tokenStatus.last_error&&<div className="mt-2 rounded-xl border border-red-400/20 bg-red-500/[.07] px-3 py-2 text-[11px] leading-5 text-red-200"><strong className="block text-[10px] text-red-300">خطای آخرین تمدید{tokenStatus.last_error_at?` (${formatPersianDate(tokenStatus.last_error_at)})`:''}</strong><p className="mt-0.5 break-words">{tokenStatus.last_error}</p></div>}
            </div>}
        </section>
        <section className="settings-surface settings-panel"><div className="flex items-center gap-2"><Settings2 className="h-4 w-4 text-primary-300"/><h2 className="flex-1 text-sm font-bold">سهمیه پیش‌فرض حساب‌های تازه</h2><button disabled={resetDaily.isPending||!senders.some(sender=>sender.daily_used>0)} onClick={()=>void resetAll()} className="btn-secondary flex min-h-9 items-center gap-1.5 px-3 text-[11px] text-amber-200 disabled:opacity-40"><RefreshCcw className="h-3.5 w-3.5"/>ریست امروز همه</button></div><div className="mt-3 grid grid-cols-3 gap-2"><LimitField label="ساعتی" value={hourlyDefault} onChange={setHourlyDefault}/><LimitField label="روزانه" value={dailyDefault} onChange={setDailyDefault}/><LimitField label="ماهانه" value={monthlyDefault} onChange={setMonthlyDefault}/></div><button disabled={updateDefaults.isPending} onClick={()=>void saveDefaults()} className="btn-primary mt-2 min-h-10 w-full text-xs">ذخیره مقدار پیش‌فرض</button></section>
        <section className="settings-surface settings-panel"><h2 className="text-sm font-bold">فرستنده‌ها <span className="text-xs font-normal text-dark-400">{sorted.length.toLocaleString('fa-IR')}</span></h2><div className="mt-3 space-y-3">{isLoading?<Loader2 className="mx-auto h-6 w-6 animate-spin text-dark-400"/>:isError?<p className="rounded-xl bg-red-500/10 p-3 text-sm text-red-300">گرفتن فرستنده‌ها انجام نشد.</p>:sorted.length?sorted.map(sender=><SenderCard key={sender.id} sender={sender} users={users}/>):<p className="rounded-xl bg-dark-800/40 p-4 text-center text-sm text-dark-400">هنوز فرستنده‌ای ثبت نشده است.</p>}</div></section>
    </div>;
}
