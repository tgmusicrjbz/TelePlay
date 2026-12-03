/**
 * MoveFileModal - modal for selecting a destination folder
 */
import { useState } from 'react';
import { X, Folder as FolderIcon, ChevronRight, Home, Plus } from 'lucide-react';
import { useFolderTree, TelegramFile, Folder, useMoveFiles, useMoveFolders, useCreateFolder } from '../lib/api';
import { useAppStore } from '../lib/store';
import ModalShell from './ModalShell';
import FolderAppearanceFields from './FolderAppearanceFields';

interface MoveFileModalProps {
    items: { files: TelegramFile[]; folders: Folder[] };
    onClose: () => void;
}

export default function MoveFileModal({ items, onClose }: MoveFileModalProps) {
    const [selectedId, setSelectedId] = useState<number | null>(null);
    const { data: folderTree, isLoading } = useFolderTree();
    const { mutateAsync: moveFiles, isPending: isFilesPending } = useMoveFiles();
    const { mutateAsync: moveFolders, isPending: isFoldersPending } = useMoveFolders();
    const createFolder=useCreateFolder();
    const [creatingFolder,setCreatingFolder]=useState(false);
    const [folderName,setFolderName]=useState('');
    const [folderIcon,setFolderIcon]=useState('');
    const [folderColor,setFolderColor]=useState('');
    const [folderError,setFolderError]=useState('');
    const { addToast, clearSelection } = useAppStore();

    const isPending = isFilesPending || isFoldersPending;
    const totalItems = items.files.length + items.folders.length;
    const movingFolderIds = new Set(items.folders.map(folder => folder.id));
    const blockedIds = new Set<number>();
    const markBlocked = (folders: Folder[], insideMovingFolder = false) => {
        folders.forEach(folder => {
            const blocked = insideMovingFolder || movingFolderIds.has(folder.id);
            if (blocked) blockedIds.add(folder.id);
            if (folder.children) markBlocked(folder.children, blocked);
        });
    };
    markBlocked(folderTree || []);

    const handleMove = () => {
        if (items.folders.length && selectedId && blockedIds.has(selectedId)) {
            addToast('نمی‌شود یک کشو را داخل خودش یا زیرکشوهایش جابه‌جا کرد.', 'error');
            return;
        }
        const fileIds=items.files.map(file=>file.id), folderIds=items.folders.map(folder=>folder.id), destination=selectedId;
        clearSelection();
        onClose();
        addToast('جابه‌جایی در پس‌زمینه شروع شد…','info');
        void Promise.all([
            ...(fileIds.length?[moveFiles({ids:fileIds,folderId:destination})]:[]),
            ...(folderIds.length?[moveFolders({ids:folderIds,folderId:destination})]:[]),
        ]).then(()=>addToast(`${totalItems.toLocaleString('fa-IR')} مورد با موفقیت جابه‌جا شد.`,'success'))
          .catch(()=>addToast('جابه‌جایی انجام نشد. دوباره تلاش کن.','error'));
    };
    const handleCreateFolder=async()=>{
        const name=folderName.trim();
        if(!name)return;
        try{
            setFolderError('');
            const folder=await createFolder.mutateAsync({name,parent_id:selectedId,icon:folderIcon||null,color:folderColor||null});
            setSelectedId(folder.id);setFolderName('');setFolderIcon('');setFolderColor('');setCreatingFolder(false);
            addToast('کشوی تازه ساخته و به‌عنوان مقصد انتخاب شد.');
        }catch(error:any){const detail=error?.response?.data?.detail;setFolderError(typeof detail==='string'?detail:'ساخت کشو انجام نشد. اتصال و نام کشو را بررسی کن.')}
    };

    return (
        <ModalShell title={`جابه‌جایی ${totalItems.toLocaleString('fa-IR')} مورد`} subtitle="کشوی مقصد را انتخاب کن" icon={<FolderIcon/>} onClose={onClose} zIndex={180}>
                <div className="mb-4 max-h-64 overflow-y-auto rounded-2xl border border-white/[.07] bg-dark-950/35 custom-scrollbar">
                    {/* Root option */}
                    <button
                        onClick={() => setSelectedId(null)}
                        className={`w-full flex items-center gap-2 px-4 py-3 hover:bg-dark-700 transition-colors ${selectedId === null ? 'bg-primary-600/20 text-primary-400' : ''
                            }`}
                    >
                        <Home className="w-4 h-4" />
                        <span>بیرون از کشو</span>
                    </button>

                    {isLoading ? (
                        <div className="p-4 text-center text-dark-400">در حال بارگذاری…</div>
                    ) : (
                        folderTree?.map((folder) => (
                            <FolderTreeItem
                                key={folder.id}
                                folder={folder}
                                selectedId={selectedId}
                                blockedIds={blockedIds}
                                onSelect={setSelectedId}
                                depth={0}
                            />
                        ))
                    )}
                </div>

                {creatingFolder?<div className="mb-4 space-y-3 rounded-xl border border-primary-400/15 bg-primary-500/[.05] p-3"><div className="flex gap-2"><input autoFocus dir="auto" className="input min-w-0 flex-1 text-right" value={folderName} onChange={event=>setFolderName(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void handleCreateFolder()}}} placeholder="نام کشوی تازه"/><button disabled={!folderName.trim()||createFolder.isPending} className="btn-primary shrink-0 px-3 text-xs" onClick={()=>void handleCreateFolder()}>{createFolder.isPending?'…':'ساخت'}</button><button className="btn-icon shrink-0" onClick={()=>setCreatingFolder(false)}><X className="h-4 w-4"/></button></div><FolderAppearanceFields icon={folderIcon} color={folderColor} onIcon={setFolderIcon} onColor={setFolderColor}/>{folderError&&<p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-200">{folderError}</p>}</div>:<button type="button" onClick={()=>setCreatingFolder(true)} className="mb-4 flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-primary-400/15 bg-primary-500/[.06] text-sm text-primary-200"><Plus className="h-4 w-4"/>ساخت کشوی تازه در مقصد فعلی</button>}

                <div className="grid grid-cols-2 gap-2">
                    <button
                        onClick={onClose}
                        className="btn-secondary"
                    >
                        لغو
                    </button>
                    <button
                        onClick={handleMove}
                        disabled={isPending}
                        className="btn-primary flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        {isPending ? (
                            <>
                                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                در حال جابه‌جایی…
                            </>
                        ) : (
                            'انتقال به اینجا'
                        )}
                    </button>
                </div>
        </ModalShell>
    );
}

