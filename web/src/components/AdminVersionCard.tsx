import { useQuery } from '@tanstack/react-query';
import { Copy, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { buildRecoveryUrl } from '../lib/appRecovery';
import { useAppStore } from '../lib/store';

function BuildIdentifier({ label, value, fallback }: { label:string; value?:string|null; fallback?:string }) {
    const addToast = useAppStore(state=>state.addToast);
    const copy = async () => {
        if(!value) return;
        try {
            await navigator.clipboard.writeText(value);
            addToast('شناسهٔ ساخت کپی شد.','success');
        } catch {
            addToast('کپی شناسهٔ ساخت انجام نشد.','error');
        }
    };
    return <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span>{label}</span>
        {value?<><code dir="ltr" title={value} className="inline-block font-mono text-dark-200">{value.slice(0,7)}</code>
            <button type="button" title={`کپی شناسهٔ ساخت ${label}`} aria-label={`کپی شناسهٔ ساخت ${label}`} className="btn-icon h-8 w-8 text-dark-300" onClick={()=>void copy()}><Copy aria-hidden="true" className="h-3.5 w-3.5"/></button></>:<span>{fallback || 'نامشخص'}</span>}
    </span>;
}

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
        <button type="button" className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/5" disabled={isFetching} aria-label="بررسی دوباره نسخه" title="بررسی دوباره نسخه" onClick={()=>void refetch()}><RefreshCw className={`h-3.5 w-3.5 ${isFetching?'animate-spin':''}`}/></button>
        {updateAvailable&&<button type="button" className="text-primary-200" onClick={()=>window.location.assign(buildRecoveryUrl())}>به‌روزرسانی</button>}
    </div>;
    return <div className="mt-3 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[.07] pt-2 text-[11px] text-dark-400" aria-label="نسخهٔ برنامه">
        <strong className="text-dark-200">نسخهٔ برنامه</strong>
        {data?.version&&<code dir="ltr" className="text-dark-300">v{data.version}</code>}
        <BuildIdentifier label="رابط" value={loadedBuild} fallback={import.meta.env.DEV?'توسعه':undefined}/>
        <BuildIdentifier label="سرور" value={data?.backend_build} fallback={isLoading?'…':undefined}/>
        {updateAvailable&&<BuildIdentifier label="نسخهٔ تازه" value={data?.frontend_build}/>}
        <span role="status" className={isError||updateAvailable?'text-amber-300':current?'text-emerald-300':'text-dark-400'}>{isError?'بررسی ناموفق':isLoading?'در حال بررسی…':updateAvailable?'نیاز به به‌روزرسانی':current?'به‌روز':'وضعیت نامشخص'}</span>
        <button type="button" className="btn-secondary inline-flex min-h-9 items-center gap-1.5 px-2.5 text-xs disabled:opacity-50" disabled={isFetching} onClick={()=>void refetch()}><RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${isFetching?'animate-spin':''}`}/>{isFetching?'در حال بررسی…':'بررسی به‌روزرسانی'}</button>
        {updateAvailable&&<button type="button" onClick={()=>window.location.assign(buildRecoveryUrl())} className="font-semibold text-amber-200 underline-offset-2 hover:underline">باز کردن نسخهٔ تازه</button>}
    </div>;
}
