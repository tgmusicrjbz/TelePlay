import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SectionGuide from './SectionGuide';

beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
        return (this.hidden ? [] : [this.getBoundingClientRect()]) as unknown as DOMRectList;
    });
    // jsdom exposes dialog elements without the modal methods.
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
});

afterEach(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('skips unavailable controls and restarts from the first visible step', () => {
    render(<>
        <button hidden aria-label="افزودن به کمد"/>
        <input className="input-search"/>
        <div aria-label="نوع فایل"/>
        <SectionGuide section="files"/>
    </>);
    click('راهنمای تعاملی');
    expect(screen.getByText('مرحلهٔ ۱ از ۲')).toBeVisible();
    click('بعدی');
    expect(screen.getByText('مرحلهٔ ۲ از ۲')).toBeVisible();
    click('قبلی');
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    click('پایان');
    expect(screen.queryByRole('dialog')).toBeNull();
    click('راهنمای تعاملی');
    expect(screen.getByText('مرحلهٔ ۱ از ۲')).toBeVisible();
    click('رد کردن');
    expect(screen.queryByRole('dialog')).toBeNull();
});

it('only presents steps for the selected section and handles native cancellation', () => {
    render(<>
        <div aria-label="نوع فایل"/>
        <div aria-label="دسته دانلودها"/>
        <SectionGuide section="downloads"/>
    </>);
    click('راهنمای تعاملی');
    expect(screen.getByText('مرحلهٔ ۱ از ۱')).toBeVisible();
    fireEvent(screen.getByRole('dialog'), new Event('cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();
});
