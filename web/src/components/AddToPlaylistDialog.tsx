import { useState } from 'react';
import { ListMusic, Plus } from 'lucide-react';
import { useAddPlaylistItems, useCreatePlaylist, usePlaylists } from '../lib/api';
import { useAppStore } from '../lib/store';
import ModalShell from './ModalShell';

export default function AddToPlaylistDialog() {
    const { playlistFiles: files, setPlaylistFile } = useAppStore();
    if (!files.length) return null;
    return <ModalShell title="افزودن به پلی‌لیست" subtitle={`${files.length.toLocaleString('fa-IR')} فایل انتخاب شده`}
        icon={<ListMusic/>} onClose={() => setPlaylistFile(null)} zIndex={300}>
        <AddToPlaylistContent files={files} onClose={() => setPlaylistFile(null)} />
    </ModalShell>;
}

export function AddToPlaylistContent({ files, onClose }: { files: { id: number }[]; onClose: () => void }) {
    const addToast = useAppStore(state => state.addToast);
    const { data: playlists = [], isLoading, isError } = usePlaylists();
    const add = useAddPlaylistItems();
    const create = useCreatePlaylist();
    const [creating, setCreating] = useState(false);
    const [name, setName] = useState('');
    if (!files.length) return null;

    const addTo = (id: number) => {
        const fileIds = files.map(file => file.id);
        const count = fileIds.length;
        onClose();
        addToast('افزودن به پلی‌لیست در پس‌زمینه شروع شد.', 'info');
        void add.mutateAsync({ id, fileIds, allowDuplicates: false })
            .then(() => addToast(`${count.toLocaleString('fa-IR')} فایل بررسی و به پلی‌لیست اضافه شد 🎶`))
            .catch((error:any) => addToast(error?.response?.data?.detail || 'افزودن به پلی‌لیست انجام نشد.', 'error'));
    };

    const createAndAdd = () => {
        const cleanName = name.trim();
        if (!cleanName) return;
        const fileIds = files.map(file => file.id);
        onClose();
        addToast('ساخت پلی‌لیست در پس‌زمینه شروع شد.', 'info');
        void (async () => {
            try {
                const playlist = await create.mutateAsync({ name: cleanName });
                await add.mutateAsync({ id: playlist.id, fileIds, allowDuplicates: false });
                addToast(`پلی‌لیست «${cleanName}» ساخته شد و فایل‌ها اضافه شدند 🎶`);
            } catch (error: any) {
                addToast(error?.response?.data?.detail || 'ساخت پلی‌لیست انجام نشد.', 'error');
            }
        })();
    };

    return <div className="flex min-h-0 flex-col p-3">
        <div className="shrink-0 border-b border-white/[.07] pb-3">
            {creating ? (
                <form className="flex gap-2" onSubmit={event => {event.preventDefault(); createAndAdd();}}>
                    <input autoFocus value={name} onChange={event => setName(event.target.value)}
                        className="input min-w-0 flex-1 text-sm" aria-label="نام پلی‌لیست تازه" placeholder="نام پلی‌لیست تازه" />
                    <button type="submit" disabled={!name.trim() || create.isPending || add.isPending}
                        className="btn-primary shrink-0 px-4 text-xs disabled:opacity-40">ساخت</button>
                </form>
            ) : (
                <button type="button" onClick={() => setCreating(true)}
                    className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-primary-400/35 bg-primary-500/[.08] text-sm font-semibold text-primary-200 hover:bg-primary-500/[.14]">
                    <Plus className="h-4 w-4" />ساخت پلی‌لیست تازه
                </button>
            )}
        </div>
        <div className="komod-playlist-options mt-3 min-h-0 max-h-80 space-y-1 overflow-y-auto">
            {playlists.map(item => (
                <button key={item.id} type="button" disabled={add.isPending} onClick={() => addTo(item.id)}
                    className="flex w-full items-center gap-3 rounded-xl p-3 text-right hover:bg-white/[.05]">
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-500/15">
                        <ListMusic className="h-5 w-5 text-primary-300" />
                    </span>
                    <span className="min-w-0 flex-1">
                        <strong className="block truncate text-sm">{item.name}</strong>
                        <small className="text-dark-500">{item.item_count.toLocaleString('fa-IR')} مورد</small>
                    </span>
                    <Plus className="h-4 w-4" />
                </button>
            ))}
            {!playlists.length && (
                <p role="status" className="py-8 text-center text-sm text-dark-400">
                    {isLoading ? 'در حال دریافت پلی‌لیست‌ها…' : isError ? 'دریافت پلی‌لیست‌ها انجام نشد.' : 'هنوز پلی‌لیستی نداری.'}
                </p>
            )}
        </div>
    </div>;
}
