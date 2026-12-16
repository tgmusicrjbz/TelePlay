import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AudioWaveform from './AudioWaveform';

const mocks = vi.hoisted(() => ({get: vi.fn()}));
vi.mock('../lib/api', () => ({api: mocks}));
describe('fixed audio waveform', () => {
    beforeEach(() => {localStorage.clear();mocks.get.mockReset()});
    afterEach(() => vi.useRealTimers());
    it('keeps its shape fixed as playback and seeking change only the fill', async () => {
        mocks.get.mockResolvedValue({data: {state: 'ready', peaks: [0, .25, 1, .4]}});
        const view = render(<AudioWaveform fileId={701} revision="a" progress={10}/>);
        await waitFor(() => expect(view.container.querySelector('[data-wave-state="ready"]')).not.toBeNull());
        const heights = () => [...view.container.querySelectorAll('[data-wave-base] rect')].map(node => node.getAttribute('height'));
        const original = heights();
        const beforeFill = view.container.querySelector('clipPath rect')?.getAttribute('width');
        view.rerender(<AudioWaveform fileId={701} revision="a" progress={75}/>);
        expect(heights()).toEqual(original);
        expect(view.container.querySelector('clipPath rect')?.getAttribute('width')).not.toEqual(beforeFill);
        expect(mocks.get).toHaveBeenCalledTimes(1);
    });
    it('reuses a completed waveform when the same file is reopened', async () => {
        mocks.get.mockResolvedValue({data: {state: 'ready', peaks: [.2, .7, .3]}});
        const first = render(<AudioWaveform fileId={702} revision="a" progress={0}/>);
        await waitFor(() => expect(first.container.querySelector('[data-wave-state="ready"]')).not.toBeNull());
        first.unmount();
        const second = render(<AudioWaveform fileId={702} revision="a" progress={50}/>);
        await waitFor(() => expect(second.container.querySelector('[data-wave-state="ready"]')).not.toBeNull());
        expect(mocks.get).toHaveBeenCalledTimes(1);
    });
    it('waits for initial server analysis rather than inventing a changing shape', async () => {
        vi.useFakeTimers();
        mocks.get.mockResolvedValueOnce({data: {state:'pending'}}).mockResolvedValueOnce({data: {state:'ready', peaks:[.1,1,.5]}});
        const view = render(<AudioWaveform fileId={703} revision="a" progress={0}/>);
        await act(async () => {});
        expect(view.container.querySelector('[data-wave-base]')).toBeNull();
        await act(async () => {await vi.advanceTimersByTimeAsync(2000)});
        expect(view.container.querySelector('[data-wave-state="ready"]')).not.toBeNull();
        expect(mocks.get).toHaveBeenCalledTimes(2);
    });
});
