import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import RemoteApiSettings from './RemoteApiSettings';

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
