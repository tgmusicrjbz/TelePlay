import { useMemo, useRef, useState } from 'react';
import { Download, Eye, FileText, Palette, Pencil, Plus, RotateCcw, Save, Settings2, Trash2, Upload } from 'lucide-react';
import CustomSelect from './CustomSelect';
import MarkdownContent from './MarkdownContent';
import { clearMarkdownReaderLayout, defaultMarkdownPalette, getHiddenMarkdownBuiltIns, getMarkdownCustomThemes, getMarkdownSettings, markdownBuiltInPalettes, markdownBuiltInThemes, markdownFonts, markdownThemeJsonTemplate, MarkdownCustomTheme, MarkdownPalette, MarkdownReaderAction, parseMarkdownThemeJson, saveHiddenMarkdownBuiltIns, saveMarkdownCustomThemes, saveMarkdownSettings } from '../lib/markdownSettings';

const colorFields:Array<[keyof MarkdownPalette,string]>=[
    ['background','پس‌زمینه صفحه'],['surface','پس‌زمینه متن'],['text','متن معمولی'],['border','خط و کادر'],
    ['heading1','عنوان اصلی'],['heading2','عنوان دوم'],['heading3','عنوان سوم'],['bold','متن ضخیم'],
    ['italic','متن کج'],['link','پیوند'],['quote','نقل‌قول'],['formula','فرمول'],
    ['inlineCodeText','متن کد کوتاه'],['inlineCodeBackground','پس‌زمینه کد کوتاه'],['codeText','متن کدبلاک'],['codeBackground','پس‌زمینه کدبلاک'],
];
const sample='# عنوان اصلی\n\n## عنوان دوم\n\nاین یک متن **ضخیم** و *کج* با [پیوند](https://example.com) و `کد کوتاه` است.\n\n> این هم یک نقل‌قول نمونه است.\n\n$$x^2 + y^2 = z^2$$\n\n```js\nconst komod = true;\n```';

