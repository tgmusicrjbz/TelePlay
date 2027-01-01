import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import RemoteApiSettings, { ApiPermissions } from './RemoteApiSettings';

vi.mock('../lib/api', () => ({
    api: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    formatPersianDate: String,
    getServerOrigin: () => 'https://komod.test',
}));
vi.mock('../lib/store', () => ({ useAppStore: () => vi.fn() }));

afterEach(() => vi.restoreAllMocks());

it('shows the secret once and requests confirmation before rotating or revoking it', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { enabled: false } });
    vi.mocked(api.put).mockResolvedValue({ data: { enabled: true, token: 'komod_api_example' } });
    vi.mocked(api.delete).mockResolvedValue({});
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<RemoteApiSettings telegramId={101}/>);
    await screen.findByText('کلید نداری');
    fireEvent.click(screen.getByText('ساخت کلید'));
    await screen.findByText('komod_api_example');
    expect(api.put).toHaveBeenCalledWith('/automation/key');
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://komod.test/api/v1/openapi.json');
    fireEvent.click(screen.getByText('بستن'));
    expect(screen.queryByText('komod_api_example')).toBeNull();
    fireEvent.click(screen.getByText('ساخت کلید تازه'));
    expect(api.put).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByText('لغو کلید'));
    await waitFor(() => expect(screen.getByText('کلید نداری')).toBeTruthy());
    expect(api.delete).toHaveBeenCalledWith('/automation/key');
});

it('explains how to get permission when no operations have been granted',async()=>{
    vi.mocked(api.get).mockResolvedValue({data:{enabled:false,limits:{}}});
    render(<RemoteApiSettings telegramId={202}/>);
    expect(await screen.findByText(/از مدیر بخواه/)).toBeVisible();
    expect(screen.queryByRole('button',{name:'ساخت کلید'})).toBeNull();
});

it('saves only enabled operations with per-user daily limits',async()=>{
    const policy={labels:{read:'مشاهده',send:'ارسال'},limits:{read:0},used:{}};
    vi.mocked(api.get).mockResolvedValue({data:policy});
    vi.mocked(api.put).mockResolvedValue({data:{...policy,limits:{send:10}}});
    render(<ApiPermissions userId={2}/>);
    fireEvent.click(await screen.findByLabelText('مشاهده'));
    fireEvent.click(screen.getByLabelText('ارسال'));
    fireEvent.change(screen.getByLabelText('سقف روزانهٔ ارسال'),{target:{value:'10'}});
    fireEvent.click(screen.getByText('ذخیرهٔ دسترسی‌های API'));
    await waitFor(()=>expect(api.put).toHaveBeenCalledWith('/automation/users/2',{limits:{send:10}}));
});
