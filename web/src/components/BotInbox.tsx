import { AutoTextarea } from './AutoTextarea';
import { useState } from 'react';
import { useAppStore } from '../lib/store';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, MessageSquareOff, Check, FileText, Folder, Inbox, Loader2, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { api, resolveServerUrl, formatFileSize } from '../lib/api';
import { toPersianDigits } from '../lib/uiText';
import ModalShell from './ModalShell';
import CustomSelect from './CustomSelect';

type Item = {
    id: number; text?: string; mime_type?:string; file_name: string; description: string | null; tags: string[];
    file_type: string; file_size: number; folder_id: number | null;
    is_favorite: boolean; is_pinned: boolean; is_blurred: boolean;
};
type Queue = {
    active_folder_id: number|null; destination: string; per_type: Record<string, string>; app_only: boolean; review: boolean; storage: string | null;
    folders: {id: number; name: string}[]; items: Item[];
};
type Action = 'edit' | 'approve' | 'delete' | 'clear-chat';
const endpoint = '/accounts/bot-inbox';
const labels: Record<string,string> = {audio:'صدا', video:'ویدیو', image:'تصویر', text:'متن', document:'سند'};
const flags = {is_favorite:'علاقه‌مندی', is_pinned:'سنجاق', is_blurred:'نمایش محو'} as const;
const count = (n:number) => n.toLocaleString('fa-IR');
const checkbox = 'inbox-check h-6 w-6 shrink-0 cursor-pointer';
function splitName(name:string){
    const dot = name.lastIndexOf('.');
    return dot>0 && dot<name.length-1
        ? {stem:name.slice(0,dot),extension:name.slice(dot)}
        : {stem:name,extension:''};
}
const reviewKey = ['bot-inbox-review'];
type Review = {ids:number[]; action:'edit'|'approve'|'delete'; fields:Record<string,unknown>};
const related = ['bot-inbox','bot-inbox-count','files','folders','folderTree','activity','tags','storage-stats'];

