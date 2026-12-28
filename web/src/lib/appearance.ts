import {getDefaults} from './visualDefaults';
import { create } from 'zustand';
import { applyAccent, applyAppearanceMode, applyTheme, getStoredAppearanceMode, getStoredTheme, isLightAppearance } from './theme';

export const palettes = {
    midnight: 'نیمه‌شب', slate: 'سنگی', signal: 'سیگنال',
    citrus: 'مرکبات', editorial: 'تحریری', pulse: 'نبض',
};
export const tabLabels = {
    files: 'کمد من', playlists: 'پلی‌لیست‌ها', speech: 'متن و صدا', downloads: 'دانلودها',
    settings: 'تنظیمات', rooms: 'هم‌پخش', activity: 'فعالیت', studio: 'استودیوی رسانه',
};
export type Tab = keyof typeof tabLabels;
export type Scope = Tab | 'global';
export type Mode = 'dark' | 'light' | 'system';
export const defaultDock:Tab[]=['speech','playlists','files','downloads','settings'];
export function dockOrder(value:unknown):Tab[]{
    if(!Array.isArray(value))return defaultDock;
    const items=[...new Set(value.filter((k):k is Tab=>typeof k==='string'&&Object.prototype.hasOwnProperty.call(tabLabels,k)))];
    return items.includes('settings')&&items.includes('files')&&items.length<=5?items:defaultDock;
}
export const chatPapers = {plain:'ساده',day:'تلگرام سبز',night:'تلگرام شب',sky:'تلگرام آبی',rose:'تلگرام صورتی',sea:'دریا',plum:'آلو',sand:'شن'};
export type Preferences = {
    chatPaper: keyof typeof chatPapers;
    chatColor?: string;
    chatStyle: 'round'|'compact'|'square';
    dock:Tab[];
    dockStyle:'morph'|'classic';
    design: 'notionyar' | 'classic';
    palette: keyof typeof palettes;
    mode: Mode;
    scale: number;
    videoActionColor?: string;
    colors: Partial<Record<Scope, string>>;
};

const validColor = (value: unknown): value is string => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
export function preferenceKey() {
    try {
        const id = localStorage.getItem('komod-current-account') || JSON.parse(localStorage.getItem('user') || 'null')?.telegram_id;
        if (localStorage.getItem('access_token') && id && /^-?\d+$/.test(String(id))) return 'teleplay.appearance.v1.' + id;
    } catch { /* Guest appearance if storage is unavailable. */ }
    return 'teleplay.appearance.v1.guest';
}

export function readAppearance(key: string): Preferences {
    let saved: Partial<Preferences> = {};
    let mode: Mode = 'dark';
    try {
        mode = isLightAppearance(getStoredAppearanceMode()) ? 'light' : 'dark';
        saved = {...getDefaults()?.appearance, ...JSON.parse(localStorage.getItem(key) || '{}')};
    } catch { /* Invalid or unavailable storage. */ }
    const colors: Preferences['colors'] = {};
    for (const scope of ['global', ...Object.keys(tabLabels)] as Scope[]) {
        const value = saved.colors?.[scope];
        if (validColor(value)) colors[scope] = value;
    }
    return {
        chatPaper:saved.chatPaper && Object.prototype.hasOwnProperty.call(chatPapers,saved.chatPaper)?saved.chatPaper:'plain',
        chatColor:validColor(saved.chatColor)?saved.chatColor:undefined,
        chatStyle:saved.chatStyle==='compact'||saved.chatStyle==='square'?saved.chatStyle:'round',
        dock:dockOrder(saved.dock),
        dockStyle:saved.dockStyle==='classic'?'classic':'morph',
        design: saved.design === 'classic' ? 'classic' : 'notionyar',
        mode: saved.mode === 'system' || saved.mode === 'light' || saved.mode === 'dark' ? saved.mode : mode,
        palette: typeof saved.palette === 'string' && Object.prototype.hasOwnProperty.call(palettes, saved.palette) ? saved.palette : 'midnight',
        scale: typeof saved.scale === 'number' && Number.isFinite(saved.scale) ? Math.max(.85, Math.min(1.5, saved.scale)) : 1,
        videoActionColor: validColor(saved.videoActionColor) ? saved.videoActionColor : undefined,
        colors,
    };
}

const initialKey = preferenceKey();
const system = window.matchMedia?.('(prefers-color-scheme: dark)');

