import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Folder as FolderIcon, Palette } from 'lucide-react';
import { applyAppearanceMode, applyTheme, appearanceThemes, colorThemes, getStoredAppearanceMode, getStoredTheme, type AppearanceMode, type ColorTheme } from '../lib/theme';
import { useFolderTree, type Folder } from '../lib/api';
import { useAppStore } from '../lib/store';
import { getQuickColors, getQuickFolders, quickAccessChanged } from '../lib/quickAccess';

const quickModes:AppearanceMode[]=['dark','black','light','paper'];

export default function QuickAppearanceMenu({onAdvanced}:{onAdvanced:()=>void}){
 const trigger=useRef<HTMLButtonElement>(null);
 const panel=useRef<HTMLDivElement>(null);
 const [open,setOpen]=useState(false);
 const [mode,setMode]=useState(getStoredAppearanceMode);
 const [color,setColor]=useState(getStoredTheme);
 const [quickColors,setQuickColors]=useState(getQuickColors);
 const [quickFolders,setQuickFolders]=useState(getQuickFolders);
 const {data:tree=[]}=useFolderTree(false,open&&quickFolders.length>0);
 const setActiveSection=useAppStore(state=>state.setActiveSection);
 const setCurrentFolderId=useAppStore(state=>state.setCurrentFolderId);
 const setBreadcrumbs=useAppStore(state=>state.setBreadcrumbs);

 useEffect(()=>{
  const sync=()=>{setQuickColors(getQuickColors());setQuickFolders(getQuickFolders());setMode(getStoredAppearanceMode());setColor(getStoredTheme())};
  window.addEventListener(quickAccessChanged,sync);
  return()=>window.removeEventListener(quickAccessChanged,sync);
 },[]);
 useEffect(()=>{
  if(!open)return;
  const outside=(event:PointerEvent)=>{
   const target=event.target as Node;
   if(!trigger.current?.contains(target)&&!panel.current?.contains(target))setOpen(false);
  };
  const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setOpen(false)};
  document.addEventListener('pointerdown',outside,true);
  document.addEventListener('keydown',escape);
  return()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape)};
 },[open]);

 const folderPaths:Array<{folder:Folder;path:Array<{id:number|null;name:string}>}>=[];
 const collect=(items:Folder[],path:Array<{id:number|null;name:string}>)=>items.forEach(folder=>{const next=[...path,{id:folder.id,name:folder.name}];folderPaths.push({folder,path:next});if(folder.children)collect(folder.children,next)});
 collect(tree,[{id:null,name:'کمد من'}]);
 const openFolder=(id:number)=>{const entry=folderPaths.find(item=>item.folder.id===id);if(!entry)return;setActiveSection('files');setCurrentFolderId(id);setBreadcrumbs(entry.path);setOpen(false)};
 const chooseMode=(value:AppearanceMode)=>{localStorage.setItem('komod-appearance-mode',value);applyAppearanceMode(value);setMode(value)};
 const chooseColor=(value:ColorTheme)=>{localStorage.setItem('komod-color-theme',value);applyTheme(value);setColor(value)};
 const rect=trigger.current?.getBoundingClientRect();
 const left=Math.max(8,Math.min(window.innerWidth-304,(rect?.left||8)-120));

 return <>
  <button ref={trigger} type="button" title="دسترسی سریع" aria-label="دسترسی سریع" aria-expanded={open} onClick={()=>setOpen(value=>!value)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/[.08] bg-dark-800/70 text-primary-200 transition hover:bg-primary-500/10"><Palette className="h-4 w-4"/></button>
  {open&&createPortal(<div ref={panel} dir="rtl" role="dialog" aria-label="دسترسی سریع" className="fixed z-[280] max-h-[calc(100dvh-5rem)] w-[min(19rem,calc(100vw-1rem))] overflow-y-auto rounded-2xl border border-white/10 bg-dark-900 p-3 text-white shadow-2xl shadow-black/40" style={{left,top:Math.max(8,Math.min((rect?.bottom||60)+8,window.innerHeight-320))}}>
   <strong className="text-xs">پوسته</strong>
   <div className="mt-2 grid grid-cols-4 gap-1.5">{quickModes.map(value=><button type="button" key={value} onClick={()=>chooseMode(value)} className={`rounded-xl border p-1.5 text-center text-[10px] ${mode===value?'border-primary-400/50 bg-primary-500/10':'border-white/[.08]'}`}><span className="mb-1 block h-8 rounded-lg border border-white/10" style={{background:`linear-gradient(140deg,${appearanceThemes[value].colors[0]},${appearanceThemes[value].colors[1]})`}}/>{appearanceThemes[value].label}</button>)}</div>
   <strong className="mt-3 block text-xs">رنگ اصلی</strong>
   <div className="mt-2 flex items-center gap-2">{quickColors.length?quickColors.map(value=><button type="button" key={value} title={colorThemes[value].label} aria-label={`رنگ ${colorThemes[value].label}`} onClick={()=>chooseColor(value)} className="flex h-9 w-9 items-center justify-center rounded-full border border-white/20" style={{backgroundColor:colorThemes[value].dot}}>{color===value&&<Check className="h-4 w-4 text-white drop-shadow"/>}</button>):<span className="text-[11px] text-dark-400">رنگی انتخاب نشده است.</span>}</div>
   {quickFolders.length>0&&<><strong className="mt-3 block text-xs">کشوها</strong><div className="mt-2 grid gap-1">{quickFolders.map(id=>{const entry=folderPaths.find(item=>item.folder.id===id);return entry?<button key={id} type="button" onClick={()=>openFolder(id)} className="flex min-h-9 items-center gap-2 rounded-xl bg-white/[.04] px-3 text-right text-xs hover:bg-white/[.08]"><FolderIcon className="h-4 w-4 shrink-0 text-primary-300"/><span className="truncate">{entry.folder.name}</span></button>:null})}</div></>}
   <button type="button" onClick={()=>{setOpen(false);onAdvanced()}} className="mt-3 w-full rounded-xl border border-white/[.07] bg-white/[.04] py-2 text-xs text-dark-200">تنظیم دسترسی سریع و ظاهر</button>
  </div>,document.body)}
 </>;
}
