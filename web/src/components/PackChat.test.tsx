import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render,fireEvent,waitFor } from '@testing-library/react';
import { afterEach,expect,it,vi } from 'vitest';
import { api, Pack } from '../lib/api';
import { useAppStore } from '../lib/store';
import PackChat from './PackChat';

const pack = { id:7, parent_folder_id:null, items:[
    {id:1,file:{id:42,file_type:'text',file_name:'یادداشت.md'}},
    {id:2,file:{id:43,file_type:'image',file_name:'book.jpg',description:'كتاب خوب',prefer_text_view:true}},
]} as Pack;

function show() {
    vi.spyOn(api,'get').mockResolvedValue({data:{content:'برنامهٔ سفر'}});
    return render(<QueryClientProvider client={new QueryClient()}>
        <PackChat pack={pack} menu={vi.fn()} toggle={vi.fn()} thumbnail={()=>null}/>
    </QueryClientProvider>);
}
afterEach(()=>{
    vi.restoreAllMocks();
    useAppStore.getState().setContentPreviewFile(null);
});

it('searches note bodies and Persian captions, then opens the original image',async()=>{
    const view=show();
    await view.findByText('برنامهٔ سفر');
    const search=view.getByRole('searchbox');
    fireEvent.change(search,{target:{value:'سفر'}});
    expect(view.queryByText('book.jpg')).toBeNull();
    fireEvent.change(search,{target:{value:'کتاب'}});
    expect(view.queryByText('برنامهٔ سفر')).toBeNull();
    fireEvent.click(view.getByText('دیدن عکس'));
    expect(useAppStore.getState().contentPreviewFile).toMatchObject({id:43,prefer_text_view:false});
    view.unmount();
});

it('retries adding a captioned attachment without duplicating the upload',async()=>{
    const post=vi.spyOn(api,'post').mockResolvedValueOnce({data:{id:54}})
        .mockRejectedValueOnce(new Error()).mockResolvedValueOnce({data:pack});
    const put=vi.spyOn(api,'put').mockResolvedValue({data:{id:54,description:'عکس سفر'}});
    const view=show();
    const file=new File(['test'],'test.png',{type:'image/png'});
    fireEvent.change(view.container.querySelector('input[type=file]')!,{target:{files:[file]}});
    fireEvent.change(view.getByLabelText('متن پیام'),{target:{value:'عکس سفر'}});
    const save=view.getByLabelText('ذخیره در جعبه');
    fireEvent.click(save);
    await view.findByRole('alert');
    fireEvent.click(save);
    await waitFor(()=>expect(view.getByLabelText('متن پیام')).toHaveValue(''));
    expect(post.mock.calls.map(call=>call[0])).toEqual(['/files/upload','/packs/7/items','/packs/7/items']);
    expect(put).toHaveBeenCalledWith('/files/54/description',{description:'عکس سفر'});
    view.unmount();
});
