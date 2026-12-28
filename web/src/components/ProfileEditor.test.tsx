import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import ProfileEditor from './ProfileEditor';

it('closes the editor before the name request settles and updates the cache after unmount',async()=>{
    const client=new QueryClient();
    client.setQueryData(['currentUser'],{display_name:'قبل'});
    let finish!:()=>void;
    const patch=vi.spyOn(api,'patch').mockImplementationOnce(()=>new Promise(resolve=>{
        finish=()=>resolve({data:{display_name:'بعد'}});
    }));
    const close=vi.fn();
    const view=render(<QueryClientProvider client={client}><ProfileEditor name="قبل" close={close}/></QueryClientProvider>);
    fireEvent.change(view.getByLabelText('نام نمایشی'),{target:{value:'بعد'}});
    fireEvent.click(view.getByText('ذخیره تغییرات'));
    expect(close).toHaveBeenCalledOnce();
    view.unmount();
    await waitFor(()=>expect(patch).toHaveBeenCalled());
    finish();
    await waitFor(()=>expect(client.getQueryData(['currentUser'])).toMatchObject({display_name:'بعد'}));
    patch.mockRestore();
});
