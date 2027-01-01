import { AutoTextarea } from './AutoTextarea';
import { useUpdateFile, type TelegramFile } from '../lib/api';
import SyncedText from './SyncedText';
import { useSheetDrag } from './useSheetDrag';
import { useFilterSlide } from './useFilterSlide';
import { useAppStore } from '../lib/store';
import {isMediaSwipe} from '../lib/mediaSwipe';
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { ArrowRight, ChevronsUpDown, LockKeyhole, Play, UnlockKeyhole, X } from 'lucide-react';

interface Gesture {
    id: number;
    skipSeconds: -10 | 0 | 10;
    doubleTap: boolean;
    x: number;
    y: number;
    timer?: number;
    moved: boolean;
    holding: boolean;
    wasLocked: boolean;
    changed: boolean;
    height: number;
    started: number;
    initialOffset: number;
}

interface Props {
    video: RefObject<HTMLVideoElement>;
    playing: boolean;
    loading: boolean;
    blocked: boolean;
    speed: number;
    locked?: boolean;
    onLock?: (locked:boolean)=>void;
    toggle: () => void;
    onSkip: (seconds: -10 | 10) => void;
    onQuickMenu?: () => void;
    onPackSwipe?: (step:1|-1) => void;
    available?: (direction: 1 | -1) => boolean;
    navigate: (direction: 1 | -1) => void;
}

