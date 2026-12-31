import { BookOpen, File } from 'lucide-react';
import { useBatchUpdateFiles, type TelegramFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import ActionTile from './ActionTile';

export default function OpenModeActions({files,layout,close}:{files:TelegramFile[];layout:'tiles'|'list'|'icons';close:()=>void}){
    const update=useBatchUpdateFiles();
    const toast=useAppStore(s=>s.addToast);
    const eligible=files.filter(f=>f.id>0 && ['image','video','audio','document'].includes(f.file_type));
    const captioned=eligible.filter(f=>f.description?.trim());
    if(!captioned.length&&!eligible.some(f=>f.prefer_text_view))return null;

    async function apply(enabled:boolean){
        const ids=[...new Set((enabled?captioned:eligible).map(f=>f.id))];
        let count=0;
        try{
            for(let start=0;start<ids.length;start+=500){
                const result=await update.mutateAsync({ids:ids.slice(start,start+500),prefer_text_view:enabled});
                count+=result.updated;
            }
            toast('ترتیب باز شدن '+count.toLocaleString('fa-IR')+' فایل '+(navigator.onLine?'تغییر کرد.':'برای همگام‌سازی ذخیره شد.'));
            close();
        }catch{
            toast('تغییر حالت نمایش کامل نشد. دوباره تلاش کن.','error');
        }
    }
    return <>{([true,false] as const).map(enabled=>{
        const label=enabled?'اول متن باز شود':'اول فایل باز شود';
        const Icon=enabled?BookOpen:File;
        const disabled=update.isPending||(enabled&&!captioned.length);
        return layout==='tiles'
            ? <ActionTile key={label} icon={<Icon/>} label={label} disabled={disabled} onClick={()=>apply(enabled)}/>
            : <button key={label} type="button" className="context-menu-item open-mode-action shrink-0 rounded-xl" title={label} aria-label={label} disabled={disabled} onClick={()=>void apply(enabled)}>
                <Icon size={17}/>{layout==='list'&&<span>{label}</span>}
            </button>;
    })}</>;
}
