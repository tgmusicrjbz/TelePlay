import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ContextualTooltip from './ContextualTooltip';

describe('ContextualTooltip', () => {
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

    it('shows hints for ambiguous icon controls but leaves the cabinet bar quiet', () => {
        vi.useFakeTimers();
        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        render(<><ContextualTooltip/><button title="مرتب‌سازی"><svg/></button><div className="cabinet-command-bar"><button title="فیلتر"><svg/></button></div></>);
        const sort = screen.getByRole('button', { name: 'مرتب‌سازی' });
        fireEvent.pointerOver(sort, { pointerType: 'mouse' });
        act(() => vi.advanceTimersByTime(400));
        expect(screen.getByRole('tooltip')).toHaveTextContent('مرتب‌سازی');
        fireEvent.pointerOut(sort, { pointerType: 'mouse' });
        expect(sort).toHaveAttribute('title', 'مرتب‌سازی');

        const filter = screen.getByRole('button', { name: 'فیلتر' });
        fireEvent.pointerOver(filter, { pointerType: 'mouse' });
        act(() => vi.advanceTimersByTime(400));
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
        expect(filter).not.toHaveAttribute('title');
    });

    it('places the quick access hint above its button', () => {
        vi.useFakeTimers();
        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        render(<><ContextualTooltip/><button title="دسترسی سریع" data-contextual-tooltip data-tooltip-placement="top"><svg/></button></>);
        fireEvent.pointerOver(screen.getByRole('button', { name: 'دسترسی سریع' }), { pointerType: 'mouse' });
        act(() => vi.advanceTimersByTime(400));
        expect(screen.getByRole('tooltip')).toHaveClass('-translate-y-full');
    });

    it('shows queue button hints for a mouse in a hybrid WebView', () => {
        vi.useFakeTimers();
        vi.stubGlobal('matchMedia', () => ({ matches: false }));
        render(<><ContextualTooltip/><button data-contextual-tooltip title="معکوس کردن ترتیب صف" aria-label="معکوس کردن ترتیب صف"><svg/></button></>);
        fireEvent.pointerOver(screen.getByRole('button', { name: 'معکوس کردن ترتیب صف' }), { pointerType: 'mouse' });
        act(() => vi.advanceTimersByTime(400));
        expect(screen.getByRole('tooltip')).toHaveTextContent('معکوس کردن ترتیب صف');
    });
});
