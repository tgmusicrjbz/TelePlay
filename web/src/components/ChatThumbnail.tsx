import { useState } from 'react';
import { Film, Image, Music } from 'lucide-react';
import { getServerOrigin, resolveServerUrl, type TelegramFile } from '../lib/api';

export function chatUrl(url?:string|null){
    if(!url)return null;
    url=resolveServerUrl(url);
    if(!url.startsWith(getServerOrigin()+'/api/')||/[?&]token=/.test(url))return url;
    return url+(url.includes('?')?'&':'?')+'token='+encodeURIComponent(localStorage.getItem('access_token')||'');
}

export function ChatThumbnail({file}:{file:TelegramFile}){
    const [failed,setFailed]=useState<string[]>([]);
    const Icon=file.file_type==='audio'?Music:file.file_type==='video'?Film:Image;
    const original=/\.(gif|webp)$/i.test(file.file_name);
    const thumbnail=chatUrl(file.file_type==='image'&&(original||!file.thumbnail_url)?file.stream_url:file.thumbnail_url);
    const fallback='/api/stream/'+file.id+'/thumbnail?quality=best'+(file.user_id?'&workspace='+file.user_id:'')+
        (file.file_type==='audio'?'&artwork=1&v=2':'');
    const src=thumbnail&&!failed.includes(thumbnail)?thumbnail:
        !thumbnail||file.file_type==='audio'?chatUrl(fallback):null;
    return !src||failed.includes(src)?<Icon size={24}/>:<img loading="lazy" decoding="async" alt="" src={src} onError={()=>setFailed(previous=>[...previous,src])}
        className={'h-full w-full '+(original?'object-contain':'object-cover')}/>;
}
