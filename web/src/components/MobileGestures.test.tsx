import { useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SheetPresence from './SheetPresence';
import { prepareMobileSheet, useSheetDrag } from './useSheetDrag';
import { useCardHold } from './useCardHold';
import { useFilterSlide } from './useFilterSlide';
import { useTouchSwipe, useRtlTabSwipe } from './useTouchSwipe';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function Menu({dismiss}: {dismiss: () => void}) {
    const panel = useRef<HTMLDivElement>(null);
    const [expanded, change] = useState(false);
    const toggle = useSheetDrag(panel, true, dismiss, {expanded, change});
    return <div ref={panel} role="dialog">
        <header>Handle</header>
        <div style={{overflowY:'auto'}} data-testid="scroll"><input/></div>
        <button aria-expanded={expanded} onClick={toggle}>More</button>
    </div>;
}

function swipe(target: HTMLElement, dy: number, dx=0, cancel=false) {
    const point = {identifier:1, clientX:100, clientY:250};
    fireEvent.touchStart(target, {touches:[point]});
    fireEvent.touchMove(target, {touches:[{...point,clientX:100+dx,clientY:250+dy}]});
    if (cancel) fireEvent.touchCancel(target);
    else fireEvent.touchEnd(target, {touches:[]});
}

it('expands a plain sheet and restores its height before dismissal',()=>{
    function Sheet(){
        const ref=useRef<HTMLDivElement>(null);
        useSheetDrag(ref,true,vi.fn(),undefined,true);
        return <div ref={ref} role="dialog"><header>Drag</header></div>;
    }
    render(<Sheet/>);
    const panel=screen.getByRole('dialog');
    swipe(screen.getByText('Drag'),-100);
    expect(panel).toHaveAttribute('data-sheet-expanded');
    swipe(screen.getByText('Drag'),60);
    expect(panel).not.toHaveAttribute('data-sheet-expanded');
});

it('expands, collapses and dismisses without disabling the More button or reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({matches:true}));
    const dismiss = vi.fn();
    render(<Menu dismiss={dismiss}/>);
    const handle = screen.getByText('Handle');
    const more = screen.getByRole('button');
    swipe(handle,-35);
    expect(more).toHaveAttribute('aria-expanded','false');
    swipe(handle,-90);
    expect(more).toHaveAttribute('aria-expanded','true');
    swipe(handle,60);
    expect(more).toHaveAttribute('aria-expanded','false');
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.click(more);
    swipe(handle,150);
    expect(dismiss).toHaveBeenCalledOnce();
});

it('leaves scrolling, form controls, horizontal gestures and interrupted swipes alone', () => {
    vi.stubGlobal('matchMedia', () => ({matches:true}));
    const dismiss = vi.fn();
    render(<Menu dismiss={dismiss}/>);
    const list = screen.getByTestId('scroll');
    Object.defineProperties(list,{scrollHeight:{value:600},clientHeight:{value:200},scrollTop:{value:100}});
    swipe(list,-90);
    swipe(list,90);
    swipe(screen.getByRole('textbox'),95);
    swipe(screen.getByText('Handle'),80,130);
    swipe(screen.getByText('Handle'),90,0,true);
    swipe(screen.getByText('Handle'),-9);
    expect(screen.getByRole('button')).toHaveAttribute('aria-expanded','false');
    expect(dismiss).not.toHaveBeenCalled();
});

it('retains the backdrop at zero opacity until the exiting panel is unmounted', () => {
    const animations: Array<{frames: Keyframe[]; timing: KeyframeAnimationOptions; onfinish?: () => void}> = [];
    const animate = function(frames: Keyframe[], timing: KeyframeAnimationOptions) {
        const animation = {frames,timing,cancel:vi.fn()};
        animations.push(animation);
        return animation;
    };
    function Fixture({open}: {open:boolean}) {
        return <SheetPresence>{open && <>
            <div ref={node=>{if(node)Object.assign(node,{animate})}}/>
            <div className="action-sheet" ref={node=>{if(node)Object.assign(node,{animate,getClientRects:()=>[{}]})}}>Panel</div>
        </>}</SheetPresence>;
    }
    const view = render(<Fixture open/>);
    view.rerender(<Fixture open={false}/>);
    expect(screen.getByText('Panel')).toBeInTheDocument();
    const [slide,fade] = animations.slice(-2);
    expect(fade.timing.fill).toBe('both');
    expect(fade.timing.duration).toBe(slide.timing.duration);
    expect(fade.frames[1].opacity).toBe(0);
    act(()=>slide.onfinish?.());
    expect(screen.queryByText('Panel')).toBeNull();
});

function pointer(target: HTMLElement, type:string, x:number, y:number) {
    const e = new MouseEvent(type, {bubbles:true,clientX:x,clientY:y});
    Object.assign(e,{isPrimary:true,pointerType:'touch',pointerId:1});
    fireEvent(target,e);
}

