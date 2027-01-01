import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { api, formatPersianDate, getServerOrigin } from '../lib/api';
import { useAppStore } from '../lib/store';

type Policy = { labels: Record<string,string>; limits: Record<string,number>; used: Record<string,number> };
type KeyStatus = Partial<Policy> & { enabled: boolean; last_used_at: string | null };
const endpoint = '/automation/key';

export default function RemoteApiSettings({ telegramId }: { telegramId: number }) {
    const addToast = useAppStore(state => state.addToast);
    const [status, setStatus] = useState<KeyStatus | null>(null);
    const [token, setToken] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const base = `${getServerOrigin()}/api/v1`;

    useEffect(() => {
        const controller = new AbortController();
        void api.get<KeyStatus>(endpoint, { signal: controller.signal })
            .then(({ data }) => setStatus(data))
            .catch(() => {
                if (!controller.signal.aborted) setError('وضعیت کلید دریافت نشد. دوباره این بخش را باز کن.');
            });
        return () => controller.abort();
    }, []);

    async function changeKey(revoke: boolean) {
        const warning = revoke ? 'با لغو کلید، دسترسی برنامه‌های متصل قطع می‌شود. ادامه می‌دهی؟'
            : 'با ساخت کلید تازه، کلید قبلی بلافاصله از کار می‌افتد. ادامه می‌دهی؟';
        if (status?.enabled && !window.confirm(warning)) return;
        setBusy(true);
        setError('');
        try {
            if (revoke) {
                await api.delete(endpoint);
                setToken('');
                setStatus({ ...status, enabled: false, last_used_at: null });
            } else {
                const { data } = await api.put<KeyStatus & { token: string }>(endpoint);
                setToken(data.token);
                setStatus({ ...status, enabled: data.enabled, last_used_at: data.last_used_at });
            }
        } catch {
            setError('تغییر کلید تأیید نشد. وضعیت کلید را دوباره بررسی کن.');
        } finally {
            setBusy(false);
        }
    }

    async function copy(value: string) {
        try {
            await navigator.clipboard.writeText(value);
            addToast('کپی شد.', 'success');
        } catch {
            addToast('کپی انجام نشد.', 'error');
        }
    }

    if (status?.limits && !Object.keys(status.limits).length) {
        return <p className="mt-3 text-sm leading-7 text-dark-300">برای ساخت کلید، از مدیر بخواه دسترسی API را برای حسابت فعال کند.</p>;
    }
    return <div className="mt-3 space-y-4 text-sm leading-7">
        <p className="text-dark-300">کلید فقط به امکانات زیر در حساب <bdi dir="ltr">{telegramId}</bdi> دسترسی دارد. سهمیه‌های حساب هم اعمال می‌شوند.</p>
        {status?.limits && <ul className="divide-y divide-white/5 text-xs">
            {Object.entries(status.limits).map(([scope,limit])=><li key={scope} className="flex justify-between gap-3 py-2">
                <span>{status.labels?.[scope]}</span>
                <span className="shrink-0 text-dark-400">{limit ? `${(status.used?.[scope]??0).toLocaleString('fa-IR')} از ${limit.toLocaleString('fa-IR')} در روز` : 'بدون سقف API'}</span>
            </li>)}
        </ul>}
        <div className="flex flex-wrap items-center gap-3">
            <span role="status" className="text-dark-400">{status
                ? status.enabled ? 'کلید فعال است' : 'کلید نداری'
                : error ? 'وضعیت نامشخص' : 'در حال بررسی…'}</span>
            {status?.last_used_at && <span className="text-xs text-dark-400">آخرین استفاده {formatPersianDate(status.last_used_at)}</span>}
            <button type="button" className="btn-primary min-h-10 px-3 text-xs" disabled={!status || busy} onClick={() => void changeKey(false)}>
                {status?.enabled ? 'ساخت کلید تازه' : 'ساخت کلید'}
            </button>
            {status?.enabled && <button type="button" className="btn-secondary min-h-10 px-3 text-xs text-red-300" disabled={busy} onClick={() => void changeKey(true)}>لغو کلید</button>}
        </div>
        {error && <p role="alert" className="text-red-300">{error}</p>}
        {token && <div className="space-y-2 rounded-xl border border-primary-400/25 p-3">
            <p className="text-xs leading-6 text-amber-300">کلید فقط همین‌بار نمایش داده می‌شود. آن را در جای امن ذخیره کن.</p>
            <code dir="ltr" className="block select-all break-all text-left text-xs">{token}</code>
            <div className="flex gap-2">
                <button type="button" className="btn-secondary min-h-10 px-3 text-xs" onClick={() => void copy(token)}>کپی کلید</button>
                <button type="button" className="min-h-10 px-3 text-xs" onClick={() => setToken('')}>بستن</button>
            </div>
        </div>}
        <div className="space-y-2 border-t border-white/10 pt-3 text-xs">
            <div className="flex items-center justify-between gap-2">
                <strong>نشانی پایه</strong>
                <button type="button" className="btn-secondary inline-flex min-h-9 items-center gap-1 px-3" onClick={() => void copy(base)}><Copy size={14}/>کپی نشانی</button>
            </div>
            <code dir="ltr" className="block break-all text-left">{base}</code>
            {status?.limits?.read !== undefined && <><p className="leading-6 text-dark-400">برای دریافت فهرست فایل‌ها، درخواست زیر را با کلید شخصی بفرست.</p>
            <pre dir="ltr" className="overflow-auto rounded-xl bg-dark-950/50 p-3 text-left leading-6">{'GET /api/v1/files?all_levels=true\nAuthorization: Bearer <key>'}</pre></>}
            <a className="inline-block py-2 text-primary-300 underline" href={base + '/openapi.json'} target="_blank" rel="noreferrer">مشاهدهٔ مشخصات OpenAPI</a>
        </div>
    </div>;
}

