import assert from 'node:assert/strict';
import {test} from 'node:test';
import worker from './komod-assets.mjs';

test('CDN only serves immutable public resources and never forwards credentials',async t=>{
    const host='https://komod-static.rjbzmhd.ir';
    const path='/assets/index-1234Abcd.js';
    const cache=new Map();
    globalThis.caches={default:{
        match:async key=>cache.get(key.url)?.clone(),
        put:async(key,value)=>cache.set(key.url,value),
    }};
    const pending=[];
    const run=(uri,opts)=>worker.fetch(new Request(host+uri,opts),{}, {waitUntil:promise=>pending.push(promise)});
    const upstream=t.mock.method(globalThis,'fetch',async(url,options)=>{
        assert.equal(url,'https://komod.up.railway.app'+path);
        assert.deepEqual(options.headers,{'accept-encoding':'identity'});
        return new Response('ok',{headers:{'content-type':'text/javascript','cache-control':'public, immutable'}});
    });
    for (const uri of ['/api/stream/1','/l/abc','/sw.js','/',path+'?token=x','/assets/a.js']) {
        assert.equal((await run(uri)).status,404);
    }
    assert.equal((await run(path,{method:'POST'})).status,404);
    assert.equal((await run(path,{headers:{authorization:'Bearer test'}})).status,404);
    assert.equal((await run('/.well-known/komod-assets')).status,204);
    assert.equal(upstream.mock.calls.length,0);
    assert.equal(await (await run(path,{headers:{cookie:'private'}})).text(),'ok');
    await Promise.all(pending);
    assert.equal(await (await run(path)).text(),'ok');
    assert.equal(upstream.mock.calls.length,1);
});
