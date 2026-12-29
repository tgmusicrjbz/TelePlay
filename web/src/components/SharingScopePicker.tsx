import { usePickerFiles } from '../lib/usePickerFiles';
import { CheckSquare } from './Checks';
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ChevronDown, FileText, MinusSquare, Square, Trash2, Warehouse } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api, type Folder, type TelegramFile } from '../lib/api';
import { collectFileIds } from '../lib/librarySelection';
import ModalShell from './ModalShell';

type IdSetter = Dispatch<SetStateAction<number[]>>;
type Props = {
    folders: Folder[];
    folderIds: number[];
    setFolderIds: IdSetter;
    fileIds: number[];
    setFileIds: IdSetter;
    initialTab: 'folders' | 'files';
    onClose: () => void;
};

function updateSelection(setIds: IdSetter, id: number) {
    setIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
}

function containsSelected(folder: Folder, selected: Set<number>): boolean {
    return selected.has(folder.id) || Boolean(folder.children?.some(child => containsSelected(child, selected)));
}

function matchesFolder(folder: Folder, query: string): boolean {
    return folder.name.toLocaleLowerCase('fa').includes(query) || Boolean(folder.children?.some(child => matchesFolder(child, query)));
}

function SelectionBox({ state }: { state: boolean | 'mixed' }) {
    const Icon = state === 'mixed' ? MinusSquare : state ? CheckSquare : Square;
    return <Icon aria-hidden="true" className={`h-5 w-5 shrink-0 ${state ? 'text-primary-300' : 'text-dark-300'}`} />;
}

function SelectedFile({ id, name, onRemove }: { id: number; name?: string; onRemove: () => void }) {
    return <div className="flex min-h-11 items-center gap-2 rounded-xl bg-dark-800/45 px-3">
        <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-primary-300" />
        <span dir="auto" className="min-w-0 flex-1 truncate text-right text-sm">{name || `فایل ${id.toLocaleString('fa-IR')}`}</span>
        <button type="button" className="btn-icon h-9 w-9 text-red-300 hover:bg-red-500/10" aria-label={`برداشتن انتخاب ${name || id.toLocaleString('fa-IR')}`} onClick={onRemove}><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
    </div>;
}

