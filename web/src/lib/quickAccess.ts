import { palettes } from './appearance';
import { appearanceThemes, colorThemes, type AppearanceMode, type ColorTheme } from './theme';

export type QuickColor = ColorTheme | `#${string}`;
export type QuickColorOption = { value: QuickColor; label: string; dot: string };

const colorsKey='komod-quick-colors';
const modesKey='komod-quick-modes';
const foldersKey='komod-quick-folders';
export const quickAccessChanged='komod-quick-access-changed';

const palettesKey='komod-quick-palettes';
type Palette = keyof typeof palettes;
export const allPalettes=Object.keys(palettes) as Palette[];
export function getQuickPalettes(defaults:Palette[]=allPalettes):Palette[]{
    try {
        const saved=JSON.parse(localStorage.getItem(palettesKey)||'null');
        if(Array.isArray(saved)) return allPalettes.filter(value=>saved.includes(value));
    } catch { /* use defaults */ }
    return defaults;
}
export function saveQuickPalettes(values:Palette[]){
    localStorage.setItem(palettesKey,JSON.stringify(values));
    window.dispatchEvent(new Event(quickAccessChanged));
}

export function getQuickModes():AppearanceMode[]{
    try {const saved=JSON.parse(localStorage.getItem(modesKey)||'null');if(Array.isArray(saved))return [...new Set(saved.filter((value):value is AppearanceMode=>typeof value==='string'&&value in appearanceThemes))]}catch{/* use defaults */}
    return ['dark','black','light','paper'];
}

const validHex=(value:unknown):value is `#${string}`=>typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value);
export function getQuickColors():QuickColor[]{
    try {const saved=JSON.parse(localStorage.getItem(colorsKey)||'null');if(Array.isArray(saved))return [...new Set(saved.filter((value):value is QuickColor=>typeof value==='string'&&(value in colorThemes||validHex(value))).map(value=>validHex(value)?value.toUpperCase() as QuickColor:value))]}catch{/* use defaults */}
    return ['violet','blue','emerald','rose','amber'];
}
export function getQuickColorOptions():QuickColorOption[]{
    const presets=(Object.keys(colorThemes) as ColorTheme[]).map(value=>({value,label:colorThemes[value].label,dot:colorThemes[value].dot}));
    let saved:unknown[]=[];
    try {const parsed=JSON.parse(localStorage.getItem('komod-saved-colors')||'[]');if(Array.isArray(parsed))saved=parsed}catch{/* use presets */}
    const custom:QuickColorOption[]=[];
    saved.forEach((item,index)=>{
        const entry=typeof item==='string'?{color:item,name:`سفارشی ${index+1}`}:item as {color?:unknown;name?:unknown}|null;
        if(validHex(entry?.color))custom.push({value:entry.color.toUpperCase() as QuickColor,label:typeof entry.name==='string'&&entry.name.trim()?entry.name:'رنگ سفارشی',dot:entry.color});
    });
    const current=localStorage.getItem('komod-custom-color');
    if(validHex(current)&&!custom.some(item=>item.value.toLowerCase()===current.toLowerCase()))custom.push({value:current.toUpperCase() as QuickColor,label:'سفارشی فعلی',dot:current});
    return [...presets,...custom];
}
export function quickColorOption(value:QuickColor):QuickColorOption{
    return getQuickColorOptions().find(item=>item.value.toLowerCase()===value.toLowerCase())||{value,label:'رنگ سفارشی',dot:value};
}
export function getQuickFolders():number[]{
    try {const saved=JSON.parse(localStorage.getItem(foldersKey)||'[]');if(Array.isArray(saved))return saved.filter((value):value is number=>Number.isSafeInteger(value)&&value>0)}catch{/* use empty */}
    return [];
}
export function saveQuickColors(values:QuickColor[]){localStorage.setItem(colorsKey,JSON.stringify(values));window.dispatchEvent(new Event(quickAccessChanged))}
export function saveQuickModes(values:AppearanceMode[]){localStorage.setItem(modesKey,JSON.stringify(values));window.dispatchEvent(new Event(quickAccessChanged))}
export function saveQuickFolders(values:number[]){localStorage.setItem(foldersKey,JSON.stringify(values));window.dispatchEvent(new Event(quickAccessChanged))}
