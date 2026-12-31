import { expect, it } from 'vitest';
import { alignWithTranscript } from './alignTranscript';

it('reuses exact, ordered timings and preserves original spelling and line breaks',()=>{
    const words='یک تست!\n\nسطر دوم';
    expect(alignWithTranscript(words,'[00:04.00]يك تست\n[00:12.50]سطر دوم',21))
        .toBe('[00:04.00]یک تست!\n\n[00:12.50]سطر دوم');
    expect(alignWithTranscript(words,'[00:04]یک\n[00:06]تست\n[00:12]سطر دوم',21))
        .toBe('[00:04.00]یک تست!\n\n[00:12.00]سطر دوم');
    expect(alignWithTranscript('یک\nتست\nسطر دوم','[00:04]یک تست\n[00:12]سطر دوم',21))
        .toBe('یک\nتست\nسطر دوم');
    for(const bad of ['[00:03]یک تست\n[00:01]سطر دوم','[00:02]یک تست\n[00:35]سطر دوم',
        '[00:01]یک تست\n[00:05]سطر دیگر','[00:02]یک تست']){
        expect(alignWithTranscript(words,bad,21)).toBe(words);
    }
});