export default function SharingScopePicker({ folders, folderIds, setFolderIds, fileIds, setFileIds, initialTab, onClose }: Props) {
    const [tab, setTab] = useState<'folders' | 'files' | 'review'>(initialTab);
    const [folderQuery, setFolderQuery] = useState('');
    const [fileQuery, setFileQuery] = useState('');
    const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
    const [reviewLimit, setReviewLimit] = useState(20);
    const [page, setPage] = useState(1);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const names = useRef(new Map<number, string>());
    const request = useRef<AbortController>();
    const query = fileQuery.trim();
    const { data, isLoading, isError } = usePickerFiles(undefined, undefined, query || undefined, page, 'created:desc', false, false, false, false, true, tab === 'files');
    useEffect(() => {
        data?.files.forEach(file => names.current.set(file.id, file.file_name));
    }, [data]);
    useEffect(() => () => request.current?.abort(), []);

    const addAll = async () => {
        if (!query || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError('');
        try {
            const added = await collectFileIds({search:query, all_levels:true, sort:'created:desc'},
                data?.total || 0, controller.signal);
            if (!controller.signal.aborted) setFileIds(current => [...new Set([...current, ...added])]);
        } catch {
            if (!controller.signal.aborted) setError('افزودن همهٔ نتایج انجام نشد.');
        } finally {
            request.current = undefined;
            if (!controller.signal.aborted) setBusy(false);
        }
    };

    const reviewIds = fileIds.slice(0, Math.max(0, reviewLimit - folderIds.length));
    const missing = tab === 'review' ? reviewIds.filter(id => !names.current.has(id)) : [];
    const {data: reviewNames} = useQuery({
        queryKey: ['sharing-file-names', localStorage.getItem('komod-current-account'), localStorage.getItem('komod-active-workspace'), missing],
        enabled: missing.length > 0,
        queryFn: async ({signal}) => {
            const result = new Map<number,string>();
            for (let i=0; i<missing.length; i+=100) {
                const {data: page} = await api.get<{files: TelegramFile[]}>('/files', {
                    params: {selected_ids:missing.slice(i,i+100).join(','), all_levels:true, per_page:100}, signal,
                });
                page.files.forEach(file=>result.set(file.id,file.file_name));
            }
            return result;
        },
    });
    useEffect(()=>reviewNames?.forEach((name,id)=>names.current.set(id,name)),[reviewNames]);

    const selectedFolders = new Set(folderIds);
    const selectedFiles = new Set(fileIds);
    const folderNames = new Map<number, string>();
    const collect = (items: Folder[]) => items.forEach(folder => {
        folderNames.set(folder.id, folder.name);
        if (folder.children) collect(folder.children);
    });
    if (tab !== 'files') collect(folders);
    const allFoldersSelected = folders.length>0 && folders.every(folder=>selectedFolders.has(folder.id));
    const needle = folderQuery.trim().toLocaleLowerCase('fa');

    const renderTree = (items: Folder[], inherited = false, depth = 0) => <ul className="space-y-1.5">
        {items.filter(folder => !needle || matchesFolder(folder, needle)).map(folder => {
            const children = folder.children ?? [];
            const checked = inherited || selectedFolders.has(folder.id);
            const state = checked ? true : children.some(child => containsSelected(child, selectedFolders)) ? 'mixed' : false;
            const expanded = Boolean(needle) || !collapsed.has(folder.id);
            return <li key={folder.id} className="min-w-0">
                <div className="flex min-h-11 items-center gap-1 rounded-xl border border-white/[.07] bg-dark-800/45 px-1">
                    {children.length ? <button type="button" className="btn-icon h-8 w-8 shrink-0" disabled={Boolean(needle)} aria-expanded={expanded} aria-label={`زیرکشوهای ${folder.name}`} onClick={() => setCollapsed(current => {
                        const next = new Set(current);
                        if (next.has(folder.id)) next.delete(folder.id); else next.add(folder.id);
                        return next;
                    })}><ChevronDown aria-hidden="true" className={`h-4 w-4 ${expanded ? 'rotate-180' : ''}`} /></button> : <span className="w-8 shrink-0" />}
                    <button type="button" role="checkbox" aria-checked={state} disabled={inherited} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-1 text-right" onClick={() => updateSelection(setFolderIds, folder.id)}>
                        <SelectionBox state={state} />
                        <Warehouse aria-hidden="true" className="h-4 w-4 shrink-0 text-dark-400" />
                        <span dir="auto" className="min-w-0 flex-1 truncate text-right text-sm">{folder.name}</span>
                        {inherited && <small className="shrink-0 text-[10px] text-dark-300">از کشوی بالاتر</small>}
                    </button>
                </div>
                {children.length > 0 && expanded && <div className={`mt-1.5 ${depth<5?'mr-2 border-r border-white/10 pr-1 md:mr-3 md:pr-2':''}`}>{renderTree(children, checked, depth+1)}</div>}
            </li>;
        })}
    </ul>;

    const count = folderIds.length + fileIds.length;
    return <ModalShell title="انتخاب محدودهٔ دسترسی" subtitle="انتخاب یک کشو، فایل‌های آن و زیرکشوهایش را در دسترس قرار می‌دهد." icon={<Warehouse />} width="xl" zIndex={210} fitVisualViewport
        onClose={onClose} footer={<div className="flex w-full items-center justify-between gap-2"><button type="button" className="btn-secondary min-h-11 min-w-0 px-3 text-xs" disabled={!count || busy} onClick={() => { setTab(tab === 'review' ? initialTab : 'review'); setReviewLimit(20); }}>{count.toLocaleString('fa-IR')} مورد انتخاب شده</button><button type="button" className="btn-primary min-h-11 shrink-0 px-5 text-sm disabled:opacity-40" disabled={busy} onClick={onClose}>تأیید</button></div>}>
        <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl border border-white/[.07] bg-dark-950/45 p-1">
            {(['folders', 'files'] as const).map(value => <button type="button" key={value} aria-pressed={tab === value} onClick={() => setTab(value)} className={`min-h-10 rounded-lg text-sm ${tab === value ? 'bg-white/10 text-dark-100' : 'text-dark-400 hover:bg-white/[.045]'}`}>{value === 'folders' ? 'کشوها' : 'فایل‌ها'}</button>)}
        </div>
        {tab === 'folders' && <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
                <input className="input min-w-40 flex-1 text-base md:text-sm" aria-label="جست‌وجوی کشوها" placeholder="جست‌وجوی کشوها" value={folderQuery} onChange={event => setFolderQuery(event.target.value)} />
                {!needle&&folders.length>0&&<button type="button" className="btn-secondary min-h-10 px-3 text-xs" onClick={()=>setFolderIds(allFoldersSelected?[]:Array.from(folderNames.keys()))}>{allFoldersSelected?'لغو انتخاب همهٔ کشوها':'انتخاب همهٔ کشوها'}</button>}
            </div>
            {folders.some(folder => matchesFolder(folder, needle)) ? renderTree(folders) : <p className="py-8 text-center text-sm text-dark-300">کشویی پیدا نشد.</p>}
        </>}
        {tab === 'files' && <>
            <input className="input w-full text-base md:text-sm" disabled={busy} aria-label="جست‌وجوی فایل‌ها" placeholder="جست‌وجوی فایل‌ها" value={fileQuery} onChange={event => { setFileQuery(event.target.value); setPage(1); setError(''); }} />
            <div className="my-2 flex items-center justify-between gap-2">
                <p className="text-xs text-dark-300">{query ? 'نتیجهٔ جست‌وجو' : 'فایل‌های تازه'}</p>
                {query && <button type="button" disabled={busy || !data?.files.length} className="btn-secondary min-h-9 px-2 text-xs disabled:opacity-40" onClick={() => void addAll()}>{busy ? 'در حال افزودن…' : 'افزودن همهٔ نتایج'}</button>}
            </div>
            {error && <p role="alert" className="my-2 text-sm text-red-300">{error}</p>}
            {isLoading && <p role="status" className="py-8 text-center text-sm text-dark-300">در حال دریافت فایل‌ها…</p>}
            {isError && <p role="alert" className="py-8 text-center text-sm text-red-300">دریافت فایل‌ها انجام نشد.</p>}
            {!isLoading && !isError && !data?.files.length && <p className="py-8 text-center text-sm text-dark-300">فایلی پیدا نشد.</p>}
            <div className="space-y-1.5">{data?.files.map(file => <button type="button" key={file.id} role="checkbox" aria-checked={selectedFiles.has(file.id)} onClick={() => updateSelection(setFileIds, file.id)} className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-white/[.07] bg-dark-800/45 px-3 text-right">
                <SelectionBox state={selectedFiles.has(file.id)} /><FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-dark-400" /><span dir="auto" className="min-w-0 flex-1 truncate text-right text-sm">{file.file_name}</span>
            </button>)}</div>
            {data && (page > 1 || page * data.per_page < data.total) && <div className="mt-3 flex items-center justify-center gap-2">
                <button type="button" className="btn-secondary min-h-9 px-3 text-xs disabled:opacity-40" disabled={page === 1} onClick={() => setPage(value => value - 1)}>قبلی</button>
                <span className="text-xs text-dark-300">{page.toLocaleString('fa-IR')}</span>
                <button type="button" className="btn-secondary min-h-9 px-3 text-xs disabled:opacity-40" disabled={page * data.per_page >= data.total} onClick={() => setPage(value => value + 1)}>بعدی</button>
            </div>}
        </>}
        {tab === 'review' && <div className="space-y-2">
            <h3 className="text-sm font-semibold">موارد انتخاب‌شده</h3>
            {!count && <p className="py-6 text-center text-sm text-dark-300">موردی انتخاب نشده است.</p>}
            {folderIds.slice(0, reviewLimit).map(id => <div key={id} className="flex min-h-11 items-center gap-2 rounded-xl bg-dark-800/45 px-3">
                <Warehouse aria-hidden="true" className="h-4 w-4 shrink-0 text-primary-300" />
                <span dir="auto" className="min-w-0 flex-1 truncate text-right text-sm">{folderNames.get(id) || `کشو ${id.toLocaleString('fa-IR')}`}</span>
                <button type="button" className="btn-icon h-9 w-9 text-red-300 hover:bg-red-500/10" aria-label={`برداشتن انتخاب ${folderNames.get(id) || id.toLocaleString('fa-IR')}`} onClick={() => updateSelection(setFolderIds, id)}><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
            </div>)}
            {reviewIds.map(id => <SelectedFile key={id} id={id} name={names.current.get(id) || reviewNames?.get(id)} onRemove={() => updateSelection(setFileIds, id)} />)}
            {reviewLimit < count && <button type="button" className="btn-secondary min-h-10 w-full text-xs" onClick={() => setReviewLimit(value => value + 20)}>نمایش موارد بیشتر</button>}
        </div>}
    </ModalShell>;
}
