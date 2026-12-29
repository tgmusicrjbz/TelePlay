import { useCallback, useMemo, useSyncExternalStore } from 'react';

const palette = ['#a855f7','#0ea5e9','#14b8a6','#22c55e','#eab308','#f97316','#ef4444','#ec4899'];
type CachedTagSettings = { tags:Array<{name:string;color:string;category?:string;hidden?:boolean}>; show_file_tags:boolean; display_limit:number };

function readSettings(): CachedTagSettings {
    try {
        const value=JSON.parse(localStorage.getItem('komod-tag-settings') || '{}') as Partial<CachedTagSettings>;
        const tags=Array.isArray(value?.tags)?value.tags.filter(item=>item&&typeof item.name==='string'&&typeof item.color==='string'):[];
        return {tags,show_file_tags:value?.show_file_tags===true,display_limit:Number.isFinite(Number(value?.display_limit))?Math.max(1,Number(value.display_limit)):2};
    }
    catch { return {tags:[],show_file_tags:false,display_limit:2}; }
}

function readStoredColors(): Record<string,string> {
    try { const value=JSON.parse(localStorage.getItem('komod-tag-colors') || '{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{}; } catch { return {}; }
}

let cachedSettings=readSettings();
let cachedColors=readStoredColors();
const subscribers=new Set<()=>void>();
const notify=()=>subscribers.forEach(listener=>listener());
let hidden = new Set<string>();
let configuredColors = new Map<string,string>();
function indexTags() {
    hidden = new Set();
    configuredColors = new Map();
    for (const tag of cachedSettings.tags) {
        const key = tag.name.toLocaleLowerCase('fa');
        if (tag.hidden) hidden.add(key);
        if (!configuredColors.has(key)) configuredColors.set(key,tag.color);
    }
}
indexTags();
const refreshSettings=()=>{cachedSettings=readSettings();indexTags();notify()};
const refreshColors=()=>{cachedColors=readStoredColors();cachedSettings={...cachedSettings};notify()};
const onStorage=(event:StorageEvent)=>{if(event.key==='komod-tag-settings')refreshSettings();else if(event.key==='komod-tag-colors')refreshColors()};
const subscribe=(listener:()=>void)=>{subscribers.add(listener);if(subscribers.size===1){cachedSettings=readSettings();cachedColors=readStoredColors();indexTags();window.addEventListener('komod-tag-settings-changed',refreshSettings);window.addEventListener('komod-tag-colors-changed',refreshColors);window.addEventListener('storage',onStorage)}return()=>{subscribers.delete(listener);if(!subscribers.size){window.removeEventListener('komod-tag-settings-changed',refreshSettings);window.removeEventListener('komod-tag-colors-changed',refreshColors);window.removeEventListener('storage',onStorage)}}};
const useTagSettings=()=>useSyncExternalStore(subscribe,()=>cachedSettings,()=>cachedSettings);

export function tagColor(tag: string): string {
    const key = tag.toLocaleLowerCase('fa');
    const configured = configuredColors.get(key);
    if(configured)return configured;
    const saved = cachedColors[key];
    if (saved) return saved;
    let hash = 0; for (const char of tag) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
    return palette[Math.abs(hash) % palette.length];
}

export function visibleCaption(text:string|null|undefined, names:Set<string>) {
    if(!text || !names.size) return text;
    return text.split('\n').map(line=>{
        const list = line.match(/^(\s*(?:تگ(?:‌|\s)*ها|تگ|برچسب(?:‌|\s)*ها|برچسب|tags?)\s*[:：]\s*)(.*)$/i);
        if(list){
            const values=list[2].split(/[,،;؛\s]+/).filter(Boolean);
            const kept=values.filter(value=>!names.has(value.replace(/^#/,'').slice(0,40).toLocaleLowerCase('fa')));
            if(kept.length!==values.length) return kept.length?list[1]+kept.join('، '):'';
        }
        return line.replace(/(^|[^\p{L}\p{N}_/=#])#([^\s#.,،؛؟;:!?'"()[\]{}<>/\\+=*&^%$@~|\x60]+)/gu,
            (match,before,name)=>names.has(name.slice(0,40).toLocaleLowerCase('fa'))?before:match);
    }).join('\n').trim();
}

export function useCaptionFilter() {
    const names=useSyncExternalStore(subscribe,()=>hidden,()=>hidden);
    return useCallback((text?:string|null)=>visibleCaption(text,names),[names]);
}

export function useVisibleTags() {
    const names=useSyncExternalStore(subscribe,()=>hidden,()=>hidden);
    return useCallback((tags:string[]=[])=>tags.filter(tag=>!names.has(tag.toLocaleLowerCase('fa'))),[names]);
}

export function useVisibleCaption(text?:string|null) {
    const filter = useCaptionFilter();
    return useMemo(()=>filter(text),[filter,text]);
}

export const getTagPresets = () => cachedSettings.tags.filter(tag=>!tag.hidden).map(item => item.name);

export function saveTagColor(tag: string, color: string) {
    cachedColors={...cachedColors,[tag.toLocaleLowerCase('fa')]:color};
    localStorage.setItem('komod-tag-colors', JSON.stringify(cachedColors));
    window.dispatchEvent(new Event('komod-tag-colors-changed'));
}

export default function TagChips({ tags, editable = false, compact = false, show }: { show?: boolean; tags?: string[]; editable?: boolean; compact?: boolean }) {
    const prefs=useTagSettings();
    if(!tags?.length || (compact && !(show ?? prefs.show_file_tags))) return null;
    if(hidden.size) tags=tags.filter(name=>!hidden.has(name.toLocaleLowerCase('fa')));
    if(!tags.length) return null;
    const visible=compact?tags.slice(0,Math.max(1,prefs.display_limit||2)):tags;
    return <div className="mt-2 flex min-w-0 flex-wrap gap-1.5">{visible.map(tag => {
        const color = tagColor(tag);
        return <span key={tag} className="relative inline-flex max-w-full items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold" style={{color,borderColor:`${color}55`,backgroundColor:`${color}18`}}>
            <span className="ml-1 h-1.5 w-1.5 shrink-0 rounded-full" style={{backgroundColor:color}}/><span className="truncate" title={tag}>#{tag}</span>
            {editable && <input type="color" value={color} aria-label={`رنگ تگ ${tag}`} title={`انتخاب رنگ ${tag}`} className="absolute inset-0 cursor-pointer opacity-0" onChange={event=>saveTagColor(tag,event.target.value)}/>}
        </span>;
    })}{compact&&tags.length>visible.length&&<span className="rounded-full bg-white/[.06] px-2 py-1 text-[10px] text-dark-400">+{tags.length-visible.length}</span>}</div>;
}
