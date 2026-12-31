import { useState } from 'react';
import { CheckSquare, DownloadCloud, MoreVertical, Send, Square, Trash2, X } from 'lucide-react';
import type { TelegramFile } from '../lib/api';
import CabinetPopover from './CabinetPopover';
import OpenModeActions from './OpenModeActions';

interface Props {
    files: TelegramFile[];
    all: boolean;
    loading?: boolean;
    readOnly: boolean;
    clear: () => void;
    toggleAll: () => void;
    send: () => void;
    offline: () => void;
    remove?: () => void;
    deleteFiles: () => void;
}

export default function ChatSelectionBar({files,all,loading,readOnly,clear,toggleAll,send,offline,remove,deleteFiles}:Props) {
    const [anchor,setAnchor]=useState<HTMLElement|null>(null);
    const act=(action:()=>void)=>{setAnchor(null);action()};
    const control='btn-icon !h-11 !w-11 shrink-0 disabled:opacity-40';
    const selectLabel=all?'لغو انتخاب همه':'انتخاب همه';
    return <div className="shrink-0 bg-dark-900 pt-[env(safe-area-inset-top)]">
        <div role="toolbar" aria-label="انتخاب پیام‌ها" className="mx-auto flex min-h-14 max-w-4xl items-center gap-1 px-2 sm:gap-2">
            <button className={control} title="پایان انتخاب" aria-label="پایان انتخاب" onClick={clear}><X size={20}/></button>
            <strong aria-live="polite" className="min-w-0 flex-1 truncate text-sm text-primary-200">{files.length.toLocaleString('fa-IR')} انتخاب</strong>
            <button className={control} title={selectLabel} aria-label={selectLabel} disabled={loading} onClick={toggleAll}>
                {all?<CheckSquare size={19}/>:<Square size={19}/>}
            </button>
            <button className={control} disabled={!files.length} title="ارسال به تلگرام" aria-label="ارسال به تلگرام" onClick={send}><Send size={19}/></button>
            <button className={control} disabled={!files.length} aria-haspopup="dialog" aria-expanded={!!anchor}
                title="کارهای بیشتر" aria-label="کارهای بیشتر" onClick={e=>setAnchor(anchor?null:e.currentTarget)}><MoreVertical size={20}/></button>
            {anchor&&<CabinetPopover anchor={anchor} label="کارهای گروهی پیام‌ها" onClose={()=>setAnchor(null)}>
                <button className="context-menu-item w-full" onClick={()=>act(offline)}><DownloadCloud size={18}/>ذخیره آفلاین</button>
                {!readOnly&&<>
                    <div className="flex justify-evenly gap-2"><OpenModeActions files={files} layout="icons" close={clear}/></div>
                    <div className="mt-1 border-t border-white/10 pt-1">
                        {remove&&<button className="context-menu-item w-full" onClick={()=>act(remove)}><X size={18}/>برداشتن از جعبه</button>}
                        <button className="context-menu-item w-full !text-red-300" onClick={()=>act(deleteFiles)}><Trash2 size={18}/>حذف فایل‌ها</button>
                    </div>
                </>}
            </CabinetPopover>}
        </div>
    </div>;
}
