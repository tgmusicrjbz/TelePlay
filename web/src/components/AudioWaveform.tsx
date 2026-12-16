import { useEffect, useId, useState } from 'react';
import { api } from '../lib/api';

const memory = new Map<string, number[]>();
const validPeaks = (value: unknown): value is number[] => Array.isArray(value) && value.length > 0 && value.length <= 512 && value.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);

export default function AudioWaveform({ fileId, revision, progress }: { fileId: number; revision: string; progress: number }) {
    const account = localStorage.getItem('komod-current-account') || 'guest';
    const prefix = `komod-waveform-v1:${account}:`;
    const key = `${prefix}${fileId}:${revision}`;
    const [result, setResult] = useState<{key: string; peaks: number[]} | null>(null);
    const [phase, setPhase] = useState<'pending'|'ready'|'unavailable'>('pending');
    const clip = `wave-${useId().replace(/:/g, '')}`;
    useEffect(() => {
        let cached = memory.get(key);
        try {
            const stored: unknown = JSON.parse(localStorage.getItem(key) || 'null');
            if (!cached && validPeaks(stored)) cached = stored;
        } catch { /* A private browser can still display server-generated peaks. */ }
        if (cached) {setResult({key, peaks: cached});setPhase('ready');return;}
        const abort = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        setPhase('pending');
        const load = async () => {
            try {
                const {data} = await api.get<{state: string; peaks?: number[]}>(`/stream/${fileId}/waveform`, {signal: abort.signal, params: {revision}});
                if (abort.signal.aborted) return;
                if (data.state === 'pending') {timer = setTimeout(() => void load(), 2000);return;}
                if (!validPeaks(data.peaks)) {setPhase('unavailable');return;}
                const peaks = data.peaks;
                if (memory.size >= 32) memory.delete(memory.keys().next().value!);
                memory.set(key, peaks);
                setResult({key, peaks});setPhase('ready');
                try {
                    localStorage.setItem(key, JSON.stringify(peaks));
                    const raw: unknown = JSON.parse(localStorage.getItem(`${prefix}index`) || '[]');
                    const keys = (Array.isArray(raw) ? raw : []).filter((item): item is string => typeof item === 'string' && item.startsWith(prefix) && item !== key);
                    keys.push(key);
                    while (keys.length > 32) localStorage.removeItem(keys.shift()!);
                    localStorage.setItem(`${prefix}index`, JSON.stringify(keys));
                } catch { /* Storage quotas must never interrupt playback. */ }
            } catch { if (!abort.signal.aborted) setPhase('unavailable'); }
        };
        void load();
        return () => {abort.abort();clearTimeout(timer)};
    }, [fileId, revision, key, prefix]);
    const peaks = result?.key === key ? result.peaks : null;
    const bars = peaks?.map((peak, index) => {
        const height = Math.max(2, Math.sqrt(peak) * 38);
        return <rect key={index} x={index * 768 / peaks.length} y={(40-height)/2} width={Math.max(1.5, 768 / peaks.length - 1.5)} height={height} rx={1}/>;
    });
    return <div data-audio-waveform data-wave-state={peaks ? 'ready' : phase} aria-busy={!peaks && phase === 'pending'} className="pointer-events-none absolute inset-0 h-full w-full">
        {peaks ? <svg viewBox="0 0 768 40" preserveAspectRatio="none" aria-hidden="true" className="h-full w-full text-primary-400"><defs><clipPath id={clip}><rect width={768*Math.max(0,Math.min(100,progress))/100} height={40}/></clipPath></defs><g data-wave-base fill="rgba(148,163,184,.45)">{bars}</g><g fill="currentColor" clipPath={`url(#${clip})`}>{bars}</g></svg> : <><span className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/15"><span className="block h-full rounded-full bg-primary-400" style={{width:`${progress}%`}}/></span>{phase==='pending'&&<span role="status" className="absolute inset-0 flex items-center justify-center bg-dark-950/80 text-[10px] text-dark-400">در حال ساخت شکل موج…</span>}</>}
    </div>;
}
