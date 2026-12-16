import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { buildRecoveryUrl } from '../lib/appRecovery';

type BuildInfo = { version:string|null; frontend_build:string|null; backend_build:string };

export default function AdminVersionCard({compact = false}: {compact?: boolean}) {
    const loadedBuild = document.querySelector<HTMLMetaElement>('meta[name="komod-build-id"]')?.content || null;
    const { data, isLoading, isFetching, isError, refetch } = useQuery({
        queryKey: ['adminVersion'],
        queryFn: async () => (await api.get<BuildInfo>('/admin/version')).data,
        retry: 1,
        staleTime: 30_000,
    });
    const updateAvailable = Boolean(loadedBuild && data?.frontend_build && loadedBuild !== data.frontend_build);
    const current = Boolean(loadedBuild && data?.frontend_build && loadedBuild === data.frontend_build);

    if (compact) return <div className="mt-2 flex min-h-8 items-center gap-2 text-[11px] text-dark-400" aria-label="نسخه رابط برنامه">
        <span title={`رابط بارگذاری‌شده: ${loadedBuild || 'نامشخص'}`}>نسخه رابط</span><span role="status" className={updateAvailable||isError?'text-amber-300':current?'text-emerald-300':''}>{isLoading?'در حال بررسی…':isError?'بررسی ناموفق':updateAvailable?'به‌روزرسانی موجود':current?'به‌روز':'نامشخص'}</span>
        <button type="button" className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/5" disabled={isFetching} aria-label="بررسی دوباره نسخه" onClick={()=>void refetch()}><RefreshCw className={`h-3.5 w-3.5 ${isFetching?'animate-spin':''}`}/></button>
        {updateAvailable&&<button type="button" className="text-primary-200" onClick={()=>window.location.assign(buildRecoveryUrl())}>به‌روزرسانی</button>}
    </div>;
    return <div className="mt-3 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[.07] pt-2 text-[11px] text-dark-400" aria-label="نسخهٔ برنامه">
        <strong className="text-dark-200">نسخهٔ برنامه</strong>
        {data?.version&&<code dir="ltr" className="text-dark-300">v{data.version}</code>}
        <span>رابط <code dir="ltr" className="font-mono text-dark-200">{loadedBuild || (import.meta.env.DEV?'توسعه':'نامشخص')}</code></span>
        <span>سرور <code dir="ltr" className="font-mono text-dark-200">{isLoading?'…':data?.backend_build||'نامشخص'}</code></span>
        {updateAvailable&&<span className="text-amber-200">نسخهٔ تازه <code dir="ltr" className="font-mono">{data?.frontend_build}</code></span>}
        <span role="status" className={isError||updateAvailable?'text-amber-300':current?'text-emerald-300':'text-dark-500'}>{isError?'بررسی ناموفق':isLoading?'در حال بررسی…':updateAvailable?'نیاز به به‌روزرسانی':current?'به‌روز':'وضعیت نامشخص'}</span>
        {updateAvailable&&<button type="button" onClick={()=>window.location.assign(buildRecoveryUrl())} className="font-semibold text-amber-200 underline-offset-2 hover:underline">باز کردن نسخهٔ تازه</button>}
        <button type="button" className="mr-auto flex h-7 w-7 items-center justify-center rounded-lg text-dark-400 hover:bg-white/[.06] hover:text-white disabled:opacity-40" disabled={isFetching} onClick={()=>void refetch()} aria-label="بررسی دوباره نسخه" title="بررسی دوباره نسخه"><RefreshCw className={`h-3.5 w-3.5 ${isFetching?'animate-spin':''}`}/></button>
    </div>;
}
