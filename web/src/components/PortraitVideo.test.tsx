import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PortraitGestures } from './PortraitVideo';

afterEach(() => vi.useRealTimers());

function mount(available?: () => boolean) {
    vi.useFakeTimers();
    const media = document.createElement('video');
    media.playbackRate = 1.25;
    const toggle = vi.fn();
    const onSkip = vi.fn();
    const quickMenu = vi.fn();
    const navigate = vi.fn();
    const view = render(<PortraitGestures video={{ current: media }} playing loading={false}
        available={available} onQuickMenu={quickMenu} speed={1.25} blocked={false} navigate={navigate} toggle={toggle} onSkip={onSkip}/>);
    const surface = view.getByLabelText('مکث');
    surface.setPointerCapture = vi.fn();
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 360, 740);
    function pointer(type: string, x: number, y: number) {
        const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
        Object.defineProperty(event, 'pointerId', { value: 1 });
        fireEvent(surface, event);
    }
    const hold = () => act(() => { vi.advanceTimersByTime(400); });
    const tap = (x: number) => {
        pointer('pointerdown', x, 350);
        pointer('pointerup', x, 350);
    };
    return { media, pointer, tap, hold, toggle, onSkip, navigate, quickMenu, view };
}

it('only pairs taps on the same side and keeps single taps usable', () => {
    const { tap, hold, toggle, onSkip } = mount();
    tap(90);
    expect(toggle).not.toHaveBeenCalled();
    hold();
    expect(toggle).toHaveBeenCalledOnce();
    tap(90);
    tap(270);
    expect(onSkip).not.toHaveBeenCalled();
    hold();
    expect(toggle).toHaveBeenCalledTimes(2);
    tap(270);
    act(() => vi.advanceTimersByTime(220));
    tap(280);
    tap(80);
    tap(75);
    hold();
    expect(onSkip.mock.calls).toEqual([[10], [-10]]);
    expect(toggle).toHaveBeenCalledTimes(2);
});

it('cancels pending taps on holds, swipes, pointer cancellation and unmount', () => {
    const { pointer, tap, hold, toggle, onSkip, media, navigate, view } = mount();
    tap(20);
    pointer('pointerdown', 20, 350);
    hold();
    expect(media.playbackRate).toBe(2);
    pointer('pointerup', 20, 350);
    tap(20);
    pointer('pointerdown', 20, 350);
    pointer('pointerup', 20, 150);
    expect(navigate).toHaveBeenCalledWith(1);
    tap(20);
    pointer('pointerdown', 20, 350);
    pointer('pointercancel', 20, 350);
    hold();
    tap(20);
    view.unmount();
    hold();
    expect(onSkip).not.toHaveBeenCalled();
    expect(toggle).not.toHaveBeenCalled();
});

it('distinguishes a tap from vertical navigation and cancels the edge hold after movement', () => {
    const { pointer, hold, toggle, navigate, media } = mount();
    pointer('pointerdown', 180, 350);
    pointer('pointerup', 180, 350);
    expect(toggle).toHaveBeenCalledTimes(1);
    pointer('pointerdown', 20, 350);
    pointer('pointermove', 20, 300);
    hold();
    pointer('pointerup', 20, 200);
    pointer('pointerdown', 180, 200);
    pointer('pointerup', 180, 350);
    expect(navigate.mock.calls).toEqual([[1], [-1]]);
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(media.playbackRate).toBe(1.25);
});

it.each([30, 330])('restores the selected speed on release or cancellation at x=%i', x => {
    const { pointer, hold, media, toggle, navigate } = mount();
    for (const end of ['pointerup', 'pointercancel']) {
        pointer('pointerdown', x, 280);
        hold();
        expect(media.playbackRate).toBe(2);
        pointer(end, x, 280);
        expect(media.playbackRate).toBe(1.25);
    }
    expect(toggle).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
});

it('locks 2× after an upward drag, and clears the override on demand or unmount', () => {
    const { pointer, hold, media, view, navigate } = mount();
    const lock = () => {
        pointer('pointerdown', 25, 360);
        hold();
        pointer('pointermove', 25, 270);
        pointer('pointerup', 25, 270);
        expect(media.playbackRate).toBe(2);
        expect(navigate).not.toHaveBeenCalled();
    };
    lock();
    fireEvent.click(view.getByLabelText('بازگشت به سرعت قبلی'));
    expect(media.playbackRate).toBe(1.25);
    lock();
    act(()=>vi.advanceTimersByTime(1300));
    expect(view.queryByLabelText('بازگشت به سرعت قبلی')).toBeNull();
    expect(media.playbackRate).toBe(2);
    pointer('pointerdown', 25, 360);
    hold();
    pointer('pointermove', 25, 450);
    pointer('pointerup', 25, 450);
    expect(media.playbackRate).toBe(1.25);
    expect(view.getByText('قفل سرعت غیرفعال شد')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    lock();
    view.unmount();
    expect(media.playbackRate).toBe(1.25);
});

it('opens quick controls on a centre hold without toggling playback or 2×', () => {
    const { pointer, media, toggle, quickMenu } = mount();
    pointer('pointerdown',180,300);
    act(() => vi.advanceTimersByTime(500));
    pointer('pointerup',180,300);
    expect(quickMenu).toHaveBeenCalledOnce();
    expect(toggle).not.toHaveBeenCalled();
    expect(media.playbackRate).toBe(1.25);
});

it('does not dispatch navigation at either end of the queue', () => {
    const { pointer, toggle, navigate } = mount(() => false);
    for (const end of [120,640]) {
        pointer('pointerdown',180,380);
        pointer('pointermove',180,end);
        pointer('pointerup',180,end);
    }
    expect(navigate).not.toHaveBeenCalled();
    expect(toggle).not.toHaveBeenCalled();
});