export const useAppearance = create<{
    key: string;
    prefs: Preferences;
    settingsView: string;
    systemDark: boolean;
    unsaved: boolean;
}>(() => ({
    key: initialKey, prefs: readAppearance(initialKey), settingsView: 'home',
    systemDark: system?.matches ?? true, unsaved: false,
}));

export function refreshAppearance(){
    const key=preferenceKey();
    if(!useAppearance.getState().unsaved)useAppearance.setState({key,prefs:readAppearance(key)});
}

export function loadAccountAppearance() {
    const key = preferenceKey();
    if (key !== useAppearance.getState().key) useAppearance.setState({ key, prefs: readAppearance(key), unsaved: false });
}

export function watchAppearance() {
    const sync = () => useAppearance.setState({ systemDark: system?.matches ?? true });
    sync();
    system?.addEventListener('change', sync);
    return () => system?.removeEventListener('change', sync);
}

export function updateAppearance(patch: Partial<Preferences>) {
    const { key, prefs } = useAppearance.getState();
    const next = { ...prefs, ...patch };
    let unsaved = false;
    try {
        // An explicit reset to theme colors must survive an admin color fallback.
        localStorage.setItem(key, JSON.stringify({...next, chatColor:next.chatColor??null, videoActionColor:next.videoActionColor??null}));
    } catch { unsaved = true; }
    useAppearance.setState({ prefs: next, unsaved });
}

export function setAccent(scope: Scope, hex: string) {
    const colors = { ...useAppearance.getState().prefs.colors };
    if (!hex) delete colors[scope];
    else if (validColor(hex)) colors[scope] = hex;
    else return;
    updateAppearance({ colors });
}

export function appearanceTab(section: Tab, view: string): Tab {
    if (section !== 'settings') return section;
    return view === 'tts' ? 'speech' : view === 'studio' ? 'studio' : 'settings';
}

export function resolvedMode(mode: Mode, dark: boolean) {
    return mode === 'system' ? (dark ? 'dark' : 'light') : mode;
}

// The kit owns the palette values. Tailwind utilities also need RGB channels
// so that translucent fills and borders can keep their original opacity.
const channels = (hex: string) => {
    const full = hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1);
    return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16)).join(' ');
};
const surfaces = {
    'app-white': 'text-color', 'dark-50': 'text-color', 'dark-100': 'text-color', 'dark-200': 'text-color',
    'dark-300': 'hint-color', 'dark-400': 'hint-color', 'dark-500': 'hint-color', 'dark-600': 'input-border',
    'dark-700': 'card-border', 'dark-800': 'input-bg', 'dark-850': 'card-bg', 'dark-900': 'card-bg', 'dark-950': 'bg-color',
};

export function renderAppearance(prefs: Preferences, tab: Tab | null, systemDark: boolean) {
    const root = document.documentElement;
    const meta = document.querySelector('meta[name="theme-color"]');
    root.classList.toggle('ny', prefs.design === 'notionyar');
    if (prefs.design === 'classic') {
        delete root.dataset.nyPalette;
        delete root.dataset.nyTheme;
        for (const name of [...Object.keys(surfaces), 'ny-scale', 'ny-custom', 'ny-contrast', 'accent-ink']) {
            root.style.removeProperty('--' + name);
        }
        applyAppearanceMode(getStoredAppearanceMode());
        applyTheme(getStoredTheme());
        meta?.setAttribute('content', '#7c3aed');
        return;
    }
    const mode = resolvedMode(prefs.mode, systemDark);
    applyAppearanceMode(mode);
    root.dataset.nyPalette = prefs.palette;
    root.dataset.nyTheme = mode;
    root.style.setProperty('--ny-scale', String(prefs.scale));
    const css = getComputedStyle(root);
    const token = (name: string) => css.getPropertyValue('--ny-' + name).trim();
    const accent = (tab && prefs.colors[tab]) || prefs.colors.global || token('button-color') || '#295de2';
    const bg = token('bg-color');
    const values = Object.entries(surfaces).map(([name, source]) => [name, token(source)]);
    for (const [name, value] of values) {
        if (value) root.style.setProperty('--' + name, channels(value));
    }
    root.style.setProperty('--ny-custom', accent);
    root.style.setProperty('--ny-contrast', applyAccent(accent) || '#fff');
    root.style.setProperty('--accent-ink', mode === 'light' ? 'var(--light-accent-ink)' : 'var(--primary-200)');
    meta?.setAttribute('content', bg);
}
