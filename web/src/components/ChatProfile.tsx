import { useState } from 'react';
import { Check, Pencil, Upload } from 'lucide-react';
import type { Pack } from '../lib/api';
import ModalShell from './ModalShell';

export type ChatRoom=Pick<Pack,'id'|'name'|'description'|'items'|'parent_folder_id'|'cover_url'>;
type Props={
    room:ChatRoom;drawer:boolean;close:()=>void;edit?:()=>void;
    wallpaper:string;choose:(paper:string)=>void;filter:(kind:string)=>void;
};

export default function ChatProfile({room,drawer,close,edit,wallpaper,choose,filter}:Props){
    const [error,setError]=useState('');
    function select(value:string){
        try{choose(value);setError('')}catch{setError('فضای ذخیرهٔ این دستگاه کافی نیست.')}
    }
    async function upload(file:File){
        const url=URL.createObjectURL(file);
        try{
            const image=new Image();
            image.src=url;
            await image.decode();
            const canvas=document.createElement('canvas');
            const ratio=Math.min(1,1280/Math.max(image.width,image.height));
            canvas.width=image.width*ratio;canvas.height=image.height*ratio;
            canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);
            select(canvas.toDataURL('image/jpeg',.78));
        }catch{setError('تصویر خوانده نشد. عکس دیگری انتخاب کن.')}
        finally{URL.revokeObjectURL(url)}
    }
    return <ModalShell title={drawer?'مشخصات کشو':'مشخصات جعبه'} zIndex={250} onClose={close}>
        <div className="flex items-center gap-3">
            <span className="grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-3xl bg-primary-500/15 text-3xl text-primary-200">
                {room.cover_url?<img src={room.cover_url} className="h-full w-full object-cover" alt=""/>:room.name[0]}
            </span>
            <div className="min-w-0 flex-1"><h2 dir="auto" className="break-words text-right text-lg font-bold">{room.name}</h2>
                <p className="text-sm text-dark-300">{room.items.length.toLocaleString('fa-IR')} مورد</p></div>
            {edit&&<button className="btn-icon" aria-label="ویرایش مشخصات" onClick={()=>{close();edit()}}><Pencil size={19}/></button>}
        </div>
        {room.description&&<p dir="auto" className="mt-4 whitespace-pre-wrap break-words text-right text-sm leading-7">{room.description}</p>}
        <h3 className="mb-2 mt-5 text-sm font-bold">نمایش بر اساس نوع</h3>
        <div className="flex flex-wrap gap-2">
            {Object.entries({'':'همه',image:'عکس',video:'ویدیو',audio:'صدا',document:'فایل',text:'متن'}).map(([key,name])=>{
                const count=room.items.filter(item=>!key||item.file.file_type===key).length;
                return count>0&&<button className="rounded-xl bg-dark-800 px-3 py-2 text-sm" key={key} onClick={()=>filter(key)}>{name} <span className="mr-1 text-primary-200">{count.toLocaleString('fa-IR')}</span></button>;
            })}
        </div>
        <h3 className="mb-2 mt-6 text-sm font-bold">پس‌زمینهٔ چت در این دستگاه</h3>
        <div className="grid grid-cols-5 gap-2">
            {Object.entries({'':'ساده',sea:'دریا',plum:'آلو',sand:'شن'}).map(([key,name])=>
                <button key={key} aria-label={name} aria-pressed={wallpaper===key} onClick={()=>select(key)} data-paper={key}
                    className="chat-history grid h-20 place-items-center rounded-xl bg-dark-950 aria-pressed:ring-2 aria-pressed:ring-primary-400">
                    {wallpaper===key&&<Check size={19}/>}
                </button>)}
            <label className="grid cursor-pointer place-items-center rounded-xl bg-dark-800 text-primary-200 focus-within:ring-2">
                <Upload size={20}/><input className="sr-only" type="file" accept="image/*" aria-label="آپلود پس‌زمینه" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void upload(file)}}/>
            </label>
        </div>
        {error&&<p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
    </ModalShell>;
}
