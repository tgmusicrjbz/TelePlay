import { usePickerFiles } from '../lib/usePickerFiles';
import { useAppStore } from '../lib/store';
import { useEffect, useState } from 'react';
import { Image, Upload } from 'lucide-react';
import { api, useUpdateDisplayName, useUpdateProfilePhoto, type TelegramFile } from '../lib/api';
import { ChatThumbnail } from './ChatThumbnail';
import ModalShell from './ModalShell';

async function prepareProfilePhoto(file: File): Promise<File> {
    if(!file.type.startsWith('image/')&&file.type!=='application/octet-stream')throw new Error('عکس باید JPEG، PNG یا WebP باشد.');
    const bitmap=await createImageBitmap(file);
    const maxSide=720, scale=Math.min(1,maxSide/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const context=canvas.getContext('2d');if(!context){bitmap.close();throw new Error('آماده‌سازی عکس انجام نشد.');}
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
    const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/webp',.86));
    if(!blob)throw new Error('آماده‌سازی عکس انجام نشد.');
    return new File([blob],'profile.webp',{type:'image/webp'});
}

const portraits=[
    ['روباه آتشین','#442842','#ff9560','M17 45 12 12Q35 17 41 32M59 32Q65 17 88 12L83 45'],
    ['خرس قطبی','#15586e','#defffd','M36 28a14 14 0 1 1-20 15M64 28a14 14 0 1 0 20 15'],
    ['اژدهای سبز','#163845','#79dfa7','M16 51 5 35 22 37 20 16 35 29 50 7 65 29 80 16 78 37 95 35 84 51'],
    ['گربهٔ ماه','#342760','#d0b2ff','M15 52 19 13 46 29M54 29 81 13 85 52'],
    ['خرگوش خورشید','#713052','#ffb9cd','M30 40Q1 -5 33 6L46 37M54 37 67 6Q99 -5 70 40'],
    ['شیر طلایی','#472438','#ffc052','M7 43 14 18 34 19 50 5 66 19 86 18 93 43 99 66 80 84 50 99 20 84 1 66'],
].map(([label,bg,fur,ears])=>{
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 100 100">
        <path fill="${bg}" d="M0 0h100v100H0z"/>
        <path fill="${fur}" stroke="${fur}" stroke-width="4" stroke-linejoin="round" d="${ears}"/>
        <ellipse cx="50" cy="57" rx="37" ry="32" fill="${fur}"/>
        <path fill="#fff" opacity=".75" d="M14 55Q31 48 50 62 69 48 86 55C83 98 17 98 14 55"/>
        <path fill="#fff" d="M50 31l3 6 6 3-6 3-3 6-3-6-6-3 6-3Z"/>
        <g fill="#282139"><ellipse cx="34" cy="55" rx="4.2" ry="5.7"/><ellipse cx="66" cy="55" rx="4.2" ry="5.7"/><path d="M44 64Q50 62 56 64L50 70Z"/></g>
        <path stroke="#282139" fill="none" stroke-width="2.5" stroke-linecap="round" d="M41 71q4 6 9-1 5 7 9 1"/>
        <path stroke="#fff" stroke-width="3" stroke-linecap="round" d="M33 53h.1M65 53h.1"/>
    </svg>`;
    return {label,src:'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)};
});

export default function ProfileEditor({name,close}:{name:string;close:()=>void}){
    const [draft,setDraft]=useState(name);
    const [photo,setPhoto]=useState<File>();
    const [preview,setPreview]=useState('');
    useEffect(()=>{
        if(!photo)return;
        const url=URL.createObjectURL(photo);
        setPreview(url);
        return ()=>URL.revokeObjectURL(url);
    },[photo]);
    const [library,setLibrary]=useState(false);
    const [page,setPage]=useState(1);
    const [search,setSearch]=useState('');
    const [error,setError]=useState('');
    const [busy,setBusy]=useState(false);
    const rename=useUpdateDisplayName();
    const upload=useUpdateProfilePhoto();
    const images=usePickerFiles(undefined,'image',search,page,'created:desc',false,false,false,false,true,library);
    async function choose(source:File|TelegramFile|string){
        setBusy(true);setError('');
        try{
            let file:File;
            if(typeof source==='string'){
                const img=new window.Image();
                img.src=source;
                await img.decode();
                const canvas=document.createElement('canvas');
                canvas.height=canvas.width=512;
                canvas.getContext('2d')!.drawImage(img,0,0);
                const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/webp',.94));
                if(!blob)throw new Error();
                file=new File([blob],'avatar.webp',{type:blob.type});
            }else if(source instanceof File)file=await prepareProfilePhoto(source);
            else{
                const {data}=await api.get<Blob>('/stream/'+source.id,{params:{workspace:source.user_id},responseType:'blob'});
                file=await prepareProfilePhoto(new File([data],source.file_name,{type:source.mime_type||data.type}));
            }
            setPhoto(file);
            setLibrary(false);
        }catch{setError('خواندن عکس انجام نشد. عکس دیگری انتخاب کن.')}
        finally{setBusy(false)}
    }
    const toast=useAppStore(state=>state.addToast);
    function save(){
        const changes=[];
        if(photo) changes.push(upload.mutateAsync(photo));
        if(draft.trim()!==name) changes.push(rename.mutateAsync(draft.trim()));
        close();
        void Promise.allSettled(changes).then(results=>{
            const failed=results.filter(result=>result.status==='rejected').length;
            if(failed) toast(failed===results.length?'ذخیرهٔ پروفایل انجام نشد. دوباره تلاش کن.':'بخشی از تغییرات پروفایل ذخیره نشد. نام و عکس را بررسی کن.','error');
            else toast('تغییرات پروفایل ذخیره شد.','success');
        });
    }
    return <ModalShell title="ویرایش پروفایل" onClose={close} fitVisualViewport
        footer={<button className="btn-primary w-full" onClick={()=>void save()} disabled={busy||!draft.trim()||(!photo&&draft.trim()===name)}>{busy?'در حال آماده‌سازی…':'ذخیره تغییرات'}</button>}>
        <fieldset disabled={busy} className="min-w-0 space-y-4 text-sm">
            {preview&&<img src={preview} className="mx-auto h-24 w-24 rounded-full object-cover" alt="عکس انتخابی"/>}
            <label className="block">نام نمایشی<input value={draft} maxLength={80} className="input mt-2 w-full" onChange={e=>setDraft(e.target.value)}/></label>
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
                {portraits.map(({label,src})=><button key={label} onClick={()=>void choose(src)} className="mx-auto w-full max-w-20 overflow-hidden rounded-full"><img src={src} alt={label}/></button>)}
            </div>
            <div className="grid grid-cols-2 gap-2">
                <label className="btn-secondary flex cursor-pointer items-center justify-center gap-2"><Upload size={18}/>دستگاه<input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{const file=e.target.files?.[0];if(file)void choose(file);e.target.value=''}}/></label>
                <button className="btn-secondary flex items-center justify-center gap-2" onClick={()=>setLibrary(!library)} aria-expanded={library}><Image size={18}/>کمد</button>
            </div>
            {library&&<>
                <input type="search" placeholder="جست‌وجوی عکس در کمد" className="input w-full" value={search} onChange={e=>{setPage(1);setSearch(e.target.value)}}/>
                {images.isFetching?'در حال بارگیری…':images.isError?<button onClick={()=>void images.refetch()}>تلاش دوباره</button>:!images.data?.files.length?'عکسی پیدا نشد.':
                    <div className="grid max-h-52 grid-cols-4 gap-2 overflow-y-auto">{images.data.files.map(file=><button className="aspect-square overflow-hidden rounded-xl" key={file.id} aria-label={file.file_name} onClick={()=>void choose(file)}><ChatThumbnail file={file}/></button>)}</div>}
                <div className="flex justify-between">
                    <button disabled={page===1} className="btn-secondary" onClick={()=>setPage(page-1)}>قبلی</button>
                    <button disabled={!images.data||page*images.data.per_page>=images.data.total} className="btn-secondary" onClick={()=>setPage(page+1)}>بعدی</button>
                </div>
            </>}
            {error&&<p className="text-red-300" role="alert">{error}</p>}
        </fieldset>
    </ModalShell>;
}
