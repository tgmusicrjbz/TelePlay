import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, X } from 'lucide-react';

import { menuGuides, settingsSteps, type Step } from './guideSteps';

const sections: Record<string, Step[]> = {
    ...menuGuides,
    menus: [
        ['.cabinet-heading h1','سه‌نقطهٔ فایل','کنار هر فایل، سه‌نقطه را بزن تا دانلود، ذخیرهٔ آفلاین و ارسال به تلگرام را ببینی. از «گزینه‌های بیشتر» به جزئیات، تگ‌ها و پیوندها می‌رسی.'],
        ['.cabinet-heading h1','سه‌نقطهٔ کشو','برای تغییر نام، پین یا جابه‌جایی، منوی کشو را باز کن. در «گزینه‌های بیشتر» می‌توانی رنگ و کاور را تغییر بدهی.'],
        ['.cabinet-heading h1','سه‌نقطهٔ جعبه','فایل‌های جعبه را با هم آفلاین ذخیره کن یا به تلگرام بفرست. برای تغییر محتوا «ویرایش جعبه» را بزن.'],
    ],
    files: [
        ['[aria-label="افزودن به کمد"]', 'فایل یا کشو اضافه کن', 'از اینجا فایل بارگذاری کن یا برای مرتب کردن فایل‌ها یک کشو بساز.'],
        ['[aria-label="جست‌وجو در کمد"], .input-search', 'فایلت را پیدا کن', 'بخشی از نام فایل را بنویس. برای برگشت به فهرست قبلی، متن جست‌وجو را پاک کن.'],
        ['[aria-label="نوع فایل"]', 'فقط چیزی را ببین که می‌خواهی', 'مثلاً «صدا» را بزن تا فایل‌های صوتی را ببینی. با «همه» فیلتر نوع فایل برداشته می‌شود.'],
        ['[aria-label="انتخاب گروهی"]', 'چند فایل را با هم جابه‌جا کن', 'انتخاب گروهی را روشن کن، فایل‌ها را تیک بزن و از نوار انتخاب، انتقال را بزن.'],
        ['[aria-label="نمای چت کشو"]', 'کشو را مثل گفتگو بخوان', 'نمای چت را باز کن تا فایل‌ها و نوشته‌های این کشو را پشت سر هم ببینی.'],
        ['[aria-label="مرتب‌سازی"]','ترتیب فایل‌ها','برای پیدا کردن فایل‌های تازه یا بزرگ، ترتیب نمایش را تغییر بده.'],
        ['[aria-label="فقط نشان‌شده‌ها"]','نشان‌شده‌ها و موارد مخفی','برای دیدن نشان‌شده‌ها یک بار بزن. با نگه داشتن همین دکمه به موارد مخفی می‌رسی.'],
        ['[aria-label="انتخاب نما"]','چیدمان کمد','بین فهرست و نماهای شبکه‌ای جابه‌جا شو.'],
        ['.cabinet-heading h1','منوی سه‌نقطه','روی کارت فایل، کشو یا جعبه، سه‌نقطه را بزن تا کارهای مربوط به همان مورد را ببینی. در اولین بازدید، راهنمای منو هم باز می‌شود.'],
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
    'settings-transfers': [
        ['[aria-label="جست‌وجوی انتقال"]','انتقال را پیدا کن','بخشی از نام فایل را برای پیدا کردن دانلود یا بارگذاری وارد کن.'],
        ['[aria-label="وضعیت انتقال"]','وضعیت کارها','با فیلتر وضعیت، کارهای در حال انجام یا ناموفق را جدا ببین.'],
    ],
    'settings-shortcuts': [
        ['[aria-label="جست‌وجوی میان‌برها"]','کلید میان‌بر','نام عملیات را جست‌وجو کن و کلید دلخواهت را برای آن تعیین کن.'],
    ],
    'settings-markdown': [
        ['[data-reading-tab="reading"]','مطالعه','فونت، اندازه و فاصلهٔ خط‌ها را برای خواندن متن تنظیم کن.'],
        ['[data-reading-tab="controls"]','نوارها و دکمه‌ها','انتخاب کن هنگام مطالعه کدام ابزارها دیده شوند و پیوست کجا قرار بگیرد.'],
        ['[data-reading-tab="themes"]','تم‌های مطالعه','برای متن و پس‌زمینه تم بساز یا یک تم ذخیره‌شده را وارد کن.'],
        ['[data-reading-tab="preview"]','پیش‌نمایش','قبل از برگشت به فایل، چیدمان و رنگ‌ها را روی یک متن نمونه ببین.'],
    ],
    'settings-studio': [
        ['[data-guide="studio-tools"]', 'ابزار را انتخاب کن', 'اول مشخص کن می‌خواهی چه تغییری در فایل بدهی. تنظیمات هر ابزار زیر همین نوار نمایش داده می‌شود.'],
        ['#media-studio-search', 'فایل ورودی را پیدا کن', 'نام فایل را جست‌وجو کن و از نتیجه‌ها انتخابش کن. قبل از شروع، تنظیمات ابزار را بررسی کن.'],
    ],
    'settings-accounts-overview': [
        ['#accounts-overview-device h2, #accounts-overview-device a','حساب‌های این دستگاه','برای ورود با حساب ذخیره‌شده، «ورود» را کنار نامش بزن یا یک حساب دیگر اضافه کن.'],
        ['#accounts-overview-workspaces h2, #accounts-overview-workspaces button','کمد فعال','برای دیدن فایل‌های یک کمد مشترک، نامش را انتخاب کن. با انتخاب کمد شخصی به فایل‌های خودت برمی‌گردی.'],
    ],
    'category-0': [
        ['[aria-label="تغییر حساب و کمد"]','تغییر حساب و کمد','از همین دکمه هم به حساب‌های ذخیره‌شده می‌رسی و هم به کمدهایی که با تو به اشتراک گذاشته‌اند.'],
        ['[aria-label="ورودی‌های ربات"]','صندوق ربات','فایل‌های منتظر تأیید را ببین و برای افزودن به کمد بررسی کن.'],
        ['[aria-label="جست‌وجو در تنظیمات"]', 'تنظیم دلخواهت را پیدا کن', 'یک کلمه مثل «ظاهر» را جست‌وجو کن و از بین نتیجه‌ها صفحهٔ موردنظر را باز کن.'],
        ['[aria-label="دسته‌های تنظیمات"] [aria-current]', 'بین دسته‌ها جابه‌جا شو', 'هر دسته ابزارهای مرتبط را کنار هم نشان می‌دهد. برای دیدن بقیهٔ دسته‌ها نوار را به طرفین بکش.'],
        ['[aria-label="دسترسی سریع تنظیمات"]','میان‌برهای تنظیمات','از این ردیف مستقیم به ابزارهای پرکاربرد برو.'],
        ['[aria-label="راهنمای تعاملی"]','اجرای دوبارهٔ راهنما','برای مرور هر آموزش، در تنظیمات علامت سؤال را بزن و موضوع را انتخاب کن.'],
    ],
    'settings-tts': [
        ['[aria-label="ابزارهای متن و صدا"]', 'جهت تبدیل را انتخاب کن', 'برای شنیدن نوشته، متن را به صدا تبدیل کن. برای پیاده کردن یک ضبط، تبدیل صدا به متن را انتخاب کن.'],
        ['[aria-label="مسیر کار"]', 'تبدیل را آماده کن', 'ورودی را مشخص کن و قبل از شروع، تنظیمات خروجی را بررسی کن. از تاریخچه می‌توانی تبدیل‌های قبلی را پیدا کنی.'],
    ],
    'settings-help': [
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
    ['.komod-side-rail nav, .komod-bottom-dock', 'بخش‌های دیگر را بشناس', 'از این نوار بین بخش‌ها جابه‌جا شو. هر بخش بار اول خودش را معرفی می‌کند. برای مرور آموزش‌ها در تنظیمات علامت سؤال را بزن.'],
];

// A replay from Settings also covers the next opening of each real menu
// during this visit. The menus live in separate React trees.
const pendingMenus = new Set<string>();

function findTarget(selector: string) {
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(node =>
        node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
}

export default function SectionGuide({ section, manual = false, blocked = false }: {
    section: string; manual?: boolean; blocked?: boolean;
}) {
    const shown = useRef(false);
    const [steps, setSteps] = useState<Step[]>([]);
    const [index, setIndex] = useState(0);
    const dialog = useRef<HTMLDialogElement>(null);
    const ring = useRef<HTMLDivElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const step = steps[index];
    const close = () => setSteps([]);

    useEffect(() => {
        if (blocked || shown.current) return;
        const account = localStorage.getItem('komod-current-account');
        const prefix = 'komod-guide:' + (account || 'local') + ':';
        const menu = section.startsWith('menu-');
        if (section === 'menus' && manual) Object.keys(menuGuides).forEach(id => pendingMenus.add(id));
        if (!manual && !pendingMenus.has(section) && localStorage.getItem(prefix + section)) return;

        // Lazy sections and the storage prompt can mount after the header.
        let timer: number;
        const start = () => {
            if (document.querySelector('[data-guide-blocker], dialog[open], .modal-backdrop') ||
                (!menu && document.querySelector('[role="dialog"][aria-modal="true"], .cabinet-context-menu'))) return;
            const intro = section === 'intro' || (!manual && !menu && !localStorage.getItem(prefix + 'intro'));
            const candidates = section === 'intro' ? common : sections[section] ?? settingsSteps(section);
            const available = candidates.filter(([selector]) => findTarget(selector));
            if (section === 'menus' || section === 'files') {
                const dots = ['[aria-label="گزینه‌های فایل"]','[aria-label="گزینه‌های کشو"]','[title="گزینه‌های جعبه"]'];
                available.forEach((item,i) => {
                    if (item[0] !== '.cabinet-heading h1') return;
                    const target = section === 'menus' ? dots[i] : dots.find(findTarget);
                    if (target && findTarget(target)) available[i] = [target,item[1],item[2]];
                });
            }
            if (!available.length) return;
            shown.current = true;
            observer.disconnect();
            pendingMenus.delete(section);
            const shared = intro && section !== 'intro' ? common.filter(([selector]) => findTarget(selector)) : [];
            if (shared.length) localStorage.setItem(prefix + 'intro', '1');
            localStorage.setItem(prefix + section, '1');
            setIndex(0);
            setSteps([...shared, ...available]);
        };
        const schedule = () => {
            if (!timer) timer = window.setTimeout(() => { timer = 0; start(); }, 350);
        };
        const observer = new MutationObserver(schedule);
        observer.observe(document.body, {childList:true, subtree:true});
        schedule();
        return () => {
            observer.disconnect();
            window.clearTimeout(timer);
            if (section === 'menus') pendingMenus.clear();
        };
    }, [section, manual, blocked]);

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
        if (target?.closest('[data-main-scroll], .cabinet-context-menu')) {
            const rect = target.getBoundingClientRect();
            if (target.closest('.cabinet-context-menu') || rect.top < 130 || rect.bottom > innerHeight - 100 || rect.left < 0 || rect.right > innerWidth)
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
        {step && createPortal(<dialog ref={dialog} data-section-guide={section} dir="rtl" aria-labelledby="guide-title" onCancel={close}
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