export function ApiPermissions({userId}: {userId:number}) {
    const url = '/automation/users/' + userId;
    const [policy,setPolicy] = useState<Policy>();
    const [draft,setDraft] = useState<Record<string,number>>({});
    const [saving,setSaving] = useState(false);
    const [error,setError] = useState('');
    const addToast = useAppStore(state=>state.addToast);
    useEffect(()=>{
        const controller = new AbortController();
        void api.get<Policy>(url,{signal:controller.signal}).then(({data})=>{
            setPolicy(data);
            setDraft(data.limits);
        }).catch(()=>{
            if (!controller.signal.aborted) setError('دسترسی‌ها دریافت نشد. جزئیات کاربر را دوباره باز کن.');
        });
        return ()=>controller.abort();
    },[url]);
    const revoke = policy && Object.keys(policy.limits).length>0 && !Object.keys(draft).length;
    async function save() {
        if (revoke && !window.confirm('همهٔ دسترسی‌های API و کلید این کاربر لغو شود؟')) return;
        setSaving(true);
        setError('');
        try {
            const {data} = await api.put<Policy>(url,{limits:draft});
            setPolicy(data);
            setDraft(data.limits);
            addToast('دسترسی‌های API ذخیره شد.', 'success');
        } catch {
            setError('ذخیرهٔ دسترسی‌ها انجام نشد. دوباره تلاش کن.');
        } finally {
            setSaving(false);
        }
    }
    return <form onSubmit={event=>{event.preventDefault();void save()}} className="mt-4 border-y border-white/10 py-4 text-xs">
        <h4 className="font-bold">دسترسی‌های API و سقف روزانه</h4>
        <p className="my-2 leading-6 text-dark-400">هر قابلیت را جداگانه فعال کن. صفر یعنی بدون سقف روزانهٔ API. شمارش از نیمه‌شب به وقت جهانی شروع می‌شود. پیگیری وضعیت کارها سهمیه مصرف نمی‌کند.</p>
        {policy ? <fieldset disabled={saving} className="min-w-0 divide-y divide-white/5">
            {Object.entries(policy.labels).map(([scope,label])=>{
                const enabled = scope in draft;
                return <div key={scope} className="flex min-h-11 items-center justify-between gap-2 py-1">
                    <label className="flex items-center gap-2 leading-5">
                        <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary-500" checked={enabled} onChange={()=>{
                            const next={...draft};
                            if (enabled) delete next[scope];
                            else next[scope]=policy.limits[scope]??0;
                            setDraft(next);
                        }}/>
                        <span>{label}{(policy.used[scope]??0)>0 && <small className="block text-dark-400">امروز {policy.used[scope].toLocaleString('fa-IR')} درخواست</small>}</span>
                    </label>
                    {enabled && <input required type="number" min={0} max={1000000} step={1} aria-label={'سقف روزانهٔ '+label}
                        className="input w-24 shrink-0 text-right" value={Number.isNaN(draft[scope])?'':draft[scope]}
                        onChange={event=>setDraft({...draft,[scope]:event.target.valueAsNumber})}/>}
                </div>;
            })}
            {'tts' in draft && !('send' in draft) && <p className="py-2 leading-6 text-amber-300">برای تبدیل متن به صدا فقط پیش‌نمایش فعال است. ذخیرهٔ صدا به مجوز ارسال به تلگرام هم نیاز دارد.</p>}
            <button disabled={saving} className={`btn-secondary mt-3 min-h-10 w-full ${revoke?'text-red-300':''}`}>
                {saving?'در حال ذخیره…':revoke?'لغو کلید و دسترسی‌های API':'ذخیرهٔ دسترسی‌های API'}
            </button>
        </fieldset> : !error && <p>در حال دریافت…</p>}
        {error && <p role="alert" className="mt-2 text-red-300">{error}</p>}
    </form>;
}
