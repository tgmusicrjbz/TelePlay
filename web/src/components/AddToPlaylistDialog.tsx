import { useState } from 'react';
import { ListMusic, ListPlus, Plus, X } from 'lucide-react';
import { useAddPlaylistItems, useCreatePlaylist, usePlaylists } from '../lib/api';
import { useAppStore } from '../lib/store';
import ModalShell from './ModalShell';
import PlaylistCollage from './PlaylistCollage';
import { playerActionError } from '../lib/playerErrors';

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
            .catch(error => addToast(playerActionError(error, 'افزودن به پلی‌لیست انجام نشد.'), 'error'));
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
            } catch (error) {
                addToast(playerActionError(error, 'ساخت پلی‌لیست انجام نشد.'), 'error');
            }
        })();
    };

    return <div className="flex min-h-0 flex-col gap-3 p-3.5">
        <div className="shrink-0">
            {creating ? (
                <form className="flex items-center gap-1.5 rounded-xl border border-primary-500/20 bg-primary-500/[.06] p-1.5" onSubmit={event => {event.preventDefault(); createAndAdd();}}>
                    <input autoFocus value={name} onChange={event => setName(event.target.value)}
                        className="input min-w-0 flex-1 text-sm" aria-label="نام پلی‌لیست تازه" placeholder="نام پلی‌لیست تازه" />
                    <button type="submit" disabled={!name.trim() || create.isPending || add.isPending}
                        className="btn-primary shrink-0 rounded-lg px-3 text-xs disabled:opacity-40">ساخت و افزودن</button>
                    <button type="button" className="btn-icon shrink-0" aria-label="لغو ساخت پلی‌لیست" onClick={() => setCreating(false)}><X className="h-4 w-4" /></button>
                </form>
            ) : (
                <button type="button" onClick={() => setCreating(true)}
                    className="flex min-h-11 w-full items-center gap-2 rounded-xl bg-primary-500/[.13] px-3 text-right text-sm font-semibold text-primary-200 transition-colors hover:bg-primary-500/[.22]">
                    <Plus className="h-4 w-4" />ساخت پلی‌لیست تازه
                </button>
            )}
        </div>
        <div className="komod-playlist-options min-h-0 max-h-80 space-y-1 overflow-y-auto">
            {playlists.map(item => (
                <button key={item.id} type="button" disabled={add.isPending} onClick={() => addTo(item.id)}
                    className="group flex w-full items-center gap-2.5 rounded-xl border border-transparent bg-white/[.035] p-1.5 text-right transition-colors hover:border-primary-500/25 hover:bg-primary-500/[.09]">
                    <PlaylistCollage urls={item.cover_urls} customUrl={item.cover_file_id || !item.cover_urls?.length ? item.cover_url : null} compact />
                    <span className="min-w-0 flex-1">
                        <strong className="block truncate text-sm">{item.name}</strong>
                        <small className="text-dark-500">{item.item_count.toLocaleString('fa-IR')} مورد</small>
                    </span>
                    <span className="ml-1 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white/[.055] text-primary-200 group-hover:bg-primary-500/20"><ListPlus className="h-4 w-4" /></span>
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
