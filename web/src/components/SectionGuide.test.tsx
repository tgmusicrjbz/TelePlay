import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SectionGuide from './SectionGuide';
import GuideOffer from './GuideOffer';
import GuidePicker from './GuidePicker';
import { guidesDisabled } from './guidePreferences';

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

it('offers help inline once, without starting a tour or blocking the library', () => {
    const start = vi.fn();
    const first = render(<GuideOffer onStart={start}/>);
    ready();
    expect(screen.queryByRole('dialog')).toBeNull();
    click('فعلاً رد کن');
    expect(start).not.toHaveBeenCalled();
    expect(guidesDisabled()).toBe(false);
    first.unmount();
    render(<GuideOffer onStart={start}/>);
    expect(screen.queryByText('شروع')).toBeNull();
});

it('skips hidden controls and lets users exit from a later step', () => {
    const page = (blocked=false) => <>
        <button hidden aria-label="افزودن به کمد"/>
        <input className="input-search"/>
        <div aria-label="نوع فایل"/>
        <SectionGuide section="start" blocked={blocked}/>
    </>;
    const {rerender} = render(page());
    ready();
    expect(screen.getByText('مرحلهٔ ۱ از ۲')).toBeVisible();
    click('بعدی');
    expect(screen.getByText('مرحلهٔ ۲ از ۲')).toBeVisible();
    click('رد کردن');
    rerender(page(true));
    rerender(page());
    ready();
    expect(screen.queryByRole('dialog')).toBeNull();
});

it('persists disabling by account, with an explicit way back from settings', () => {
    const first = render(<GuideOffer onStart={vi.fn()}/>);
    click('غیرفعال کردن راهنما');
    first.unmount();
    const view=render(<><input className="input-search"/><SectionGuide section="files"/></>);
    ready();
    expect(screen.queryByRole('dialog')).toBeNull();
    view.unmount();
    localStorage.setItem('komod-current-account','42');
    expect(guidesDisabled()).toBe(false);
    localStorage.removeItem('komod-current-account');
    const run = vi.fn();
    render(<GuidePicker close={vi.fn()} openHelp={vi.fn()} current={{title:'همین صفحه',run}}
        groups={[{title:'تنظیمات',topics:[{title:'تغییر حساب و کمد',run}]}]}/>);
    expect(screen.queryByText('همین صفحه')).toBeNull();
    click('فعال کردن راهنما');
    expect(guidesDisabled()).toBe(false);
    expect(screen.queryByText('تغییر حساب و کمد')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'),{target:{value:'تغییر حساب'}});
    click('تغییر حساب و کمد');
    expect(run).toHaveBeenCalledOnce();
});

it('waits for blockers and allows permanent disable during a manual tour', async () => {
    const page = (blocked=false) => <>
        {blocked && <div data-guide-blocker/>}
        <button data-guide-tab="security-login">ورود</button>
        <SectionGuide section="settings-security-login"/>
    </>;
    const {rerender} = render(page(true));
    ready();
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { rerender(page()); });
    ready();
    expect(screen.getByRole('dialog',{name:'ورود'})).toBeVisible();
    click('غیرفعال کردن راهنما');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(guidesDisabled()).toBe(true);
});