export default function MarkdownSettingsPanel(){
    const [tab,setTab]=useState<'reading'|'controls'|'themes'|'preview'>('reading');
    const [settings,setSettings]=useState(getMarkdownSettings);
    const [themes,setThemes]=useState(getMarkdownCustomThemes);
    const [editingId,setEditingId]=useState<string|null>(null);
    const [editingBuiltIn,setEditingBuiltIn]=useState<string|null>(null);
    const [hiddenBuiltIns,setHiddenBuiltIns]=useState(getHiddenMarkdownBuiltIns);
    const [name,setName]=useState('تم تازه');
    const [palette,setPalette]=useState<MarkdownPalette>({...defaultMarkdownPalette});
    const [previewPalette,setPreviewPalette]=useState<MarkdownPalette|null>(null);
    const activePalette=useMemo(()=>themes.find(item=>`custom:${item.id}`===settings.theme||item.builtIn===settings.theme)?.palette,[settings.theme,themes]);
    const update=<K extends keyof typeof settings>(key:K,value:(typeof settings)[K])=>{const next={...settings,[key]:value};if(key==='theme')setPreviewPalette(null);setSettings(next);saveMarkdownSettings(next)};
    const updateAction=(key:MarkdownReaderAction,value:boolean)=>update('readerActions',{...settings.readerActions,[key]:value});
    const updateLayoutDefault=(key:'showHeaderOnOpen'|'showActionsOnOpen',value:boolean)=>{clearMarkdownReaderLayout();update(key,value)};
    const editTheme=(theme:MarkdownCustomTheme)=>{const nextPalette={...theme.palette};setEditingId(theme.id);setEditingBuiltIn(null);setName(theme.name);setPalette(nextPalette);setPreviewPalette(nextPalette)};
    const editBuiltIn=(value:string,label:string)=>{const override=themes.find(item=>item.builtIn===value);const nextPalette={...(override?.palette||markdownBuiltInPalettes[value]||defaultMarkdownPalette)};setEditingId(override?.id||null);setEditingBuiltIn(value);setName(label);setPalette(nextPalette);setPreviewPalette(nextPalette)};
    const resetEditor=()=>{setEditingId(null);setEditingBuiltIn(null);setName('تم تازه');setPalette({...defaultMarkdownPalette});setPreviewPalette(null)};
    const saveTheme=(asNew=false)=>{
        const id=asNew||(!editingId&&!editingBuiltIn)?crypto.randomUUID():(editingId||`builtin-${editingBuiltIn}`);
        const nextTheme:MarkdownCustomTheme={id,name:name.trim()||'تم بدون نام',palette:{...palette},...(!asNew&&editingBuiltIn?{builtIn:editingBuiltIn}:{})};
        const next=[...themes.filter(item=>item.id!==id&&(!nextTheme.builtIn||item.builtIn!==nextTheme.builtIn)),nextTheme];
        setThemes(next);saveMarkdownCustomThemes(next);
        update('theme',nextTheme.builtIn||`custom:${id}`);resetEditor();
    };
    const removeTheme=(id:string)=>{const next=themes.filter(item=>item.id!==id);setThemes(next);saveMarkdownCustomThemes(next);if(settings.theme===`custom:${id}`)update('theme','dark');if(editingId===id)resetEditor()};
    const resetBuiltIn=(value:string)=>{
        const next=themes.filter(item=>item.builtIn!==value);
        setThemes(next);
        saveMarkdownCustomThemes(next);
        if(editingBuiltIn===value)resetEditor();
    };
    const restoreBuiltIns=()=>{setHiddenBuiltIns([]);saveHiddenMarkdownBuiltIns([])};
    const visibleBuiltIns=markdownBuiltInThemes.filter(item=>!hiddenBuiltIns.includes(item.value));
    const customThemes=themes.filter(item=>!item.builtIn);
    const themeOptions=[...visibleBuiltIns.map(item=>({value:item.value,label:item.label})),...customThemes.map(item=>({value:`custom:${item.id}`,label:item.name}))];
    const importTheme=(theme:{name:string;palette:MarkdownPalette})=>{
        const id=crypto.randomUUID();
        const next=[...themes,{id,name:theme.name,palette:theme.palette}];
        setThemes(next);saveMarkdownCustomThemes(next);
        setName(theme.name);setPalette(theme.palette);setPreviewPalette(null);
        setEditingId(id);setEditingBuiltIn(null);
        update('theme',`custom:${id}`);
    };
    return <div className="space-y-4">
        <nav aria-label="بخش‌های مطالعه" className="settings-tabs sticky top-0 z-10 flex gap-1 overflow-x-auto border-b border-white/10 bg-dark-950">
            {([{value:'reading',label:'مطالعه',icon:FileText},{value:'controls',label:'نوارها و دکمه‌ها',icon:Settings2},
               {value:'themes',label:'تم‌ها',icon:Palette},{value:'preview',label:'پیش‌نمایش',icon:Eye}] as const).map(item=>
                <button data-reading-tab={item.value} key={item.value} aria-current={tab===item.value?'page':undefined} aria-pressed={tab===item.value}
                    onClick={()=>setTab(item.value)}
                    className={`flex min-h-12 shrink-0 items-center gap-2 border-b-2 px-4 text-sm font-semibold transition-colors ${item.value==='preview'&&tab!=='preview'?'lg:hidden':''} ${tab===item.value?'border-primary-400 text-primary-200':'border-transparent text-dark-300'}`}>
                    <item.icon size={17}/>{item.label}
                </button>)}
        </nav>
        <div className={`gap-4 lg:grid lg:items-start ${tab!=='preview'?'lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]':''}`}>
        <div className={tab==='preview'?'hidden':'min-w-0 space-y-4'}>
        {tab==='reading'&&<section className="settings-surface settings-panel"><div className="settings-heading flex-wrap"><span><FileText size={20}/></span><h2 className="font-bold">پیش‌فرض مطالعه</h2></div><div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2"><CustomSelect label="فونت پیش‌فرض" value={settings.font} onChange={value=>update('font',String(value))} options={markdownFonts}/><CustomSelect label="تم پیش‌فرض" value={settings.theme} onChange={value=>update('theme',String(value))} options={themeOptions}/><NumberControl label="اندازه متن" unit="پیکسل" value={settings.fontSize} min={13} max={28} step={1} onChange={value=>update('fontSize',value)}/><NumberControl label="فاصله خط‌ها" value={settings.lineHeight} min={1.3} max={3} step={.1} onChange={value=>update('lineHeight',value)}/></div><div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2"><Toggle label="شکستن خودکار خط‌ها" checked={settings.wrap} onChange={value=>update('wrap',value)}/><Toggle label="استفاده از تمام عرض" checked={settings.wide} onChange={value=>update('wide',value)}/></div><h3 id="markdown-alignment" className="mt-4 text-xs font-semibold text-dark-300">ترازبندی متن</h3><div role="group" aria-labelledby="markdown-alignment" className="mt-2 grid grid-cols-4 gap-1 rounded-xl bg-dark-950/55 p-1">{([['right','راست'],['center','وسط'],['left','چپ'],['justify','دوطرفه']] as const).map(([value,label])=><button key={value} onClick={()=>update('align',value)} className={`min-h-10 rounded-lg text-xs ${settings.align===value?'app-control-selected':'text-dark-400'}`}>{label}</button>)}</div>{settings.align==='justify'&&<div className="mt-2 grid grid-cols-2 gap-1 rounded-xl bg-dark-950/55 p-1"><button onClick={()=>update('direction','rtl')} className={`min-h-10 rounded-lg text-xs ${settings.direction==='rtl'?'app-control-selected':'text-dark-400'}`}>دوطرفه از راست</button><button onClick={()=>update('direction','ltr')} className={`min-h-10 rounded-lg text-xs ${settings.direction==='ltr'?'app-control-selected':'text-dark-400'}`}>دوطرفه از چپ</button></div>}<div className="mt-3"><CustomSelect label="جای پیوست در نمایش متنی" value={settings.textAttachmentPosition} onChange={value=>update('textAttachmentPosition',value as 'start'|'end')} options={[{value:'start',label:'ابتدای متن'},{value:'end',label:'انتهای متن'}]}/></div></section>}
        {tab==='controls'&&<section className="settings-surface settings-panel"><div className="settings-heading flex-wrap"><span><Settings2 size={20}/></span><div><h2 className="font-bold">نوارها و دکمه‌های مطالعه</h2><p className="mt-1 text-xs text-dark-400">صفحه متن با همین چیدمان باز می‌شود.</p></div></div><div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2"><Toggle label="ردیف نام فایل" checked={settings.showHeaderOnOpen} onChange={value=>updateLayoutDefault('showHeaderOnOpen',value)}/><Toggle label="ردیف دکمه‌های عملیات" checked={settings.showActionsOnOpen} onChange={value=>updateLayoutDefault('showActionsOnOpen',value)}/><Toggle label="نوار تنظیم نمایش متن" checked={settings.showDisplayToolbarOnOpen} onChange={value=>{clearMarkdownReaderLayout();const next={...settings,showDisplayToolbarOnOpen:value,showToolbar:value};setSettings(next);saveMarkdownSettings(next)}}/><Toggle label="حفظ آخرین چیدمان" checked={settings.rememberReaderLayout} onChange={value=>{update('rememberReaderLayout',value);if(!value)clearMarkdownReaderLayout()}}/></div><h3 className="mt-5 text-sm font-bold text-dark-200">دکمه‌های ردیف عملیات</h3><div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">{([['edit','ویرایش متن'],['copy','کپی متن'],['display','تنظیم نمایش'],['ai','هوش مصنوعی'],['fullscreen','تمام‌صفحه'],['focus','فقط متن'],['minimize','مینیمایز']] as const).map(([key,label])=><Toggle key={key} label={label} disabled={!settings.showActionsOnOpen} checked={settings.readerActions[key]} onChange={value=>updateAction(key,value)}/>)}</div><button onClick={()=>{clearMarkdownReaderLayout();const next={...settings,showHeaderOnOpen:true,showActionsOnOpen:false,showDisplayToolbarOnOpen:false,showToolbar:false};setSettings(next);saveMarkdownSettings(next)}} className="btn-secondary mt-4 flex min-h-10 items-center gap-2 px-3 text-xs"><RotateCcw className="h-4 w-4"/>برگرداندن چیدمان خلوت</button></section>}
        {tab==='themes'&&<section className="settings-surface settings-panel"><div className="settings-heading flex-wrap"><span><Plus size={20}/></span><div className="min-w-0 flex-1"><h2 className="font-bold">تم‌های مطالعه</h2><p className="mt-1 text-xs text-dark-400">تم‌های مطالعه را برای همین حساب ویرایش کن.</p></div>{(editingId||editingBuiltIn)&&<button onClick={resetEditor} className="btn-secondary min-h-9 px-3 text-xs"><Plus className="ml-1 inline h-3.5 w-3.5"/>تم کاملاً تازه</button>}{hiddenBuiltIns.length>0&&<button onClick={restoreBuiltIns} className="btn-icon h-9 w-9" title="برگرداندن تم‌های پیش‌فرض"><RotateCcw className="h-4 w-4"/></button>}</div><div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">{visibleBuiltIns.map(theme=>{const override=themes.find(item=>item.builtIn===theme.value);return <ThemeRow key={theme.value} name={theme.label} color={override?.palette.surface||theme.color} active={settings.theme===theme.value} onSelect={()=>update('theme',theme.value)} onEdit={()=>editBuiltIn(theme.value,theme.label)} onReset={override?()=>resetBuiltIn(theme.value):undefined}/>})}{customThemes.map(theme=><ThemeRow key={theme.id} name={theme.name} color={theme.palette.surface} active={settings.theme===`custom:${theme.id}`} onSelect={()=>update('theme',`custom:${theme.id}`)} onEdit={()=>editTheme(theme)} onDelete={()=>removeTheme(theme.id)}/>)}</div><div className="mt-4 rounded-2xl border border-white/[.06] bg-dark-950/35 p-3 sm:p-4">{(editingId||editingBuiltIn)&&<p className="mb-3 rounded-xl bg-primary-500/10 px-3 py-2 text-xs text-primary-100">در حال ویرایش «{name}» هستی؛ «ذخیره به‌عنوان تم تازه» یک کپی جدا می‌سازد.</p>}<input dir="rtl" value={name} onChange={event=>setName(event.target.value)} className="input w-full text-right" placeholder="نام تم"/><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">{colorFields.map(([key,label])=><label key={key} className="flex items-center gap-2 rounded-xl bg-white/[.035] p-2 text-[11px] text-dark-300"><input type="color" value={palette[key]} onChange={event=>{const next={...palette,[key]:event.target.value};setPalette(next);setPreviewPalette(next)}} className="h-8 w-8 shrink-0 cursor-pointer rounded-lg border-0 bg-transparent p-0"/><span className="min-w-0 truncate">{label}</span></label>)}</div><div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto_auto]">{(editingId||editingBuiltIn)?<><button onClick={()=>saveTheme(false)} className="btn-primary flex min-h-10 items-center justify-center gap-2"><Save className="h-4 w-4"/>ذخیره روی همین تم</button><button onClick={()=>saveTheme(true)} className="btn-secondary min-h-10 px-3">ذخیره به‌عنوان تم تازه</button><button onClick={resetEditor} className="btn-secondary min-h-10 px-3">لغو</button></>:<button onClick={()=>saveTheme(true)} className="btn-primary flex min-h-10 items-center justify-center gap-2"><Save className="h-4 w-4"/>ساخت تم</button>}</div></div></section>}
        {tab==='themes'&&<ThemeJsonControls onImport={importTheme}/>}
        </div>
        <section className={`${tab==='preview'?'':'hidden lg:block lg:sticky lg:top-20 lg:max-h-[74dvh] lg:overflow-y-auto'} settings-surface settings-panel`}><h2 className="mb-3 text-sm font-bold">پیش‌نمایش زنده</h2><MarkdownContent content={sample} fontSize={settings.fontSize} lineHeight={settings.lineHeight} theme={settings.theme} fontFamily={settings.font} wrap={settings.wrap} wide align={settings.align} direction={settings.direction} customPalette={previewPalette||activePalette}/></section>
        </div>
    </div>;
}
function Toggle({label,checked,onChange,disabled=false}:{label:string;checked:boolean;onChange:(value:boolean)=>void;disabled?:boolean}) {
    return <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={()=>onChange(!checked)} className={`flex min-h-11 items-center justify-between gap-2 rounded-xl border px-3 text-right text-xs disabled:opacity-45 ${checked?'border-primary-400/25 bg-primary-500/10 text-primary-100':'border-white/[.07] bg-dark-800/45 text-dark-300'}`}>
        <span>{label}</span><span className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 ${checked?'bg-primary-500/40':'bg-dark-700'}`}><span className={`h-4 w-4 rounded-full bg-white transition ${checked?'-translate-x-4':'translate-x-0'}`}/></span>
    </button>;
}
function ThemeRow({name,color,active,onSelect,onEdit,onDelete,onReset}:{name:string;color:string;active:boolean;onSelect:()=>void;onEdit:()=>void;onDelete?:()=>void;onReset?:()=>void}) {
    return <div className="flex min-w-0 items-center gap-2 rounded-xl border border-white/[.06] bg-dark-800/45 p-2.5">
        <span className="h-9 w-9 shrink-0 rounded-xl border border-white/10" style={{background:color}}/>
        <button type="button" aria-pressed={active} className="min-w-0 flex-1 text-right" onClick={onSelect}><strong className="block truncate text-sm">{name}</strong><small className="text-dark-400">{active?'تم فعال':'انتخاب تم'}</small></button>
        <button type="button" className="btn-icon h-8 w-8 shrink-0" onClick={onEdit} title="ویرایش تم" aria-label={`ویرایش تم ${name}`}><Pencil className="h-3.5 w-3.5"/></button>
        {onDelete?<button type="button" className="btn-icon h-8 w-8 shrink-0 text-red-300 hover:bg-red-500/10" onClick={onDelete} title="حذف تم" aria-label={`حذف تم ${name}`}><Trash2 className="h-3.5 w-3.5"/></button>:<button type="button" className="btn-icon h-8 w-8 shrink-0 disabled:opacity-40" onClick={onReset} disabled={!onReset} title="بازنشانی تم" aria-label={`بازنشانی تم ${name}`}><RotateCcw className="h-3.5 w-3.5"/></button>}
    </div>;
}
function NumberControl({label,value,min,max,step,unit,onChange}:{label:string;value:number;min:number;max:number;step:number;unit?:string;onChange:(value:number)=>void}) {
    const change=(direction:number)=>onChange(Math.min(max,Math.max(min,Number((value+direction*step).toFixed(1)))));
    return <div className="rounded-xl border border-white/[.07] bg-dark-800/45 px-2 py-1.5">
        <span className="text-xs text-dark-300">{label}</span>
        <div className="mt-0.5 flex items-center gap-1.5">
            <button type="button" aria-label={`کاهش ${label}`} disabled={value<=min} className="btn-icon h-8 w-8 disabled:opacity-40" onClick={()=>change(-1)}>−</button>
            <strong className="min-w-10 flex-1 text-center text-xs">{value.toLocaleString('fa-IR',{maximumFractionDigits:1})}{unit&&` ${unit}`}</strong>
            <button type="button" aria-label={`افزایش ${label}`} disabled={value>=max} className="btn-icon h-8 w-8 disabled:opacity-40" onClick={()=>change(1)}>+</button>
        </div>
    </div>;
}

function ThemeJsonControls({onImport}:{onImport:(theme:{name:string;palette:MarkdownPalette})=>void}){
    const input=useRef<HTMLInputElement>(null);
    const [message,setMessage]=useState<{text:string;error:boolean}|null>(null);
    const downloadTemplate=()=>{
        const blob=new Blob([JSON.stringify(markdownThemeJsonTemplate,null,2)+'\n'],{type:'application/json;charset=utf-8'});
        const url=URL.createObjectURL(blob);
        const link=document.createElement('a');
        link.href=url;link.download='komod-markdown-theme.json';link.click();
        window.setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    const importFile=async(file:File|undefined)=>{
        if(!file)return;
        try{
            if(!file.name.toLowerCase().endsWith('.json'))throw new Error('فایل باید پسوند .json داشته باشد.');
            if(file.size>64*1024)throw new Error('حجم فایل JSON باید کمتر از ۶۴ کیلوبایت باشد.');
            const theme=parseMarkdownThemeJson(await file.text());
            onImport(theme);
            setMessage({text:`تم «${theme.name}» ذخیره و فعال شد.`,error:false});
        }catch(error){setMessage({text:error instanceof Error?error.message:'خواندن فایل انجام نشد.',error:true})}
        finally{if(input.current)input.current.value=''}
    };
    return <section className="settings-surface settings-panel">
        <div className="flex items-center gap-2"><span className="min-w-0 flex-1 text-xs text-dark-400">افزودن تم از JSON</span><button type="button" data-contextual-tooltip title="درون‌ریزی تم از فایل JSON" aria-label="درون‌ریزی تم از فایل JSON" className="btn-icon h-9 w-9" onClick={()=>input.current?.click()}><Upload className="h-4 w-4"/></button><button type="button" data-contextual-tooltip title="دریافت فایل نمونهٔ تم" aria-label="دریافت فایل نمونهٔ تم" className="btn-icon h-9 w-9" onClick={downloadTemplate}><Download className="h-4 w-4"/></button></div>
        <input ref={input} type="file" accept=".json,application/json" className="hidden" aria-label="فایل تم مارک‌داون" onChange={event=>void importFile(event.target.files?.[0])}/>
        {message&&<p role={message.error?'alert':'status'} className={`mt-2 rounded-xl px-3 py-2 text-xs ${message.error?'bg-red-500/10 text-red-200':'bg-emerald-500/10 text-emerald-200'}`}>{message.text}</p>}
    </section>;
}