export default function BotInbox({close}:{close:()=>void}) {
    const cache = useQueryClient();
    const [preview,setPreview] = useState<number|null>(null);
    const [ids,setIds] = useState<number[]>([]);
    const [screen,setScreen] = useState<'list' | 'edit' | 'delete' | 'clear-chat'>('list');
    const [busy,setBusy] = useState(false);
    const [tab,setTab] = useState<'queue'|'destination'|'help'>('queue');
    const [error,setError] = useState('');

    const {data, isFetching, isError, refetch} = useQuery({
        queryKey:['bot-inbox'], gcTime:0, retry:false, refetchOnWindowFocus:false,
        queryFn:async () => {
            const result = (await api.get<Queue>(endpoint)).data;
            cache.setQueryData(['bot-inbox-count'], result.items.length);
            return result;
        },
    });
    const addToast = useAppStore(state=>state.addToast);
    const changes = useMutationState({
        filters:{mutationKey:reviewKey,status:'pending'},
        select:mutation=>mutation.state.variables as Review,
    });
    const pending = new Set(changes.flatMap(change=>change.ids));
    const removing = new Set(changes.flatMap(change=>change.action==='edit'?[]:change.ids));
    const review = useMutation({
        mutationKey:reviewKey,
        retry:false,
        mutationFn:async ({ids,action,fields}:Review)=>(await api.post(endpoint,{ids,action,...fields})).data,
        onSuccess:(result,{action})=>{
            if(action==='delete'){
                addToast(count(result.count)+' مورد حذف شد.'+(result.cleanup_failed?' حذف از فضای ذخیره‌سازی کامل نشد.':''),result.cleanup_failed?'error':'success');
                return;
            }
            addToast(count(result.count)+(action==='edit'?' فایل ویرایش شد.':' فایل تأیید شد.'),'success');
        },
        onError:(err:any)=>{
            const detail=err?.response?.data?.detail;
            addToast(typeof detail==='string'?detail:'عملیات انجام نشد. اتصال را بررسی کن و دوباره تلاش کن.','error');
        },
        onSettled:()=>Promise.all(related.map(key=>cache.invalidateQueries({queryKey:[key]}))),
    });
    const items = data?.items || [];
    const visible = items.filter(item=>!removing.has(item.id));
    const available = items.filter(item=>!pending.has(item.id));
    const selected = available.filter(item=>ids.includes(item.id));
    const all = selected.length === available.length && available.length > 0;
    const paths = new Map(data?.folders.map(folder=>[folder.id,folder.name]));
    const navigate = (next:typeof screen) => { setError(''); setScreen(next); };
    const back = () => { if (!busy) { if(screen==='list')close(); else navigate('list'); } };
    const setDestination = async (folder_id:number|null) => {
        setBusy(true); setError('');
        try {
            await api.put('/accounts/bot-upload-drawer',{folder_id});
            await refetch();

            addToast('مقصد بعدی تغییر کرد.');
        } catch {
            setError('تغییر مقصد انجام نشد. کشو و اتصال را بررسی کن.');
        } finally { setBusy(false); }
    };
    const toggleReview = async (app_only:boolean) => {
        setBusy(true);
        try {
            await api.put(endpoint+'/preference',{app_only});
            await refetch();
            addToast(app_only?'بررسی فقط در اپ فعال شد.':'تنظیم قبلی ربات بازگردانده شد.');
        } catch { addToast('تنظیم بررسی ذخیره نشد.','error'); }
        finally { setBusy(false); }
    };
    const submit = async (action:Action, fields:Record<string,unknown>={}) => {
        if(busy)return;
        if(action!=='clear-chat'){
            if(!selected.length)return;
            review.mutate({ids:selected.map(item=>item.id),action,fields});
            setIds([]);
            navigate('list');
            return;
        }
        navigate('list');
        try {
            const {data:result} = await api.post<{deleted:number;failed:number;waiting:number}>(endpoint+'/clear-chat');
            addToast(count(result.deleted)+' پیام پاک شد.'+(result.waiting?' فایل‌های در حال تبدیل باقی ماندند.':'')+(result.failed?' حذف '+count(result.failed)+' پیام انجام نشد.':''));
        } catch {
            addToast('پاک کردن پیام‌ها انجام نشد. دوباره تلاش کن.','error');
        }
    };
    const clearing = screen==='clear-chat';
    const confirming = clearing || screen==='delete';
    const n = count(selected.length);
    const title = {list:'ورودی‌های ربات', edit:selected.length===1?'ویرایش فایل':'ویرایش '+n+' مورد',
        delete:'حذف '+n+' مورد از صف', 'clear-chat':'پاک‌سازی گفت‌وگو'}[screen];
    const disabled = busy || !data;
    return <ModalShell key={screen} title={title} onClose={back} width="lg" fitVisualViewport back={screen!=='list'}
        icon={screen==='list'?<Inbox/>:undefined}
        subtitle={screen==='list'&&data?count(visible.length)+' مورد در انتظار تأیید':undefined}
        headerActions={screen==='list'&&<button className="btn-icon" aria-label="تازه‌سازی صف" disabled={busy||isFetching}
            onClick={()=>{setIds([]);navigate('list');void refetch()}}><RefreshCw size={16} className={isFetching?'animate-spin':''}/></button>}
        footer={(confirming||screen==='edit'||(tab==='queue'&&selected.length>0)||error)?<div className="w-full space-y-2">
            {error && <p role="alert" className="text-xs leading-6 text-red-300">{error}</p>}

            <div className="flex items-center gap-2 text-sm">
                {confirming ? <>
                    <button disabled={busy} className="min-h-12 flex-1 rounded-xl bg-red-500/15 font-bold text-red-300" onClick={()=>void submit(screen)}>{busy?'در حال حذف…':clearing?'پاک کردن پیام‌ها':'حذف از صف'}</button>
                    <button disabled={busy} className="btn-secondary min-h-12 flex-1" onClick={back}>انصراف</button>
                </> : screen==='edit' ? <>
                    <button disabled={busy} form="bot-review" value="approve" className="btn-primary min-h-12 flex-1">ذخیره و تأیید</button>
                    <button disabled={busy} form="bot-review" value="edit" className="btn-secondary min-h-12 flex-1">فقط ذخیره</button>
                </> : tab==='queue' && selected.length ? <>
                    <button disabled={disabled} className="btn-primary min-h-12 flex-1" onClick={()=>void submit('approve')}>{all?'تأیید همه':'تأیید'} ({n})</button>
                    <button disabled={disabled} className="btn-secondary flex min-h-12 items-center gap-2 px-3" onClick={()=>navigate('edit')}><Pencil size={15}/>ویرایش</button>
                    <button disabled={disabled} className="btn-icon h-12 w-12 text-red-300" aria-label="حذف انتخاب‌شده‌ها" onClick={()=>navigate('delete')}><Trash2 size={17}/></button>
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
                {([['queue','صف بررسی'],['destination','مقصد و تأیید'],['help','راهنما']] as const).map(([key,label])=>
                    <button key={key} disabled={busy} aria-pressed={tab===key} onClick={()=>{setTab(key);navigate('list')}}
                        className={'min-h-12 flex-1 rounded-lg text-sm font-semibold '+(tab===key?'app-control-selected':'text-dark-300 hover:bg-white/[.05]')}>{label}</button>)}
            </div>
            {tab==='destination'?<div className="space-y-4 pb-2 text-sm">
                <CustomSelect<number|null> searchable label="مقصد بعدی" disabled={disabled}
                    value={data.active_folder_id} onChange={id=>void setDestination(id)}
                    options={[{value:null,label:'طبق تنظیمات فایل‌های تازه'},...data.folders.map(folder=>({value:folder.id,label:folder.name}))]}/>
                <div className="flex items-center gap-2 text-primary-200"><Folder size={18}/><bdi className="min-w-0 break-words">{data.destination}</bdi></div>
                <label className="flex cursor-pointer items-center gap-3 py-3">
                    <input className={checkbox} type="checkbox" disabled={busy} checked={!!data.app_only} onChange={e=>void toggleReview(e.target.checked)}/>
                    <span>تأیید و ویرایش فقط در اپ<small className="mt-1 block leading-5 text-dark-300">برای تأیید یا لغو، ورودی‌های ربات را در اپ باز کن.</small></span>
                </label>
                <dl className="divide-y divide-white/[.07] text-xs">
                    {Object.entries(data.per_type).map(([type,path])=><div className="flex justify-between gap-4 py-3" key={type}><dt className="text-dark-300">{labels[type] || type}</dt><dd className="min-w-0 break-words">{path}</dd></div>)}
                    <div className="flex justify-between py-3"><dt className="text-dark-300">روش ذخیره</dt><dd>{data.review?'با تأیید شما':'خودکار'}</dd></div>
                    <div className="flex justify-between gap-4 py-3"><dt className="text-dark-300">فضای ذخیره</dt><dd>{data.storage?<bdi dir="ltr">{data.storage}</bdi>:'فضای پیش‌فرض کمد'}</dd></div>
                </dl>
            </div>:tab==='queue'?<>
            {!visible.length ? <div className="my-8 text-center text-sm"><Check className="mx-auto mb-2 text-primary-300"/>موردی برای بررسی نمانده است.</div> :
            <div className="space-y-2">
                <label className="flex min-h-12 cursor-pointer items-center gap-3 px-3 text-sm">
                    <input className={checkbox} type="checkbox" disabled={!available.length||busy} checked={all} ref={el=>{if(el)el.indeterminate=!!selected.length&&!all}}
                        onChange={()=>setIds(all?[]:available.map(item=>item.id))}/>انتخاب همه
                    {selected.length>0&&<span className="ms-auto text-primary-200">{n} انتخاب شده</span>}
                </label>
                {visible.map(item=>{
                    const checked=ids.includes(item.id);
                    const saving=pending.has(item.id);
                    const {stem,extension}=item.file_type==='text'&&item.text!=null?{stem:item.file_name,extension:''}:splitName(item.file_name);
                    return <div key={item.id} aria-busy={saving} className={'flex flex-wrap items-center gap-x-2 rounded-2xl border px-3 transition-colors '+(checked?'border-primary-400/50 bg-primary-500/10':'border-white/[.09] bg-white/[.025] hover:bg-white/[.05]')}>
                        <label className="flex min-w-0 flex-[1_1_13rem] cursor-pointer items-center gap-3 py-3">
                            <input type="checkbox" disabled={busy||saving} aria-label={item.file_name} className={checkbox} checked={checked} onChange={()=>setIds(checked?ids.filter(id=>id!==item.id):[...ids,item.id])}/>
                            <span className="min-w-0 text-xs leading-5">
                                <span dir="ltr" className="mb-1 flex justify-end items-baseline text-[15px] font-semibold leading-6">
                                    <bdi className="line-clamp-2 min-w-0 break-words text-right">{stem}</bdi>
                                    {extension&&<bdi dir="ltr" className="max-w-[40%] shrink-0 truncate text-xs text-dark-300">{extension}</bdi>}
                                </span>
                                <span className="break-words text-primary-200">{item.folder_id?paths.get(item.folder_id)||'مقصد در دسترس نیست':'ریشهٔ کمد'}</span>
                                <span className="text-dark-400"> · {labels[item.file_type] || item.file_type} · <bdi>{toPersianDigits(formatFileSize(item.file_size))}</bdi></span>
                                {item.description&&<bdi className="line-clamp-2 break-words text-right text-dark-300">{item.description}</bdi>}
                                {item.tags.length>0&&<span className="block truncate text-dark-300">{item.tags.map(t=>'#'+t).join(' ')}</span>}
                            </span>
                        </label>
                        {saving?<span role="status" className="flex flex-col items-center gap-1 text-xs text-primary-200"><Loader2 size={20} className="animate-spin"/>در حال ثبت</span>:
                        <div className="ms-auto flex items-center gap-1 py-2 text-xs">
                            {previewType(item)&&<button className="btn-icon h-11 w-11" aria-expanded={preview===item.id} aria-label={'پیش‌نمایش '+item.file_name} onClick={()=>setPreview(preview===item.id?null:item.id)}><Eye size={18}/></button>}
                            {!selected.length&&<>
                            <button disabled={busy} aria-label={'ذخیره '+item.file_name} className="btn-icon h-11 w-11 text-primary-200" onClick={()=>{
                                setIds(prev=>prev.filter(id=>id!==item.id));
                                review.mutate({ids:[item.id],action:'approve',fields:{}});
                            }}><Check size={20}/></button>
                            <button disabled={busy} aria-label={'ویرایش '+item.file_name} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary-500/10 text-primary-200 hover:bg-primary-500/20" onClick={()=>{setIds([item.id]);navigate('edit')}}><Pencil size={18}/></button>
                            <button disabled={busy} aria-label={'لغو '+item.file_name} className="min-h-11 rounded-xl px-3 text-red-300 hover:bg-red-500/10" onClick={()=>{setIds([item.id]);navigate('delete')}}><Trash2 size={18}/></button>
                            </>}
                        </div>}
                        {preview===item.id&&<InboxPreview item={item}/>}
                    </div>;
                })}
            </div>}
            <div className="mt-4 border-t border-white/[.07] pt-2">
                <button disabled={busy} className="flex min-h-12 w-full items-center gap-3 rounded-xl bg-red-500/5 px-3 text-right text-sm text-red-300" onClick={()=>navigate('clear-chat')}><MessageSquareOff size={19}/><span>پاک کردن پیام‌های ربات<small className="block text-dark-300">فقط گفت‌وگوی تلگرام در ۴۸ ساعت گذشته</small></span></button>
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
    const original = one?.file_name || '';
    const {stem,extension}=one?.file_type==='text'&&one.text!=null?{stem:original,extension:''}:splitName(original);
    const [name,setName] = useState(stem);
    const [folder,setFolder] = useState<number|null>(one?.folder_id || null);
    const [description,setDescription] = useState(one?.description || '');
    const [descriptionChanged,setDescriptionChanged] = useState(false);
    const [tagMode,setTagMode] = useState(one?'replace':'add');
    const [tags,setTags] = useState(one?.tags.join('، ') || '');
    const [changes,setChanges] = useState<Record<string,boolean>>({});
    return <form id="bot-review" className="space-y-4 text-sm" onSubmit={event=>{
        event.preventDefault();
        const button=(event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null;
        const fields:Record<string,unknown>={...changes};
        if(one && name!==stem){
            const base=name.trim();
            fields.file_name=extension && base.length>extension.length && base.toLowerCase().endsWith(extension.toLowerCase())
                ? base.slice(0,-extension.length)+extension : base+extension;
        }
        if(folder!==null&&folder!==one?.folder_id)fields.folder_id=folder;
        if(descriptionChanged)fields.description=description.trim()||null;
        if((one&&tags!==one.tags.join('، '))||(!one&&(tags.trim()||tagMode==='replace'))){
            fields.tags=tags.split(/[,،;؛\n]+/).map(t=>t.trim()).filter(Boolean);
            fields.tag_mode=tagMode;
        }
        void submit(button?.value==='approve'?'approve':'edit',fields);
    }}>
        {one?<div>
            <label htmlFor="review-name">نام فایل</label>
            <div dir="ltr" className="mt-2 flex items-center gap-2">
                <input id="review-name" dir="auto" className="input min-h-12 min-w-0 flex-1 text-right" required pattern=".*\S.*" maxLength={255-extension.length} value={name} onChange={event=>setName(event.target.value)}/>
                {extension&&<bdi dir="ltr" title={extension} className="max-w-[35%] truncate rounded-xl bg-white/[.06] px-3 py-3 text-dark-200">{extension}</bdi>}
            </div>
        </div>
            :<p className="flex items-center gap-2 text-dark-300"><FileText size={16}/>فقط بخش‌هایی که تغییر می‌دهی برای همه اعمال می‌شوند.</p>}
        <CustomSelect<number|null> label="کشوی مقصد" searchable value={folder} onChange={setFolder}
            options={[...(!one?.folder_id?[{value:null,label:one?'ریشهٔ کمد':'بدون تغییر'}]:[]),...folders.map(f=>({value:f.id,label:f.name}))]}
            placeholder="کشوی مقصد را انتخاب کن"/>
        <div>
            <div className="mb-1 flex items-center justify-between"><label htmlFor="review-desc">توضیحات</label>
                <button type="button" className="min-h-9 text-red-300" onClick={()=>{setDescription('');setDescriptionChanged(true)}}>پاک کردن توضیحات</button></div>
            <AutoTextarea id="review-desc" dir="auto" rows={3} maxLength={1024} className="input w-full text-right" value={description}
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
        <div className="flex flex-wrap gap-2">
            {(Object.keys(flags) as (keyof typeof flags)[]).map(key=><label key={key} className="flex min-h-12 cursor-pointer items-center gap-2 rounded-xl border border-white/10 px-3 has-[:checked]:bg-primary-500/10">
                <input type="checkbox" className={checkbox} checked={changes[key]??one?.[key]??false}
                    ref={el=>{if(el)el.indeterminate=!one&&!(key in changes)}}
                    onChange={event=>setChanges({...changes,[key]:event.target.checked})}/>{flags[key]}
            </label>)}
        </div>
    </form>;
}

function previewType(item:Item){
    if(item.file_type==='document' && (item.mime_type?.startsWith('text/plain')||/\.txt$/i.test(item.file_name)))return 'plain';
    if(['audio','video','image','text'].includes(item.file_type))return item.file_type;
    return item.mime_type?.match(/^(image|video|audio)\//)?.[1];
}

function InboxPreview({item}:{item:Item}){
    const [failed,setFailed]=useState(false);
    const type=previewType(item);
    const src=resolveServerUrl('/api/stream/'+item.id+'?inbox=1&token='+encodeURIComponent(localStorage.getItem('access_token')||''));
    const plain=useQuery({
        queryKey:['bot-inbox-text',item.id], enabled:type==='plain', retry:false, gcTime:0,
        queryFn:async ({signal})=>{
            const response=await fetch(src,{signal,headers:{Range:'bytes=0-65535'}});
            if(!response.ok)throw new Error('preview');
            return response.text();
        },
    });
    const media={src,onError:()=>setFailed(true),className:'w-full max-h-[45dvh] rounded-xl object-contain'};
    return <div className="w-full min-w-0 pb-3">
        {failed||plain.isError?<p role="alert" className="text-sm text-red-300">پیش‌نمایش باز نشد. دوباره تلاش کن.</p>
        :type==='plain'&&plain.isPending?<Loader2 className="mx-auto animate-spin"/>
        :type==='text'||type==='plain'?<p dir="auto" className="max-h-[45dvh] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-dark-950/50 p-3 text-sm leading-7">{type==='plain'?plain.data:item.text||item.description||item.file_name}{type==='plain'&&item.file_size>65536?'…':''}</p>
        :type==='image'?<img {...media} alt={item.file_name}/>
        :type==='video'?<video {...media} controls playsInline preload="metadata"/>
        :<audio {...media} controls preload="metadata"/>}
    </div>;
}