function FolderTreeItem({ folder, selectedId, blockedIds, onSelect, depth }: {
    folder: Folder;
    selectedId: number | null;
    blockedIds: Set<number>;
    onSelect: (id: number) => void;
    depth: number;
}) {
    const [expanded, setExpanded] = useState(true);
    const hasChildren = folder.children && folder.children.length > 0;

    return (
        <div>
            <button
                onClick={() => onSelect(folder.id)}
                disabled={blockedIds.has(folder.id)}
                title={blockedIds.has(folder.id) ? 'انتقال به این کشو ممکن نیست' : undefined}
                className={`w-full flex items-center gap-2 px-4 py-2 hover:bg-dark-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${selectedId === folder.id ? 'bg-primary-600/20 text-primary-400' : ''
                    }`}
                style={{ paddingRight: `${16 + depth * 16}px` }}
            >
                {hasChildren && (
                    <div
                        onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}
                        className="p-0.5"
                    >
                        <ChevronRight className={`w-3 h-3 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                    </div>
                )}
                {!hasChildren && <div className="w-4" />}
                <FolderIcon className="w-4 h-4 text-primary-400" />
                <span className="truncate">{folder.name}</span>
                <span className="text-xs text-dark-500 ml-auto">{folder.file_count}</span>
            </button>

            {expanded && hasChildren && folder.children?.map((child) => (
                <FolderTreeItem
                    key={child.id}
                    folder={child}
                    selectedId={selectedId}
                    blockedIds={blockedIds}
                    onSelect={onSelect}
                    depth={depth + 1}
                />
            ))}
        </div>
    );
}
