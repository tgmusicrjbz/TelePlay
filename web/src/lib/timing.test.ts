import { afterEach, expect, it, vi } from 'vitest';

afterEach(()=>{
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
});

it('keeps only the latest timing per operation until the next request',async()=>{
    vi.spyOn(Math,'random').mockReturnValue(0);
    vi.spyOn(performance,'now').mockReturnValue(70000);
    const {recordTime,takeTimings}=await import('./timing');
    recordTime('library',69000);
    recordTime('library',69900);
    recordTime('search',0);
    recordTime('play',69800);
    expect(takeTimings()).toBe('library=100,play=200');
    expect(takeTimings()).toBeUndefined();
});

it('respects Do Not Track even if the session would be sampled',async()=>{
    vi.stubGlobal('navigator',{doNotTrack:'1'});
    vi.spyOn(Math,'random').mockReturnValue(0);
    const {recordTime,takeTimings}=await import('./timing');
    recordTime('search',performance.now()-256);
    expect(takeTimings()).toBeUndefined();
});
