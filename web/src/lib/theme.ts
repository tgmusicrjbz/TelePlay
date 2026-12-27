import {getDefaults} from './visualDefaults';
export const colorThemes = {
    violet: { label: 'بنفش', dot: '#a855f7', shades: ['250 245 255','243 232 255','233 213 255','216 180 254','192 132 252','168 85 247','147 51 234','124 58 237','107 33 168','88 28 135','59 7 100'] },
    blue: { label: 'آبی', dot: '#3b82f6', shades: ['239 246 255','219 234 254','191 219 254','147 197 253','96 165 250','59 130 246','37 99 235','29 78 216','30 64 175','30 58 138','23 37 84'] },
    emerald: { label: 'زمردی', dot: '#10b981', shades: ['236 253 245','209 250 229','167 243 208','110 231 183','52 211 153','16 185 129','5 150 105','4 120 87','6 95 70','6 78 59','2 44 34'] },
    rose: { label: 'رز', dot: '#f43f5e', shades: ['255 241 242','255 228 230','254 205 211','253 164 175','251 113 133','244 63 94','225 29 72','190 18 60','159 18 57','136 19 55','76 5 25'] },
    amber: { label: 'کهربایی', dot: '#f59e0b', shades: ['255 251 235','254 243 199','253 230 138','252 211 77','251 191 36','245 158 11','217 119 6','180 83 9','146 64 14','120 53 15','69 26 3'] },
} as const;

export type ColorTheme = keyof typeof colorThemes;
export type ActiveTheme = ColorTheme | 'custom';
export const appearanceThemes = {
    dark: { label: 'نیمه‌شب', description: 'پوسته فعلی با زمینه سرمه‌ای', colors: ['#0f172a', '#020617', '#a855f7'] },
    black: { label: 'مشکی', description: 'مشکی عمیق و کم‌نور', colors: ['#111113', '#000000', '#a855f7'] },
    graphite: { label: 'ذغالی', description: 'خنثی و نرم با خاکستری تیره', colors: ['#27272a', '#09090b', '#a855f7'] },
    ocean: { label: 'اقیانوسی', description: 'سرمه‌ای و فیروزه‌ای آرام', colors: ['#123b48', '#020d13', '#22d3ee'] },
    forest: { label: 'جنگلی', description: 'سبز تیره و طبیعی', colors: ['#1f4939', '#05120e', '#34d399'] },
    plum: { label: 'آلویی', description: 'بنفش گرم و عمیق', colors: ['#51365f', '#100815', '#e879f9'] },
    sepia: { label: 'قهوه‌ای گرم', description: 'گرم و مناسب مطالعه طولانی', colors: ['#62452f', '#140d09', '#f59e0b'] },
    light: { label: 'روشن', description: 'سفید و خوانا برای محیط پرنور', colors: ['#ffffff', '#eef2ff', '#7c3aed'] },
    aurora: { label: 'شفق تاریک', description: 'سرمه‌ای عمیق با ته‌رنگ سبز', colors: ['#16384a', '#050b13', '#2dd4bf'] },
    burgundy: { label: 'شرابی', description: 'قرمز تیره و گرم با کنتراست نرم', colors: ['#542737', '#16080d', '#fb7185'] },
    paper: { label: 'کاغذ گرم', description: 'روشن و کرم برای مطالعه طولانی', colors: ['#fffdf7', '#f5ecdc', '#b7791f'] },
    mist: { label: 'مه روشن', description: 'خاکستری روشن، آرام و خنثی', colors: ['#ffffff', '#e8edf2', '#475569'] },
    lavender: { label: 'یاسی روشن', description: 'روشن با سایه‌های ملایم بنفش', colors: ['#fdfbff', '#eee9f8', '#8b5cf6'] },
} as const;
export type AppearanceMode = keyof typeof appearanceThemes;
export const isLightAppearance = (mode: AppearanceMode) => ['light','paper','mist','lavender'].includes(mode);

export const getStoredAppearanceMode = (): AppearanceMode => {
    const stored = localStorage.getItem('komod-appearance-mode')??getDefaults()?.classicMode;
    return stored && stored in appearanceThemes ? stored as AppearanceMode : 'dark';
};
export const applyAppearanceMode = (mode: AppearanceMode) => {
    const light=isLightAppearance(mode);
    document.documentElement.classList.toggle('light', light);
    document.documentElement.classList.toggle('dark', !light);
    document.documentElement.dataset.appearance = mode;
    document.documentElement.style.colorScheme = light ? 'light' : 'dark';
};

export const getStoredTheme = (): ActiveTheme => {
    const saved = localStorage.getItem('komod-color-theme')??getDefaults()?.classicTheme;
    return saved === 'custom' || (saved && Object.prototype.hasOwnProperty.call(colorThemes, saved)) ? saved as ActiveTheme : 'violet';
};

type RGB = [number, number, number];
const shadeSteps = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const mix = (base: RGB, target: RGB, amount: number): RGB => base.map((value, index) => Math.round(value + (target[index] - value) * amount)) as RGB;

const luminance = (rgb: RGB) => {
    const [red, green, blue] = rgb.map(channel => {
        const srgb = channel / 255;
        return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const darkenToLuminance = (rgb: RGB, limit: number): RGB => {
    if (luminance(rgb) <= limit) return rgb;
    let lower = 0;
    let upper = 1;
    for (let step = 0; step < 10; step++) {
        const scale = (lower + upper) / 2;
        if (luminance(mix([0, 0, 0], rgb, scale)) <= limit) lower = scale;
        else upper = scale;
    }
    return mix([0, 0, 0], rgb, lower);
};

const applyPalette = (palette: readonly string[]) => {
    const style = document.documentElement.style;
    shadeSteps.forEach((shade, index) => style.setProperty(`--primary-${shade}`, palette[index]));

    // Keep accent labels readable on tinted light surfaces and white labels readable on solid fills.
    const fillLimits = [0.17, 0.145, 0.12, 0.095];
    fillLimits.forEach((limit, index) => {
        const shade = palette[index + 4].split(' ').map(Number) as RGB;
        style.setProperty(`--light-fill-${shadeSteps[index + 4]}`, darkenToLuminance(shade, limit).join(' '));
    });
    const ink = palette[7].split(' ').map(Number) as RGB;
    style.setProperty('--light-accent-ink', darkenToLuminance(ink, 0.095).join(' '));
};

export const applyAccent = (hex: string) => {
    const match = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
    if (!match) return;
    const base: RGB = [parseInt(match[1],16),parseInt(match[2],16),parseInt(match[3],16)];
    const values = [.92,.82,.68,.5,.25,0,-.13,-.28,-.43,-.57,-.72];
    applyPalette(values.map(value => (
        value >= 0 ? mix(base, [255, 255, 255], value) : mix(base, [0, 0, 0], -value)
    ).join(' ')));
    return luminance(base) > .179 ? '#000' : '#fff';
};

export const applyCustomTheme = (hex: string) => {
    if (!applyAccent(hex)) return;
    try { localStorage.setItem('komod-custom-color', hex.startsWith('#') ? hex : '#' + hex); }
    catch { /* The selected palette still works when storage is full. */ }
};
export const applyTheme = (theme: ActiveTheme) => {
    if (theme === 'custom') { applyAccent(localStorage.getItem('komod-custom-color') || getDefaults()?.customColor || '#a855f7'); return; }
    applyPalette(colorThemes[theme].shades);
};
