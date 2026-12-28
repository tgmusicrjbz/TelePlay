import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { publishLocalTransfer } from '../lib/transfers';
import TransferCenter from './TransferCenter';

afterEach(()=>sessionStorage.removeItem('komod-transfer-snapshots'));

it('combines type, status and full title searches, and resets empty results',async()=>{
    const title='ویدیو'.repeat(20)+'پایانی';
    vi.spyOn(api,'get').mockImplementation(async url=>({
        data:url==='/files/import-drive/status'?[{id:'remote',title,state:'error',message:'اتصال قطع شد'}]:[],
    }));
    publishLocalTransfer({id:'local',kind:'upload',title:'فایل محلی',state:'downloading',percent:46});
    render(<TransferCenter/>);
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','46');
    fireEvent.click(screen.getByLabelText('نوع انتقال'));
    fireEvent.click(screen.getByRole('option',{name:'لینک و درایو'}));
    fireEvent.change(screen.getByRole('searchbox'),{target:{value:'پایانی'}});
    expect(screen.getByText('تلاش دوباره')).toBeInTheDocument();
    expect(screen.queryByText('فایل محلی')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:/فعال ۰/}));
    fireEvent.click(screen.getByText('حذف فیلترها'));
    expect(screen.getByText('فایل محلی')).toBeInTheDocument();
    expect(screen.getByText(title)).toBeInTheDocument();
});

it('requires confirmation before cancelling jobs outside the current filter', async()=>{
    vi.spyOn(api,'get').mockResolvedValue({data:[]});
    const post=vi.spyOn(api,'post').mockResolvedValue({data:{}});
    publishLocalTransfer({id:'local',kind:'download',title:'فایل',state:'downloading',percent:20});
    render(<TransferCenter/>);
    fireEvent.change(screen.getByRole('searchbox'),{target:{value:'موسیقی'}});
    fireEvent.click(screen.getByText('لغو همهٔ فعال‌ها'));
    const dialog=within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/خارج از فیلتر/)).toBeInTheDocument();
    fireEvent.click(dialog.getByText('انصراف'));
    expect(post).not.toHaveBeenCalled();
});
