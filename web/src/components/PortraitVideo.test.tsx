import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PortraitGestures } from './PortraitVideo';

afterEach(() => vi.useRealTimers());

function mount() {
    vi.useFakeTimers();
    const media = document.createElement('video');
    media.playbackRate = 1.25;
    const toggle = vi.fn();
    const navigate = vi.fn();
    const view = render(<PortraitGestures video={{ current: media }} playing loading={false}
        speed={1.25} blocked={false} navigate={navigate} toggle={toggle}/>);
    const surface = view.getByLabelText('مکث');
    surface.setPointerCapture = vi.fn();
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 360, 740);
    function pointer(type: string, x: number, y: number) {
        const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
        Object.defineProperty(event, 'pointerId', { value: 1 });
        fireEvent(surface, event);
    }
    const hold = () => act(() => { vi.advanceTimersByTime(400); });
    return { media, pointer, hold, toggle, navigate, view };
}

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
