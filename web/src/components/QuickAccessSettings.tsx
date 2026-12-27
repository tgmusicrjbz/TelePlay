import { QuickPalettes } from './AppearanceSettings';
import { CheckSquare } from './Checks';
import { useEffect, useState } from 'react';
import { ChevronDown, Folder as FolderIcon, Square } from 'lucide-react';
import { useFolderTree, type Folder } from '../lib/api';
import { useAppearance } from '../lib/appearance';
import { appearanceThemes, type AppearanceMode } from '../lib/theme';
import { getQuickColorOptions, getQuickColors, getQuickFolders, getQuickModes, quickAccessChanged, saveQuickColors, saveQuickFolders, saveQuickModes, type QuickColor } from '../lib/quickAccess';

function SelectionBox({checked}:{checked:boolean}) {
    const Icon=checked?CheckSquare:Square;
    return <Icon aria-hidden="true" className={`h-4 w-4 shrink-0 ${checked?'text-primary-300':'text-dark-300'}`}/>;
}

const disclosureClass = 'group rounded-xl border border-white/[.07] bg-dark-950/30';
const summaryClass = 'flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 text-sm font-medium [&::-webkit-details-marker]:hidden';

export default function QuickAccessSettings() {
    const classic = useAppearance(state => state.prefs.design === 'classic');
    const [modes, setModes] = useState(getQuickModes);
    const [colors, setColors] = useState(getQuickColors);
    const [folders, setFolders] = useState(getQuickFolders);
    const [query, setQuery] = useState('');
    useEffect(() => {
        const sync = () => { setModes(getQuickModes()); setColors(getQuickColors()); setFolders(getQuickFolders()); };
        window.addEventListener(quickAccessChanged, sync);
        return () => window.removeEventListener(quickAccessChanged, sync);
    }, []);
    const { data: tree = [], isLoading } = useFolderTree(false);
    const flat: Folder[] = [];
    const walk = (items: Folder[]) => items.forEach(folder => { flat.push(folder); if (folder.children) walk(folder.children); });
    walk(tree);
    const filteredFolders=flat.filter(folder=>folder.name.toLocaleLowerCase('fa').includes(query.trim().toLocaleLowerCase('fa')));
    const toggleMode = (value: AppearanceMode) => { const next = modes.includes(value) ? modes.filter(item => item !== value) : [...modes, value]; setModes(next); saveQuickModes(next); };
    const toggleColor = (value: QuickColor) => { const next = colors.includes(value) ? colors.filter(item => item !== value) : [...colors, value]; setColors(next); saveQuickColors(next); };
    const toggleFolder = (id: number) => { const next = folders.includes(id) ? folders.filter(item => item !== id) : [...folders, id]; setFolders(next); saveQuickFolders(next); };

    return <div className="mt-4 space-y-2">
        <details className={disclosureClass}>
            <summary className={summaryClass}>پوسته‌های طراحی تخت<ChevronDown className="h-4 w-4 shrink-0 text-dark-400 transition-transform group-open:rotate-180"/></summary>
            <div className="border-t border-white/[.06] p-3"><QuickPalettes editing/></div>
        </details>
        {classic && <details className={disclosureClass}>
            <summary className={summaryClass}>پوسته‌های منوی سریع<ChevronDown className="h-4 w-4 shrink-0 text-dark-400 transition-transform group-open:rotate-180"/></summary>
            <div className="grid grid-cols-2 gap-2 border-t border-white/[.06] p-3 sm:grid-cols-3">{(Object.keys(appearanceThemes) as AppearanceMode[]).map(value => <button type="button" key={value} role="checkbox" aria-checked={modes.includes(value)} onClick={() => toggleMode(value)} className={`flex min-h-11 items-center gap-2 rounded-xl border px-2 text-right text-xs ${modes.includes(value) ? 'border-primary-400/40 bg-primary-500/10' : 'border-white/[.07] bg-dark-800/50'}`}><span className="h-6 w-6 shrink-0 rounded-lg border border-white/10" style={{background:`linear-gradient(140deg,${appearanceThemes[value].colors[0]},${appearanceThemes[value].colors[1]})`}}/><span className="min-w-0 flex-1 truncate">{appearanceThemes[value].label}</span><SelectionBox checked={modes.includes(value)}/></button>)}</div>
        </details>}
        <details className={disclosureClass}>
            <summary className={summaryClass}>رنگ‌های منوی سریع<ChevronDown className="h-4 w-4 shrink-0 text-dark-400 transition-transform group-open:rotate-180"/></summary>
            <div className="flex flex-wrap gap-2 border-t border-white/[.06] p-3">{getQuickColorOptions().map(option => <button type="button" key={option.value} role="checkbox" aria-checked={colors.includes(option.value)} onClick={() => toggleColor(option.value)} className={`flex min-h-10 items-center gap-2 rounded-xl border px-3 text-xs ${colors.includes(option.value) ? 'border-primary-400/40 bg-primary-500/10 text-white' : 'border-white/[.07] bg-dark-800/50 text-dark-400'}`}><span className="flex h-5 w-5 items-center justify-center rounded-full" style={{background:option.dot}}></span>{option.label}<SelectionBox checked={colors.includes(option.value)}/></button>)}</div>
        </details>
        <details className={disclosureClass}>
            <summary className={summaryClass}>کشوهای منوی سریع<ChevronDown className="h-4 w-4 shrink-0 text-dark-400 transition-transform group-open:rotate-180"/></summary>
            <div className="border-t border-white/[.06] p-3">
                {flat.length>0&&<input value={query} onChange={event=>setQuery(event.target.value)} className="input mb-2 h-10 w-full md:max-w-xs" aria-label="جست‌وجوی کشوهای منوی سریع" placeholder="جست‌وجوی کشوها"/>}
                {isLoading ? <p className="text-xs text-dark-400">در حال دریافت کشوها…</p> : filteredFolders.length ? <div className="grid gap-2 sm:grid-cols-2">{filteredFolders.map(folder => <button type="button" key={folder.id} role="checkbox" aria-checked={folders.includes(folder.id)} onClick={() => toggleFolder(folder.id)} className={`flex min-h-11 items-center gap-2 rounded-xl border px-3 text-right text-xs ${folders.includes(folder.id) ? 'border-primary-400/40 bg-primary-500/10' : 'border-white/[.07] bg-dark-800/50'}`}><FolderIcon className="h-4 w-4 shrink-0 text-primary-300"/><span className="min-w-0 flex-1 truncate">{folder.name}</span><SelectionBox checked={folders.includes(folder.id)}/></button>)}</div> : <p className="text-xs text-dark-400">{flat.length?'کشویی با این عبارت پیدا نشد.':'هنوز کشویی ساخته نشده است.'}</p>}</div>
        </details>
    </div>;
}
