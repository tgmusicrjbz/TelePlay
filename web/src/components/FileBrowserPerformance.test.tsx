import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { useAppStore } from '../lib/store';
import FileBrowser from './FileBrowser';

afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    useAppStore.setState(useAppStore.getInitialState());
});

it('cancels selection on filter changes and starts the next list on page one', async () => {
    vi.stubGlobal('matchMedia', () => ({matches:false, addEventListener(){}, removeEventListener(){}}));
    vi.stubGlobal('ResizeObserver', class { observe(){} disconnect(){} unobserve(){} });
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
    const pages: number[] = [];
    const searches: string[] = [];
    let selection: AbortSignal | undefined;
    let finish: () => void = () => {};
    vi.spyOn(api,'get').mockImplementation(async (url, config) => {
        if (url === '/files/ids') {
            selection = config?.signal as AbortSignal;
            await new Promise<void>(resolve => { finish = resolve; });
            return {data:{ids:[1,2,3], has_more:false}};
        }
        if (url === '/files') {
            const {page,search} = config?.params as {page:number;search?:string};
            if (search) searches.push(search);
            pages.push(page);
            const file = {id:page, file_name:'track-'+page, file_type:'audio', file_size:100, tags:[]};
            return {data:{files:[file], total:3, page, per_page:1}};
        }
        return {data:[]};
    });
    const view = render(<QueryClientProvider client={client}><MemoryRouter><FileBrowser/></MemoryRouter></QueryClientProvider>);
    const card = (id:number) => view.container.querySelector(`[data-file-id="${id}"]`);
    await waitFor(() => expect(card(1)).toBeTruthy());
    fireEvent.scroll(view.container.querySelector('[data-main-scroll]')!);
    await waitFor(() => expect(card(2)).toBeTruthy());
    fireEvent.click(view.getByLabelText('انتخاب گروهی'));
    fireEvent.click(view.getByLabelText('انتخاب همه'));
    expect(selection?.aborted).toBe(false);
    act(() => useAppStore.getState().setFileTypeFilter('audio'));
    expect(selection?.aborted).toBe(true);
    await act(async () => finish());
    await waitFor(() => expect(card(1)).toBeTruthy());
    expect(pages).toEqual([1,2,1]);
    expect(card(2)).toBeNull();
    expect(useAppStore.getState().selectedFileIds.size).toBe(0);
    const input = view.getByPlaceholderText('جست‌وجو در کمد…');
    fireEvent.change(input,{target:{value:'tra'}});
    fireEvent.change(input,{target:{value:'track'}});
    expect(input).toHaveAttribute('aria-busy','true');
    expect(searches).toEqual([]);
    fireEvent.keyDown(input,{key:'Enter'});
    expect(searches).toEqual(['track']);
    await waitFor(() => expect(input).toHaveAttribute('aria-busy','false'));
    view.unmount();
    client.clear();
});
