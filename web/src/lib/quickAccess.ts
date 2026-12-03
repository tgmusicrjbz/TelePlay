import type { ColorTheme } from './theme';

const colorsKey='komod-quick-colors';
const foldersKey='komod-quick-folders';
export const quickAccessChanged='komod-quick-access-changed';

export function getQuickColors():ColorTheme[]{
    try {const saved=JSON.parse(localStorage.getItem(colorsKey)||'null');if(Array.isArray(saved))return saved.filter((value):value is ColorTheme=>['violet','blue','emerald','rose','amber'].includes(value))}catch{/* use defaults */}
    return ['violet','blue','emerald','rose','amber'];
}
export function getQuickFolders():number[]{
    try {const saved=JSON.parse(localStorage.getItem(foldersKey)||'[]');if(Array.isArray(saved))return saved.filter((value):value is number=>Number.isSafeInteger(value)&&value>0)}catch{/* use empty */}
    return [];
}
export function saveQuickColors(values:ColorTheme[]){localStorage.setItem(colorsKey,JSON.stringify(values));window.dispatchEvent(new Event(quickAccessChanged))}
export function saveQuickFolders(values:number[]){localStorage.setItem(foldersKey,JSON.stringify(values));window.dispatchEvent(new Event(quickAccessChanged))}
