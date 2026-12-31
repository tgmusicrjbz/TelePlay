import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import TransferDiagnostics, { SpeechNavigation, type Report } from './SpeechDiagnostics';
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
    render(<QueryClientProvider client={client}><TransferDiagnostics userId={1}/></QueryClientProvider>);
    expect(api.get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name:/پایش تبدیل/}));
    expect(await screen.findByText('#abc123')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/admin/stt/diagnostics', expect.anything());
    expect(screen.getByText('۸۰ ثانیه بدون تغییر مرحله')).toBeInTheDocument();
    expect(screen.getByText('قطعهٔ ۲ · Gemini')).toBeVisible();
    expect(screen.getByText('تکمیل ۱ از ۲ قطعه')).toBeVisible();
    fireEvent.click(screen.getByText('#abc123'));
    expect(screen.getByText('قطعهٔ ۲ · Gemini')).toBeVisible();
    expect(screen.getByText(/۷۳ ثانیه/)).toBeVisible();
    expect(screen.getByText('HTTP 503')).toBeVisible();
});

it.each(['tts','stt'] as const)('keeps %s monitoring private on mobile and desktop', mode=>{
    vi.mocked(api.get).mockClear();
    const onChange=vi.fn();
    const props={mode, panel:'settings' as const, onChange, hasActiveJobs:false};
    const {rerender}=render(<SpeechNavigation {...props} desktop={false} panel="monitor"/>);
    expect(screen.queryByText('پایش')).not.toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
    for(const desktop of [true,false]){
        rerender(<SpeechNavigation {...props} desktop={desktop} adminId={8}/>);
        const buttons=screen.getAllByRole('button');
        expect(buttons).toHaveLength(desktop ? 4 : 5);
        expect(buttons.slice(-2).map(button=>button.textContent)).toEqual(['تنظیمات','پایش']);
        fireEvent.click(buttons[buttons.length-1]);
        expect(onChange).toHaveBeenCalledWith('monitor');
        expect(api.get).not.toHaveBeenCalled();
    }
});

it('requests only the selected queue and clears its report on leaving the panel', async()=>{
    const job={state:'synthesizing',elapsed:5,progress:30,active:{},events:[],total:3,completed:1,id:'tts-id'};
    vi.mocked(api.get).mockReset().mockResolvedValueOnce({data:[job]}).mockResolvedValueOnce({data:[]});
    const client=new QueryClient();
    const view=(mode:'tts'|'stt', panel:'settings'|'monitor')=>
        <QueryClientProvider client={client}>
            <SpeechNavigation mode={mode} adminId={8} desktop panel={panel} hasActiveJobs onChange={vi.fn()}/>
        </QueryClientProvider>;
    const {rerender}=render(view('tts','monitor'));
    expect(await screen.findByText('#tts-id')).toBeVisible();
    expect(screen.getByRole('heading',{name:'پایش تبدیل متن به صدا'})).toBeVisible();
    expect(screen.getByText(/ساخت صدا · ۳۰٪/)).toBeVisible();
    expect(api.get).toHaveBeenCalledWith('/admin/tts/diagnostics',expect.anything());
    rerender(view('stt','monitor'));
    expect(screen.queryByText('#tts-id')).not.toBeInTheDocument();
    expect(await screen.findByText('هنوز گزارشی ثبت نشده است.')).toBeVisible();
    expect(api.get).toHaveBeenCalledWith('/admin/stt/diagnostics',expect.anything());
    rerender(view('stt','settings'));
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
});
