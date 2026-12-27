import { type ReactNode, useState } from 'react';
import { Film } from 'lucide-react';
import { useTagSettings } from '../lib/api';
import { DisplayFields, getCardDisplayPreferences, saveCardDisplayPreferences } from '../lib/cardDisplay';

const options: Array<[keyof DisplayFields, string]> = [
    ['fileDescription','توضیحات فایل'], ['fileType','نوع فایل'], ['fileSize','حجم فایل'], ['fileDuration','مدت پخش'],
    ['fileProgress','پیشرفت پخش'], ['folderCount','تعداد فایل‌های کشو'], ['folderDescription','توضیحات کشو'], ['statusBadges','نشان‌ها'],
];

export default function CardDisplaySettings({ children }: { children?: ReactNode }) {
    const [prefs, setPrefs] = useState(getCardDisplayPreferences);
    const { data: tags } = useTagSettings();
    const toggle = (key: keyof DisplayFields) => {
        const next = { ...prefs, [key]: !prefs[key] };
        setPrefs(next);
        saveCardDisplayPreferences(next);
    };

    const { desktopList, mobileList, splitDrawerContents: _split, ...fields } = prefs;
    const listViews = [
        ['mobileList','موبایل',mobileList],
        ['desktopList','دسکتاپ',desktopList],
    ] as const;
    const updateList = (scope: 'desktopList'|'mobileList', value?: DisplayFields) => {
        const next = {...prefs, [scope]:value};
        setPrefs(next);
        saveCardDisplayPreferences(next);
    };
    const listOptions: typeof options = [...options, ['fileTags','تگ‌ها'], ['fileDate','تاریخ ویرایش فایل'], ['folderDate','تاریخ ویرایش کشو']];
    const shownTags = ['نمونه','ویدیو','آموزش','کمد','مطالعه','ذخیره'].slice(0,tags?.display_limit ?? 0);
    return <div className="mt-4 space-y-3">
        <fieldset>
            <legend className="mb-2 text-sm">محتوای داخل کشو</legend>
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-dark-950/50 p-1">
                {['کنار هم','کشوها و فایل‌ها جدا'].map((label,index)=><button type="button" key={label}
                    aria-pressed={prefs.splitDrawerContents===Boolean(index)}
                    className={`min-h-11 rounded-lg px-2 text-xs ${prefs.splitDrawerContents===Boolean(index)?'app-control-selected':'text-dark-300'}`}
                    onClick={()=>{const next={...prefs,splitDrawerContents:Boolean(index)};setPrefs(next);saveCardDisplayPreferences(next)}}>{label}</button>)}
            </div>
        </fieldset>
        {listViews.map(([scope,device,saved])=>{
            const list = saved ?? {...fields,folderDate:scope==='desktopList' && fields.folderDate,fileTags:tags?.show_file_tags??false};
            return <details key={scope} className="border-b border-white/10 pb-2">
            <summary className="cursor-pointer py-2 text-sm font-semibold">فیلدهای نمای فهرست در {device}</summary>
            <div className="grid gap-x-3 sm:grid-cols-2">
                {listOptions.map(([key,label])=><label key={key} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                    <input className="h-4 w-4 accent-primary-500" type="checkbox" checked={list[key]} onChange={()=>updateList(scope,{...list,[key]:!list[key]})}/>{label}
                </label>)}
            </div>
            {saved && <button className="btn-secondary mt-2 text-xs" onClick={()=>updateList(scope)}>هماهنگ با کارت‌ها</button>}
        </details>;
        })}
        <h4 className="text-sm font-semibold">نمای کارت‌ها</h4>
        <div className="grid gap-2 sm:grid-cols-2">
            {children}
            {options.map(([key,label]) => <button type="button" role="switch" aria-checked={prefs[key]} key={key} onClick={() => toggle(key)} className="flex items-center gap-3 rounded-2xl border border-white/[.07] bg-dark-800/45 p-3 text-right transition hover:bg-dark-800/70">
                <strong className="min-w-0 flex-1 text-sm">{label}</strong>
                <span aria-hidden="true" className={`relative h-7 w-12 shrink-0 rounded-full p-1 transition ${prefs[key]?'bg-primary-500/40':'bg-dark-700'}`}><span className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${prefs[key]?'-translate-x-5':'translate-x-0'}`}/></span>
            </button>)}
        </div>
        <section className="rounded-2xl border border-white/[.07] bg-dark-950/35 p-3" aria-label="پیش‌نمایش چیدمان کارت‌ها">
            <h4 className="mb-2 text-xs font-semibold text-dark-300">پیش‌نمایش زنده</h4>
            <div className="grid gap-2 md:grid-cols-2">
                <div className="min-w-0 rounded-xl border border-white/[.07] bg-dark-800/50 p-3">
                    <div className="flex items-center gap-2"><Film aria-hidden="true" className="h-4 w-4 shrink-0 text-violet-500 dark:text-violet-300"/><strong className="min-w-0 flex-1 truncate text-sm">ویدیوی نمونه</strong>{prefs.statusBadges&&<span className="rounded-md bg-primary-500/15 px-1.5 text-xs text-primary-200">نشان‌شده</span>}</div>
                    {prefs.fileDescription&&<p className="mt-1 text-xs text-dark-300">توضیحات فایل</p>}
                    <div className="flex flex-wrap gap-x-2 text-xs text-dark-300">{prefs.fileType&&<span>ویدیو</span>}{prefs.fileSize&&<span>۲۴ مگابایت</span>}{prefs.fileDuration&&<span>۲ دقیقه</span>}</div>
                    {tags?.show_file_tags&&<div className="mt-2 flex flex-wrap gap-1">{shownTags.map(tag=><span key={tag} className="rounded-md bg-white/[.06] px-1.5 text-[10px] text-dark-200">#{tag}</span>)}</div>}
                    {prefs.fileProgress&&<div aria-label="نمونهٔ پیشرفت پخش" className="mt-2 h-1 overflow-hidden rounded-full bg-white/10"><div className="h-full w-1/3 rounded-full bg-primary-400"/></div>}
                </div>
                <div className="min-w-0 rounded-xl border border-white/[.07] bg-dark-800/50 p-3">
                    <strong className="block truncate text-sm">کشوی نمونه</strong>
                    {prefs.folderDescription&&<p className="mt-1 text-xs text-dark-300">توضیحات کشو</p>}
                    {prefs.folderCount&&<p className="mt-1 text-xs text-dark-300">۳ فایل</p>}
                </div>
            </div>
        </section>
    </div>;
}
