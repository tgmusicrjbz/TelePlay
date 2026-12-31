import { parseLines } from '../lib/timedText';
import LyricsEditor from './LyricsEditor';
import KashoobLyrics from './KashoobLyrics';
import { useEffect, useState } from 'react';
import { CalendarDays, ChevronDown, Clock3, FileText, FileType2, Folder, HardDrive, Hash, Info, Mic2, Save } from 'lucide-react';
import { Folder as FolderType, formatDuration, formatFileSize, formatPersianDate, useAudioInfo, useFolderTree, useUpdateFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import TagChips, { getTagPresets } from './TagChips';
import ModalShell from './ModalShell';

const labels = { video: 'ویدیو', audio: 'صدا و موسیقی', image: 'تصویر', document: 'سند', text: 'متن و یادداشت' };

function findFolder(items: FolderType[], id: number): FolderType | null {
    for (const item of items) {
        if (item.id === id) return item;
        const child = findFolder(item.children || [], id);
        if (child) return child;
    }
    return null;
}

export default function FileDetailsSheet() {
    const { detailsFile: file, detailsTab, setDetailsFile } = useAppStore();
    const { data: folders = [] } = useFolderTree();
    const updateFile = useUpdateFile();
    const lyricsView=detailsTab==='lyrics'&&file?.file_type==='audio';
    const info = useAudioInfo(file,lyricsView);
    const artist=file?.artist||info.data?.artist;
    const [tagsText, setTagsText] = useState('');
    useEffect(() => setTagsText((file?.tags || []).join('، ')), [file?.id, file?.tags]);
    if (!file) return null;
    if(lyricsView)return <ModalShell title="متن آهنگ" subtitle={file.file_name} icon={<FileText/>} onClose={()=>setDetailsFile(null)} width="lg" zIndex={210} fitVisualViewport>
        <div className="space-y-4 text-sm">
            {artist&&<bdi className="block text-primary-200">{artist}</bdi>}
            {info.data?.lyrics?<div>
                <p dir="auto" className="select-text whitespace-pre-wrap text-right leading-8 [overflow-wrap:anywhere]">{parseLines(info.data.lyrics).map(line=>line.text).join('\n')}</p>
            </div>:<div role="status" className="py-4 text-center text-dark-300">
                {info.isFetching?'در حال جست‌وجوی متن آهنگ…':info.isError?<button className="min-h-11 text-primary-200" onClick={()=>void info.refetch()}>دریافت متن انجام نشد. تلاش دوباره</button>:info.isPaused?'اتصال اینترنت را بررسی کن.':'متن آهنگ پیدا نشد.'}
            </div>}
            <div className="divide-y divide-white/[.07] border-t border-white/[.07]">
                {file.id>0&&localStorage.getItem('komod-active-workspace-permission')!=='read'&&<LyricsEditor key={file.id} file={file} info={info.data}/>}
                {file.id>0&&info.data?.can_attach_kashoob&&localStorage.getItem('komod-active-workspace-permission')!=='read'&&
                    <KashoobLyrics file={file} hasLyrics={Boolean(info.data?.lyrics)}/>}
            </div>
        </div>
    </ModalShell>;
    const folder = file.folder_id ? findFolder(folders, file.folder_id) : null;
    const rows = [
        [FileType2, 'نوع فایل', labels[file.file_type]],
        [HardDrive, 'حجم دقیق', `${formatFileSize(file.file_size)} · ${file.file_size.toLocaleString('fa-IR')} بایت`],
        [CalendarDays, 'تاریخ ایجاد', formatPersianDate(file.created_at)],
        [CalendarDays, 'آخرین ویرایش', formatPersianDate(file.updated_at)],
        [Clock3, 'مدت‌زمان', file.duration ? formatDuration(file.duration) : 'ندارد'],
        [Folder, 'کشوی والد', folder?.name || (file.folder_id ? 'کشوی ناشناخته' : 'بیرون از کشو')],
    ] as const;
    return <ModalShell title="جزئیات فایل" subtitle={file.file_name} icon={<Info/>} onClose={()=>setDetailsFile(null)} width="lg" zIndex={190}>
            {file.file_type === 'audio' && <div key={file.id} className="mb-3 divide-y divide-white/[.06] rounded-2xl border border-white/[.07] bg-dark-800/45 px-4 text-sm">
                {artist && <div className="flex items-center gap-3 py-3.5">
                    <Mic2 className="h-4 w-4 shrink-0 text-primary-300"/><span className="text-xs text-dark-400">خواننده</span>
                    <bdi dir="auto" className="mr-auto break-words text-left font-medium [overflow-wrap:anywhere]">{artist}</bdi>
                </div>}
                {info.data?.lyrics && <details className="group">
                    <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 text-dark-200">
                        <FileText className="h-4 w-4 text-primary-300"/>متن آهنگ
                        <ChevronDown className="mr-auto h-4 w-4 group-open:rotate-180"/>
                    </summary>
                    <p dir="auto" className="select-text whitespace-pre-wrap pb-4 leading-7 [overflow-wrap:anywhere]">{parseLines(info.data.lyrics).map(line=>line.text).join('\n')}</p>
                </details>}
                {!artist && !info.data?.lyrics && <div role="status" className="flex min-h-12 items-center justify-between gap-2 text-xs text-dark-300">
                    {info.isLoading ? 'در حال خواندن اطلاعات آهنگ…' : info.isError ? <>
                        اطلاعات آهنگ دریافت نشد.
                        <button className="min-h-11 text-primary-200" onClick={()=>void info.refetch()}>تلاش دوباره</button>
                    </> : info.isPaused ? 'اطلاعات آهنگ آفلاین در دسترس نیست.' : 'نام خواننده و متن آهنگ در فایل ثبت نشده‌اند.'}
                </div>}
            </div>}
            <div className="divide-y divide-white/[.06] overflow-hidden rounded-2xl border border-white/[.07] bg-dark-800/45">{rows.map(([Icon, label, value]) => <div key={label} className="flex items-center gap-3 px-4 py-3.5"><Icon className="h-4 w-4 shrink-0 text-primary-300"/><span className="text-xs text-dark-400">{label}</span><strong dir="auto" className="mr-auto max-w-[58%] text-left text-sm font-medium text-dark-100">{value}</strong></div>)}</div>
            <div className="mt-3 rounded-2xl border border-white/[.07] bg-dark-800/45 p-3"><label className="flex items-center gap-2 text-xs text-dark-300"><Hash className="h-4 w-4 text-primary-300"/>تگ‌ها</label><TagChips tags={file.tags} editable/><div className="mt-2 flex gap-2"><input value={tagsText} onChange={event=>setTagsText(event.target.value)} className="input min-w-0 flex-1" placeholder="تگ‌ها را وارد کن"/><button disabled={updateFile.isPending} className="btn-secondary flex h-11 w-11 items-center justify-center" title="ذخیره تگ‌ها" onClick={async()=>{const tags=tagsText.split(/[،,\n]+/).map(tag=>tag.trim().replace(/^#/, '')).filter(Boolean);setDetailsFile({...file,tags});
                void updateFile.mutateAsync({id:file.id,tags}).catch(()=>{
                    const current=useAppStore.getState().detailsFile;
                    if(current?.id===file.id&&current.tags===tags)setDetailsFile(file);
                    useAppStore.getState().addToast('تگ‌ها ذخیره نشدند. دوباره تلاش کن.','error');
                });}}><Save className="h-4 w-4"/></button></div><div className="mt-2 flex flex-wrap gap-1">{getTagPresets().slice(0,8).map(tag=><button key={tag} onClick={()=>{const current=tagsText.split(/[،,\n]+/).map(item=>item.trim()).filter(Boolean);if(!current.includes(tag))setTagsText([...current,tag].join('، '));}} className="rounded-full border border-white/[.08] bg-white/[.035] px-2.5 py-1 text-[10px] text-dark-300 hover:border-primary-400/30 hover:text-primary-200">+ {tag}</button>)}</div></div>
            {file.mime_type && <p className="mt-3 text-center font-mono text-[11px] text-dark-500" dir="ltr">{file.mime_type}</p>}
    </ModalShell>;
}
