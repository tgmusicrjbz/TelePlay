import { supportsDesktopShortcuts } from './desktopShortcuts';
import {highlightColors,textColors} from './inlineTextStyles';

export const shortcutActions = [
  {id:'upload',label:'آپلود فایل',defaultKey:'Ctrl+Alt+1'},
  {id:'note',label:'یادداشت تازه',defaultKey:'Ctrl+Alt+2'},
  {id:'folder',label:'ساخت کشو',defaultKey:'Ctrl+Alt+3'},
  {id:'link',label:'ذخیره از لینک',defaultKey:'Ctrl+Alt+4'},
  {id:'drive',label:'گوگل درایو',defaultKey:'Ctrl+Alt+5'},
  {id:'tts',label:'ساخت صدا از متن',defaultKey:'Ctrl+Alt+6'},
  {id:'stt',label:'استخراج متن از صدا',defaultKey:'Ctrl+Alt+7'},
  {id:'watch',label:'هم‌پخش',defaultKey:'Ctrl+Alt+8'},
  {id:'search',label:'جست‌وجو در کمد',defaultKey:'Ctrl+Alt+F'},
  {id:'refresh',label:'تازه‌سازی کمد',defaultKey:'Ctrl+Alt+R'},
  {id:'bold',label:'متن بولد',defaultKey:'Ctrl+B'},
  {id:'italic',label:'متن ایتالیک',defaultKey:'Ctrl+I'},
  {id:'highlight',label:'هایلایت متن',defaultKey:'Ctrl+Alt+H'},
  {id:'saveText',label:'ذخیره متن',defaultKey:'Ctrl+S'},
  {id:'previewText',label:'پیش‌نمایش متن',defaultKey:'Ctrl+Alt+P'},
  {id:'underline',label:'زیرخط',defaultKey:'Ctrl+Alt+U'},
  {id:'strike',label:'خط‌خورده',defaultKey:''},
  {id:'inlineCode',label:'کد کوتاه',defaultKey:''},
  {id:'codeBlock',label:'کدبلاک',defaultKey:''},
  {id:'equation',label:'فرمول',defaultKey:''},
  {id:'heading1',label:'عنوان ۱',defaultKey:''},
  {id:'heading2',label:'عنوان ۲',defaultKey:''},
  {id:'heading3',label:'عنوان ۳',defaultKey:''},
  {id:'heading4',label:'عنوان ۴',defaultKey:''},
  {id:'heading5',label:'عنوان ۵',defaultKey:''},
  {id:'heading6',label:'عنوان ۶',defaultKey:''},
  {id:'normalText',label:'متن معمولی',defaultKey:''},
  {id:'quote',label:'نقل‌قول',defaultKey:''},
  {id:'bulletedList',label:'فهرست نقطه‌ای',defaultKey:''},
  {id:'numberedList',label:'فهرست شماره‌ای',defaultKey:''},
  {id:'checkList',label:'چک‌لیست',defaultKey:''},
  {id:'webLink',label:'پیوند وب',defaultKey:''},
  {id:'cabinetLink',label:'پیوند فایل کمد',defaultKey:''},
  {id:'attachment',label:'افزودن تصویر یا فایل',defaultKey:''},
  {id:'variable',label:'متغیر',defaultKey:''},
  {id:'divider',label:'خط جداکننده',defaultKey:''},
  {id:'table',label:'جدول',defaultKey:''},
  {id:'textColorDefault',label:'رنگ اصلی متن',defaultKey:''},
  {id:'highlightNone',label:'بدون هایلایت',defaultKey:''},
  ...textColors.map(color=>({id:`textColor:${color.id}` as const,label:`رنگ متن ${color.label}`,defaultKey:''})),
  ...highlightColors.map(color=>({id:`highlightColor:${color.id}` as const,label:`هایلایت ${color.label}`,defaultKey:''})),
] as const;
export type ShortcutId=typeof shortcutActions[number]['id'];
const STORAGE_KEY='komod-keyboard-shortcuts-v1';
export function readShortcuts():Record<ShortcutId,string>{
  let custom:Record<string,string>={};
  try{const parsed=JSON.parse(localStorage.getItem(STORAGE_KEY)||'{}');if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))custom=parsed}catch{/* use defaults */}
  return Object.fromEntries(shortcutActions.map(item=>[item.id,typeof custom[item.id]==='string'?custom[item.id]:item.defaultKey])) as Record<ShortcutId,string>;
}
export function saveShortcuts(next:Record<ShortcutId,string>){localStorage.setItem(STORAGE_KEY,JSON.stringify(next));window.dispatchEvent(new Event('komod-shortcuts-changed'))}
export function shortcutFromEvent(event:KeyboardEvent|React.KeyboardEvent):string{
  const key=event.key.length===1?event.key.toUpperCase():event.key;
  if(['Control','Alt','Shift','Meta'].includes(key))return '';
  return `${event.ctrlKey||event.metaKey?'Ctrl+':''}${event.altKey?'Alt+':''}${event.shiftKey?'Shift+':''}${key}`;
}
export function shortcutAction(event:KeyboardEvent,context:'cabinet'|'text'):ShortcutId|undefined{
  if(event.repeat||!supportsDesktopShortcuts())return;
  const target=event.target as HTMLElement|null;
  if(context==='cabinet'&&target&&(target.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return;
  const key=shortcutFromEvent(event);
  if(!key)return;
  const actions=context==='cabinet'?shortcutActions.slice(0,10):shortcutActions.slice(10);
  return actions.find(item=>readShortcuts()[item.id]===key)?.id;
}
export function shortcutConflict(value:string){
  if(!value||!value.includes('Ctrl+')&&!value.includes('Alt+'))return 'میان‌بر باید Ctrl یا Alt داشته باشد.';
  if(/^(?:Ctrl\+)?(?:R|W|T|N|L|P|F5|F12)$/.test(value)||/^(?:Ctrl\+)(?:Shift\+)?(?:R|W|T|N|L|P|Tab|F4)$/.test(value))return 'این ترکیب برای مرورگر رزرو شده است.';
  return '';
}
