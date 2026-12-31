import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import STTDiagnostics, { type Report } from './STTDiagnostics';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({api: {get: vi.fn()}}));

it('loads on demand and identifies the stalled segment and the previous failure', async () => {
    const step = {stage: 'Worker', part: 2, reason: 'HTTP 503', offset: 3};
    const report: Report = {
        id:'abc123', state:'transcribing', progress:50, elapsed:83, queue:2,
        audio:180, idle:80, completed:1, total:2, active:{2:'Gemini'}, active_seconds:{2:73},
        events:[step], last_issue:step,
    };
    vi.mocked(api.get).mockResolvedValue({data:[report]});
    const client = new QueryClient();
    render(<QueryClientProvider client={client}><STTDiagnostics userId={1}/></QueryClientProvider>);
    expect(api.get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name:/پایش تبدیل/}));
    expect(await screen.findByText('#abc123')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/admin/stt/diagnostics');
    expect(screen.getByText('۸۰ ثانیه بدون تغییر مرحله')).toBeInTheDocument();
    expect(screen.getByText('قطعهٔ ۲ · Gemini')).toBeVisible();
    expect(screen.getByText('تکمیل ۱ از ۲ قطعه')).toBeVisible();
    fireEvent.click(screen.getByText('#abc123'));
    expect(screen.getByText('قطعهٔ ۲ · Gemini')).toBeVisible();
    expect(screen.getByText(/۷۳ ثانیه/)).toBeVisible();
    expect(screen.getByText('HTTP 503')).toBeVisible();
});
