import {useState} from 'react';
import {useMutation} from '@tanstack/react-query';
import {api,useTagSettings} from '../lib/api';
import {useAppearance} from '../lib/appearance';
import {getCardDisplayPreferences} from '../lib/cardDisplay';
import {getStoredAppearanceMode, getStoredTheme} from '../lib/theme';
import {useAppStore} from '../lib/store';
import {getTransferPanelDefault} from '../lib/transferPanelPreference';
import {getDefaults, miniDefault, rootDefault, type VisualDefaults} from '../lib/visualDefaults';
import {applyVisualDefaults} from '../lib/applyVisualDefaults';

export default function VisualDefaultsPanel(){
    const [pending,setPending]=useState<'publish'|'reset'>();
    const toast=useAppStore(s=>s.addToast);
    const tags=useTagSettings();
    const view=useAppStore(s=>s.viewMode);
    const appearance=useAppearance(s=>s.prefs);
    const save=useMutation({
        mutationFn:async(action:'publish'|'reset')=>{
            if(action==='reset'){
                await api.delete('/admin/visual-defaults');
                return null;
            }
            const payload:VisualDefaults={
                showTags:tags.data?.show_file_tags,tagLimit:tags.data?.display_limit,
                appearance,view,cards:getCardDisplayPreferences(),mini:miniDefault(),root:rootDefault(),
                transfers:getTransferPanelDefault(),classicMode:getStoredAppearanceMode(),classicTheme:getStoredTheme(),
                customColor:localStorage.getItem('komod-custom-color')||getDefaults()?.customColor,
            };
            return (await api.put<VisualDefaults>('/admin/visual-defaults',payload)).data;
        },
        onSuccess:data=>{
            applyVisualDefaults(data);
            toast(data?'ظاهر پیش‌فرض کاربران ذخیره شد.':'پیش‌فرض اصلی کمد بازگردانده شد.');
            setPending(undefined);
        },
    });
    return <div className="mt-4 space-y-3 text-sm leading-7">
        <p>ابتدا ظاهر کمد خودت را تنظیم کن. پوسته، رنگ‌ها، اندازه، نوار پایین، چیدمان، اطلاعات کارت‌ها و تعداد تگ‌ها، نمای چت، پخش‌کننده و وضعیت انتقال‌ها برای کاربران دیگر پیش‌فرض می‌شوند.</p>
        <p className="text-dark-300">انتخاب‌های شخصی کاربران حفظ می‌شود. عکس‌ها و پس‌زمینه‌های شخصی منتشر نمی‌شوند.</p>
        <div className="flex flex-wrap gap-2">
            {!pending?<><button disabled={!tags.data} className="btn-primary" onClick={()=>setPending('publish')}>انتخاب ظاهر فعلی</button>
                <button className="btn-secondary" onClick={()=>setPending('reset')}>بازگردانی پیش‌فرض اصلی</button></>:<>
                <p className="w-full">{pending==='publish'?'ظاهر فعلی به‌عنوان پیش‌فرض کاربران منتشر شود؟':'پیش‌فرض ادمین برای همه حذف شود؟'}</p>
                <button className="btn-primary" disabled={save.isPending} onClick={()=>save.mutate(pending)}>{pending==='publish'?'انتشار پیش‌فرض':'تأیید بازگردانی'}</button>
                <button className="btn-secondary" disabled={save.isPending} onClick={()=>{setPending(undefined);save.reset()}}>انصراف</button>
            </>}
        </div>
        {tags.isError&&<button className="text-red-300" onClick={()=>void tags.refetch()}>دریافت تنظیمات تگ‌ها انجام نشد. تلاش دوباره</button>}
        {save.isError&&<p role="alert" className="text-red-300">ذخیره نشد. اتصال و دسترسی مدیریت را بررسی کن.</p>}
    </div>;
}
