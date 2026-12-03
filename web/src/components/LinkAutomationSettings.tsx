import { useEffect, useState } from 'react';
import { api } from '../lib/api';

type KeyStatus = { enabled: boolean; telegram_id: number; created_at: string | null; last_used_at: string | null };

export default function LinkAutomationSettings({ telegramId }: { telegramId: number }) {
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

    return <div className="glass-card rounded-2xl p-4 sm:p-5">
        <h3 className="font-bold">ارسال لینک با API</h3>
        <p className="mt-2 text-sm leading-6 text-dark-400">این کلید فقط برای افزودن لینک یوتیوب و اینستاگرام به همین حساب است (آیدی تلگرام: <span dir="ltr">{telegramId}</span>). اگر چند حساب داری، برای هر کدام در صفحهٔ همان حساب کلید جدا بساز.</p>
        <p className="mt-2 text-xs text-dark-500">وضعیت: {status ? status.enabled ? 'فعال' : 'بدون کلید' : 'در حال بررسی…'}{status?.last_used_at ? ` · آخرین استفاده: ${new Date(status.last_used_at).toLocaleString('fa-IR')}` : ''}</p>
        {token && <div className="mt-3 rounded-xl border border-primary-400/20 bg-dark-800/60 p-3">
            <p className="mb-2 text-xs text-amber-300">کلید فقط همین یک‌بار نمایش داده می‌شود. آن را در جای امن نگه دار.</p>
            <code dir="ltr" className="block break-all text-xs select-all">{token}</code>
            <button type="button" className="btn-secondary mt-2 px-3 py-2 text-xs" onClick={() => void navigator.clipboard.writeText(token)}>کپی کلید</button>
        </div>}
        <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-secondary px-3 py-2 text-xs" disabled={busy} onClick={() => void rotate()}>{status?.enabled ? 'ساخت کلید تازه' : 'ساخت کلید'}</button>
            {status?.enabled && <button type="button" className="btn-secondary px-3 py-2 text-xs text-red-300" disabled={busy} onClick={() => void revoke()}>لغو کلید</button>}
        </div>
        <p className="mt-3 text-xs leading-6 text-dark-400">در MacroDroid، درخواست <code dir="ltr">POST /api/automation/links</code> را با هدر <code dir="ltr">Authorization: Bearer &lt;key&gt;</code> و بدنهٔ JSON مثل <code dir="ltr">{"{\"url\":\"https://www.youtube.com/watch?v=...\"}"}</code> بفرست. بدون تعیین کشو، لینک در کشوی پیش‌فرض همین حساب ذخیره می‌شود.</p>
        {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </div>;
}
