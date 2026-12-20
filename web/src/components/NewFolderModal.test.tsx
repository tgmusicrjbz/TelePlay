import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import NewFolderModal from './NewFolderModal';

const mutateAsync=vi.fn();
const addToast=vi.fn();

vi.mock('../lib/api',()=>({
    useCreateFolder:()=>({mutateAsync,isPending:false}),
}));
vi.mock('../lib/store',()=>({
    useAppStore:(selector:(state:{addToast:typeof addToast})=>unknown)=>selector({addToast}),
}));

describe('NewFolderModal',()=>{
    beforeEach(()=>{mutateAsync.mockReset();addToast.mockReset();mutateAsync.mockReturnValue(new Promise(()=>undefined))});

    it('waits for creation and sends the chosen appearance',async()=>{
        mutateAsync.mockResolvedValue({id:42});
        const onClose=vi.fn();
        render(<NewFolderModal parentId={12} onClose={onClose}/>);
        fireEvent.change(screen.getByPlaceholderText('نام کشو'),{target:{value:'  سفر  '}});
        fireEvent.change(screen.getByPlaceholderText('توضیحات کشو (اختیاری)'),{target:{value:' عکس‌ها '}});
        fireEvent.click(screen.getByRole('button',{name:'آیکون موسیقی'}));
        fireEvent.click(screen.getByRole('button',{name:'رنگ #3B82F6'}));
        fireEvent.click(screen.getByRole('button',{name:'ساخت کشو'}));
        expect(mutateAsync).toHaveBeenCalledWith({name:'سفر',description:'عکس‌ها',parent_id:12,icon:'🎵',color:'#3B82F6'});
        await waitFor(()=>expect(onClose).toHaveBeenCalledOnce());
    });

    it('keeps the form open and shows the server reason on failure',async()=>{
        mutateAsync.mockRejectedValue({response:{data:{detail:'کشویی با این نام وجود دارد.'}}});
        const onClose=vi.fn();
        render(<NewFolderModal parentId={null} onClose={onClose}/>);
        fireEvent.change(screen.getByPlaceholderText('نام کشو'),{target:{value:'سفر'}});
        fireEvent.click(screen.getByRole('button',{name:'ساخت کشو'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('کشویی با این نام وجود دارد.');
        expect(onClose).not.toHaveBeenCalled();
    });
});
