import { useEffect, useMemo, useState } from 'react';
import { Ban, ChevronDown, ChevronLeft, ChevronRight, Eye, EyeOff, FileText, FolderInput, Pencil, Plus, Search, Square, Trash2, X } from 'lucide-react';
import { TagDefinition, useBatchUpdateFiles, useCaptionTags, useDeleteTags, useFiles, useRemoveCaptionTags, useTagSettings, useUpdateTagSettings } from '../lib/api';
import { useAppStore } from '../lib/store';
import { CheckSquare } from './Checks';
import CustomSelect from './CustomSelect';
import ModalShell from './ModalShell';

const typeOptions = [{value:'',label:'همهٔ نوع‌ها'},{value:'audio',label:'صدا'},{value:'video',label:'ویدیو'},{value:'image',label:'عکس'},{value:'text',label:'متن'},{value:'document',label:'فایل'}];
const sortOptions = [{value:'created:desc',label:'تازه‌ترین'},{value:'created:asc',label:'قدیمی‌ترین'},{value:'name:asc',label:'نام؛ صعودی'},{value:'name:desc',label:'نام؛ نزولی'},{value:'size:desc',label:'بزرگ‌ترین'},{value:'size:asc',label:'کوچک‌ترین'}];


const keyOf = (value:string)=>value.trim().replace(/^#+/,'').trim().toLocaleLowerCase('fa');
const emptyTag:TagDefinition={manual:true,name:'',color:'#a855f7',category:'',parent:''};
const count=(n:number)=>n.toLocaleString('fa-IR');

function toggle<T>(selected:Set<T>,value:T){
    const next = new Set(selected);
    if(next.has(value)) next.delete(value);
    else next.add(value);
    return next;
}

export function tagTree(tags:TagDefinition[],query:string,collapsed:Set<string>,byCount:boolean){
    const byName=new Map(tags.map(tag=>[tag.name,tag]));
    const children=new Map<string,TagDefinition[]>();
    const matches=new Set<string>();
    const needle=keyOf(query);
    for(const tag of tags){
        const parent=tag.parent && byName.has(tag.parent)?tag.parent:'';
        if(!children.has(parent)) children.set(parent,[]);
        children.get(parent)!.push(tag);
        if(needle && keyOf(`${tag.name} ${tag.category||''}`).includes(needle)){
            let current:TagDefinition|undefined=tag;
            while(current && !matches.has(current.name)){
                matches.add(current.name);
                current=byName.get(current.parent||'');
            }
        }
    }
    const rows:Array<{tag:TagDefinition;depth:number;branch:boolean}>=[];
    const seen=new Set<string>();
    function walk(parent:string,depth:number){
        const group=children.get(parent)||[];
        group.sort((a,b)=>(byCount?(b.file_count||0)-(a.file_count||0):depth?0:(a.category||'').localeCompare(b.category||'','fa'))||a.name.localeCompare(b.name,'fa'));
        for(const tag of group){
            if(seen.has(tag.name) || (needle&&!matches.has(tag.name))) continue;
            seen.add(tag.name);
            rows.push({tag,depth,branch:children.has(tag.name)});
            if(needle || !collapsed.has(tag.name)) walk(tag.name,depth+1);
        }
    }
    walk('',0);
    return rows;
}

export default function TagSettingsPanel({activeSection}:{activeSection?:string|null}){
    const {data,isLoading,isError,refetch}=useTagSettings();
    const captions=useCaptionTags(activeSection==='tags-captions');
    const update=useUpdateTagSettings();
    const removeCaptions=useRemoveCaptionTags();
    const removeTags=useDeleteTags();
    const toast=useAppStore(state=>state.addToast);
    const [query,setQuery]=useState('');
    const [byCount,setByCount]=useState(false);
    const [collapsed,setCollapsed]=useState(new Set<string>());
    const [selected,setSelected]=useState(new Set<string>());
    const [editor,setEditor]=useState<{original?:string;draft:TagDefinition}|null>(null);
    const [activeTag,setActiveTag]=useState<TagDefinition|null>(null);
    const [deleting,setDeleting]=useState<string[]>([]);
    const [batchCategory,setBatchCategory]=useState('');
    const [excludedInput,setExcludedInput]=useState('');
    const [onlyHidden,setOnlyHidden]=useState(false);
    const [error,setError]=useState('');
    const discovered=activeSection==='tags-discovered';
    const isCaptions=activeSection==='tags-captions';
    const tags=data?.tags||[];
    const library=useMemo(()=>tags.filter(tag=>(tag.manual===false)===discovered),[tags,discovered]);
    const excludedTags=data?.excluded_tags||[];
    const byName=new Map(tags.map(tag=>[keyOf(tag.name),tag]));
    const pending=update.isPending||removeCaptions.isPending||removeTags.isPending;
    const [categoryFilter,setCategoryFilter]=useState('');
    const visible=useMemo(()=>library.filter(tag=>!!tag.hidden===onlyHidden && (!categoryFilter||tag.category===categoryFilter)),[library,onlyHidden,categoryFilter]);
    const rows=useMemo(()=>tagTree(visible,query,collapsed,byCount),[visible,query,collapsed,byCount]);
    const blockedParents=new Set<string>();
    if(editor?.original){
        blockedParents.add(editor.original);
        for(const {tag} of tagTree(tags,'',new Set(),false)){
            if(blockedParents.has(tag.parent||'')) blockedParents.add(tag.name);
        }
    }
    const captionRows=(captions.data||[]).filter(item=>keyOf(item.name).includes(keyOf(query))&&(!onlyHidden||byName.get(keyOf(item.name))?.hidden));
    const selectable=isCaptions?captionRows.map(item=>item.name):visible
        .filter(tag=>keyOf(`${tag.name} ${tag.category||''}`).includes(keyOf(query)))
        .map(tag=>tag.name);
    const allSelected=selectable.length>0&&selectable.every(name=>selected.has(name));
    const categories=Array.from(new Set(library.map(tag=>tag.category||'').filter(Boolean)));
    const report=(e:any)=>{
        const detail=e?.response?.data?.detail;
        const message=typeof detail==='string'?detail:'ذخیره انجام نشد. دوباره تلاش کن.';
        setError(message);
        toast(message,'error');
    };
    const save=async(next:TagDefinition[],exclusions=excludedTags,rename?:{previous:string;name:string})=>{
        if(!data||pending)return false;
        if(next.length>1000||exclusions.length>1000){toast('حداکثر ۱٬۰۰۰ تگ یا استثنا مجاز است.','error');return false}
        try{
            await update.mutateAsync({...data,tags:next,excluded_tags:exclusions,rename});
            setError('');
            return true;
        }catch(e){report(e);return false}
    };
    const submit=async()=>{
        if(!editor)return;
        const {original,draft}=editor;
        const name=draft.name.trim().replace(/^#+/,'').trim().replace(/\s+/g,' ');
        if(!name||/[,،;؛#]/.test(name)){setError('نام تگ را بدون ویرگول، نقطه‌ویرگول یا علامت # وارد کن.');return}
        const duplicate=byName.get(keyOf(name));
        if(duplicate&&duplicate.name!==original&&(original||duplicate.manual!==false)){setError('تگی با این نام وجود دارد.');return}
        const next=tags.filter(tag=>tag.name!==original&&tag!==duplicate).map(tag=>original&&tag.parent===original?{...tag,parent:name}:tag);
        next.push({...draft,name,manual:true,category:draft.category?.trim()});
        if(await save(next,excludedTags,original&&original!==name?{previous:original,name}:undefined)){
            setEditor(null);
            setSelected(new Set());
            setQuery('');
            setCollapsed(new Set());
            setOnlyHidden(!!draft.hidden);setCategoryFilter('');
        }
    };
    const hide=async(names:string[],hidden:boolean)=>{
        const next=new Map(byName);
        for(const name of names){
            const key=keyOf(name);
            next.set(key,{...(next.get(key)||{...emptyTag,name,manual:false}),hidden});
        }
        if(await save([...next.values()])){
            setSelected(new Set());
            if(!hidden && ![...next.values()].some(tag=>tag.hidden)) setOnlyHidden(false);
        }
    };
    const promote=async(names:string[])=>{
        const next=new Map(byName);
        for(const name of names){
            const key=keyOf(name);
            next.set(key,{...(next.get(key)||{...emptyTag,name}),manual:true,hidden:false});
        }
        if(await save([...next.values()])){
            setSelected(new Set());setOnlyHidden(false);setCategoryFilter('');
            toast('به تگ‌های من اضافه شد.','success');
        }
    };
    const returnToDiscovered=async()=>{
        if(await save(tags.map(tag=>selected.has(tag.name)?{...tag,manual:false}:tag))){
            setSelected(new Set());
            setCategoryFilter('');
            setOnlyHidden(false);
            toast('به شناسایی‌شده منتقل شد. تگ‌های فایل‌ها تغییری نکردند.','success');
        }
    };
    const confirmDelete=async()=>{
        try{
            if(isCaptions){
                const result=await removeCaptions.mutateAsync(deleting);
                toast(`توضیحات ${count(result.updated)} فایل به‌روز شد.`,'success');
            }else{
                const result=await removeTags.mutateAsync(deleting);
                if(!result.tags.some(tag=>tag.hidden)) setOnlyHidden(false);
                setCategoryFilter('');
            }
            setDeleting([]);setSelected(new Set());setError('');
        }catch(e){report(e)}
    };
    const addExclusion=async()=>{
        const clean=excludedInput.trim().replace(/^#+/,'').trim().slice(0,40);
        if(clean&&await save(tags,[...excludedTags.filter(item=>keyOf(item)!==keyOf(clean)),clean]))setExcludedInput('');
    };
    const removeExclusion=(value:string)=>save(tags,excludedTags.filter(tag=>tag!==value));
    const checkbox=(name:string)=><button role="checkbox" aria-label={`انتخاب ${name}`} aria-checked={selected.has(name)}
        className="btn-icon h-9 w-8 shrink-0" onClick={()=>setSelected(toggle(selected,name))}>
        {selected.has(name)?<CheckSquare className="h-4 w-4 text-primary-300"/>:<Square className="h-4 w-4"/>}
    </button>;
    const visibility=(name:string,hidden=false)=><button className="btn-icon h-9 w-9 shrink-0" disabled={pending}
        title={hidden?'نمایش دوباره':'مخفی کردن'} aria-label={`${hidden?'نمایش':'مخفی کردن'} ${name}`} onClick={()=>void hide([name],!hidden)}>
        {hidden?<EyeOff className="h-4 w-4 text-amber-400"/>:<Eye className="h-4 w-4"/>}
    </button>;
    const trash=(names:string[])=><button className="btn-icon h-9 w-9 shrink-0 text-red-300" disabled={pending}
        aria-label={isCaptions?'حذف از توضیحات':'حذف تگ از همه فایل‌ها'} onClick={()=>{setError('');setDeleting(names)}}><Trash2 className="h-4 w-4"/></button>;
    const startEdit=(draft:TagDefinition,original?:string)=>{setError('');setEditor({draft,original})};
    if(isLoading)return <p role="status">در حال دریافت تگ‌ها…</p>;
    if(isError)return <button className="btn-secondary" onClick={()=>void refetch()}>دریافت تگ‌ها ناموفق بود. تلاش دوباره</button>;
    if(activeSection==='tags-exclusions')return <section id="tags-exclusions" className="scroll-mt-24 rounded-3xl border border-white/[.07] bg-dark-900/70 p-4 sm:p-5"><div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-300"><Ban className="h-5 w-5"/></span><div><h2 className="font-bold">استثناهای تشخیص خودکار</h2><p className="text-xs text-dark-400">این واژه‌ها اگر در توضیحات باشند، خودکار به تگ تبدیل نمی‌شوند.</p></div></div><div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] gap-2"><input value={excludedInput} onChange={event=>setExcludedInput(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();addExclusion()}}} className="input min-w-0" placeholder="مثلاً تبلیغ"/><button type="button" disabled={!excludedInput.trim()||update.isPending} onClick={addExclusion} className="btn-secondary min-h-11 border-primary-400/25 bg-primary-500/10 px-4 text-primary-100 disabled:opacity-45">افزودن</button></div>{!excludedTags.length&&<p className="mt-3 rounded-xl bg-white/[.035] p-3 text-xs text-dark-300">هنوز استثنایی نداری. واژه‌ای را که نمی‌خواهی خودکار به تگ تبدیل شود، اضافه کن.</p>}{excludedTags.length>0&&<div className="mt-3 grid gap-2 sm:grid-cols-2">{[...excludedTags].sort((a,b)=>a.localeCompare(b,'fa')).map(tag=><span key={tag} className="flex min-w-0 items-center gap-2 rounded-xl border border-amber-400/12 bg-amber-500/[.055] py-2 pr-3 pl-2 text-xs text-amber-100"><span className="min-w-0 flex-1 truncate">#{tag}</span><button onClick={()=>removeExclusion(tag)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-amber-300 transition hover:bg-red-500/10 hover:text-red-300" aria-label={`حذف ${tag}`}><X className="h-3.5 w-3.5"/></button></span>)}</div>}</section>;
    return <section className="settings-card min-w-0 rounded-2xl border border-white/[.07] bg-dark-900/70 p-3 sm:p-5">
        <header className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold">{isCaptions?'تگ‌های توضیحات':discovered?'تگ‌های شناسایی‌شده':'تگ‌های من'} <small className="font-normal text-dark-400">{count(isCaptions?captions.data?.length||0:library.length)}</small></h2>
            {isCaptions?<button className="btn-secondary text-xs" aria-pressed={onlyHidden} onClick={()=>{setOnlyHidden(!onlyHidden);setSelected(new Set())}}>{onlyHidden?'نمایش همه':'فقط مخفی‌ها'}</button>
                :!discovered&&<button className="btn-primary flex items-center gap-1 text-sm" onClick={()=>startEdit(emptyTag)}><Plus className="h-4 w-4"/>تگ جدید</button>}
        </header>
        <p className="mt-2 text-xs leading-6 text-dark-400">{isCaptions?'مخفی کردن، تگ را در پیش‌نمایش و روی کارت‌ها پنهان می‌کند. متن اصلی در ویرایشگر می‌ماند. حذف از توضیحات، تگ‌های دستی را تغییر نمی‌دهد.':discovered?'این تگ‌ها روی فایل‌ها پیدا شده‌اند. برای مرتب کردنشان، آن‌ها را به تگ‌های من اضافه کن.':'برای دیدن یا افزودن فایل، نام تگ را بزن. با دکمهٔ + کنار هر تگ، زیرتگ بساز.'}</p>
        <div className="my-3 flex items-center gap-2">
            <label className="relative min-w-0 flex-1"><Search className="absolute right-3 top-3 h-4 w-4 text-dark-400"/>
                <input type="search" value={query} onChange={e=>{setQuery(e.target.value);setSelected(new Set())}} placeholder="جست‌وجوی تگ‌ها" aria-label="جست‌وجوی تگ‌ها" className="input h-10 w-full !pr-9"/>
            </label>
            {!isCaptions&&<button className="btn-secondary text-xs" aria-pressed={byCount} onClick={()=>setByCount(!byCount)}>{byCount?'پراستفاده‌ترین':'دسته و نام'}</button>}
        </div>
        {!isCaptions && (categories.length>0||onlyHidden||library.some(t=>t.hidden))&&<div className="mb-2 flex min-w-0 gap-1 overflow-x-auto pb-1">
            {(onlyHidden||library.some(t=>t.hidden))&&<button type="button" aria-pressed={onlyHidden} onClick={()=>{setOnlyHidden(!onlyHidden);setSelected(new Set());setCategoryFilter('')}}
                className={`flex min-h-10 shrink-0 items-center gap-1 rounded-xl px-3 text-xs ${onlyHidden?'app-control-selected':'text-dark-300'}`}>
                <EyeOff className="h-4 w-4"/>{onlyHidden?'بازگشت به تگ‌ها':'مخفی‌ها'}</button>}
            {['',...categories].map(value=><button key={value} aria-pressed={categoryFilter===value} onClick={()=>{setCategoryFilter(value);setSelected(new Set())}}
                className={`min-h-10 shrink-0 rounded-xl px-3 text-xs ${categoryFilter===value?'app-control-selected':'text-dark-300'}`}>{value||'همهٔ دسته‌ها'}</button>)}
        </div>}
        <datalist id="tag-categories">{categories.map(item=><option key={item} value={item}/>)}</datalist>
        {selectable.length>0&&<button type="button" role="checkbox"
            aria-checked={allSelected?true:selected.size?'mixed':false}
            onClick={()=>setSelected(allSelected?new Set():new Set(selectable))}
            className="flex min-h-11 items-center gap-2 px-2 text-xs text-primary-200">
            {allSelected?<CheckSquare size={16}/>:<Square size={16}/>}
            {allSelected?'لغو انتخاب همه':'انتخاب همه'} ({count(selectable.length)})
        </button>}
        {selected.size>0&&<div className="mb-3 rounded-xl bg-primary-500/10 p-2">
            <div className="flex flex-wrap items-center gap-1 text-xs">
                <strong className="flex-1">{count(selected.size)} انتخاب</strong>
                <button className="btn-icon" disabled={pending} aria-label="مخفی کردن انتخاب‌ها" onClick={()=>void hide([...selected],true)}><EyeOff className="h-4 w-4"/></button>
                <button className="btn-icon" disabled={pending} aria-label="نمایش انتخاب‌ها" onClick={()=>void hide([...selected],false)}><Eye className="h-4 w-4"/></button>
                {trash([...selected])}
                <button className="btn-icon" aria-label="لغو انتخاب" onClick={()=>setSelected(new Set())}><X className="h-4 w-4"/></button>
            </div>
            {(discovered||isCaptions)?<button type="button" disabled={pending} className="btn-secondary mt-1 w-full text-xs" onClick={()=>void promote([...selected])}>افزودن به تگ‌های من</button>:<div className="mt-1 flex gap-2"><input list="tag-categories" maxLength={40} className="input min-w-0 flex-1 text-xs" placeholder="نام دسته یا خالی برای حذف دسته" value={batchCategory} onChange={e=>setBatchCategory(e.target.value)}/>
                <button disabled={pending} className="btn-secondary flex items-center gap-1 text-xs" onClick={async()=>{
                    if(await save(tags.map(tag=>selected.has(tag.name)?{...tag,category:batchCategory.trim()}:tag))){setSelected(new Set());setBatchCategory('');setCategoryFilter('')}
                }}><FolderInput className="h-4 w-4"/>انتقال</button></div>}
            {!discovered&&!isCaptions&&!tags.some(tag=>tag.parent&&selected.has(tag.parent))&&
                <button type="button" disabled={pending} className="mt-2 min-h-10 w-full text-xs text-primary-200"
                    onClick={()=>void returnToDiscovered()}>انتقال به شناسایی‌شده بدون حذف از فایل‌ها</button>}
        </div>}
        <div className="divide-y divide-white/[.07]">
            {isCaptions?captionRows.map(({name,count:total})=>{
                const tag=byName.get(keyOf(name));
                return <div key={name} className="flex min-h-12 items-center gap-1 text-sm">
                    {checkbox(name)}<bdi className="min-w-0 flex-1 truncate text-right">#{name}</bdi>
                    <small className="text-dark-400">{count(total)} فایل</small>
                    {tag?.manual!==true&&<button className="btn-icon shrink-0" disabled={pending} aria-label={`افزودن ${name} به تگ‌های من`} onClick={()=>void promote([name])}><Plus size={16}/></button>}
                    {visibility(name,tag?.hidden)}{trash([name])}
                </div>;
            }):rows.map(({tag,depth,branch})=><div key={tag.name} className={`flex min-h-14 items-center text-sm ${selected.has(tag.name)?'bg-primary-500/10':''}`}
                style={{paddingInlineStart:`min(${depth*1.25}rem, 12%)`}}>
                {checkbox(tag.name)}
                {branch?<button className="grid h-10 w-6 shrink-0 place-items-center" aria-label={`زیرتگ‌های ${tag.name}`}
                    disabled={!!query} aria-expanded={!!query||!collapsed.has(tag.name)} onClick={()=>{setCollapsed(toggle(collapsed,tag.name))}}>
                    <ChevronDown className={`h-4 w-4 ${!query&&collapsed.has(tag.name)?'':'rotate-180'}`}/></button>:<span className="w-6 shrink-0"/>}
                <button className="flex min-w-0 flex-1 items-center gap-2 py-2 text-right" onClick={()=>setActiveTag(tag)}>
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{background:tag.color}}/>
                    <span className="min-w-0 flex-1"><bdi className="block truncate">#{tag.name}</bdi>
                        {(tag.category||tag.parent||tag.hidden)&&<small className="block truncate text-dark-400">{[tag.category,tag.parent&&`زیرتگِ ${tag.parent}`,tag.hidden&&'مخفی'].filter(Boolean).join(' · ')}</small>}
                    </span>
                    <small className="px-1 text-dark-400">{count(tag.file_count||0)}</small>
                </button>
                {discovered?<button className="btn-icon shrink-0" disabled={pending} aria-label={`افزودن ${tag.name} به تگ‌های من`} onClick={()=>void promote([tag.name])}><Plus size={16}/></button>:<>
                <button className="btn-icon h-9 w-9 shrink-0" aria-label={`افزودن زیرتگ به ${tag.name}`} onClick={()=>startEdit({...emptyTag,parent:tag.name,category:tag.category,color:tag.color})}><Plus className="h-4 w-4"/></button>
                <button className="btn-icon h-9 w-9 shrink-0" aria-label={`ویرایش ${tag.name}`} onClick={()=>startEdit(tag,tag.name)}><Pencil className="h-4 w-4"/></button></>}
                {trash([tag.name])}
            </div>)}
        </div>
        {isCaptions&&captions.isError?<button className="btn-secondary" onClick={()=>void captions.refetch()}>دریافت توضیحات ناموفق بود. تلاش دوباره</button>:
            !(isCaptions?captionRows:rows).length&&<p className="py-8 text-center text-sm text-dark-400">{isCaptions&&captions.isLoading?'در حال بررسی توضیحات…':query?'تگی با این عبارت پیدا نشد.':isCaptions||discovered||onlyHidden?'تگی در این بخش نیست.':'هنوز تگی نساختی. از بخش شناسایی‌شده هم می‌توانی تگ اضافه کنی.'}</p>}
        {editor&&<ModalShell title={editor.original?'ویرایش تگ':'تگ جدید'} onClose={()=>setEditor(null)}>
            <form className="space-y-4" onSubmit={event=>{event.preventDefault();void submit()}}>
                <div className="flex items-end gap-2">
                    <input aria-label="رنگ تگ" type="color" value={editor.draft.color} className="h-11 w-11 cursor-pointer rounded-lg bg-transparent" onChange={e=>setEditor({...editor,draft:{...editor.draft,color:e.target.value}})}/>
                    <label className="min-w-0 flex-1 text-sm">نام تگ<input autoFocus maxLength={40} required value={editor.draft.name} className="input mt-1 w-full" onChange={e=>setEditor({...editor,draft:{...editor.draft,name:e.target.value}})}/></label>
                </div>
                <CustomSelect label="تگ والد" searchable searchLabel="جست‌وجوی تگ والد" value={editor.draft.parent||''}
                    options={[{value:'',label:'بدون والد'},...library.filter(tag=>!blockedParents.has(tag.name)).map(tag=>({value:tag.name,label:tag.name,color:tag.color}))]}
                    onChange={parent=>setEditor({...editor,draft:{...editor.draft,parent}})}/>
                <label className="block text-sm">دسته<input list="tag-categories" maxLength={40} value={editor.draft.category||''} className="input mt-1 w-full" onChange={e=>setEditor({...editor,draft:{...editor.draft,category:e.target.value}})}/></label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!editor.draft.hidden} onChange={e=>setEditor({...editor,draft:{...editor.draft,hidden:e.target.checked}})}/>مخفی در کارت‌ها و پیش‌نمایش توضیحات</label>
                {editor.original&&editor.original!==editor.draft.name&&<p className="text-xs text-dark-300">نام تگ روی فایل‌ها هم تغییر می‌کند. متن توضیحات دست‌نخورده می‌ماند.</p>}
                {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
                <button className="btn-primary w-full" type="submit" disabled={pending}>ذخیره</button>
            </form>
        </ModalShell>}
        {deleting.length>0&&<ModalShell danger title={isCaptions?'حذف از توضیحات':'حذف سراسری تگ'} onClose={()=>setDeleting([])}>
            <p className="mb-3 break-words text-sm">{deleting.map(name=>'#'+name).join('، ')}</p>
            <p className="text-sm leading-7">{isCaptions?'این تگ‌ها از متن توضیحات فایل‌های خارج از گاوصندوق پاک می‌شوند. تگ‌های ثبت‌شده روی فایل‌ها باقی می‌مانند.':'این تگ‌ها از فهرست، تمام فایل‌ها و متن توضیحات حذف می‌شوند. زیرتگ‌های انتخاب‌نشده باقی می‌مانند.'} این کار برگشت‌پذیر نیست.</p>
            <div className="mt-4 flex gap-2"><button className="btn-secondary flex-1" onClick={()=>setDeleting([])}>انصراف</button>
                <button disabled={pending} className="btn-secondary flex-1 text-red-300 hover:bg-red-500/10" onClick={()=>void confirmDelete()}>تأیید حذف</button></div>
        </ModalShell>}
        {activeTag&&<TagFiles tag={activeTag} onClose={()=>setActiveTag(null)}/>}
    </section>;
}

function TagFiles({tag,onClose}:{tag:TagDefinition;onClose:()=>void}){
    const [adding,setAdding]=useState(false);
    const [query,setQuery]=useState('');
    const [type,setType]=useState('');
    const [sort,setSort]=useState('created:desc');
    const [page,setPage]=useState(1);
    const [selected,setSelected]=useState(new Set<number>());
    const batch=useBatchUpdateFiles();
    const toast=useAppStore(state=>state.addToast);
    const {data,isLoading,isFetching,isError,refetch}=useFiles(
        undefined,type||undefined,query.trim(),page,sort,false,false,false,false,true,true,adding?undefined:tag.name
    );
    const matches=(values?:string[])=>!!values?.some(value=>keyOf(value)===keyOf(tag.name));
    const files=data?.files||[];
    const ids=files.filter(file=>matches(file.tags)!==adding && (!adding||(file.tags?.length||0)<20)).map(file=>file.id);
    useEffect(()=>{setPage(1);setSelected(new Set())},[adding,type,query,sort]);
    useEffect(()=>{setSelected(new Set())},[page]);
    const apply=async()=>{
        try{
            const result=await batch.mutateAsync({ids:[...selected],...(adding?{tags_add:[tag.name]}:{tags_remove:[tag.name]})});
            toast(result.updated?`تگ‌های ${count(result.updated)} فایل به‌روز شد.`:result.message,'success');
            setSelected(new Set());
            if(!adding&&selected.size===files.length)setPage(Math.max(1,page-1));
        }catch{toast('تغییر تگ‌ها انجام نشد. دوباره تلاش کن.','error')}
    };
    return <ModalShell width="xl" title={`#${tag.name}`} onClose={onClose} footer={<div className="flex flex-wrap items-center gap-2">
        <button disabled={page<=1||isFetching} className="btn-icon" aria-label="صفحه قبل" onClick={()=>setPage(page-1)}><ChevronRight className="h-4 w-4"/></button>
        <span className="item-counter text-xs">{count(page)} از {count(Math.max(1,Math.ceil((data?.total||0)/(data?.per_page||50))))}</span>
        <button disabled={!data||page*data.per_page>=data.total||isFetching} className="btn-icon" aria-label="صفحه بعد" onClick={()=>setPage(page+1)}><ChevronLeft className="h-4 w-4"/></button>
        <button disabled={!selected.size||isFetching||batch.isPending} className={`mr-auto text-xs disabled:opacity-50 ${adding?'btn-primary':'btn-secondary text-red-300'}`} onClick={()=>void apply()}>
            {adding?'افزودن تگ به':'برداشتن تگ از'} {count(selected.size)} فایل
        </button>
    </div>}>
        <div className="mb-3 flex gap-1 rounded-xl bg-dark-950/50 p-1">{['فایل‌های این تگ','افزودن فایل'].map((label,index)=>
            <button key={label} aria-pressed={adding===!!index} className={`min-h-10 flex-1 rounded-lg text-sm ${adding===!!index?'app-control-selected':''}`} onClick={()=>setAdding(!!index)}>{label}</button>)}</div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <input className="input col-span-2 min-w-0 sm:col-span-1" placeholder="جست‌وجوی فایل" value={query} onChange={e=>setQuery(e.target.value)}/>
            <CustomSelect ariaLabel="نوع فایل" value={type} onChange={setType} options={typeOptions}/>
            <CustomSelect ariaLabel="مرتب‌سازی" value={sort} onChange={setSort} options={sortOptions}/>
        </div>
        <button disabled={!ids.length} className="my-2 min-h-10 text-xs text-primary-300" onClick={()=>setSelected(selected.size===ids.length?new Set():new Set(ids))}>
            {selected.size&&selected.size===ids.length?'لغو انتخاب این صفحه':'انتخاب این صفحه'}
        </button>
        {isError?<button onClick={()=>void refetch()}>دریافت فایل‌ها ناموفق بود. تلاش دوباره</button>:isLoading?<p>در حال دریافت…</p>:!files.length?<p>فایلی پیدا نشد.</p>:files.map(file=>{
            const already=matches(file.tags);
            const full=adding&&!already&&(file.tags?.length||0)>=20;
            const disabled=already===adding||full;
            return <button key={file.id} role="checkbox" aria-checked={(adding&&already)||selected.has(file.id)} disabled={disabled||isFetching}
                className="flex min-h-12 w-full items-center gap-2 border-t border-white/[.07] text-sm disabled:opacity-50" onClick={()=>setSelected(toggle(selected,file.id))}>
                {(adding&&already)||selected.has(file.id)?<CheckSquare className="h-4 w-4 shrink-0 text-primary-300"/>:<Square className="h-4 w-4 shrink-0"/>}
                <FileText className="h-4 w-4 shrink-0 text-dark-400"/><bdi className="min-w-0 flex-1 truncate text-right">{file.file_name}</bdi>
                <small>{full?`۲۰ تگ دارد`:typeOptions.find(option=>option.value===file.file_type)?.label}</small>
            </button>;
        })}
    </ModalShell>;
}

export function TagDisplaySettingsPanel(){
    const addToast=useAppStore(state=>state.addToast);
    const {data}=useTagSettings();
    const update=useUpdateTagSettings();
    const [show,setShow]=useState(false);
    const [limit,setLimit]=useState(2);
    useEffect(()=>{if(data){setShow(data.show_file_tags);setLimit(data.display_limit)}},[data]);
    const save=async(nextShow=show,nextLimit=limit)=>{
        if(!data)return;
        try {
            const result=await update.mutateAsync({tags:data.tags,excluded_tags:data.excluded_tags||[],show_file_tags:nextShow,display_limit:nextLimit});
            setShow(result.show_file_tags);
            setLimit(result.display_limit);
        } catch {
            addToast('ذخیرهٔ تنظیمات نمایش تگ انجام نشد.','error');
        }
    };
    return <><button type="button" role="switch" aria-checked={show} disabled={!data||update.isPending} onClick={()=>void save(!show,limit)} className="flex items-center gap-3 rounded-2xl border border-white/[.07] bg-dark-800/45 p-3 text-right transition hover:bg-dark-800/70"><strong className="min-w-0 flex-1 text-sm">تگ‌ها</strong><span className={`relative h-7 w-12 shrink-0 rounded-full p-1 transition ${show?'bg-primary-500/40':'bg-dark-700'}`}><span className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${show?'-translate-x-5':'translate-x-0'}`}/></span></button><div className={`rounded-2xl border border-white/[.07] bg-dark-800/45 p-3 ${show?'':'opacity-55'}`}><CustomSelect disabled={!show||!data||update.isPending} label="حداکثر تگ قابل نمایش" value={limit} onChange={value=>void save(show,Number(value))} options={[1,2,3,4,5,6].map(value=>({value,label:`${value.toLocaleString('fa-IR')} تگ`}))}/></div></>;
}
