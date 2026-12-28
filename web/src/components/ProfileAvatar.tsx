import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type User } from '../lib/api';
import { avatarInitial } from '../lib/uiText';

export default function ProfileAvatar({user,className='h-11 w-11'}:{user?:User;className?:string}) {
    const version=[user?.id,user?.telegram_id,user?.profile_photo_updated_at,user?.has_profile_photo].join(':');
    const [broken,setBroken]=useState('');
    const {data:photo}=useQuery({
        queryKey:['profile-avatar',version],
        enabled:Boolean(user?.telegram_id),
        staleTime:Infinity,
        gcTime:60*60_000,
        retry:1,
        queryFn:async()=>{
            if(!user)return null;
            const key='komod-profile-photo-'+user.telegram_id;
            const telegram=(window as Window&{Telegram?:{WebApp?:{initDataUnsafe?:{user?:{id?:number;photo_url?:string}}}}}).Telegram?.WebApp?.initDataUnsafe?.user;
            if(Number(telegram?.id)===user.telegram_id&&telegram?.photo_url)localStorage.setItem(key,telegram.photo_url);
            const fallback=localStorage.getItem(key);
            if(!user.has_profile_photo)return fallback;
            try{
                const {data}=await api.get<Blob>('/accounts/profile-photo',{responseType:'blob'});
                // Cache a data URL with the account revision, independent of tab mounts.
                return await new Promise<string>((resolve,reject)=>{
                    const reader=new FileReader();
                    reader.onload=()=>resolve(String(reader.result));
                    reader.onerror=()=>reject(reader.error);
                    reader.readAsDataURL(data);
                });
            }catch(error){if(fallback)return fallback;throw error}
        }
    });
    const name=user?.display_name || [user?.first_name,user?.last_name].filter(Boolean).join(' ')||user?.username||'کمد';
    const initial = avatarInitial(name, 'ک');
    return <span className={`${className} flex shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-primary-300/20 bg-gradient-to-br from-primary-500/25 to-pink-500/15 text-lg font-black text-primary-100 shadow-lg shadow-black/10`}>{photo&&broken!==version?<img src={photo} alt={`عکس پروفایل ${name}`} referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={()=>{if(user?.telegram_id)localStorage.removeItem(`komod-profile-photo-${user.telegram_id}`);setBroken(version)}}/>:<span>{initial}</span>}</span>;
}
