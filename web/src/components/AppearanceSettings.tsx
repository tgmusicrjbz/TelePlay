import { visibleSection } from '../lib/features';
import { Check, CheckSquare } from './Checks';
import '../notionyar/appearance.css';
import { useEffect, useState } from 'react';
import { Monitor, Moon, Palette, RotateCcw, Square, Sun } from 'lucide-react';
import { palettes, resolvedMode, setAccent, tabLabels, updateAppearance, useAppearance, type Scope, type Tab } from '../lib/appearance';
import { allPalettes, getQuickColorOptions, getQuickPalettes, quickAccessChanged, saveQuickPalettes } from '../lib/quickAccess';
import ModalShell from './ModalShell';

const modes = [
    ['dark', 'تاریک', Moon], ['light', 'روشن', Sun], ['system', 'دستگاه', Monitor],
] as const;

export function DesignSwitch() {
    const { prefs, unsaved } = useAppearance();
    return <>
        <div className="mt-4 grid grid-cols-2 gap-2" role="group" aria-label="رابط کاربری">
            {(['notionyar', 'classic'] as const).map(design => <button key={design} type="button"
                aria-pressed={prefs.design === design} onClick={() => updateAppearance({ design })}
                className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border px-2 text-sm font-semibold ${prefs.design === design ? 'app-control-selected border-transparent' : 'border-white/10 text-dark-300'}`}>
                {prefs.design === design && <Check size={18}/>}
                {design === 'notionyar' ? 'طراحی تخت' : 'کلاسیک'}
            </button>)}
        </div>
        {unsaved && <p role="status" className="mt-2 text-sm text-amber-300">امکان ذخیره در مرورگر نیست. تغییرات فقط تا زمان بازخوانی صفحه می‌ماند.</p>}
    </>;
}

export function QuickPalettes({editing=false}:{editing?:boolean}) {
    const {prefs,systemDark}=useAppearance();
    const classic=prefs.design==='classic';
    const theme=resolvedMode(prefs.mode,systemDark);
    const [chosen,setChosen]=useState(()=>getQuickPalettes(classic?[]:allPalettes));
    useEffect(()=>{
        const sync=()=>setChosen(getQuickPalettes(classic?[]:allPalettes));
        sync();
        window.addEventListener(quickAccessChanged,sync);
        return ()=>window.removeEventListener(quickAccessChanged,sync);
    },[classic]);
    if(!editing && !chosen.length) return null;
    return <div role="group" aria-label="پوسته‌های طراحی تخت" className="grid grid-cols-2 gap-1.5 text-xs">
        {(editing?allPalettes:chosen).map(palette=>{
            const checked=chosen.includes(palette);
            const active=!classic&&prefs.palette===palette;
            const Box=checked?CheckSquare:Square;
            return <button key={palette} type="button"
                {...(editing?{role:'checkbox','aria-checked':checked}:{'aria-pressed':active})}
                className={`flex min-h-11 min-w-0 items-center gap-1.5 rounded-xl border px-2 ${(editing?checked:active)?'border-primary-400/40 bg-primary-500/10':'border-white/10'}`}
                onClick={()=>editing?saveQuickPalettes(checked?chosen.filter(item=>item!==palette):[...chosen,palette]):updateAppearance({design:'notionyar',palette})}>
                <span aria-hidden className="ny ny-sample shrink-0" data-ny-palette={palette} data-ny-theme={theme}><i/><i/><i/></span>
                <span className="min-w-0 flex-1 truncate text-right">{palettes[palette]}</span>
                {editing?<Box size={16} aria-hidden className="shrink-0"/>:active&&<Check size={16} aria-hidden className="shrink-0"/>}
            </button>;
        })}
    </div>;
}

export function AppearancePicker({ compact = false }: { compact?: boolean }) {
    const { prefs, systemDark } = useAppearance();
    const theme = resolvedMode(prefs.mode, systemDark);
    return <div className="ny-stack mt-4 text-sm">
        <div className="ny-modes" role="group" aria-label="روشنی پوسته">
            {modes.map(([mode, label, Icon]) => <button type="button" key={mode} className="ny-button"
                aria-pressed={prefs.mode === mode} onClick={() => updateAppearance({ mode })}>
                <Icon aria-hidden/>{label}
            </button>)}
        </div>
        {compact?<QuickPalettes/>:<div className="ny-palettes" role="group" aria-label="پالت رنگ">
            {(Object.keys(palettes) as (keyof typeof palettes)[]).map(palette =>
                <button key={palette} type="button" aria-pressed={prefs.palette === palette}
                    onClick={() => updateAppearance({ palette })}>
                    <span aria-hidden className="ny ny-sample" data-ny-palette={palette} data-ny-theme={theme}>
                        <i/><i/><i/>
                    </span>
                    <span>{palettes[palette]}</span>
                    {prefs.palette === palette && <Check size={16} aria-hidden/>}
                </button>)}
        </div>}
        {!compact && <div className="ny-size">
            <label htmlFor="ny-font-scale">اندازهٔ نوشته‌ها</label>
            <output>{Math.round(prefs.scale * 100).toLocaleString('fa-IR')}٪</output>
            <input id="ny-font-scale" dir="ltr" type="range" min=".85" max="1.5" step=".05"
                value={prefs.scale} onChange={e => updateAppearance({ scale: e.target.valueAsNumber })}/>
            <button type="button" className="ny-button" disabled={prefs.scale === 1}
                onClick={() => updateAppearance({ scale: 1 })}>اندازهٔ پیش‌فرض</button>
        </div>}
    </div>;
}

const labels = { global: 'کل برنامه', ...tabLabels };

function AccentEditor({ scope, initial, close }: { scope: Scope; initial: string; close: () => void }) {
    const [value, setValue] = useState(initial);
    const hex = '#' + value.trim().replace(/^#/, '');
    const valid = /^#[\da-f]{6}$/i.test(hex);
    const save = () => {
        if (!valid) return;
        setAccent(scope, hex);
        close();
    };
    return <ModalShell title={`رنگ ${labels[scope]}`} width="sm" icon={<Palette/>} onClose={close} fitVisualViewport
        footer={<><button type="button" className="btn-primary" disabled={!valid} onClick={save}>ذخیره</button>
            <button type="button" className="btn-secondary" onClick={close}>انصراف</button></>}>
        <div className="ny-stack">
            <div className="ny-row">
                <input type="color" className="ny-color-input" aria-label="انتخاب رنگ" value={valid ? hex : initial} onChange={e => setValue(e.target.value)}/>
                <input type="text" className="ny-field ny-grow" dir="ltr" aria-label="کد رنگ" spellCheck={false} maxLength={7}
                    value={value} aria-invalid={!valid} onChange={e => setValue(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') save(); }}/>
            </div>
            {!valid && <span role="alert" className="text-sm text-red-300">کد شش‌رقمی رنگ را وارد کن، مثل <bdi dir="ltr">#295DE2</bdi></span>}
            <div className="ny-row">
                {getQuickColorOptions().map(({ dot, label }, i) => <button type="button" key={i} className="ny-swatch"
                    title={label} aria-label={label} aria-pressed={dot.toLowerCase() === hex.toLowerCase()}
                    style={{ backgroundColor: dot }} onClick={() => setValue(dot)}/>)}
            </div>
        </div>
    </ModalShell>;
}

export function AccentSettings() {
    const { colors } = useAppearance(state => state.prefs);
    const [editing, setEditing] = useState<Scope | null>(null);
    const paletteColor = () => getComputedStyle(document.documentElement).getPropertyValue('--ny-button-color').trim() || '#295de2';
    return <div className="mt-3 text-sm">
        <p className="mb-3 text-dark-400">هر تب با رنگ خودش باز می‌شود. تب‌های بدون رنگ از رنگ کل برنامه پیروی می‌کنند.</p>
        <div className="ny-accents">
            {(Object.keys(labels) as Scope[]).filter(visibleSection).map(scope => {
                const color = colors[scope];
                return <div className="ny-item" key={scope}>
                    <button type="button" aria-label={`رنگ ${labels[scope]}`} onClick={() => setEditing(scope)}>
                        <span className="ny-dot" style={{ backgroundColor: color || colors.global || 'var(--ny-button-color)' }}/>
                        <span>{labels[scope]}</span>
                        {color ? <bdi dir="ltr">{color.toUpperCase()}</bdi> : <small>{scope === 'global' ? 'رنگ پالت' : 'رنگ کلی'}</small>}
                    </button>
                    <button className="ny-button" type="button" disabled={!color} aria-label={`بازنشانی رنگ ${labels[scope]}`}
                        title="بازنشانی" onClick={() => setAccent(scope, '')}><RotateCcw/></button>
                </div>;
            })}
        </div>
        <button type="button" className="ny-button mt-3" disabled={!Object.keys(tabLabels).some(id => colors[id as Tab])}
            onClick={() => updateAppearance({ colors: colors.global ? { global: colors.global } : {} })}>بازنشانی رنگ همهٔ تب‌ها</button>
        {editing && <AccentEditor scope={editing} initial={colors[editing] || colors.global || paletteColor()} close={() => setEditing(null)}/>}
    </div>;
}
