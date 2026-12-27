import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { ChevronsUpDown, LockKeyhole, Play, UnlockKeyhole, X } from 'lucide-react';

interface Gesture {
    id: number;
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
    toggle: () => void;
    available?: (direction: 1 | -1) => boolean;
    navigate: (direction: 1 | -1) => void;
}

export function PortraitGestures({ video, playing, loading, blocked, speed, toggle, navigate, available }: Props) {
    const gesture = useRef<Gesture | null>(null);
    const [boost, setBoost] = useState<'off' | 'held' | 'locked'>('off');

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
            window.clearTimeout(gesture.current?.timer);
            gesture.current = null;
            resetMotion();
            feedback(null);
            setBoost('off');
        };
        if (blocked) cancel();
        window.addEventListener('blur', cancel);
        document.addEventListener('visibilitychange', cancel);
        return () => {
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
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = event.currentTarget.getBoundingClientRect();
        const position = (event.clientX - rect.left) / rect.width;
        const press: Gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, initialOffset, moved: false, holding: false, changed: false, wasLocked: boost === 'locked', height: rect.height, started: event.timeStamp };
        gesture.current = press;
        if (!initialOffset && (position < .36 || position > .64)) {
            press.timer = window.setTimeout(() => {
                press.holding = true;
                if (!press.wasLocked) {
                    setBoost('held');
                    feedback('held');
                }
            }, 320);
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
            const edge = available && !available(dy>0?1:-1);
            const offset = Math.max(-press.height, Math.min(press.height, press.initialOffset-dy));
            target.style.transform = `translate3d(0,${edge ? offset*.16 : offset}px,0)`;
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
        const swipe = !cancelled && Math.abs(delta)>Math.abs(dx)*1.2 &&
            (Math.abs(delta)>Math.min(100,press.height*.14) || (Math.abs(delta)>38 && velocity>.5));
        const target = planeRef.current;
        if (!press.initialOffset && !swipe && !cancelled && !press.moved && Math.hypot(dx,dy)<=12) toggle();
        if (!target?.style.transform || !target.animate) {
            resetMotion();
            if(swipe) navigate(step);
            return;
        }
        const commit = swipe && (!available || available(step));
        const end = commit ? -step*press.height : 0;
        const animation = target.animate([
            { transform:target.style.transform }, { transform:`translate3d(0,${end}px,0)` }
        ], { duration:commit?240:180, easing:'cubic-bezier(.23,1,.32,1)', fill:'forwards' });
        motion.current=animation;
        animation.onfinish=()=>{
            if(motion.current!==animation)return;
            if(!commit) resetMotion();
            if(swipe) navigate(step);
        };
    };

    return <>
        <button type="button" className="portrait-touch" aria-label={playing ? 'مکث' : 'پخش'} aria-disabled={blocked}
            onContextMenu={event => event.preventDefault()}
            onPointerDown={start} onPointerMove={move} onPointerUp={finish}
            onPointerCancel={finish} onLostPointerCapture={finish}
            onClick={event => { if (!blocked && event.detail === 0) toggle(); }}>
            {!playing && !loading && <span><Play aria-hidden="true" fill="currentColor"/></span>}
        </button>
        {notice && <button type="button" className="portrait-boost" onClick={unlock}
            disabled={notice==='unlocked'} aria-label={notice==='unlocked'?'قفل سرعت غیرفعال شد':'بازگشت به سرعت قبلی'}>
            {notice==='held'?<ChevronsUpDown/>:notice==='locked'?<LockKeyhole/>:<UnlockKeyhole/>}
            <span role="status">{notice==='held'?'۲× · برای قفل بالا یا پایین بکش':notice==='locked'?'سرعت ۲× قفل شد':'قفل سرعت غیرفعال شد'}</span>
        </button>}
    </>;
}

export function VideoCaption({ title, text }: { title: string; text?: string | null }) {
    const paragraph = useRef<HTMLParagraphElement>(null);
    const [expanded, setExpanded] = useState(false);
    const [overflow, setOverflow] = useState(false);
    useLayoutEffect(() => {
        const element = paragraph.current;
        if (!element || expanded) return;
        const measure = () => setOverflow(element.scrollHeight > element.clientHeight + 1);
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        element.scrollTop = 0;
        measure();
        return () => observer.disconnect();
    }, [expanded, text]);

    return <div className="portrait-caption" data-expanded={expanded}>
        <h2 dir="auto" title={title}>{title}</h2>
        {text && !expanded && <>
            <p ref={paragraph} dir="auto">{text}</p>
            {overflow && <button type="button" aria-expanded={false} onClick={() => setExpanded(true)}>
                بیشتر
            </button>}
        </>}
        {expanded&&<div className="portrait-details">
            <button type="button" className="portrait-dismiss" aria-label="بستن توضیحات" onClick={()=>setExpanded(false)}/>
            <section className="portrait-sheet" role="dialog" aria-label="توضیحات ویدیو" onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();setExpanded(false)}}}>
                <header><h2 dir="auto">{title}</h2><button type="button" autoFocus aria-label="بستن" onClick={()=>setExpanded(false)}><X size={20}/></button></header>
                <p dir="auto">{text}</p>
            </section>
        </div>}
    </div>;
}
