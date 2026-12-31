import { useState } from 'react';
import { ListMusic, ListPlus, Plus, X } from 'lucide-react';
import { useAddPlaylistItems, useCreatePlaylist, usePlaylists } from '../lib/api';
import { useAppStore } from '../lib/store';
import ModalShell from './ModalShell';
import PlaylistCollage from './PlaylistCollage';
import { playerActionError } from '../lib/playerErrors';
import './playback-queue.css';

export default function AddToPlaylistDialog() {
    const { playlistFiles: files, setPlaylistFile } = useAppStore();
    if (!files.length) return null;
    return <ModalShell title="افزودن به پلی‌لیست" subtitle={`${files.length.toLocaleString('fa-IR')} فایل انتخاب شده`}
        icon={<ListMusic/>} onClose={() => setPlaylistFile(null)} zIndex={300} bodyClassName="!p-0">
        <div className="playback-queue playlist-picker">
            <AddToPlaylistContent files={files} onClose={() => setPlaylistFile(null)} />
        </div>
    </ModalShell>;
}

export function AddToPlaylistContent({ files, onClose, inPlayer }: { files: { id: number; file_name?:string }[]; onClose: () => void; inPlayer?: boolean }) {
    const addToast = useAppStore(state => state.addToast);
    const { data: playlists = [], isLoading, isError, refetch } = usePlaylists();
    const add = useAddPlaylistItems();
    const create = useCreatePlaylist();
    const [search,setSearch]=useState('');
    const visible=playlists.filter(item=>item.name.toLocaleLowerCase('fa').includes(search.trim().toLocaleLowerCase('fa')));
    const [creating, setCreating] = useState(false);
    const [name, setName] = useState('');
    if (!files.length) return null;

    const addTo = (id: number) => {
        const fileIds = files.map(file => file.id);
        const count = fileIds.length;
        onClose();
        addToast('افزودن به پلی‌لیست در پس‌زمینه شروع شد.', 'info');
        void add.mutateAsync({ id, fileIds, allowDuplicates: false })
            .then(() => addToast(`${count.toLocaleString('fa-IR')} فایل بررسی و به پلی‌لیست اضافه شد`))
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
                addToast(`پلی‌لیست «${cleanName}» ساخته شد و فایل‌ها اضافه شدند`);
            } catch (error) {
                addToast(playerActionError(error, 'ساخت پلی‌لیست انجام نشد.'), 'error');
            }
        })();
    };

    return <>
        <header className="shrink-0">
            {inPlayer && <div className="queue-heading">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-primary-500/10 text-primary-300"><ListMusic size={22}/></span>
                <div className="min-w-0 flex-1 text-right">
                    <h2>افزودن به پلی‌لیست</h2>
                    <bdi dir="auto" className="block truncate text-right text-xs font-normal text-dark-300">{files.length===1&&files[0].file_name||files.length.toLocaleString('fa-IR')+' فایل انتخاب شده'}</bdi>
                </div>
                <button type="button" autoFocus aria-label="بستن افزودن به پلی‌لیست" onClick={onClose}><X/></button>
            </div>}
            {creating ? (
                <form className="queue-create" onSubmit={event => {event.preventDefault(); createAndAdd();}}>
                    <input autoFocus dir="auto" value={name} onChange={event => setName(event.target.value)}
                        className="input min-w-0 flex-1 text-sm" aria-label="نام پلی‌لیست تازه" placeholder="نام پلی‌لیست تازه" />
                    <button type="submit" disabled={!name.trim() || create.isPending || add.isPending}
                        className="btn-primary shrink-0 px-3 text-xs disabled:opacity-40">ساخت و افزودن</button>
                    <button type="button" className="queue-tool" aria-label="لغو ساخت پلی‌لیست" onClick={() => setCreating(false)}><X/></button>
                </form>
            ) : (
                <button type="button" onClick={() => setCreating(true)} className="queue-create-trigger">
                    <Plus/>ساخت پلی‌لیست تازه
                </button>
            )}
            {playlists.length>5&&<input type="search" className="input mt-2 w-full text-sm" aria-label="جست‌وجوی پلی‌لیست"
                placeholder="جست‌وجوی پلی‌لیست…" value={search} onChange={event=>setSearch(event.target.value)}/>}
        </header>
        {inPlayer&&playlists.length>0&&<div className="flex shrink-0 items-center justify-between px-2 pt-3 text-xs text-dark-300">
            <span>پلی‌لیست‌های من</span><span>{visible.length.toLocaleString('fa-IR')} مورد</span>
        </div>}
        <div className="queue-list">
            {!visible.length&&playlists.length>0&&<p role="status">پلی‌لیستی با این نام پیدا نشد.</p>}
            {visible.map(item => (
                <button key={item.id} type="button" disabled={add.isPending} onClick={() => addTo(item.id)}
                    className="queue-item">
                    <PlaylistCollage urls={item.cover_urls} customUrl={item.cover_file_id || !item.cover_urls?.length ? item.cover_url : null} compact />
                    <span className="min-w-0 flex-1">
                        <strong dir="auto" title={item.name} className="block truncate text-right">{item.name}</strong>
                        <small>{item.item_count.toLocaleString('fa-IR')} مورد</small>
                    </span>
                    <ListPlus aria-hidden="true"/>
                </button>
            ))}
            {!playlists.length && (
                <p role="status">
                    {isLoading ? 'در حال دریافت پلی‌لیست‌ها…' : isError ? <>
                        دریافت پلی‌لیست‌ها انجام نشد.
                        <button type="button" className="mx-auto block min-h-11 text-primary-200" onClick={()=>void refetch()}>تلاش دوباره</button>
                    </> : 'هنوز پلی‌لیستی نداری.'}
                </p>
            )}
        </div>
    </>;
}
