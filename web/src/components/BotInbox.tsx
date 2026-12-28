import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, FileText, Folder, Inbox, Loader2, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { api, formatFileSize } from '../lib/api';
import { toPersianDigits } from '../lib/uiText';
import ModalShell from './ModalShell';
import CustomSelect from './CustomSelect';

type Item = {
    id: number; file_name: string; description: string | null; tags: string[];
    file_type: string; file_size: number; folder_id: number | null;
    is_favorite: boolean; is_pinned: boolean; is_blurred: boolean;
};
type Queue = {
    active_folder_id: number|null; destination: string; per_type: Record<string, string>; review: boolean; storage: string | null;
    folders: {id: number; name: string}[]; items: Item[];
};
type Action = 'edit' | 'approve' | 'delete' | 'clear-chat';
const endpoint = '/accounts/bot-inbox';
const labels: Record<string,string> = {audio:'صدا', video:'ویدیو', image:'تصویر', text:'متن', document:'سند'};
const flags = {is_favorite:'علاقه‌مندی', is_pinned:'سنجاق', is_blurred:'نمایش محو'} as const;
const count = (n:number) => n.toLocaleString('fa-IR');
const checkbox = 'h-4 w-4 shrink-0 cursor-pointer rounded accent-primary-500';

export default function BotInbox({close}:{close:()=>void}) {
    const cache = useQueryClient();
    const [ids,setIds] = useState<number[]>([]);
    const [screen,setScreen] = useState<'list' | 'edit' | 'delete' | 'clear-chat'>('list');
    const [busy,setBusy] = useState(false);
    const [tab,setTab] = useState<'queue'|'destination'|'help'>('queue');
    const [error,setError] = useState('');
    const [notice,setNotice] = useState('');
    const {data, isFetching, isError, refetch} = useQuery({
        queryKey:['bot-inbox'], gcTime:0, retry:false, refetchOnWindowFocus:false,
        queryFn:async () => {
            const result = (await api.get<Queue>(endpoint)).data;
            cache.setQueryData(['bot-inbox-count'], result.items.length);
            return result;
        },
    });
    const items = data?.items || [];
    const selected = items.filter(item=>ids.includes(item.id));
    const all = selected.length === items.length && items.length > 0;
    const paths = new Map(data?.folders.map(folder=>[folder.id,folder.name]));
    const navigate = (next:typeof screen) => { setError(''); setNotice(''); setScreen(next); };
    const back = () => { if (!busy) { if(screen==='list')close(); else navigate('list'); } };
    const setDestination = async (folder_id:number|null) => {
        setBusy(true); setError(''); setNotice('');
        try {
            await api.put('/accounts/bot-upload-drawer',{folder_id});
            await refetch();
            setTab('queue');
            setNotice('مقصد فایل‌های بعدی تغییر کرد.');
        } catch {
            setError('تغییر مقصد انجام نشد. کشو و اتصال را بررسی کن.');
        } finally { setBusy(false); }
    };
    const submit = async (action:Action, fields:Record<string,unknown>={}) => {
        if(busy)return;
        setBusy(true); setError(''); setNotice('');
        try {
            if(action==='clear-chat'){
                const {data:result} = await api.post<{deleted:number;failed:number;waiting:number}>(endpoint+'/clear-chat');
                setScreen('list');
                setNotice(count(result.deleted)+' پیام پاک شد.'+(result.waiting?' فایل‌های در حال تبدیل باقی ماندند.':'')+(result.failed?' حذف '+count(result.failed)+' پیام انجام نشد.':''));
                return;
            }
            const {data:result} = await api.post(endpoint,{ids,action,...fields});
            setIds([]); setScreen('list');
            setNotice(count(result.count)+' مورد '+({approve:'تأیید شد.',edit:'ویرایش شد.',delete:'حذف شد.'})[action]+
                (result.cleanup_failed?' حذف از فضای ذخیره‌سازی کامل نشد.':''));
            await refetch();
            for(const key of ['files','folders','folderTree','activity','tags','storage-stats']){
                void cache.invalidateQueries({queryKey:[key]});
            }
        } catch(err:any) {
            const detail=err?.response?.data?.detail;
            setError(typeof detail==='string'?detail:'انجام نشد. ورودی‌ها و اتصال را بررسی کن.');
        } finally {setBusy(false);}
    };
    const clearing = screen==='clear-chat';
    const confirming = clearing || screen==='delete';
    const n = count(selected.length);
    const title = {list:'ورودی‌های ربات', edit:selected.length===1?'ویرایش فایل':'ویرایش '+n+' مورد',
        delete:'حذف '+n+' مورد از صف', 'clear-chat':'پاک‌سازی گفت‌وگو'}[screen];
    const disabled = busy || isFetching;
    return <ModalShell key={screen} title={title} onClose={back} width="lg" fitVisualViewport back={screen!=='list'}
        icon={screen==='list'?<Inbox/>:undefined}
        subtitle={screen==='list'&&data?count(items.length)+' مورد در انتظار تأیید':undefined}
        headerActions={screen==='list'&&<button className="btn-icon" aria-label="تازه‌سازی صف" disabled={disabled}
            onClick={()=>{setIds([]);navigate('list');void refetch()}}><RefreshCw size={16} className={isFetching?'animate-spin':''}/></button>}
        footer={(confirming||screen==='edit'||(tab==='queue'&&selected.length>0)||error||notice)?<div className="w-full space-y-2">
            {error && <p role="alert" className="text-xs leading-6 text-red-300">{error}</p>}
            {notice && <p role="status" className="text-xs leading-6 text-primary-200">{notice}</p>}
            <div className="flex items-center gap-2 text-xs">
                {confirming ? <>
                    <button disabled={busy} className="min-h-11 flex-1 rounded-xl bg-red-500/15 font-bold text-red-300" onClick={()=>void submit(screen)}>{busy?'در حال حذف…':clearing?'پاک کردن پیام‌ها':'حذف از صف'}</button>
                    <button disabled={busy} className="btn-secondary min-h-11 flex-1" onClick={back}>انصراف</button>
                </> : screen==='edit' ? <>
                    <button disabled={busy} form="bot-review" value="approve" className="btn-primary min-h-11 flex-1">ذخیره و تأیید</button>
                    <button disabled={busy} form="bot-review" value="edit" className="btn-secondary min-h-11 flex-1">فقط ذخیره</button>
                </> : tab==='queue' && selected.length ? <>
                    <button disabled={disabled} className="btn-primary min-h-11 flex-1" onClick={()=>void submit('approve')}>{all?'تأیید همه':'تأیید'} ({n})</button>
                    <button disabled={disabled} className="btn-secondary flex min-h-11 items-center gap-1 px-3" onClick={()=>navigate('edit')}><Pencil size={15}/>ویرایش</button>
                    <button disabled={disabled} className="btn-icon h-11 w-11 text-red-300" aria-label="حذف انتخاب‌شده‌ها" onClick={()=>navigate('delete')}><Trash2 size={17}/></button>
                </> : null}
            </div>
        </div>:undefined}>
        {confirming ? <p className="text-sm leading-7">{clearing?
            'پیام‌ها و فایل‌های قابل‌حذفِ ثبت‌شده در ۴۸ ساعت اخیر از چت خصوصی تلگرام پاک می‌شوند. کمد و صف بررسی تغییری نمی‌کنند. این کار برگشت‌پذیر نیست.':
            'موارد انتخاب‌شده از صف کمد حذف می‌شوند. پیام‌های اصلی در چت ربات باقی می‌مانند. این کار برگشت‌پذیر نیست.'}</p>
        : screen==='edit' && data ? <ReviewForm items={selected} folders={data.folders} submit={submit}/>
        : !data ? <div className="py-8 text-center text-sm">{isError?'صف دریافت نشد. دوباره تازه‌سازی کن.':<Loader2 className="mx-auto animate-spin"/>}</div>
        : <>
            <div role="group" aria-label="بخش‌های ورودی ربات" className="mb-4 flex gap-1 rounded-xl bg-dark-950/50 p-1">
                {([['queue','صف بررسی'],['destination','مقصد ذخیره'],['help','راهنما']] as const).map(([key,label])=>
                    <button key={key} disabled={busy} aria-pressed={tab===key} onClick={()=>{setTab(key);navigate('list')}}
                        className={'min-h-10 flex-1 rounded-lg text-xs font-semibold '+(tab===key?'app-control-selected':'text-dark-300 hover:bg-white/[.05]')}>{label}</button>)}
            </div>
            {tab==='destination'?<div className="space-y-4 pb-2 text-sm">
                <CustomSelect<number|null> searchable label="مقصد فایل‌های بعدی" disabled={disabled}
                    value={data.active_folder_id} onChange={id=>void setDestination(id)}
                    options={[{value:null,label:'طبق تنظیمات فایل‌های تازه'},...data.folders.map(folder=>({value:folder.id,label:folder.name}))]}/>
                <div className="flex items-center gap-2 text-primary-200"><Folder size={18}/><bdi className="min-w-0 break-words">{data.destination}</bdi></div>
                <dl className="divide-y divide-white/[.07] text-xs">
                    {Object.entries(data.per_type).map(([type,path])=><div className="flex justify-between gap-4 py-3" key={type}><dt className="text-dark-300">{labels[type] || type}</dt><dd className="min-w-0 break-words">{path}</dd></div>)}
                    <div className="flex justify-between py-3"><dt className="text-dark-300">روش ذخیره</dt><dd>{data.review?'با تأیید شما':'خودکار'}</dd></div>
                    <div className="flex justify-between gap-4 py-3"><dt className="text-dark-300">فضای ذخیره</dt><dd>{data.storage?<bdi dir="ltr">{data.storage}</bdi>:'فضای پیش‌فرض کمد'}</dd></div>
                </dl>
            </div>:tab==='queue'?<>
            {!items.length ? <div className="my-8 text-center text-sm"><Check className="mx-auto mb-2 text-primary-300"/>موردی برای بررسی نمانده است.</div> :
            <div className="divide-y divide-white/[.07]">
                <label className="flex min-h-11 cursor-pointer items-center gap-3 px-2 text-xs">
                    <input className={checkbox} type="checkbox" checked={all} ref={el=>{if(el)el.indeterminate=!!selected.length&&!all}}
                        onChange={()=>setIds(all?[]:items.map(item=>item.id))}/>انتخاب همه
                    {selected.length>0&&<span className="ms-auto text-primary-200">{n} انتخاب شده</span>}
                </label>
                {items.map(item=>{
                    const checked=ids.includes(item.id);
                    return <div key={item.id} className={'flex items-center gap-2 px-2 '+(checked?'bg-primary-500/10':'hover:bg-white/[.03]')}>
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-3">
                            <input type="checkbox" aria-label={item.file_name} className={checkbox} checked={checked} onChange={()=>setIds(checked?ids.filter(id=>id!==item.id):[...ids,item.id])}/>
                            <span className="min-w-0 text-xs leading-5">
                                <bdi className="block truncate text-right text-sm font-semibold">{item.file_name}</bdi>
                                <span className="block break-words text-primary-200">{item.folder_id?paths.get(item.folder_id)||'مقصد در دسترس نیست':'ریشهٔ کمد'}</span>
                                <span className="block text-dark-400">{labels[item.file_type] || item.file_type} · <bdi>{toPersianDigits(formatFileSize(item.file_size))}</bdi></span>
                                {item.description&&<bdi className="line-clamp-2 break-words text-right text-dark-300">{item.description}</bdi>}
                                {item.tags.length>0&&<span className="block truncate text-dark-300">{item.tags.map(t=>'#'+t).join(' ')}</span>}
                            </span>
                        </label>
                        <button aria-label={'ویرایش '+item.file_name} className="btn-icon h-10 w-10 shrink-0" onClick={()=>{setIds([item.id]);navigate('edit')}}><Pencil size={16}/></button>
                    </div>;
                })}
            </div>}
            <div className="mt-4 border-t border-white/[.07] pt-2">
                <button disabled={busy} className="flex min-h-11 items-center gap-2 px-2 text-xs text-red-300" onClick={()=>navigate('clear-chat')}><Trash2 size={16}/>پاک‌سازی گفت‌وگو با ربات</button>
            </div>
            </>:<section className="space-y-3 text-sm leading-7 text-dark-200">
                <h3 className="font-bold">دستورهای کپشن</h3>
                <p>دستور را در سطر اول بنویس. برای ذخیرهٔ خروجی، بعد از دستور <bdi>save</bdi> بگذار. برای نگه‌داشتن فایل اصلی هم یک سطر <bdi>[ذخیره]</bdi> اضافه کن.</p>
                <pre className="my-2 whitespace-pre-wrap rounded-xl bg-dark-950/40 p-3 font-sans">{'/stt save\n[ذخیره]\n[کشو: درس‌ها/زبان]\n[نام: جلسه اول]\n[تگ: کلاس، زبان]\n[توضیح: تمرین شنیداری]'}</pre>
                <p>برای تبدیل فایل متنی به صدا از <bdi dir="ltr">/tts</bdi> استفاده کن. بدون گزینه‌های ذخیره، فایل و خروجی تبدیل به کمد اضافه نمی‌شوند.</p>
            </section>}
        </>}
    </ModalShell>;
}

