import { Check } from './Checks';
import { useEffect, useRef, useState } from 'react';
import { AppearancePicker, QuickPalettes } from './AppearanceSettings';
import { appearanceTab, setAccent, tabLabels, updateAppearance, useAppearance } from '../lib/appearance';
import { createPortal } from 'react-dom';
import { Folder as FolderIcon, Palette, Zap, Cloud, CloudOff } from 'lucide-react';
import { applyAppearanceMode, applyTheme, appearanceThemes, getStoredAppearanceMode, getStoredTheme, type AppearanceMode, type ColorTheme } from '../lib/theme';
import { useFolderTree, type Folder } from '../lib/api';
import { useAppStore } from '../lib/store';
import { getQuickColorOptions, getQuickColors, getQuickFolders, getQuickModes, quickAccessChanged, quickColorOption, saveQuickColors, saveQuickModes, type QuickColor } from '../lib/quickAccess';

export default function QuickAppearanceMenu({onAdvanced,tooltipPlacement='top'}:{onAdvanced:()=>void;tooltipPlacement?:'top'|'bottom'}){
    const [forceOffline, setForceOffline] = useState(() => localStorage.getItem('komod-force-offline') === '1');
    const changeConnectionMode = (offline: boolean) => {
        setForceOffline(offline);
        if (offline) localStorage.setItem('komod-force-offline', '1'); else localStorage.removeItem('komod-force-offline');
        window.dispatchEvent(new Event('komod-connectivity-mode'));
    };
 const {prefs,settingsView}=useAppearance();
 const section=useAppStore(state=>state.activeSection);
 const activeTab=appearanceTab(section,settingsView);
 const [tabOnly,setTabOnly]=useState(false);
 const scope=tabOnly?activeTab:'global';
 const notionYar=prefs.design==='notionyar';
 const trigger=useRef<HTMLButtonElement>(null);
 const panel=useRef<HTMLDivElement>(null);
 const [open,setOpen]=useState(false);
 const [editing,setEditing]=useState(false);
 const [mode,setMode]=useState(getStoredAppearanceMode);
 const [color,setColor]=useState(getStoredTheme);
 const [quickModes,setQuickModes]=useState(getQuickModes);
 const [quickColors,setQuickColors]=useState(getQuickColors);
 const [quickFolders,setQuickFolders]=useState(getQuickFolders);
 const {data:tree=[]}=useFolderTree(false,open&&quickFolders.length>0);
 const setActiveSection=useAppStore(state=>state.setActiveSection);
 const setCurrentFolderId=useAppStore(state=>state.setCurrentFolderId);
 const setBreadcrumbs=useAppStore(state=>state.setBreadcrumbs);

 useEffect(()=>{
  const sync=()=>{setQuickModes(getQuickModes());setQuickColors(getQuickColors());setQuickFolders(getQuickFolders());setMode(getStoredAppearanceMode());setColor(getStoredTheme())};
  window.addEventListener(quickAccessChanged,sync);
  return()=>window.removeEventListener(quickAccessChanged,sync);
 },[]);
 useEffect(()=>{
  if(!open)return;
  const outside=(event:PointerEvent)=>{
   const target=event.target as Node;
   if(!trigger.current?.contains(target)&&!panel.current?.contains(target))setOpen(false);
  };
  const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);trigger.current?.focus()}};
  document.addEventListener('pointerdown',outside,true);
  document.addEventListener('keydown',escape);
  return()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape)};
 },[open]);

 const folderPaths:Array<{folder:Folder;path:Array<{id:number|null;name:string}>}>=[];
 const collect=(items:Folder[],path:Array<{id:number|null;name:string}>)=>items.forEach(folder=>{const next=[...path,{id:folder.id,name:folder.name}];folderPaths.push({folder,path:next});if(folder.children)collect(folder.children,next)});
 collect(tree,[{id:null,name:'کمد من'}]);
 const openFolder=(id:number)=>{const entry=folderPaths.find(item=>item.folder.id===id);if(!entry)return;setActiveSection('files');setCurrentFolderId(id);setBreadcrumbs(entry.path);setOpen(false)};
 const chooseMode=(value:AppearanceMode)=>{
  localStorage.setItem('komod-appearance-mode',value);
  setMode(value);
  if(notionYar) updateAppearance({design:'classic'});
  else applyAppearanceMode(value);
 };
 const chooseColor=(value:QuickColor)=>{if(notionYar){setAccent(scope,quickColorOption(value).dot);return}if(value.startsWith('#')){localStorage.setItem('komod-custom-color',value);localStorage.setItem('komod-color-theme','custom');applyTheme('custom');setColor('custom')}else{const preset=value as ColorTheme;localStorage.setItem('komod-color-theme',preset);applyTheme(preset);setColor(preset)}};
 const toggleMode=(value:AppearanceMode)=>{const next=quickModes.includes(value)?quickModes.filter(item=>item!==value):[...quickModes,value];setQuickModes(next);saveQuickModes(next)};
 const toggleColor=(value:QuickColor)=>{const next=quickColors.includes(value)?quickColors.filter(item=>item!==value):[...quickColors,value];setQuickColors(next);saveQuickColors(next)};
 const rect=trigger.current?.getBoundingClientRect();
 const left=Math.max(8,Math.min(window.innerWidth-304,(rect?.left||8)-120));
 const top=Math.max(8,Math.min((rect?.bottom||60)+8,window.innerHeight-320));

 return <>
  <button ref={trigger} type="button" title="دسترسی سریع" aria-label="دسترسی سریع" data-contextual-tooltip data-tooltip-placement={tooltipPlacement} aria-haspopup="dialog" aria-expanded={open} onClick={()=>{setTabOnly(Boolean(prefs.colors[activeTab]));setMode(getStoredAppearanceMode());setColor(getStoredTheme());setOpen(value=>!value)}} className="flex !h-11 !w-11 shrink-0 items-center justify-center !rounded-xl border border-white/[.08] bg-dark-800/70 text-primary-200 transition hover:bg-primary-500/10">{quickFolders.length ? <Zap className="h-5 w-5"/> : <Palette className="h-5 w-5"/>}</button>
  {open&&createPortal(<div ref={panel} dir="rtl" role="dialog" aria-label="دسترسی سریع" className="quick-appearance fixed z-[280] w-[min(19rem,calc(100vw-1rem))] overflow-y-auto rounded-2xl border border-white/10 bg-dark-900 p-3 text-white shadow-2xl shadow-black/40" style={{left,top,maxHeight:window.innerHeight-top-8}}>
   <button type="button" role="switch" aria-label="حالت آفلاین" aria-checked={forceOffline}
    onClick={()=>changeConnectionMode(!forceOffline)}
    className="mb-3 flex min-h-11 w-full items-center gap-2 rounded-xl bg-dark-950/50 px-3 text-sm">
    {forceOffline?<CloudOff size={18} className="text-amber-300"/>:<Cloud size={18} className="text-emerald-300"/>}
    حالت آفلاین<span className="mr-auto text-xs">{forceOffline?'روشن':'خاموش'}</span>
   </button>
   <div className="flex items-center justify-between gap-2"><strong className="text-xs">پوسته</strong><button type="button" onClick={()=>setEditing(value=>!value)} className="rounded-lg px-2 py-1 text-[11px] text-primary-200 hover:bg-primary-500/10">{editing?'پایان ویرایش':'انتخاب گزینه‌های منوی سریع'}</button></div>
   {quickModes.length>0 && <div role="group" aria-label="پوسته‌های کلاسیک" className="mt-2 grid grid-cols-4 gap-1.5">
    {quickModes.map(value=>{
     const selected=!notionYar && mode===value;
     return <button type="button" key={value} onClick={()=>chooseMode(value)} aria-pressed={selected}
      className={`rounded-xl border p-1.5 text-center text-[10px] ${selected?'border-primary-400/50 bg-primary-500/10':'border-white/[.08]'}`}>
      <span className="mb-1 block h-8 rounded-lg border border-white/10" style={{background:`linear-gradient(140deg,${appearanceThemes[value].colors[0]},${appearanceThemes[value].colors[1]})`}}/>
      {appearanceThemes[value].label}
     </button>;
    })}
   </div>}
   {notionYar ? <AppearancePicker compact/> : <div className="mt-2"><QuickPalettes/></div>}
   {notionYar ? <div className="ny-row mt-3 text-xs" role="group" aria-label="محدودهٔ رنگ">
    <button type="button" className="ny-button" aria-pressed={!tabOnly} onClick={()=>setTabOnly(false)}>کل برنامه</button>
    <button type="button" className="ny-button" aria-pressed={tabOnly} onClick={()=>setTabOnly(true)}>{tabLabels[activeTab]}</button>
    <button type="button" className="min-h-11 text-primary-200" disabled={!prefs.colors[scope]} onClick={()=>setAccent(scope,'')}>بازنشانی</button>
   </div> : <strong className="mt-3 block text-xs">رنگ اصلی</strong>}
   <div className="mt-2 flex flex-wrap items-center gap-2">{quickColors.length?quickColors.map(value=>{const option=quickColorOption(value);const selected=notionYar?prefs.colors[scope]?.toLowerCase()===option.dot.toLowerCase():value.startsWith('#')?color==='custom'&&localStorage.getItem('komod-custom-color')?.toLowerCase()===value.toLowerCase():color===value;return <button type="button" key={value} aria-pressed={selected} title={option.label} aria-label={`رنگ ${option.label}`} onClick={()=>chooseColor(value)} className="flex h-9 w-9 items-center justify-center rounded-full border border-white/20" style={{backgroundColor:option.dot}}>{selected&&<Check className="h-4 w-4 text-white drop-shadow"/>}</button>}):<span className="text-[11px] text-dark-400">رنگی انتخاب نشده است.</span>}</div>
   {editing&&<div className="mt-3 space-y-3 rounded-xl border border-primary-400/20 bg-primary-500/[.05] p-2.5"><p className="text-xs font-semibold">پوسته‌های طراحی تخت</p><QuickPalettes editing/>
    <p className="text-xs font-semibold">پوسته‌های کلاسیک</p>
    <div className="grid grid-cols-2 gap-1.5">{(Object.keys(appearanceThemes) as AppearanceMode[]).map(value=><button type="button" key={value} aria-pressed={quickModes.includes(value)} onClick={()=>toggleMode(value)} className={`flex min-h-9 items-center gap-2 rounded-lg border px-2 text-right text-[11px] ${quickModes.includes(value)?'border-primary-400/40 bg-primary-500/15':'border-white/[.07] bg-dark-900'}`}><span className="h-4 w-4 shrink-0 rounded border border-white/20" style={{background:appearanceThemes[value].colors[0]}}/>{appearanceThemes[value].label}{quickModes.includes(value)&&<Check className="mr-auto h-3.5 w-3.5 text-primary-200"/>}</button>)}</div>
    <p className="text-xs font-semibold">رنگ‌های منوی سریع</p>
    <div className="flex flex-wrap gap-1.5">{getQuickColorOptions().map(option=><button type="button" key={option.value} aria-pressed={quickColors.includes(option.value)} onClick={()=>toggleColor(option.value)} className={`flex min-h-8 items-center gap-1 rounded-lg border px-2 text-[11px] ${quickColors.includes(option.value)?'border-primary-400/40 bg-primary-500/15':'border-white/[.07] bg-dark-900'}`}><span className="h-3 w-3 rounded-full" style={{background:option.dot}}/>{option.label}</button>)}</div></div>}
   {quickFolders.length>0&&<><strong className="mt-3 block text-xs">کشوها</strong><div className="mt-2 grid gap-1">{quickFolders.map(id=>{const entry=folderPaths.find(item=>item.folder.id===id);return entry?<button key={id} type="button" onClick={()=>openFolder(id)} className="flex min-h-9 items-center gap-2 rounded-xl bg-white/[.04] px-3 text-right text-xs hover:bg-white/[.08]"><FolderIcon className="h-4 w-4 shrink-0 text-primary-300"/><span className="truncate">{entry.folder.name}</span></button>:null})}</div></>}
   <button type="button" onClick={()=>{setOpen(false);onAdvanced()}} className="mt-3 w-full rounded-xl border border-white/[.07] bg-white/[.04] py-2 text-xs text-dark-200">تنظیم دسترسی سریع و ظاهر</button>
  </div>,document.body)}
 </>;
}
