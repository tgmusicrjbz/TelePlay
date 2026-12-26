import { afterEach, expect, it, vi } from 'vitest';
import type { TelegramFile } from './api';

vi.mock('./connectivity',()=>({isEffectivelyOnline:()=>true}));
vi.mock('./api',()=>({api:{get:vi.fn()}}));

const piece=8*1024*1024;
const file={id:23,user_id:4,file_size:piece+3,file_unique_id:'u',file_name:'video',stream_url:'/api/stream/23'} as TelegramFile;
const options={silentProgress:true,skipManifest:true};
const stores=new Map<string,Map<number,unknown>>();
function fakeDatabase(){
    return {
        transaction(name:string){
            if(!stores.has(name))stores.set(name,new Map());
            const rows=stores.get(name)!;
            const tx={
                oncomplete:()=>{},
                objectStore:()=>{
                    const request=(result?:unknown)=>{
                        const req={result,onsuccess:()=>{}};
                        queueMicrotask(()=>{req.onsuccess();tx.oncomplete()});
                        return req;
                    };
                    return {
                        get:(id:number)=>request(rows.get(id)),
                        getAll:()=>request([...rows.values()]),
                        clear:()=>request(rows.clear()),
                        put:(item:{offset:number;id:number})=>request(rows.set(item.offset??item.id,item))
                    };
                }
            };
            return tx;
        }
    };
}

afterEach(()=>{
    localStorage.removeItem('user');
    stores.clear();
    vi.unstubAllGlobals();
    vi.resetModules();
});

it.each(['same','changed','other account','smaller'])('resumes a verified offline range after module reload (%s)',async mode=>{
    localStorage.setItem('user',JSON.stringify({id:4}));
    vi.stubGlobal('indexedDB',{open:()=>{
        const req={result:fakeDatabase(),onsuccess:()=>{}};
        queueMicrotask(()=>req.onsuccess());
        return req;
    }});
    const load=async()=>{
        const {saveFileOffline,getOfflineMedia}=await import('./offline');
        const {api}=await import('./api');
        return {saveFileOffline,getOfflineMedia,get:vi.mocked(api.get)};
    };
    const first=await load();
    const chunk=(offset:number,etag:string)=>({
        status:206,headers:{etag,'content-range':'bytes '+offset+'-'+(offset?piece+2:piece-1)+'/'+file.file_size},
        data:new Blob([new Uint8Array(offset?3:piece)])
    });
    first.get.mockResolvedValueOnce(chunk(0,'"one"')).mockRejectedValue(new Error('lost'));
    await expect(first.saveFileOffline(file,undefined,options)).rejects.toThrow('lost');
    expect(stores.get('partial-download')?.size).toBe(1);
    vi.resetModules();
    const next=await load();
    const calls:number[]=[];
    next.get.mockImplementation(async (_,config)=>{
        const offset=Number(String(config?.headers?.Range).split('=')[1].split('-')[0]);
        calls.push(offset);
        if(mode==='smaller'){
            if(offset)throw {response:{status:416}};
            return {status:206,headers:{etag:'"two"','content-range':'bytes 0-2/3'},data:new Blob(['abc'])};
        }
        return chunk(offset,mode==='changed'?'"two"':'"one"');
    });
    if(mode==='other account')localStorage.setItem('user',JSON.stringify({id:5}));
    await next.saveFileOffline(file,undefined,options);
    expect(calls).toEqual(mode==='same'?[piece]:mode==='changed'?[piece,0,piece]:mode==='smaller'?[piece,0]:[0,piece]);
    expect((await next.getOfflineMedia(file.id))?.blob.size).toBe(mode==='smaller'?3:file.file_size);
    expect(stores.get('partial-download')?.size).toBe(0);
});
