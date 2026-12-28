import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { api, formatPersianDate, getServerOrigin } from '../lib/api';
import { useAppStore } from '../lib/store';

type KeyStatus = { enabled: boolean; last_used_at: string | null };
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
                setStatus({ enabled: false, last_used_at: null });
            } else {
                const { data } = await api.put<KeyStatus & { token: string }>(endpoint);
                setToken(data.token);
                setStatus({ enabled: data.enabled, last_used_at: data.last_used_at });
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

    return <div className="mt-3 space-y-4 text-sm leading-7">
        <p className="text-dark-300">این کلید اجازهٔ خواندن، ویرایش و حذف فایل‌ها، جعبه‌ها و پوشه‌های حساب <bdi dir="ltr">{telegramId}</bdi> را می‌دهد. دریافت لینک، تبدیل متن و صدا، ارسال به تلگرام و تغییر مقصدها و تنظیمات هم با همین کلید انجام می‌شود.</p>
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
            <p className="leading-6 text-dark-400">برای دریافت فهرست فایل‌ها، درخواست زیر را با کلید شخصی بفرست.</p>
            <pre dir="ltr" className="overflow-auto rounded-xl bg-dark-950/50 p-3 text-left leading-6">{'GET /api/v1/files?all_levels=true\nAuthorization: Bearer <key>'}</pre>
            <a className="inline-block py-2 text-primary-300 underline" href={base + '/openapi.json'} target="_blank" rel="noreferrer">مشاهدهٔ مشخصات OpenAPI</a>
        </div>
    </div>;
}
