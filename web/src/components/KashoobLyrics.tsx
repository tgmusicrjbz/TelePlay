import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { Link2 } from 'lucide-react';
import { api, type TelegramFile } from '../lib/api';

export default function KashoobLyrics({ file, hasLyrics }: { file: TelegramFile; hasLyrics: boolean }) {
    const [url, setUrl] = useState('');
    const client = useQueryClient();
    const attach = useMutation({
        mutationFn: () => api.post(`/files/${file.id}/lyrics/kashoob`, { url: url.trim() }),
        onSuccess: async () => {
            setUrl('');
            await client.invalidateQueries({
                queryKey: ['audio-info', localStorage.getItem('komod-current-account'), file.user_id, file.id],
            });
        },
    });
    const detail = isAxiosError<{detail?: string}>(attach.error) ? attach.error.response?.data?.detail : null;
    return <details className="py-1">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-primary-200">
            <Link2 size={17}/> افزودن متن از کاشوب
        </summary>
        <form className="space-y-2 pb-3" onSubmit={event => { event.preventDefault(); attach.mutate(); }}>
            <label className="block text-xs text-dark-300">
                لینک صفحهٔ همین اجرا در کاشوب
                <input type="url" dir="ltr" className="input mt-2 block w-full text-sm" value={url} maxLength={2000}
                    disabled={attach.isPending} onChange={event => { setUrl(event.target.value); attach.reset(); }} required/>
            </label>
            <p className="text-xs text-dark-300">متن و منبع برای افراد دارای دسترسی به همین فایل نمایش داده می‌شود.</p>
            {attach.isError && <p role="alert" className="text-xs text-red-300">{typeof detail === 'string' ? detail : 'دریافت متن ناموفق بود.'}</p>}
            {attach.isSuccess && <p role="status" className="text-xs text-primary-200">متن و لینک منبع ذخیره شد.</p>}
            <button type="submit" className="btn-secondary min-h-11" disabled={!url.trim() || attach.isPending}>
                {attach.isPending ? 'در حال دریافت…' : hasLyrics ? 'جایگزینی متن با کاشوب' : 'دریافت و ذخیرهٔ متن'}
            </button>
        </form>
    </details>;
}
