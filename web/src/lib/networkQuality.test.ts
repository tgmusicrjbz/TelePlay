import {afterEach,expect,it,vi} from 'vitest';
import {backupOrigin, constrainedNetwork, recordProbe, retryOrigin} from './networkQuality';

afterEach(()=>{vi.unstubAllGlobals(); recordProbe(0);});

it('reacts to poor measured latency even with a fast radio',()=>{
    vi.stubGlobal('navigator',{connection:{effectiveType:'4g'}});
    recordProbe(2050);
    expect(constrainedNetwork()).toBe(true);
    recordProbe(100);
    expect(constrainedNetwork()).toBe(false);
    vi.stubGlobal('navigator',{connection:{saveData:true}});
    expect(constrainedNetwork()).toBe(true);
});

it('restricts retries to exact production hosts and read paths',()=>{
    const origin='https://komod.rjbzmhd.ir';
    const direct='https://komod.up.railway.app';
    expect(backupOrigin(origin)).toBe('');
    vi.stubGlobal('location',{origin});
    expect(backupOrigin(origin,direct+'.example')).toBe('');
    expect(retryOrigin(origin+'/api','/files/bootstrap')).toBe(direct+'/api');
    for(const path of ['/auth/refresh','/admin','//other.test','/files/../admin','/files/upload']){
        expect(retryOrigin(origin+'/api',path)).toBe('');
    }
    expect(retryOrigin('https://custom.test/api','/files')).toBe('');
});
