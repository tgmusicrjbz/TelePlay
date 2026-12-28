import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, HelpCircle, X } from 'lucide-react';

type Step = [selector: string, title: string, hint: string];

const sections: Record<string, Step[]> = {
    files: [
        ['[aria-label="افزودن به کمد"]', 'فایل یا کشو اضافه کن', 'از اینجا فایل بارگذاری کن یا برای مرتب کردن فایل‌ها یک کشو بساز.'],
        ['[aria-label="جست‌وجو در کمد"], .input-search', 'فایلت را پیدا کن', 'بخشی از نام فایل را بنویس. برای برگشت به فهرست قبلی، متن جست‌وجو را پاک کن.'],
        ['[aria-label="نوع فایل"]', 'فقط چیزی را ببین که می‌خواهی', 'مثلاً «صدا» را بزن تا فایل‌های صوتی را ببینی. با «همه» فیلتر نوع فایل برداشته می‌شود.'],
        ['[aria-label="انتخاب گروهی"]', 'چند فایل را با هم جابه‌جا کن', 'انتخاب گروهی را روشن کن، فایل‌ها را تیک بزن و از نوار انتخاب، انتقال را بزن.'],
        ['[aria-label="نمای چت کشو"]', 'کشو را مثل گفتگو بخوان', 'نمای چت را باز کن تا فایل‌ها و نوشته‌های این کشو را پشت سر هم ببینی.'],
    ],
    playlists: [
        ['[data-guide="create-playlist"]', 'پلی‌لیست بساز', 'یک نام برای فهرستت انتخاب کن. بعد از ساخت، پلی‌لیست را باز کن و فایل‌ها را اضافه کن.'],
        ['[aria-label="نوع پلی‌لیست"]', 'آهنگ یا ویدیو؟', 'نوع دلخواهت را انتخاب کن. «همه» دوباره هر دو نوع پلی‌لیست را نشان می‌دهد.'],
        ['[aria-label="مرتب‌سازی پلی‌لیست‌ها"]', 'ترتیب فهرست را عوض کن', 'برای چیدن پلی‌لیست‌ها به سلیقهٔ خودت، ترتیب دستی را انتخاب کن.'],
        ['.playlist-detail-actions [aria-label="افزودن فایل"]', 'فایل اضافه کن', 'با دکمهٔ مثبت، فایل‌های کمد را به این پلی‌لیست اضافه کن.'],
        ['.playlist-detail-actions', 'پخش را شروع کن', 'از اولین فایل شروع کن یا اگر چند فایل داری، پخش تصادفی را بزن.'],
    ],
    downloads: [
        ['[aria-label="دسته دانلودها"]', 'دانلودها را پیدا کن', 'نوع فایل را انتخاب کن تا فقط همان دسته از فایل‌های ذخیره‌شده روی این دستگاه را ببینی.'],
        ['[data-guide="offline-playlist"]', 'پلی‌لیست آفلاین بساز', 'فایل‌های دانلودشده را کنار هم بچین تا بدون اینترنت هم بتوانی آن‌ها را پخش کنی.'],
        ['[aria-label="مدیریت حافظه"]', 'فضای دستگاه را بررسی کن', 'مدیریت حافظه را باز کن تا ببینی دانلودها چقدر جا گرفته‌اند.'],
    ],
    settings: [
        ['[data-guide="studio-tools"]', 'ابزار را انتخاب کن', 'اول مشخص کن می‌خواهی چه تغییری در فایل بدهی. تنظیمات هر ابزار زیر همین نوار نمایش داده می‌شود.'],
        ['#media-studio-search', 'فایل ورودی را پیدا کن', 'نام فایل را جست‌وجو کن و از نتیجه‌ها انتخابش کن. قبل از شروع، تنظیمات ابزار را بررسی کن.'],
        ['[aria-label="جست‌وجو در تنظیمات"]', 'تنظیم دلخواهت را پیدا کن', 'یک کلمه مثل «ظاهر» را جست‌وجو کن و از بین نتیجه‌ها صفحهٔ موردنظر را باز کن.'],
        ['[aria-label="دسته‌های تنظیمات"]', 'بین دسته‌ها جابه‌جا شو', 'هر دسته ابزارهای مرتبط را کنار هم نشان می‌دهد. برای دیدن بقیهٔ دسته‌ها نوار را به طرفین بکش.'],
        ['[aria-label="ابزارهای متن و صدا"]', 'جهت تبدیل را انتخاب کن', 'برای شنیدن نوشته، متن را به صدا تبدیل کن. برای پیاده کردن یک ضبط، تبدیل صدا به متن را انتخاب کن.'],
        ['[aria-label="مسیر کار"]', 'تبدیل را آماده کن', 'ورودی را مشخص کن و قبل از شروع، تنظیمات خروجی را بررسی کن. از تاریخچه می‌توانی تبدیل‌های قبلی را پیدا کنی.'],
        ['[data-settings-view="help"] input', 'در راهنما جست‌وجو کن', 'موضوعی مثل «کشو» را بنویس. برای دیدن جزئیات هر موضوع، حالت پیشرفته را انتخاب کن.'],
    ],
    rooms: [
        ['[data-guide="join-room"]', 'وارد هم‌پخش شو', 'لینک یا کدی را که از میزبان گرفته‌ای اینجا وارد کن و دکمهٔ کنار آن را بزن.'],
        ['[data-guide="create-room"]', 'میزبان شو', 'یک هم‌پخش تازه بساز و لینک ورود را برای همراهانت بفرست.'],
    ],
    activity: [
        ['[aria-label="جست‌وجو در کمد"], .input-search', 'در فعالیت‌ها بگرد', 'بخشی از نام فایل را وارد کن تا پیدایش کنی.'],
    ],
};

