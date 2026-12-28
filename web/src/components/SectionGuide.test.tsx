import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SectionGuide from './SectionGuide';

beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
        return (this.hidden ? [] : [this.getBoundingClientRect()]) as unknown as DOMRectList;
    });
    // jsdom exposes dialog elements without the modal methods.
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
});

afterEach(() => {
    cleanup();
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

const ready = () => act(() => { vi.advanceTimersByTime(400); });

it('shows once per section and account, skips hidden targets and supports manual replay', () => {
    const page = (manual = false, blocked = false) => <>
        <button hidden aria-label="افزودن به کمد"/>
        <input className="input-search"/>
        <div aria-label="نوع فایل"/>
        <SectionGuide section="files" manual={manual} blocked={blocked}/>
    </>;
    const first = render(page());
    ready();
    expect(screen.getByText('مرحلهٔ ۱ از ۲')).toBeVisible();
    click('بعدی');
    expect(screen.getByText('مرحلهٔ ۲ از ۲')).toBeVisible();
    click('قبلی');
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    click('پایان');
    first.unmount();
    const again = render(page());
    ready();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByLabelText('راهنمای تعاملی')).toBeNull();
    again.rerender(page(true));
    ready();
    click('رد کردن');
    again.rerender(page(true,true));
    again.rerender(page(true));
    ready();
    expect(screen.queryByRole('dialog')).toBeNull();
    again.unmount();
    localStorage.setItem('komod-current-account','42');
    render(page());
    ready();
    expect(screen.getByRole('dialog')).toBeVisible();
});

it('introduces shared controls once and remembers native cancellation', () => {
    const page = (section:string) => <>
        <div className="app-header"><button aria-label="دسترسی سریع"/></div>
        <input className="input-search"/>
        <div aria-label="دسته دانلودها"/>
        <SectionGuide key={section} section={section}/>
    </>;
    const {rerender} = render(page('activity'));
    ready();
    expect(screen.getByText('مرحلهٔ ۱ از ۲')).toBeVisible();
    fireEvent(screen.getByRole('dialog'), new Event('cancel'));
    rerender(page('downloads'));
    ready();
    expect(screen.getByText('مرحلهٔ ۱ از ۱')).toBeVisible();
    click('پایان');
    rerender(page('activity'));
    ready();
    expect(screen.queryByRole('dialog')).toBeNull();
});

it('waits for lazy content and keeps separate history for settings tabs', async () => {
    const page = (id:string, blocked=false) => <>
        {blocked && <div data-guide-blocker/>}
        <button data-guide-tab={id}>{id}</button>
        <SectionGuide key={id} section={'settings-'+id}/>
    </>;
    const {rerender} = render(page('security-login',true));
    ready();
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { rerender(page('security-login')); });
    ready();
    expect(screen.getByRole('dialog',{name:'security-login'})).toBeVisible();
    click('پایان');
    rerender(page('security-vault'));
    ready();
    expect(screen.getByRole('dialog',{name:'security-vault'})).toBeVisible();
});