export function PortraitGestures({ video, playing, loading, blocked, speed, locked, onLock, toggle, onSkip, navigate, available, onQuickMenu, onPackSwipe }: Props) {
    const gesture = useRef<Gesture | null>(null);
    const pendingTap = useRef<{ seconds: -10 | 10; timer: number }>();
    const cancelTap = () => {
        window.clearTimeout(pendingTap.current?.timer);
        pendingTap.current = undefined;
    };
    const [localBoost, setLocalBoost] = useState<'off' | 'held' | 'locked'>('off');

    const boost = locked ? 'locked' : localBoost;
    function setBoost(value: typeof localBoost) {
        setLocalBoost(onLock && value==='locked' ? 'off' : value);
        if(value!=='held') onLock?.(value==='locked');
    }
    const [notice, setNotice] = useState<'held'|'locked'|'unlocked'|null>(null);
    const noticeTimer = useRef<number>();
    const motion = useRef<Animation>();
    const feedback = (value: typeof notice) => {
        window.clearTimeout(noticeTimer.current);
        setNotice(value);
        if(value) noticeTimer.current = window.setTimeout(()=>setNotice(null), 1050);
    };
    const unlock = () => { setBoost('off'); feedback('unlocked'); };
    const planeRef = useRef<HTMLElement|null>(null);
    const resetMotion = () => {
        motion.current?.cancel();
        motion.current = undefined;
        const target = planeRef.current;
        if (target) target.style.transform = '';
    };
    useLayoutEffect(()=>{
        planeRef.current = video.current?.closest<HTMLElement>('.komod-media-plane') ?? null;
        return resetMotion;
    }, [video]);

    // Temporary rates belong to this video only, never to the saved speed setting.
    useLayoutEffect(() => {
        const media = video.current;
        if (!media || boost === 'off') return;
        media.playbackRate = 2;
        return () => { media.playbackRate = speed; };
    }, [boost, video, speed]);

    useEffect(() => {
        const cancel = () => {
            cancelTap();
            window.clearTimeout(gesture.current?.timer);
            gesture.current = null;
            resetMotion();
            feedback(null);
            setLocalBoost('off');
        };
        if (blocked) cancel();
        window.addEventListener('blur', cancel);
        document.addEventListener('visibilitychange', cancel);
        return () => {
            cancelTap();
            window.clearTimeout(gesture.current?.timer);
            window.clearTimeout(noticeTimer.current);
            window.removeEventListener('blur', cancel);
            document.removeEventListener('visibilitychange', cancel);
        };
    }, [blocked]);

    const start = (event: PointerEvent<HTMLButtonElement>) => {
        if (blocked || event.button !== 0 || gesture.current) return;
        const target = planeRef.current;
        const initialOffset = motion.current && target
            ? new DOMMatrixReadOnly(getComputedStyle(target).transform).m42 : 0;
        resetMotion();
        if (target && initialOffset) target.style.transform = `translate3d(0,${initialOffset}px,0)`;
        try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* WebView touch capture */ }
        const rect = event.currentTarget.getBoundingClientRect();
        const position = (event.clientX - rect.left) / rect.width;
        // Reserve the centre for immediate play/pause, including the whole play button.
        const centre = Math.abs(event.clientX - rect.left - rect.width / 2) <= Math.max(34, rect.width * .1);
        const skipSeconds = centre ? 0 : position < .5 ? -10 : 10;
        const press: Gesture = {
            id: event.pointerId, x: event.clientX, y: event.clientY, initialOffset,
            skipSeconds, doubleTap: pendingTap.current?.seconds === skipSeconds,
            moved: false, holding: false, changed: false,
            wasLocked: boost === 'locked', height: rect.height, started: event.timeStamp,
        };
        // Suspend the single tap before a second press can become a hold or swipe.
        cancelTap();
        gesture.current = press;
        if (!initialOffset && (position < .26 || position > .74)) {
            press.timer = window.setTimeout(() => {
                press.holding = true;
                if (!press.wasLocked) {
                    setBoost('held');
                    feedback('held');
                }
            }, 320);
        } else if (!initialOffset && onQuickMenu) {
            press.timer = window.setTimeout(() => {
                // The release still belongs to this gesture, even over the new sheet.
                press.moved = true;
                onQuickMenu();
            }, 450);
        }
    };

    const move = (event: PointerEvent<HTMLButtonElement>) => {
        const press = gesture.current;
        if (!press || press.id !== event.pointerId) return;
        const dy = press.y - event.clientY;
        if (press.holding) {
            if (!press.changed && Math.abs(dy) >= 54 && Math.abs(dy) > Math.abs(event.clientX - press.x)) {
                press.changed = true;
                if (press.wasLocked) unlock();
                else { setBoost('locked'); feedback('locked'); }
            }
        } else if (Math.hypot(dy, event.clientX - press.x) > 12) {
            window.clearTimeout(press.timer);
            press.moved = true;
            const target = planeRef.current;
            if (!target || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            if (onPackSwipe && Math.abs(event.clientX-press.x) > Math.abs(dy)) {
                target.style.transform = '';
                return;
            }
            const edge = available && !available(dy>0?1:-1);
            const offset = Math.max(-press.height, Math.min(press.height, press.initialOffset-dy));
            const travel = edge ? offset * .38 / (1 + Math.abs(offset) / (press.height * .25)) : offset;
            target.style.transform = `translate3d(0,${travel}px,0)`;
        }
    };

    const finish = (event: PointerEvent<HTMLButtonElement>) => {
        const press = gesture.current;
        if (!press || press.id !== event.pointerId) return;
        gesture.current = null;
        window.clearTimeout(press.timer);
        const cancelled = event.type !== 'pointerup' || blocked;
        if (press.holding) {
            if (cancelled || (!press.changed && !press.wasLocked)) {
                setBoost(press.wasLocked?'locked':'off');
                feedback(null);
            }
            return;
        }
        const dy = press.y - event.clientY;
        const dx = event.clientX - press.x;
        const delta = dy - press.initialOffset;
        const step = delta>0?1:-1;
        const velocity = Math.abs(dy)/Math.max(1,event.timeStamp-press.started);
        if (!cancelled && onPackSwipe && isMediaSwipe(dx,dy,event.timeStamp-press.started)) {
            resetMotion();
            onPackSwipe(dx>0?1:-1);
            return;
        }
        const swipe = !cancelled && (onPackSwipe ? isMediaSwipe(delta,dx,event.timeStamp-press.started)
            : Math.abs(delta)>Math.abs(dx)*1.2 &&
                (Math.abs(delta)>Math.min(100,press.height*.14) || (Math.abs(delta)>38 && velocity>.5)));
        const target = planeRef.current;
        if (!press.initialOffset && !swipe && !cancelled && !press.moved && Math.hypot(dx,dy)<=12) {
            const seconds = press.skipSeconds;
            if (!seconds) toggle();
            else if (press.doubleTap) onSkip(seconds);
            else {
                const timer = window.setTimeout(() => {
                    pendingTap.current = undefined;
                    toggle();
                }, 320);
                pendingTap.current = { seconds, timer };
            }
        }
        const edge = available && !available(step);
        const commit = swipe && !edge;
        if (!target?.style.transform || !target.animate) {
            resetMotion();
            if (commit) navigate(step);
            return;
        }
        const end = commit ? -step*press.height : 0;
        const animation = target.animate([
            { transform:target.style.transform }, { transform:`translate3d(0,${end}px,0)` }
        ], { duration: edge ? 340 : commit ? 240 : 180, easing: edge ? 'cubic-bezier(.18,.92,.28,1)' : 'cubic-bezier(.23,1,.32,1)', fill:'forwards' });
        motion.current=animation;
        animation.onfinish=()=>{
            if(motion.current!==animation)return;
            if(!commit) resetMotion();
            if(commit) navigate(step);
        };
    };

    return <>
        <button type="button" className="portrait-touch" aria-label={playing ? 'مکث' : 'پخش'} aria-disabled={blocked}
            onContextMenu={event => event.preventDefault()}
            onPointerDown={start} onPointerMove={move} onPointerUp={finish}
            onPointerCancel={finish} onLostPointerCapture={finish}
            onClick={event => { if (!blocked && event.detail === 0) { cancelTap(); toggle(); } }}>
            {!playing && !loading && <span><Play aria-hidden="true" fill="currentColor"/></span>}
        </button>
        {notice && <button type="button" className="portrait-boost" onClick={unlock}
            disabled={notice==='unlocked'} aria-label={notice==='unlocked'?'قفل سرعت غیرفعال شد':'بازگشت به سرعت قبلی'}>
            {notice==='held'?<ChevronsUpDown/>:notice==='locked'?<LockKeyhole/>:<UnlockKeyhole/>}
            <span role="status">{notice==='held'?'۲× · برای قفل بالا یا پایین بکش':notice==='locked'?'سرعت ۲× قفل شد':'قفل سرعت غیرفعال شد'}</span>
        </button>}
    </>;
}