it('keeps vertical scrolling, short drags, edge gestures and cancelled swipes from opening a row',()=>{
    const menu = vi.fn(), tap = vi.fn();
    function List(){
        return <div {...useTouchSwipe({left:menu},'article')}>
            <article><button onClick={tap}>Open</button><input/></article>
        </div>;
    }
    render(<List/>);
    const button = screen.getByText('Open');
    const row = screen.getByRole('article');
    for(const [target,start,x,y,end] of [
        [button,160,85,230,'pointerup'],
        [button,160,122,102,'pointerup'],
        [button,12,-80,101,'pointerup'],
        [button,160,70,102,'pointercancel'],
        [screen.getByRole('textbox'),160,70,101,'pointerup'],
    ] as const) {
        pointer(target,'pointerdown',start,100);
        pointer(target,'pointermove',x,y);
        pointer(target,end,x,y);
        expect(row.style.translate).toBeFalsy();
    }
    expect(menu).not.toHaveBeenCalled();
    pointer(button,'pointerdown',160,100);
    pointer(button,'pointermove',80,100);
    expect(row).toHaveAttribute('data-swipe-ready','left');
    pointer(button,'pointerup',80,100);
    expect(row).not.toHaveAttribute('data-swipe-ready');
    fireEvent.click(button,{detail:1});
    expect(menu).toHaveBeenCalledOnce();
    expect(menu).toHaveBeenCalledWith(row);
    expect(tap).not.toHaveBeenCalled();
    fireEvent.click(button,{detail:0});
    expect(tap).toHaveBeenCalledOnce();
});

it('moves once per swipe through RTL tabs, respects both boundaries and reduced motion',()=>{
    vi.stubGlobal('matchMedia',()=>({matches:true}));
    function Tabs(){
        const [current,setCurrent]=useState('A');
        return <div role="group" {...useRtlTabSwipe(['A','B','C'],current,setCurrent)}>{current}</div>;
    }
    render(<Tabs/>);
    const tabs=screen.getByRole('group');
    for(const [dx,expected] of [[-100,'A'],[100,'B'],[100,'C'],[100,'C'],[-100,'B']] as const){
        pointer(tabs,'pointerdown',180,110);
        pointer(tabs,'pointermove',180+dx,115);
        expect(tabs.style.translate).toBeFalsy();
        pointer(tabs,'pointerup',180+dx,115);
        expect(tabs).toHaveTextContent(expected);
    }
});

it('selects only a stationary card hold and cancels it on scroll or unmount', () => {
    vi.useFakeTimers();
    const select = vi.fn();
    function Card() {
        const {handlers}=useCardHold(select);
        return <div {...handlers}>Card<button>Action</button></div>;
    }
    const view = render(<Card/>);
    const card = screen.getByText('Card');
    pointer(card,'pointerdown',5,5);
    pointer(card,'pointermove',5,28);
    act(()=>vi.advanceTimersByTime(600));
    pointer(screen.getByText('Action'),'pointerdown',5,5);
    act(()=>vi.advanceTimersByTime(600));
    expect(select).not.toHaveBeenCalled();
    pointer(card,'pointerdown',5,5);
    act(()=>vi.advanceTimersByTime(600));
    expect(select).toHaveBeenCalledWith(true);
    pointer(card,'pointerdown',5,5);
    view.unmount();
    act(()=>vi.advanceTimersByTime(600));
    expect(select).toHaveBeenCalledOnce();
});

it('previews a filter and activates only the released target, without a duplicate tap', () => {
    const first = vi.fn(), second = vi.fn();
    function Strip() {
        return <div role="group" {...useFilterSlide()}><button onClick={first}>A</button><button onClick={second}>B</button></div>;
    }
    render(<Strip/>);
    const row = screen.getByRole('group'), a = screen.getByText('A'), b = screen.getByText('B');
    row.setPointerCapture = vi.fn();
    const saved = document.elementFromPoint;
    document.elementFromPoint = () => b;
    try {
        pointer(a,'pointerdown',150,12);
        pointer(a,'pointermove',65,14);
        expect(b).toHaveAttribute('data-sliding');
        expect(second).not.toHaveBeenCalled();
        pointer(row,'pointerup',65,14);
        fireEvent.click(a,{detail:1});
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledOnce();
        expect(b).not.toHaveAttribute('data-sliding');
    } finally {
        document.elementFromPoint = saved;
    }
});

it('expands standalone mobile forms on the first swipe',()=>{
    vi.stubGlobal('innerWidth',390);
    document.addEventListener('touchstart',prepareMobileSheet,true);
    try {
        render(<form data-mobile-sheet><h2>Import</h2></form>);
        const title=screen.getByText('Import');
        swipe(title,-110);
        expect(title.parentElement).toHaveAttribute('data-sheet-expanded');
        swipe(title,100);
        expect(title.parentElement).not.toHaveAttribute('data-sheet-expanded');
    } finally {
        document.removeEventListener('touchstart',prepareMobileSheet,true);
    }
});
