import { useEffect, useState } from 'react';
import { api, formatPersianDate } from '../lib/api';
import { Copy, KeyRound } from 'lucide-react';
import { useAppStore } from '../lib/store';

const exampleBody = JSON.stringify({url:'https://www.youtube.com/watch?v=...'}, null, 2);

type KeyStatus = { enabled: boolean; telegram_id: number; created_at: string | null; last_used_at: string | null };

export default function LinkAutomationSettings({ telegramId }: { telegramId: number }) {
    const addToast = useAppStore(state=>state.addToast);
    const copy = async (value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            addToast('کپی شد.','success');
        } catch {
            addToast('کپی انجام نشد.','error');
        }
    };
    const [status, setStatus] = useState<KeyStatus | null>(null);
    const [token, setToken] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        setToken('');
        setStatus(null);
        setError('');
        void api.get<KeyStatus>('/automation/links/key').then(response => setStatus(response.data)).catch(() => setError('وضعیت کلید دریافت نشد.'));
    }, [telegramId]);

    async function rotate() {
        setBusy(true);
        setError('');
        try {
            const response = await api.put<{ token: string }>('/automation/links/key');
            setToken(response.data.token);
            const updated = await api.get<KeyStatus>('/automation/links/key');
            setStatus(updated.data);
        } catch { setError('ساخت کلید انجام نشد.'); }
        finally { setBusy(false); }
    }

    async function revoke() {
        setBusy(true);
        setError('');
        try {
            await api.delete('/automation/links/key');
            setToken('');
            setStatus({ enabled: false, telegram_id: telegramId, created_at: null, last_used_at: null });
        } catch { setError('لغو کلید انجام نشد.'); }
        finally { setBusy(false); }
    }

    return <div className="settings-surface settings-panel">
        <div className="settings-heading"><span><KeyRound size={20}/></span><h2 className="font-bold">ارسال لینک با API</h2></div>
        <p className="mt-2 text-sm leading-6 text-dark-400">این کلید فقط برای افزودن لینک یوتیوب و اینستاگرام به همین حساب است (آیدی تلگرام: <bdi dir="ltr" className="inline-block">{telegramId}</bdi>). اگر چند حساب داری، برای هر کدام در صفحهٔ همان حساب کلید جدا بساز.</p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-dark-300">
            <span role="status" className={`rounded-full px-2.5 py-1 ${status?.enabled?'bg-emerald-500/10 text-emerald-300':'bg-white/[.06]'}`}>{status?status.enabled?'فعال':'بدون کلید':error?'نامشخص':'در حال بررسی…'}</span>
            {status?.last_used_at&&<span>آخرین استفاده {formatPersianDate(status.last_used_at)}</span>}
        </div>
        {token && <div className="mt-3 rounded-xl border border-primary-400/20 bg-dark-800/60 p-3">
            <p className="mb-2 text-xs text-amber-300">کلید فقط همین یک‌بار نمایش داده می‌شود. آن را در جای امن نگه دار.</p>
            <code dir="ltr" className="block break-all text-xs select-all">{token}</code>
            <button type="button" className="btn-secondary mt-2 px-3 py-2 text-xs" onClick={() => void copy(token)}>کپی کلید</button>
        </div>}
        <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-secondary px-3 py-2 text-xs" disabled={busy} onClick={() => void rotate()}>{status?.enabled ? 'ساخت کلید تازه' : 'ساخت کلید'}</button>
            {status?.enabled && <button type="button" className="btn-secondary border-red-400/20 px-3 py-2 text-xs text-red-300 hover:bg-red-500/10" disabled={busy} onClick={() => void revoke()}>لغو کلید</button>}
        </div>
        <p className="mt-4 text-xs leading-6 text-dark-300">در MacroDroid از درخواست <code dir="ltr" className="inline-block">POST /api/automation/links</code> و هدر <code dir="ltr" className="inline-block">Authorization: Bearer &lt;key&gt;</code> استفاده کن. لینک در کشوی پیش‌فرض همین حساب ذخیره می‌شود.</p>
        <div className="mt-2 rounded-xl border border-white/[.08] bg-dark-950/45 p-3">
            <div className="flex items-center justify-between gap-2">
                <strong className="text-xs">نمونهٔ بدنهٔ JSON</strong>
                <button type="button" className="btn-secondary inline-flex min-h-9 items-center gap-1.5 px-2.5 text-xs" onClick={()=>void copy(exampleBody)}><Copy aria-hidden="true" className="h-3.5 w-3.5"/>کپی نمونه</button>
            </div>
            <pre dir="ltr" className="mt-2 overflow-x-auto text-left text-xs text-dark-200"><code>{exampleBody}</code></pre>
        </div>
        {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </div>;
}
