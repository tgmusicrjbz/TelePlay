import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { api, type Pack } from '../lib/api';
import PackChat from './PackChat';
import CustomSelect from './CustomSelect';

it('matches the layout menu to the trigger without a check mark',()=>{
    const view=render(<CustomSelect ariaLabel="تنظیم نما" showCheck={false} value="compact"
        onChange={vi.fn()} options={[{value:'compact',label:'فشرده'}]}/>);
    const trigger=view.getByRole('button');
    trigger.parentElement!.getBoundingClientRect=()=>new DOMRect(8,100,128,44);
    fireEvent.click(trigger);
    const menu=view.getByRole('listbox').parentElement!;
    expect(menu.style.width).toBe('128px');
    expect(view.getByRole('option',{selected:true}).querySelector('svg')).toBeNull();
    expect(window.innerWidth-parseFloat(menu.style.right)-parseFloat(menu.style.width)).toBe(8);
    expect(view.getByRole('option',{selected:true})).toHaveTextContent('فشرده');
    view.unmount();
});

it('combines a union of media types with all selected tags and separate search words',()=>{
    const pack={id:7,items:['image','video','image','audio'].map((file_type,i)=>({
        id:i+1,file:{id:10+i,file_type,file_name:'trip'+i,description:'سفر در بهار',
            tags:i===2?['تست']:['تست','تهران']}
    }))} as Pack;
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <PackChat pack={pack} menu={vi.fn()} toggle={vi.fn()} thumbnail={()=>null}/>
    </QueryClientProvider>);
    for(const name of ['عکس','ویدیو','#تست','#تهران']){
        fireEvent.click(view.getAllByRole('button',{name})[0]);
    }
    fireEvent.change(view.getByRole('searchbox'),{target:{value:'بهار سفر'}});
    expect(view.container.querySelectorAll('article')).toHaveLength(2);
    fireEvent.click(view.getByText('پاک کردن فیلترها'));
    expect(view.container.querySelectorAll('article')).toHaveLength(4);
    view.unmount();
});

it('shows a pending drawer caption immediately and rolls it back on failure',async()=>{
    const pack={id:7,items:[{id:5,file:{id:5,file_type:'image',file_name:'test.jpg',description:'قبلی'}}]} as Pack;
    let fail!:()=>void;
    const put=vi.spyOn(api,'put').mockImplementationOnce(()=>new Promise((_,reject)=>{
        fail=()=>reject(new Error('offline'));
    }));
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <PackChat drawer pack={pack} menu={vi.fn()} toggle={vi.fn()} thumbnail={()=>null}/>
    </QueryClientProvider>);
    try{
        fireEvent.click(view.getByLabelText('ویرایش کپشن'));
        fireEvent.change(view.getByLabelText('متن پیام'),{target:{value:'تازه'}});
        fireEvent.click(view.getByLabelText('ذخیره تغییرات'));
        expect(view.queryByLabelText('لغو ویرایش')).toBeNull();
        expect(await view.findByText('تازه')).toBeVisible();
        await vi.waitFor(()=>expect(fail).toBeDefined());
        fail();
        expect(await view.findByText('قبلی')).toBeVisible();
    }finally{
        put.mockRestore();
        view.unmount();
    }
});
