import { useQuery } from '@tanstack/react-query';
import { RefreshCw, ScanSearch } from 'lucide-react';
import { api } from '../lib/api';
import { buildRecoveryUrl } from '../lib/appRecovery';

type BuildInfo = { version:string|null; frontend_build:string|null; backend_build:string };

export default function AdminVersionCard() {
    const loadedBuild = document.querySelector<HTMLMetaElement>('meta[name="komod-build-id"]')?.content || null;
    const { data, isLoading, isFetching, isError, refetch } = useQuery({
        queryKey: ['adminVersion'],
        queryFn: async () => (await api.get<BuildInfo>('/admin/version')).data,
        retry: 1,
        staleTime: 30_000,
    });
    const updateAvailable = Boolean(loadedBuild && data?.frontend_build && loadedBuild !== data.frontend_build);
    const current = Boolean(loadedBuild && data?.frontend_build && loadedBuild === data.frontend_build);

    return <section className="rounded-2xl border border-white/[.07] bg-dark-900/70 p-4 sm:p-5" aria-label="نسخهٔ برنامه">
        <div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary-500/10 text-primary-300"><ScanSearch className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="font-bold">نسخهٔ برنامه</h2><p className="mt-1 text-xs text-dark-400">شناسهٔ هر ساخت برای بررسی انتشار تغییر می‌کند.</p></div><button type="button" className="btn-icon h-9 w-9" disabled={isFetching} onClick={()=>void refetch()} aria-label="بررسی دوباره نسخه" title="بررسی دوباره نسخه"><RefreshCw className={`h-4 w-4 ${isFetching?'animate-spin':''}`}/></button></div>
        <div className="mt-4 grid gap-2 sm:grid-cols-3">
            <BuildValue label="نسخهٔ بازشده در این دستگاه" value={loadedBuild || (import.meta.env.DEV?'حالت توسعه':'نامشخص')}/>
            <BuildValue label="آخرین نسخهٔ رابط روی سرور" value={isLoading?'در حال بررسی…':data?.frontend_build||'نامشخص'}/>
            <BuildValue label="شناسهٔ سرور" value={isLoading?'در حال بررسی…':data?.backend_build||'نامشخص'}/>
        </div>
        {data?.version&&<p className="mt-3 text-xs text-dark-400">شمارهٔ انتشار: <span dir="ltr" className="inline-block font-mono text-dark-200">{data.version}</span></p>}
        {isError?<p className="mt-3 text-xs text-amber-200">بررسی نسخهٔ سرور انجام نشد. دوباره تلاش کن.</p>:updateAvailable?<div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/20 bg-amber-500/[.08] px-3 py-2"><p className="text-xs text-amber-100">نسخهٔ تازه‌تری منتشر شده و هنوز روی این دستگاه باز نیست.</p><button type="button" onClick={()=>window.location.assign(buildRecoveryUrl())} className="rounded-lg bg-amber-400/15 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-400/25">باز کردن نسخهٔ تازه</button></div>:current?<p className="mt-3 text-xs text-emerald-300">آخرین نسخهٔ منتشرشدهٔ رابط روی این دستگاه باز است.</p>:null}
    </section>;
}

function BuildValue({label,value}:{label:string;value:string}) {
    return <div className="min-w-0 rounded-xl border border-white/[.06] bg-dark-950/45 px-3 py-2.5"><span className="block text-[11px] text-dark-400">{label}</span><strong dir="ltr" className="mt-1 block truncate text-left font-mono text-sm text-dark-100" title={value}>{value}</strong></div>;
}