export function VideoCaption({ text, onOpen }: { text: string; onOpen: () => void }) {
    const [first, ...rest] = text.split(/\r?\n/);
    return <div className="portrait-caption">
        <button type="button" data-player-panel-trigger="caption" aria-haspopup="dialog"
            aria-label="نمایش توضیحات ویدیو" onClick={onOpen}>
            <span dir="auto">{first}{rest.length > 0 && '…'}</span>
        </button>
    </div>;
}

function CaptionEditor({file,close}:{file:TelegramFile;close:()=>void}){
    const [draft,setDraft]=useState(file.description||'');
    const update=useUpdateFile();
    return <form className="min-h-0 overflow-y-auto" onSubmit={event=>{
        event.preventDefault();
        void update.mutateAsync({id:file.id,description:draft.trim()||null}).catch(()=>
            useAppStore.getState().addToast('کپشن ذخیره نشد. دوباره تلاش کن.','error'));
        close();
    }}>
        <label className="block text-sm">کپشن فایل
            <AutoTextarea autoFocus dir="auto" rows={5} maxLength={20000} className="input my-3 w-full text-right leading-7"
                value={draft} onChange={e=>setDraft(e.target.value)}/>
        </label>
        {update.isError&&<p role="alert" className="text-sm text-red-300">کپشن ذخیره نشد. دوباره تلاش کن.</p>}
        <div className="flex gap-2">
            <button disabled={update.isPending} className="btn-primary flex-1">ذخیره کپشن</button>
            <button type="button" disabled={update.isPending} className="btn-secondary" onClick={close}>انصراف</button>
        </div>
    </form>;
}

