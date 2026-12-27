import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { ArrowUp, LockKeyhole, Play, X } from 'lucide-react';

interface Gesture {
    id: number;
    x: number;
    y: number;
    timer?: number;
    moved: boolean;
    holding: boolean;
    lock: boolean;
}

interface Props {
    video: RefObject<HTMLVideoElement>;
    playing: boolean;
    loading: boolean;
    blocked: boolean;
    speed: number;
    toggle: () => void;
    navigate: (direction: 1 | -1) => void;
}

export function PortraitGestures({ video, playing, loading, blocked, speed, toggle, navigate }: Props) {
    const gesture = useRef<Gesture | null>(null);
    const [boost, setBoost] = useState<'off' | 'held' | 'locked'>('off');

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
            setBoost('off');
        };
        if (blocked) cancel();
        window.addEventListener('blur', cancel);
        document.addEventListener('visibilitychange', cancel);
        return () => {
            window.clearTimeout(gesture.current?.timer);
            window.removeEventListener('blur', cancel);
            document.removeEventListener('visibilitychange', cancel);
        };
    }, [blocked]);

    const start = (event: PointerEvent<HTMLButtonElement>) => {
        if (blocked || event.button !== 0 || gesture.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = event.currentTarget.getBoundingClientRect();
        const position = (event.clientX - rect.left) / rect.width;
        const press: Gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, holding: false, lock: false };
        gesture.current = press;
        if (position < .36 || position > .64) {
            press.timer = window.setTimeout(() => {
                press.holding = true;
                setBoost(boost === 'locked' ? 'off' : 'held');
            }, 320);
        }
    };

    const move = (event: PointerEvent<HTMLButtonElement>) => {
        const press = gesture.current;
        if (!press || press.id !== event.pointerId) return;
        const dy = press.y - event.clientY;
        if (press.holding) {
            if (dy > 54 && boost === 'held') {
                press.lock = true;
                setBoost('locked');
            }
        } else if (Math.hypot(dy, event.clientX - press.x) > 12) {
            window.clearTimeout(press.timer);
            press.moved = true;
        }
    };

    const finish = (event: PointerEvent<HTMLButtonElement>) => {
        const press = gesture.current;
        if (!press || press.id !== event.pointerId) return;
        gesture.current = null;
        window.clearTimeout(press.timer);
        const cancelled = event.type !== 'pointerup' || blocked;
        if (press.holding) {
            if (cancelled || !press.lock) setBoost('off');
            return;
        }
        if (cancelled) return;
        const dy = press.y - event.clientY;
        const dx = event.clientX - press.x;
        if (Math.abs(dy) > 56 && Math.abs(dy) > Math.abs(dx) * 1.2) navigate(dy > 0 ? 1 : -1);
        else if (!press.moved && Math.hypot(dx, dy) <= 12) toggle();
    };

    return <>
        <button type="button" className="portrait-touch" aria-label={playing ? 'مکث' : 'پخش'} aria-disabled={blocked}
            onContextMenu={event => event.preventDefault()}
            onPointerDown={start} onPointerMove={move} onPointerUp={finish}
            onPointerCancel={finish} onLostPointerCapture={finish}
            onClick={event => { if (!blocked && event.detail === 0) toggle(); }}>
            {!playing && !loading && <span><Play aria-hidden="true" fill="currentColor"/></span>}
        </button>
        {boost !== 'off' && <button type="button" className="portrait-boost" onClick={() => setBoost('off')}
            aria-label="بازگشت به سرعت قبلی">
            {boost === 'locked' ? <LockKeyhole/> : <ArrowUp/>}
            <b dir="ltr">۲×</b>{boost === 'held' ? 'برای قفل به بالا بکش' : <X/>}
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
        {text && <>
            <p ref={paragraph} dir="auto" tabIndex={expanded ? 0 : undefined}>{text}</p>
            {overflow && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? 'کمتر' : 'بیشتر'}
            </button>}
        </>}
    </div>;
}
