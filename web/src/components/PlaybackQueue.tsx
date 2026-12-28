import { closestCenter, DndContext, DragEndEvent, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import './playback-queue.css';
import { ArrowUpDown, Film, GripVertical, Headphones, ListPlus, MinusCircle, Pause, Play, Plus, X } from 'lucide-react';
import { api, type TelegramFile, useAddPlaylistItems, useCreatePlaylist } from '../lib/api';
import { useAppStore } from '../lib/store';
import { playerActionError } from '../lib/playerErrors';
import { withoutFileExtension } from '../lib/fileNames';
import CoverImage from './CoverImage';
import { useSheetDrag } from './useSheetDrag';
import { useFilterSlide } from './useFilterSlide';

const sections = { queue: 'صف پخش', history: 'تاریخچه', suggestions: 'پیشنهادها' };

export default function PlaybackQueue({ file, readOnly, playing, onToggle, onClose, localQueue, onPick }: {
    localQueue?:TelegramFile[]; onPick?:(id:number)=>void;
    file: TelegramFile; readOnly: boolean; playing: boolean; onToggle: () => void; onClose: () => void;
}) {
    const queue = useAppStore(state => localQueue??state.playQueue);
    const index = useAppStore(state => localQueue?localQueue.findIndex(item=>item.id===file.id):state.queueIndex);
    const { playQueueItem, startQueue, appendQueueItems, moveQueueItem, reverseQueue, addToast } = useAppStore.getState();
    const [tab, setTab] = useState<keyof typeof sections>('queue');
    const [naming, setNaming] = useState(false);
    const [name, setName] = useState('');
    const [dragging, setDragging] = useState<string | null>(null);
    const list = useRef<HTMLDivElement>(null);
    const panel = useRef<HTMLElement>(null);
    const tabSlide = useFilterSlide();
    useSheetDrag(panel, true, onClose, undefined, true);
    const create = useCreatePlaylist();
    const add = useAddPlaylistItems();
    const saving = create.isPending || add.isPending;
    const online = !localQueue && navigator.onLine && file.id > 0;
    const canOrder = !localQueue && queue.length > 1;
    const canSave = online && !readOnly && canOrder && queue.every(item => item.id > 0);
    const rows = useMemo(() => (queue.length ? queue : [file]).map((item,i) => ({
        item, id: item._queueEntryId || `queue-${item.id}-${i}`,
    })), [queue,file]);
    const current = queue.length ? index : 0;
    const sensors = useSensors(
        useSensor(MouseSensor, {activationConstraint:{distance:6}}),
        useSensor(TouchSensor, {activationConstraint:{distance:4}}),
        useSensor(KeyboardSensor, {coordinateGetter:sortableKeyboardCoordinates}),
    );
    const remote = useQuery<TelegramFile[]>({
        queryKey: ['player-queue', tab, file.user_id, tab === 'suggestions' ? file.id : null],
        enabled: tab !== 'queue' && online,
        queryFn: async ({ signal }) => {
            if (tab === 'history') {
                const result = await api.get('/files/play-history', { params:{per_page:50}, signal });
                return result.data.files || [];
            }
            const result = await api.get('/files/recommendations', { params:{after_file_id:file.id,limit:12}, signal });
            return result.data || [];
        },
    });
    const choices = (remote.data || []).filter(item => tab !== 'suggestions' || !rows.some(row => row.item.id === item.id));

    useLayoutEffect(() => {
        const container = list.current;
        if (!container) return;
        const active = container.querySelector<HTMLElement>('[aria-current=true]');
        container.scrollTop = active ? Math.max(0, active.offsetTop - 60) : 0;
    }, [tab,current]);

    const save = async () => {
        if (!name.trim() || !canSave || saving) return;
        try {
            const playlist = await create.mutateAsync({name:name.trim(), description:'ذخیره‌شده از صف پخش'});
            await add.mutateAsync({id:playlist.id, fileIds:queue.map(item => item.id), allowDuplicates:true});
            setName('');
            setNaming(false);
            addToast('صف پخش به‌عنوان پلی‌لیست ذخیره شد.');
        } catch (error) { addToast(playerActionError(error, 'ذخیرهٔ صف انجام نشد.'), 'error'); }
    };
    const reorder = ({active,over}: DragEndEvent) => {
        setDragging(null);
        if (!over || active.id === over.id) return;
        const from = rows.findIndex(row => row.id === active.id);
        const to = rows.findIndex(row => row.id === over.id);
        if (from >= 0 && to >= 0) moveQueueItem(from,to);
    };
    const selected = rows.find(row => row.id === dragging);

    return <div className="komod-queue-overlay absolute inset-0 z-[100]" onPointerUp={e => e.stopPropagation()}>
        <section ref={panel} dir="rtl" data-player-panel="queue" aria-label="صف پخش" role="dialog" className="komod-queue-panel playback-queue">
            <header>
                <div className="queue-heading">
                    {online ? <nav {...tabSlide} aria-label="بخش‌های صف پخش">
                        {(Object.keys(sections) as Array<keyof typeof sections>).map(key => <button key={key} type="button"
                            aria-pressed={tab === key} onClick={() => { setTab(key); setNaming(false); }}>{sections[key]}</button>)}
                    </nav> : <h2 className="flex-1">صف پخش</h2>}
                    <button type="button" aria-label="بستن صف" onClick={onClose}><X/></button>
                </div>
                {tab === 'queue' && canOrder && <div className="queue-actions">
                    <small>{(current+1).toLocaleString('fa-IR')} از {rows.length.toLocaleString('fa-IR')}</small>
                    <button type="button" aria-label="معکوس کردن ترتیب صف" onClick={reverseQueue}><ArrowUpDown/>معکوس</button>
                    {canSave && <button type="button" aria-label="ذخیره صف به‌عنوان پلی‌لیست" aria-expanded={naming} onClick={() => setNaming(!naming)}><ListPlus/>ذخیرهٔ صف</button>}
                </div>}
                {canSave && naming && <form onSubmit={e => { e.preventDefault(); void save(); }} className="mt-1 flex gap-2">
                    <input autoFocus value={name} onChange={e => setName(e.target.value)} aria-label="نام پلی‌لیست" placeholder="نام پلی‌لیست" className="input min-w-0 flex-1 text-sm"/>
                    <button className="btn-primary px-4 text-xs" disabled={!name.trim() || saving}>ذخیره</button>
                </form>}
            </header>
            {tab === 'queue' ? <DndContext sensors={sensors} collisionDetection={closestCenter}
                onDragStart={({active}) => setDragging(String(active.id))} onDragCancel={() => setDragging(null)} onDragEnd={reorder}>
                <SortableContext items={rows.map(row => row.id)} strategy={verticalListSortingStrategy}>
                    <div className="queue-list" ref={list}>{rows.map(({item,id},i) =>
                        <QueueRow key={id} id={id} item={item} movable={canOrder} current={i === current}
                            playing={playing} onPlay={() => {
                                if (i === current) { onToggle(); return; }
                                if(onPick)onPick(item.id);else playQueueItem(i);
                                onClose();
                            }}
                            onRemove={localQueue?undefined:()=>useAppStore.getState().removeQueueItem(i)}/>
                    )}</div>
                </SortableContext>
                <DragOverlay dropAnimation={{duration:160,easing:'ease-out'}}>{selected && <div className="queue-item queue-drag"><Track item={selected.item}/></div>}</DragOverlay>
            </DndContext> : <div className="queue-list" ref={list}>
                {remote.isLoading ? <p role="status">در حال دریافت…</p> : remote.isError ?
                    <button className="w-full py-5" onClick={() => void remote.refetch()}>دریافت دوباره</button> :
                    choices.length === 0 ? <p>{tab === 'history' ? 'هنوز چیزی پخش نشده است.' : 'پیشنهاد تازه‌ای وجود ندارد.'}</p> :
                    choices.map((item,i) => <article className="queue-item" key={item.id}>
                        <button className="queue-play" onClick={() => { startQueue(tab === 'history' ? choices : [item], tab === 'history' ? i : 0); onClose(); }}>
                            <Track item={item}/>
                        </button>
                        {tab === 'suggestions' && queue.length > 0 && <button className="queue-tool" aria-label={`افزودن ${item.file_name} به صف`} onClick={() => appendQueueItems([item])}><Plus/></button>}
                    </article>)}
            </div>}
        </section>
    </div>;
}

function Track({item,current=false,playing=false}:{item: TelegramFile; current?: boolean; playing?: boolean}) {
    const duration = Math.floor(item.duration || 0);
    const token = encodeURIComponent(localStorage.getItem('access_token') || '');
    const thumbnail = item.thumbnail_url;
    return <>
        <span className="queue-cover">
            {thumbnail ? <CoverImage loading="lazy" draggable={false} alt="" src={`${thumbnail}${thumbnail.includes('?')?'&':'?'}token=${token}`} className="h-full w-full object-cover"/>
                : item.file_type === 'video' ? <Film/> : <Headphones/>}
        </span>
        <span className="min-w-0 flex-1">
            <strong className="block truncate" dir="auto">{withoutFileExtension(item.file_name)}</strong>
            <small>{current ? (playing ? 'در حال پخش' : 'متوقف شده') : item.file_type === 'video' ? 'ویدیو' : 'آهنگ'}
                {duration > 0 && <> · <bdi dir="ltr">{Math.floor(duration/60).toLocaleString('fa-IR')}:{(duration%60).toLocaleString('fa-IR',{minimumIntegerDigits:2})}</bdi></>}
            </small>
        </span>
    </>;
}

function QueueRow({ id, item, movable, current, playing, onPlay, onRemove }:{
    id:string; item:TelegramFile; movable:boolean; current:boolean; playing:boolean; onPlay:()=>void; onRemove?:()=>void;
}) {
    const sort = useSortable({id, disabled:!movable});
    return <article ref={sort.setNodeRef} className="queue-item" aria-current={current}
        style={{transform:CSS.Transform.toString(sort.transform), transition:sort.transition, opacity:sort.isDragging ? .25 : 1}}>
        {movable && <button {...sort.attributes} {...sort.listeners} className="queue-tool touch-none" aria-label="جابه‌جایی در صف"><GripVertical/></button>}
        <button className="queue-play" onClick={onPlay} aria-label={`${current && playing ? 'مکث' : 'پخش'} ${withoutFileExtension(item.file_name)}`}>
            <Track item={item} current={current} playing={playing}/>
            {current && <span className="queue-now">{playing ? <Pause/> : <Play/>}</span>}
        </button>
        {!current && onRemove && <button className="queue-tool" onClick={onRemove} aria-label={`برداشتن ${item.file_name} از صف`} title="برداشتن از صف"><MinusCircle/></button>}
    </article>;
}
