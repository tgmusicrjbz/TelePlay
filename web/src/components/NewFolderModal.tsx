import { AutoTextarea } from './AutoTextarea';
/**
 * NewFolderModal - modal for creating a new folder
 */
import { useState } from 'react';
import { FolderPlus } from 'lucide-react';
import { useCreateFolder } from '../lib/api';
import { useAppStore } from '../lib/store';
import ModalShell from './ModalShell';
import FolderAppearanceFields from './FolderAppearanceFields';

interface NewFolderModalProps {
    parentId: number | null;
    onClose: () => void;
}

export default function NewFolderModal({ parentId, onClose }: NewFolderModalProps) {
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [icon,setIcon]=useState('');
    const [color,setColor]=useState('');
    const [error,setError]=useState('');
    const createFolder = useCreateFolder();
    const addToast = useAppStore(state=>state.addToast);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const cleanName=name.trim();
        if (!cleanName) return;
        setError('');
        try{await createFolder.mutateAsync({name:cleanName,description:description.trim(),parent_id:parentId,icon:icon||null,color:color||null});addToast(`کشوی «${cleanName}» ساخته شد.`,'success');onClose()}
        catch(error:any){const detail=error?.response?.data?.detail;setError(typeof detail==='string'?detail:'ساخت کشو انجام نشد. اتصال و نام کشو را بررسی کن.')}
    };

    return (
        <ModalShell title="ساخت کشوی تازه" icon={<FolderPlus/>} onClose={onClose} zIndex={180}>
                <form onSubmit={handleSubmit}>
                    <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        maxLength={255}
                        placeholder="نام کشو"
                        autoFocus
                        className="input mb-3 w-full"
                    />
                    <AutoTextarea
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        maxLength={1024}
                        rows={4}
                        placeholder="توضیحات کشو (اختیاری)"
                        className="input min-h-28 w-full resize-none"
                    />
                    <div className="mt-1 text-left text-xs text-dark-500">{description.length.toLocaleString('fa-IR')} / ۱٬۰۲۴</div>
                    <div className="mt-3"><FolderAppearanceFields icon={icon} color={color} onIcon={setIcon} onColor={setColor}/></div>
                    {error&&<p role="alert" className="mt-3 rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">{error}</p>}
                    <div className="mt-5 grid grid-cols-2 gap-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="btn-secondary"
                        >
                            لغو
                        </button>
                        <button
                            type="submit"
                            disabled={!name.trim() || createFolder.isPending}
                            className="btn-primary disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {createFolder.isPending ? 'در حال ساخت…' : 'ساخت کشو'}
                        </button>
                    </div>
                </form>
        </ModalShell>
    );
}
