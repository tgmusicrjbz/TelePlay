import { useState } from 'react';
import { Check, Folder as FolderIcon } from 'lucide-react';
import { useFolderTree, type Folder } from '../lib/api';
import { colorThemes, type ColorTheme } from '../lib/theme';
import { getQuickColors, getQuickFolders, saveQuickColors, saveQuickFolders } from '../lib/quickAccess';

export default function QuickAccessSettings(){
 const [colors,setColors]=useState(getQuickColors);const [folders,setFolders]=useState(getQuickFolders);
 const {data:tree=[],isLoading}=useFolderTree(false);
 const flat:Folder[]=[];const walk=(items:Folder[])=>items.forEach(folder=>{flat.push(folder);if(folder.children)walk(folder.children)});walk(tree);
 const toggleColor=(value:ColorTheme)=>{const next=colors.includes(value)?colors.filter(item=>item!==value):[...colors,value];setColors(next);saveQuickColors(next)};
 const toggleFolder=(id:number)=>{const next=folders.includes(id)?folders.filter(item=>item!==id):[...folders,id];setFolders(next);saveQuickFolders(next)};
 return <div className="mt-4 space-y-5"><div><p className="mb-2 text-xs text-dark-300">رنگ‌های منوی سریع</p><div className="flex flex-wrap gap-2">{(Object.keys(colorThemes) as ColorTheme[]).map(value=><button type="button" key={value} aria-pressed={colors.includes(value)} onClick={()=>toggleColor(value)} className={`flex min-h-10 items-center gap-2 rounded-xl border px-3 text-xs ${colors.includes(value)?'border-primary-400/40 bg-primary-500/10 text-white':'border-white/[.07] bg-dark-800/50 text-dark-400'}`}><span className="flex h-5 w-5 items-center justify-center rounded-full" style={{background:colorThemes[value].dot}}>{colors.includes(value)&&<Check className="h-3 w-3 text-white"/>}</span>{colorThemes[value].label}</button>)}</div></div><div><p className="mb-2 text-xs text-dark-300">کشوهای منوی سریع</p>{isLoading?<p className="text-xs text-dark-400">در حال دریافت کشوها…</p>:flat.length?<div className="grid max-h-56 gap-2 overflow-y-auto sm:grid-cols-2">{flat.map(folder=><button type="button" key={folder.id} aria-pressed={folders.includes(folder.id)} onClick={()=>toggleFolder(folder.id)} className={`flex min-h-11 items-center gap-2 rounded-xl border px-3 text-right text-xs ${folders.includes(folder.id)?'border-primary-400/40 bg-primary-500/10':'border-white/[.07] bg-dark-800/50'}`}><FolderIcon className="h-4 w-4 shrink-0 text-primary-300"/><span className="min-w-0 flex-1 truncate">{folder.name}</span>{folders.includes(folder.id)&&<Check className="h-4 w-4 shrink-0 text-primary-300"/>}</button>)}</div>:<p className="text-xs text-dark-400">هنوز کشویی ساخته نشده است.</p>}</div></div>;
}