export function VideoCaptionSheet({ audio=false, editor, captionFile, editingCaption, onEditCaption, onEditLyrics, onSearchLyrics, onRetry, lyricsFirst, loading, failed, title, text, lyrics, onBack, time=0, onSeek, onClose, label='توضیحات ویدیو' }: {
    editingCaption?:boolean; onEditCaption?:(editing:boolean)=>void;
    editor?:React.ReactNode; captionFile?:TelegramFile; onEditLyrics?:()=>void; onSearchLyrics?:()=>void; onRetry?:()=>void; audio?:boolean; lyricsFirst?:boolean; loading?:boolean; failed?:boolean;
    time?:number; onSeek?:(time:number)=>void; label?: string; title: string; text: string; lyrics?: string; onBack?: () => void; onClose: () => void;
}) {
    const [showLyrics, setShowLyrics] = useState(Boolean(lyricsFirst||lyrics||!text));
    const panel = useRef<HTMLElement>(null);
    const tabSlide = useFilterSlide();
    useSheetDrag(panel, true, onClose, undefined, true);
    const displayingLyrics = audio && showLyrics;
    const empty=loading?'در حال جست‌وجوی متن آهنگ…':failed?'دریافت متن انجام نشد.':'متن آهنگ پیدا نشد.';
    return <div className="portrait-details" dir="rtl">
        <button type="button" className="portrait-dismiss" aria-label="بستن توضیحات" onClick={onClose} />
        <section ref={panel} className="portrait-sheet" data-player-panel="caption" role="dialog" aria-label={label}>
            <header>
                <h2 dir="auto">{title}</h2>
                <button type="button" autoFocus aria-label={onBack?'بازگشت':'بستن'} onClick={onBack??onClose}>
                    {onBack?<ArrowRight size={20}/>:<X size={20}/>}
                </button>
            </header>
            {editor?<div className="min-h-0 overflow-y-auto overscroll-contain">{editor}</div>:
            editingCaption&&captionFile?<CaptionEditor file={captionFile} close={()=>onEditCaption?.(false)}/>:<>
            {audio && <div {...tabSlide} className="audio-text-tabs" role="group" aria-label="محتوای آهنگ">
                <button type="button" aria-pressed={showLyrics} onClick={() => setShowLyrics(true)}>متن آهنگ</button>
                <button type="button" aria-pressed={!showLyrics} onClick={() => setShowLyrics(false)}>کپشن</button>
            </div>}
            {!displayingLyrics&&captionFile&&<button type="button" className="btn-secondary mb-3 min-h-11 shrink-0 text-sm"
                onClick={()=>onEditCaption?.(true)}>ویرایش کپشن فایل</button>}
            {displayingLyrics&&<div className="lyrics-actions mb-3 grid shrink-0 grid-cols-2 gap-2 text-xs">
                {onEditLyrics&&<button type="button" className="btn-secondary col-span-2 h-11" onClick={onEditLyrics}>
                    {lyrics?'ویرایش متن':'افزودن متن'} و همگام‌سازی
                </button>}
                {!lyrics&&!loading&&onSearchLyrics&&<button type="button" className="btn-secondary min-h-11" onClick={onSearchLyrics}>جست‌وجوی بیشتر</button>}
                {!lyrics&&!loading&&onRetry&&<button type="button" className="btn-secondary h-11 px-2" onClick={onRetry}>تلاش دوباره</button>}
            </div>}
            {displayingLyrics&&lyrics&&onSeek?<SyncedText text={lyrics} time={time} seek={onSeek}/>:
                <p key={String(showLyrics)} className="text-right" dir="auto">{displayingLyrics ? lyrics||empty : text||'این آهنگ کپشن ندارد.'}</p>}
            </>}
        </section>
    </div>;
}