function ReviewForm({items, folders, submit}:{items:Item[];folders:Queue['folders'];submit:(action:Action,fields:Record<string,unknown>)=>Promise<void>}) {
    const one = items.length===1?items[0]:undefined;
    const [name,setName] = useState(one?.file_name || '');
    const [folder,setFolder] = useState<number|null>(one?.folder_id || null);
    const [description,setDescription] = useState(one?.description || '');
    const [descriptionChanged,setDescriptionChanged] = useState(false);
    const [tagMode,setTagMode] = useState(one?'replace':'add');
    const [tags,setTags] = useState(one?.tags.join('، ') || '');
    const [changes,setChanges] = useState<Record<string,boolean>>({});
    return <form id="bot-review" className="space-y-4 text-xs" onSubmit={event=>{
        event.preventDefault();
        const button=(event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null;
        const fields:Record<string,unknown>={...changes};
        if(one&&name!==one.file_name)fields.file_name=name;
        if(folder!==null&&folder!==one?.folder_id)fields.folder_id=folder;
        if(descriptionChanged)fields.description=description.trim()||null;
        if((one&&tags!==one.tags.join('، '))||(!one&&(tags.trim()||tagMode==='replace'))){
            fields.tags=tags.split(/[,،;؛\n]+/).map(t=>t.trim()).filter(Boolean);
            fields.tag_mode=tagMode;
        }
        void submit(button?.value==='approve'?'approve':'edit',fields);
    }}>
        {one?<label className="block">نام فایل با پسوند<input dir="auto" className="input mt-2 w-full text-right" required maxLength={255} value={name} onChange={event=>setName(event.target.value)}/></label>
            :<p className="flex items-center gap-2 text-dark-300"><FileText size={16}/>فقط بخش‌هایی که تغییر می‌دهی برای همه اعمال می‌شوند.</p>}
        <CustomSelect<number|null> label="کشوی مقصد" searchable value={folder} onChange={setFolder}
            options={[...(!one?.folder_id?[{value:null,label:one?'ریشهٔ کمد':'بدون تغییر'}]:[]),...folders.map(f=>({value:f.id,label:f.name}))]}
            placeholder="کشوی مقصد را انتخاب کن"/>
        <div>
            <div className="mb-1 flex items-center justify-between"><label htmlFor="review-desc">توضیحات</label>
                <button type="button" className="min-h-9 text-red-300" onClick={()=>{setDescription('');setDescriptionChanged(true)}}>پاک کردن توضیحات</button></div>
            <textarea id="review-desc" dir="auto" rows={3} maxLength={1024} className="input w-full resize-y text-right" value={description}
                placeholder={!one&&!descriptionChanged?'بدون تغییر':'بدون توضیح'} onChange={event=>{setDescription(event.target.value);setDescriptionChanged(true)}}/>
            {descriptionChanged&&<button type="button" className="mt-1 min-h-8 text-primary-200" onClick={()=>{setDescription(one?.description||'');setDescriptionChanged(false)}}>برگرداندن توضیحات</button>}
        </div>
        <div>
            {!one&&<CustomSelect label="تغییر تگ‌ها" value={tagMode} onChange={setTagMode} options={[{value:'add',label:'افزودن به تگ‌های فعلی'},{value:'remove',label:'حذف تگ‌های مشخص'},{value:'replace',label:'جایگزینی همهٔ تگ‌ها'}]}/>}
            <div className="mt-2 flex items-center justify-between gap-2">
                <label htmlFor="review-tags">تگ‌ها</label>
                <button type="button" className="min-h-10 text-red-300 disabled:opacity-40" disabled={!tags.trim()&&(!!one||tagMode==='replace')}
                    onClick={()=>{setTags('');setTagMode('replace')}}>حذف همهٔ تگ‌ها</button>
            </div>
            <input id="review-tags" className="input w-full"  value={tags} onChange={event=>setTags(event.target.value)} placeholder="با ویرگول جدا کن، مثلاً آموزش، زبان"/>
            {tagMode==='replace'&&!tags.trim()&&(!one||one.tags.length>0)&&<p className="mt-2 text-red-300">همهٔ تگ‌ها پاک می‌شوند.</p>}
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1">
            {(Object.keys(flags) as (keyof typeof flags)[]).map(key=><label key={key} className="flex min-h-10 cursor-pointer items-center gap-2">
                <input type="checkbox" className={checkbox} checked={changes[key]??one?.[key]??false}
                    ref={el=>{if(el)el.indeterminate=!one&&!(key in changes)}}
                    onChange={event=>setChanges({...changes,[key]:event.target.checked})}/>{flags[key]}
            </label>)}
        </div>
    </form>;
}