const common: Step[] = [
    ['.app-header [aria-label="دسترسی سریع"]', 'ظاهر برنامه را تغییر بده', 'از دسترسی سریع، رنگ برنامه و حالت روشن یا تیره را انتخاب کن.'],
    ['.komod-side-rail nav, .komod-bottom-dock', 'بخش‌های دیگر را بشناس', 'از این نوار به بخش دیگری برو و برای دیدن راهنمای همان صفحه، علامت سؤال را بزن.'],
];

function findTarget(selector: string) {
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(node =>
        node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
}

export default function SectionGuide({ section }: { section: string }) {
    const [steps, setSteps] = useState<Step[]>([]);
    const [index, setIndex] = useState(0);
    const dialog = useRef<HTMLDialogElement>(null);
    const ring = useRef<HTMLDivElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const step = steps[index];
    const close = () => setSteps([]);

    useLayoutEffect(() => {
        const modal = dialog.current;
        if (!modal) return;
        modal.showModal();
        const onKey = (event: KeyboardEvent) => {
            event.stopPropagation();
            if (event.key === 'ArrowLeft') setIndex(i => Math.min(i + 1, steps.length - 1));
            if (event.key === 'ArrowRight') setIndex(i => Math.max(0, i - 1));
        };
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('keydown', onKey, true);
            modal.close();
        };
    }, [steps]);

    useLayoutEffect(() => {
        if (!step) return;
        const card = panel.current!;
        const outline = ring.current!;
        const position = () => {
            const target = findTarget(step[0]);
            if (!target) { setSteps([]); return; }
            const { innerWidth: width, innerHeight: height } = window;
            const rect = target.getBoundingClientRect();
            Object.assign(outline.style, {
                left: rect.left - 4 + 'px', top: rect.top - 4 + 'px',
                width: rect.width + 8 + 'px', height: rect.height + 8 + 'px',
            });
            const rail = target.closest('.komod-side-rail');
            const below = height - rect.bottom >= rect.top;
            card.style.maxHeight = (rail ? height - 24 : Math.max(100, Math.max(height - rect.bottom, rect.top) - 30)) + 'px';
            const left = rail ? rect.left - card.offsetWidth - 18 : rect.left + (rect.width - card.offsetWidth) / 2;
            const top = rail ? (height - card.offsetHeight) / 2 : below ? rect.bottom + 18 : rect.top - card.offsetHeight - 18;
            card.style.left = Math.max(12, Math.min(left, width - card.offsetWidth - 12)) + 'px';
            card.style.top = Math.max(12, top) + 'px';
        };
        const target = findTarget(step[0]);
        if (target?.closest('[data-main-scroll]')) {
            const rect = target.getBoundingClientRect();
            if (rect.top < 80 || rect.bottom > innerHeight - 100 || rect.left < 0 || rect.right > innerWidth)
                target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        }
        card.scrollTop = 0;
        position();
        const observer = new ResizeObserver(position);
        if (target) observer.observe(target);
        observer.observe(card);
        window.addEventListener('resize', position);
        window.addEventListener('scroll', position, true);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', position);
            window.removeEventListener('scroll', position, true);
        };
    }, [step]);

    return <>
        <button type="button" aria-label="راهنمای تعاملی" title="راهنمای تعاملی" aria-haspopup="dialog"
            className="btn-icon h-10 w-10 shrink-0" onClick={() => {
                setIndex(0);
                setSteps([...(sections[section] ?? []), ...common].filter(([selector]) => findTarget(selector)));
            }}><HelpCircle className="h-5 w-5"/></button>
        {step && createPortal(<dialog ref={dialog} dir="rtl" aria-labelledby="guide-title" onCancel={close}
            onClick={event => { if (event.target === event.currentTarget) close(); }}
            className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-hidden bg-transparent p-0 text-white backdrop:bg-transparent">
            <div ref={ring} aria-hidden="true" className="pointer-events-none absolute rounded-2xl border-2 border-primary-400 shadow-[0_0_0_200vmax_rgba(0,0,0,.66)]"/>
            <div ref={panel} className="absolute w-[min(21rem,calc(100%-24px))] overflow-auto overscroll-contain rounded-2xl border border-white/10 bg-dark-900 p-4 text-right shadow-2xl">
                <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-primary-300">مرحلهٔ {(index+1).toLocaleString('fa-IR')} از {steps.length.toLocaleString('fa-IR')}</span>
                    <button type="button" aria-label="بستن راهنما" onClick={close} className="btn-icon -my-1 -ml-2 h-10 w-10"><X size={18}/></button>
                </div>
                <div aria-live="polite" aria-atomic="true">
                    <h2 id="guide-title" className="mt-2 font-bold">{step[1]}</h2>
                    <p className="mt-1 text-sm leading-7 text-dark-200">{step[2]}</p>
                </div>
                <div className="mt-4 flex items-center justify-between">
                    <button type="button" className="min-h-11 px-2 text-sm text-dark-300" onClick={index ? () => setIndex(index-1) : close}>{index ? 'قبلی' : 'رد کردن'}</button>
                    <button type="button" className="btn-primary flex min-h-11 items-center gap-2 px-5 text-sm" onClick={index+1 === steps.length ? close : () => setIndex(index+1)}>
                        {index+1 === steps.length ? 'پایان' : <>بعدی <ArrowLeft size={16}/></>}
                    </button>
                </div>
            </div>
        </dialog>, document.body)}
    </>;
}
