import { api, Pack, Playlist, TelegramFile } from './api';
import { cachedCurrentUser } from './accounts';
import { publishLocalTransfer } from './transfers';
import { isEffectivelyOnline } from './connectivity';

const DB_NAME = 'komod-offline';
const DB_VERSION = 6;
const PARTS = 'partial-download';
interface Part { offset:number; key:string; etag:string; data:Blob; }
const clearParts = () => transaction(PARTS,'readwrite',s=>s.clear()).catch(()=>{});
const MEDIA_STORE = 'media';
const PLAYLIST_STORE = 'playlists';
const TEXT_STORE = 'texts';
const TEXT_OUTBOX_STORE = 'text-outbox';
const FOLDER_STORE = 'download-folders';
export const OFFLINE_CHANGED_EVENT = 'komod-offline-changed';
export const OFFLINE_PROGRESS_EVENT = 'komod-offline-progress';

export interface OfflineMedia { id: number; file: TelegramFile; blob: Blob; savedAt: string; folderId?: string | null; ownerUserId?: number; }
export interface OfflinePlaylist { id: number; name: string; description?: string | null; fileIds: number[]; totalCount: number; failedCount?: number; savedAt: string; folderId?: string | null; ownerUserId?: number; position?: number; }
export interface OfflineText { id: number; file: TelegramFile; content: string; savedAt: string; folderId?: string | null; ownerUserId?: number; }
export interface OfflineFolder { id: string; name: string; createdAt: string; ownerUserId?: number; }
export interface OfflineTextDraft { id: number; name: string; content: string; folderId: number | null; createdAt: string; ownerUserId?: number; }
export interface OfflineDownloadProgress { done: number; total: number; failed: number; currentName: string; loaded: number; size: number; }
export interface OfflineJobProgress extends OfflineDownloadProgress { id: string; kind: 'file' | 'playlist'; title: string; state: 'queued' | 'downloading' | 'paused' | 'cancelled' | 'done' | 'error'; }
export interface OfflineStorageEstimate { required: number; usage: number; quota: number; available: number; enough: boolean; persistent: boolean; }
let textOutboxSyncing = false;
type OfflineSaveOptions = {silentProgress?:boolean;skipManifest?:boolean};
type OfflineQueueJob = { owner?:number; file: TelegramFile; onProgress?: (loaded:number,total:number)=>void; options?: OfflineSaveOptions; resolve:()=>void; reject:(error:unknown)=>void };
const offlineQueue: OfflineQueueJob[] = [];
const offlinePromises = new Map<number, Promise<void>>();
const activeControllers = new Map<number, AbortController>();
const playlistControls = new Map<string, { paused: boolean; cancelled: boolean }>();
let activeOfflineJobs = 0;
let manifestTimer: number | undefined;
let databasePromise: Promise<IDBDatabase> | null = null;

export const offlineDeviceSyncEnabled = () => localStorage.getItem('komod-offline-device-sync') === '1';
export const setOfflineDeviceSyncEnabled = (enabled:boolean) => localStorage.setItem('komod-offline-device-sync', enabled ? '1' : '0');

function scheduleOfflineManifestSync() {
    if (!offlineDeviceSyncEnabled() || !isEffectivelyOnline()) return;
    if (manifestTimer) window.clearTimeout(manifestTimer);
    manifestTimer = window.setTimeout(() => { void pushOfflineManifest(); }, 700);
}

function emitProgress(progress: OfflineJobProgress) {
    const percent=progress.size>0?Math.min(100,progress.loaded/progress.size*100):progress.total?Math.min(100,progress.done/progress.total*100):0;
    publishLocalTransfer({id:progress.id,kind:'offline',title:progress.title,state:progress.state,percent,detail:progress.currentName});
    window.dispatchEvent(new CustomEvent<OfflineJobProgress>(OFFLINE_PROGRESS_EVENT, { detail: progress }));
}

function openDatabase(): Promise<IDBDatabase> {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(PARTS)) db.createObjectStore(PARTS, {keyPath:'offset'});
            if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE, { keyPath: 'id' });
            if (!db.objectStoreNames.contains(PLAYLIST_STORE)) db.createObjectStore(PLAYLIST_STORE, { keyPath: 'id' });
            if (!db.objectStoreNames.contains(TEXT_STORE)) db.createObjectStore(TEXT_STORE, { keyPath: 'id' });
            if (!db.objectStoreNames.contains(TEXT_OUTBOX_STORE)) db.createObjectStore(TEXT_OUTBOX_STORE, { keyPath: 'id' });
            if (!db.objectStoreNames.contains(FOLDER_STORE)) db.createObjectStore(FOLDER_STORE, { keyPath: 'id' });
            for(const name of [MEDIA_STORE,TEXT_STORE]){
                const store=request.transaction!.objectStore(name);
                if(!store.indexNames.contains('owner'))store.createIndex('owner','ownerUserId');
                if(!store.indexNames.contains('fileOwner'))store.createIndex('fileOwner','file.user_id');
            }
        };
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => {
                db.close();
                databasePromise = null;
            };
            db.onclose = () => { databasePromise = null; };
            resolve(db);
        };
        request.onerror = () => {
            databasePromise = null;
            reject(request.error || new Error('باز کردن حافظه آفلاین انجام نشد'));
        };
    });
    return databasePromise;
}

async function transaction<T>(storeName: string, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const request = action(tx.objectStore(storeName));
        let result!: T;
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => reject(request.error || new Error('عملیات حافظه آفلاین انجام نشد'));
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || new Error('عملیات حافظه آفلاین انجام نشد'));
        tx.onabort = () => reject(tx.error || new Error('عملیات حافظه آفلاین لغو شد'));
    });
}

const activeUserId = () => cachedCurrentUser()?.id;

export async function estimateOfflineStorage(required = 0): Promise<OfflineStorageEstimate> {
    const estimate = await navigator.storage?.estimate?.();
    const usage = Number(estimate?.usage || 0);
    const quota = Number(estimate?.quota || 0);
    const available = quota > 0 ? Math.max(0, quota - usage) : Number.POSITIVE_INFINITY;
    let persistent = false;
    try { persistent = Boolean(await navigator.storage?.persisted?.()); } catch { /* unsupported browser */ }
    return { required: Math.max(0, required), usage, quota, available, enough: !Number.isFinite(available) || available >= required, persistent };
}
export async function requestOfflineStoragePersistence(): Promise<boolean> {
    try {
        if (await navigator.storage?.persisted?.()) return true;
        return Boolean(await navigator.storage?.persist?.());
    } catch {
        return false;
    }
}
const belongsToActiveUser = (record: {ownerUserId?:number;file?:TelegramFile}) => {
    const userId=activeUserId();
    return Boolean(userId && (record.ownerUserId===userId || record.file?.user_id===userId));
};
export const listOfflineMedia = async () => (await transaction<OfflineMedia[]>(MEDIA_STORE, 'readonly', store => store.getAll())).filter(belongsToActiveUser);
export const getOfflineMedia = async (id: number) => { const record=await transaction<OfflineMedia | undefined>(MEDIA_STORE, 'readonly', store => store.get(id)); return record&&belongsToActiveUser(record)?record:undefined; };
export const listOfflinePlaylists = async (knownMedia?: OfflineMedia[]) => {
    const records=await transaction<OfflinePlaylist[]>(PLAYLIST_STORE,'readonly',store=>store.getAll());
    const media=knownMedia??await listOfflineMedia(); const ownedIds=new Set(media.map(item=>item.id)); const userId=activeUserId();
    return records.filter(item=>item.ownerUserId===userId || (!item.ownerUserId&&item.fileIds.some(id=>ownedIds.has(id))));
};
export const getOfflineText = async (id: number) => { const record=await transaction<OfflineText | undefined>(TEXT_STORE,'readonly',store=>store.get(id)); return record&&belongsToActiveUser(record)?record:undefined; };
export const listOfflineTexts = async () => (await transaction<OfflineText[]>(TEXT_STORE,'readonly',store=>store.getAll())).filter(belongsToActiveUser);
export const listOfflineTextDrafts = async () => (await transaction<OfflineTextDraft[]>(TEXT_OUTBOX_STORE,'readonly',store=>store.getAll())).filter(item=>item.ownerUserId===activeUserId());
export const listOfflineFolders = async () => (await transaction<OfflineFolder[]>(FOLDER_STORE,'readonly',store=>store.getAll())).filter(item=>item.ownerUserId===activeUserId());

export async function createOfflineFolder(name: string): Promise<OfflineFolder> {
    const cleanName = name.trim().slice(0, 80);
    if (!cleanName) throw new Error('نام کشو را وارد کن.');
    const folder: OfflineFolder = { id: crypto.randomUUID(), name: cleanName, createdAt: new Date().toISOString(), ownerUserId: activeUserId() };
    await transaction<IDBValidKey>(FOLDER_STORE, 'readwrite', store => store.put(folder));
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
    return folder;
}

export async function renameOfflineFolder(id: string, name: string): Promise<OfflineFolder> {
    const cleanName=name.trim().slice(0,80);
    if(!cleanName)throw new Error('نام کشو را وارد کن.');
    const current=await transaction<OfflineFolder|undefined>(FOLDER_STORE,'readonly',store=>store.get(id));
    if(!current)throw new Error('کشو دانلود پیدا نشد.');
    const next={...current,name:cleanName};
    await transaction<IDBValidKey>(FOLDER_STORE,'readwrite',store=>store.put(next));
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
    return next;
}

export async function assignOfflineFolder(kind: 'media'|'text'|'playlist', id: number, folderId: string | null): Promise<void> {
    const storeName = kind === 'media' ? MEDIA_STORE : kind === 'text' ? TEXT_STORE : PLAYLIST_STORE;
    const record = await transaction<any>(storeName, 'readonly', store => store.get(id));
    if (!record) throw new Error('مورد آفلاین پیدا نشد.');
    await transaction<IDBValidKey>(storeName, 'readwrite', store => store.put({ ...record, folderId }));
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
}

export async function removeOfflineFolder(id: string): Promise<void> {
    for (const storeName of [MEDIA_STORE, TEXT_STORE, PLAYLIST_STORE]) {
        const records = await transaction<any[]>(storeName, 'readonly', store => store.getAll());
        for (const record of records.filter(item => item.folderId === id)) {
            await transaction<IDBValidKey>(storeName, 'readwrite', store => store.put({ ...record, folderId: null }));
        }
    }
    await transaction<undefined>(FOLDER_STORE, 'readwrite', store => store.delete(id) as IDBRequest<undefined>);
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
}

async function performFileOffline(owner:number|undefined, file: TelegramFile, onProgress?: (loaded: number, total: number) => void, options?: OfflineSaveOptions): Promise<void> {
    if(owner!==activeUserId()) throw new DOMException("Account changed","AbortError");
    if (!isEffectivelyOnline()) throw new Error('برای ذخیره اولیه باید آنلاین باشی.');
    const jobId = `file-${file.id}`;
    if (!options?.silentProgress) emitProgress({ id: jobId, kind: 'file', title: file.file_name, state: 'downloading', done: 0, total: 1, failed: 0, currentName: file.file_name, loaded: 0, size: file.file_size });
    await navigator.storage?.persist?.();
    const controller = new AbortController();
    activeControllers.set(file.id, controller);
    let stallTimer=0, stalled=false;
    const pieceSize=8*1024*1024;
    const key=owner && file.file_size>pieceSize ? JSON.stringify([owner,file.id,file.file_unique_id,file.file_size]) : '';
    const checkOwner=()=>{
        if(owner!==activeUserId())controller.abort();
        if(controller.signal.aborted)throw new DOMException("Cancelled","AbortError");
    };
    const resetStallTimer=()=>{
        window.clearTimeout(stallTimer);
        stallTimer=window.setTimeout(()=>{stalled=true;controller.abort()},120_000);
    };
    try {
        if (await getOfflineMedia(file.id)) {
            onProgress?.(file.file_size, file.file_size);
            if (!options?.silentProgress) emitProgress({ id: jobId, kind: 'file', title: file.file_name, state: 'done', done: 1, total: 1, failed: 0, currentName: file.file_name, loaded: file.file_size, size: file.file_size });
            return;
        }
        const source = file.stream_url.replace(/^\/api/, '');
        // Keep only the last large transfer. Validate every piece, including the
        // next server response, before joining across restarts or browser tabs.
        const parts: Blob[]=[];
        let offset=0, total=file.file_size||0, retries=0, etag='', restarted=false;
        if(key){
            const saved=await transaction<Part[]>(PARTS,'readonly',s=>s.getAll()).catch(()=>[]);
            for(const part of saved){
                if(part.key!==key || part.offset!==offset || !part.data.size || !part.etag ||
                    (etag && etag!==part.etag) || offset+part.data.size>=total) break;
                etag=part.etag;
                parts.push(part.data);
                offset+=part.data.size;
            }
            if(parts.length!==saved.length)await clearParts();
        }
        const storage = await estimateOfflineStorage(Math.ceil((total-offset)*1.05));
        if (!storage.enough) throw new Error('فضای آزاد این دستگاه برای ذخیره این فایل کافی نیست.');
        do {
            checkOwner();
            const ranged=total>pieceSize;
            resetStallTimer();
            try {
                const response = await api.get<Blob>(source, {
                    params: { offline: 1 },
                    responseType:'blob', timeout:0, signal:controller.signal,
                    headers:ranged?{Range:`bytes=${offset}-${Math.min(total,offset+pieceSize)-1}`}:undefined,
                    onDownloadProgress:event=>{
                        resetStallTimer();
                        const loaded=offset+event.loaded, size=total||event.total||0;
                        onProgress?.(loaded,size);
                        if(!options?.silentProgress)emitProgress({id:jobId,kind:'file',title:file.file_name,state:'downloading',done:0,total:1,failed:0,currentName:file.file_name,loaded,size});
                    },
                });
                window.clearTimeout(stallTimer);
                checkOwner();
                if(response.status!==206){
                    parts.splice(0,parts.length,response.data);
                    break;
                }
                const range=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(response.headers['content-range']||''));
                const tag=String(response.headers.etag||'');
                if(offset && etag && tag!==etag){
                    if(restarted)throw new Error('فایل تغییر کرد.');
                    restarted=true;
                    offset=parts.length=0;
                    etag='';
                    await clearParts();
                    continue;
                }
                if(!range || !response.data.size || +range[1]!==offset || +range[2]+1!==offset+response.data.size || +range[2]>=+range[3])
                    throw new Error('بخش دریافتی فایل معتبر نیست.');
                total=Number(range[3]);
                if(!offset && /^".+"$/.test(tag))etag=tag;
                if(key && etag && total===file.file_size && offset+response.data.size<total){
                    await transaction(PARTS,'readwrite',s=>s.put({offset,key,etag,data:response.data} satisfies Part))
                        .catch(clearParts);
                }
                parts.push(response.data);
                offset+=response.data.size;
                retries=0;
            } catch(error){
                if(offset && !restarted && (error as {response?:{status:number}})?.response?.status===416){
                    restarted=true;
                    offset=parts.length=0;
                    etag='';
                    await clearParts();
                    continue;
                }
                if(controller.signal.aborted || !ranged || retries++>=1)throw error;
            } finally {window.clearTimeout(stallTimer)}
        } while(offset<total);
        if(key)await clearParts();
        checkOwner();
        const blob=parts.length===1?parts[0]:new Blob(parts,{type:parts[0]?.type||file.mime_type||''});
        if (!blob.size) throw new Error('فایل خالی دریافت شد.');
        await transaction<IDBValidKey>(MEDIA_STORE, 'readwrite', store => store.put({ id: file.id, file, blob, savedAt: new Date().toISOString(), ownerUserId: owner } satisfies OfflineMedia));
        window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
        if (!options?.skipManifest) scheduleOfflineManifestSync();
        if (!options?.silentProgress) emitProgress({ id: jobId, kind: 'file', title: file.file_name, state: 'done', done: 1, total: 1, failed: 0, currentName: file.file_name, loaded: blob.size, size: blob.size });
    } catch (error) {
        const cancelled = controller.signal.aborted && !stalled;
        if(key && cancelled)await clearParts();
        if (!options?.silentProgress) emitProgress({ id: jobId, kind: 'file', title: file.file_name, state: cancelled ? 'cancelled' : 'error', done: 0, total: 1, failed: cancelled ? 0 : 1, currentName: file.file_name, loaded: 0, size: file.file_size });
        throw error;
    } finally { window.clearTimeout(stallTimer); activeControllers.delete(file.id); }
}

export function cancelOfflineJob(jobId: string): void {
    if (jobId.startsWith('playlist-')) {
        const control = playlistControls.get(jobId); if (control) control.cancelled = true;
        return;
    }
    const fileId = Number(jobId.replace('file-', ''));
    const queuedIndex = offlineQueue.findIndex(job => job.file.id === fileId);
    if (queuedIndex >= 0) {
        const [job] = offlineQueue.splice(queuedIndex, 1);
        offlinePromises.delete(fileId);
        job.reject(new DOMException('دانلود لغو شد', 'AbortError'));
        emitProgress({id:jobId,kind:'file',title:job.file.file_name,state:'cancelled',done:0,total:1,failed:0,currentName:job.file.file_name,loaded:0,size:job.file.file_size});
    } else activeControllers.get(fileId)?.abort();
}

export function toggleOfflineJobPause(jobId: string): void {
    const control = playlistControls.get(jobId);
    if (control) control.paused = !control.paused;
}

export function moveQueuedOfflineJob(jobId:string,direction:-1|1):void {
    if(!jobId.startsWith('file-'))return;
    const fileId=Number(jobId.slice(5));
    const index=offlineQueue.findIndex(job=>job.file.id===fileId);
    const target=index+direction;
    if(index<0||target<0||target>=offlineQueue.length)return;
    [offlineQueue[index],offlineQueue[target]]=[offlineQueue[target],offlineQueue[index]];
    offlineQueue.forEach(job=>emitProgress({id:`file-${job.file.id}`,kind:'file',title:job.file.file_name,state:'queued',done:0,total:1,failed:0,currentName:'در صف ذخیره‌سازی',loaded:0,size:job.file.file_size}));
}

function pumpOfflineQueue() {
    // Keep one transfer active at a time. Telegram-backed streams are long lived
    // and parallel requests make both the UI and constrained Railway instances
    // less responsive. Users can still enqueue as many files as they want.
    while (activeOfflineJobs < 1 && offlineQueue.length) {
        const job = offlineQueue.shift()!;
        activeOfflineJobs += 1;
        void performFileOffline(job.owner,job.file, job.onProgress, job.options).then(job.resolve, job.reject).finally(() => {
            activeOfflineJobs -= 1;
            offlinePromises.delete(job.file.id);
            pumpOfflineQueue();
        });
    }
}

/** Queue downloads globally; requests are processed one at a time. */
export function saveFileOffline(file: TelegramFile, onProgress?: (loaded: number, total: number) => void, options?: OfflineSaveOptions): Promise<void> {
    const existing = offlinePromises.get(file.id);
    if (existing) return existing;
    const promise = new Promise<void>((resolve, reject) => {
        offlineQueue.push({ owner:activeUserId(), file, onProgress, options, resolve, reject });
        if (!options?.silentProgress) emitProgress({ id: `file-${file.id}`, kind: 'file', title: file.file_name, state: 'queued', done: 0, total: 1, failed: 0, currentName: 'در صف ذخیره‌سازی', loaded: 0, size: file.file_size });
        pumpOfflineQueue();
    });
    offlinePromises.set(file.id, promise);
    return promise;
}

export async function savePlaylistOffline(playlist: Playlist, onProgress?: (progress: OfflineDownloadProgress) => void, selectedFileIds?: number[]): Promise<OfflinePlaylist> {
    const selected = selectedFileIds ? new Set(selectedFileIds) : null;
    const playable = playlist.items.map(item => item.file).filter(file => (file.file_type === 'audio' || file.file_type === 'video') && (!selected || selected.has(file.id)));
    if (!playable.length) throw new Error('این پلی‌لیست فایل صوتی یا ویدیویی قابل دانلود ندارد.');
    const jobId = `playlist-${playlist.id}`;
    const control = { paused: false, cancelled: false };
    playlistControls.set(jobId, control);
    const totalSize = playable.reduce((sum, file) => sum + (file.file_size || 0), 0);
    const loadedByFile = new Map<number, number>();
    let cursor = 0; let done = 0; let failed = 0; const savedIds: number[] = [];
    const report = (currentName: string) => {
        const progress = { done, total: playable.length, failed, currentName, loaded: [...loadedByFile.values()].reduce((sum, value) => sum + value, 0), size: totalSize };
        onProgress?.(progress);
        emitProgress({ id: jobId, kind: 'playlist', title: playlist.name, state: 'downloading', ...progress });
    };
    report('در حال آماده‌سازی…');
    const worker = async () => {
        while (cursor < playable.length) {
            while (control.paused && !control.cancelled) {
                emitProgress({ id: jobId, kind: 'playlist', title: playlist.name, state: 'paused', done, total: playable.length, failed, currentName: 'دانلود موقتاً متوقف شده', loaded: [...loadedByFile.values()].reduce((sum, value) => sum + value, 0), size: totalSize });
                await new Promise(resolve => window.setTimeout(resolve, 250));
            }
            if (control.cancelled) break;
            const file = playable[cursor++];
            report(file.file_name);
            let saved = false;
            try {
                await saveFileOffline(file, loaded => { loadedByFile.set(file.id, loaded); report(file.file_name); }, { silentProgress: true });
                savedIds.push(file.id);
                saved = true;
            } catch { failed += 1; }
            done += 1;
            if (saved) loadedByFile.set(file.id, file.file_size || loadedByFile.get(file.id) || 0);
            report(file.file_name);
        }
    };
    await worker();
    if (control.cancelled) {
        playlistControls.delete(jobId);
        emitProgress({ id: jobId, kind: 'playlist', title: playlist.name, state: 'cancelled', done, total: playable.length, failed, currentName: '', loaded: [...loadedByFile.values()].reduce((sum, value) => sum + value, 0), size: totalSize });
        throw new DOMException('دانلود پلی‌لیست لغو شد', 'AbortError');
    }
    if (!savedIds.length) {
        emitProgress({ id: jobId, kind: 'playlist', title: playlist.name, state: 'error', done, total: playable.length, failed, currentName: '', loaded: 0, size: totalSize });
        throw new Error('هیچ‌کدام از فایل‌های پلی‌لیست دانلود نشدند؛ اتصال ربات به کانال ذخیره‌سازی را بررسی کن.');
    }
    const previous = (await listOfflinePlaylists()).find(item => item.id === playlist.id);
    const record: OfflinePlaylist = { id: playlist.id, name: playlist.name, description: playlist.description, fileIds: savedIds, totalCount: playable.length, failedCount: failed, savedAt: new Date().toISOString(), folderId: previous?.folderId || null, ownerUserId: activeUserId(), position: previous?.position };
    await transaction<IDBValidKey>(PLAYLIST_STORE, 'readwrite', store => store.put(record));
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
    emitProgress({ id: jobId, kind: 'playlist', title: playlist.name, state: 'done', done, total: playable.length, failed, currentName: '', loaded: [...loadedByFile.values()].reduce((sum, value) => sum + value, 0), size: totalSize });
    playlistControls.delete(jobId);
    return record;
}

/** Save every member of a mixed-media pack and keep the results together. */
export async function savePackOffline(pack: Pack, onProgress?: (progress: OfflineDownloadProgress) => void): Promise<OfflineFolder> {
    const files = pack.items.map(item => item.file);
    if (!files.length) throw new Error('این جعبه خالی است.');
    const jobId = `playlist-pack-${pack.id}`;
    const control = { paused: false, cancelled: false };
    playlistControls.set(jobId, control);
    const totalSize = files.reduce((sum, file) => sum + (file.file_size || 0), 0);
    const loadedByFile = new Map<number, number>();
    let done = 0; let failed = 0;
    const report = (currentName: string, state: OfflineJobProgress['state'] = 'downloading') => {
        const progress = { done, total: files.length, failed, currentName, loaded: [...loadedByFile.values()].reduce((sum, value) => sum + value, 0), size: totalSize };
        onProgress?.(progress);
        emitProgress({ id: jobId, kind: 'playlist', title: pack.name, state, ...progress });
    };
    const folderName = `جعبه · ${pack.name}`.slice(0, 80);
    const existingFolder = (await listOfflineFolders()).find(folder => folder.name === folderName);
    const folder = existingFolder || await createOfflineFolder(folderName);
    try {
        for (const file of files) {
            while (control.paused && !control.cancelled) {
                report('ذخیره جعبه موقتاً متوقف شده', 'paused');
                await new Promise(resolve => window.setTimeout(resolve, 250));
            }
            if (control.cancelled) throw new DOMException('ذخیره جعبه لغو شد', 'AbortError');
            report(file.file_name);
            try {
                await saveFileOffline(file, loaded => { loadedByFile.set(file.id, loaded); report(file.file_name); }, { silentProgress: true });
                await assignOfflineFolder('media', file.id, folder.id);
                loadedByFile.set(file.id, file.file_size || loadedByFile.get(file.id) || 0);
            } catch (error) {
                if (control.cancelled || (error instanceof DOMException && error.name === 'AbortError')) throw error;
                failed += 1;
            }
            done += 1;
        }
        if (done === failed) throw new Error('هیچ‌کدام از فایل‌های جعبه ذخیره نشدند.');
        report('', 'done');
        return folder;
    } catch (error) {
        report('', error instanceof DOMException && error.name === 'AbortError' ? 'cancelled' : 'error');
        throw error;
    } finally {
        playlistControls.delete(jobId);
    }
}

export async function createOfflinePlaylist(name:string,fileIds:number[]=[],description=''):Promise<OfflinePlaylist>{
    const clean=name.trim().slice(0,120);if(!clean)throw new Error('نام پلی‌لیست را وارد کن.');
    const mediaIds=new Set((await listOfflineMedia()).map(item=>item.id));
    const ids=fileIds.filter((id,index)=>mediaIds.has(id)&&fileIds.indexOf(id)===index);
    const existing=await listOfflinePlaylists();
    const record:OfflinePlaylist={id:-Date.now(),name:clean,description:description.trim()||null,fileIds:ids,totalCount:ids.length,failedCount:0,savedAt:new Date().toISOString(),ownerUserId:activeUserId(),position:existing.length};
    await transaction<IDBValidKey>(PLAYLIST_STORE,'readwrite',store=>store.put(record));window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));return record;
}

export async function updateOfflinePlaylist(id:number,changes:{name?:string;description?:string;fileIds?:number[]}):Promise<OfflinePlaylist>{
    const current=await transaction<OfflinePlaylist|undefined>(PLAYLIST_STORE,'readonly',store=>store.get(id));
    if(!current||current.ownerUserId!==activeUserId())throw new Error('پلی‌لیست آفلاین پیدا نشد.');
    let fileIds=current.fileIds;
    if(changes.fileIds){const mediaIds=new Set((await listOfflineMedia()).map(item=>item.id));fileIds=changes.fileIds.filter((value,index)=>mediaIds.has(value)&&changes.fileIds!.indexOf(value)===index)}
    const next:OfflinePlaylist={...current,name:changes.name?.trim().slice(0,120)||current.name,description:changes.description===undefined?current.description:changes.description.trim()||null,fileIds,totalCount:fileIds.length,savedAt:new Date().toISOString()};
    await transaction<IDBValidKey>(PLAYLIST_STORE,'readwrite',store=>store.put(next));window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));return next;
}

export async function reorderOfflinePlaylists(ids:number[]):Promise<void>{
    const playlists=await listOfflinePlaylists();
    const byId=new Map(playlists.map(item=>[item.id,item]));
    for(const [position,id] of ids.entries()){
        const item=byId.get(id);if(!item)continue;
        await transaction<IDBValidKey>(PLAYLIST_STORE,'readwrite',store=>store.put({...item,position}));
    }
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
}

export async function offlinePlaylistFiles(playlist: OfflinePlaylist): Promise<TelegramFile[]> {
    const records = await Promise.all(playlist.fileIds.map(getOfflineMedia));
    return Promise.all(records.filter((item): item is OfflineMedia => Boolean(item)).map(offlinePlaybackFile));
}

export async function removeOfflinePlaylist(id: number): Promise<void> {
    await transaction<undefined>(PLAYLIST_STORE, 'readwrite', store => store.delete(id) as IDBRequest<undefined>);
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
}

export async function removeOfflineMedia(id: number): Promise<void> {
    await transaction<undefined>(MEDIA_STORE, 'readwrite', store => store.delete(id) as IDBRequest<undefined>);
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
    scheduleOfflineManifestSync();
}

export async function removeOfflineText(id: number): Promise<void> {
    await transaction<undefined>(TEXT_STORE, 'readwrite', store => store.delete(id) as IDBRequest<undefined>);
    if (id < 0) await transaction<undefined>(TEXT_OUTBOX_STORE, 'readwrite', store => store.delete(id) as IDBRequest<undefined>);
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
    scheduleOfflineManifestSync();
}

export async function removeOfflineSelection(selection: { playlistIds?: number[]; mediaIds?: number[]; textIds?: number[] }): Promise<void> {
    const playlistIds = [...new Set(selection.playlistIds || [])];
    const mediaIds = [...new Set(selection.mediaIds || [])];
    const textIds = [...new Set(selection.textIds || [])];
    const stores: string[] = [];
    if (playlistIds.length) stores.push(PLAYLIST_STORE);
    if (mediaIds.length) stores.push(MEDIA_STORE);
    if (textIds.length) stores.push(TEXT_STORE);
    if (textIds.some(id => id < 0)) stores.push(TEXT_OUTBOX_STORE);
    if (!stores.length) return;
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(stores, 'readwrite');
        if (playlistIds.length) playlistIds.forEach(id => tx.objectStore(PLAYLIST_STORE).delete(id));
        if (mediaIds.length) mediaIds.forEach(id => tx.objectStore(MEDIA_STORE).delete(id));
        if (textIds.length) textIds.forEach(id => tx.objectStore(TEXT_STORE).delete(id));
        if (textIds.some(id => id < 0)) textIds.filter(id => id < 0).forEach(id => tx.objectStore(TEXT_OUTBOX_STORE).delete(id));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('پاک‌سازی حافظه آفلاین انجام نشد'));
        tx.onabort = () => reject(tx.error || new Error('پاک‌سازی حافظه آفلاین لغو شد'));
    });
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
    if (mediaIds.length || textIds.length) scheduleOfflineManifestSync();
}

export async function offlinePlaybackFile(record: OfflineMedia): Promise<TelegramFile> {
    return { ...record.file, offlineBlob: record.blob };
}

export async function cacheTextFile(file: TelegramFile, content?: string): Promise<void> {
    const text = content ?? (await api.get<{ content: string }>(`/files/${file.id}/text`)).data.content;
    await transaction<IDBValidKey>(TEXT_STORE, 'readwrite', store => store.put({ id: file.id, file, content: text, savedAt: new Date().toISOString(), ownerUserId: activeUserId() } satisfies OfflineText));
    scheduleOfflineManifestSync();
}

async function offlineIds() {
    const owner=activeUserId();
    if(!owner)return [];
    const keys=await Promise.all([MEDIA_STORE,TEXT_STORE].flatMap(name=>
        ['owner','fileOwner'].map(index=>transaction<IDBValidKey[]>(name,'readonly',store=>store.index(index).getAllKeys(owner)))));
    return [...new Set(keys.flat().filter((key):key is number=>typeof key==='number' && key>0))];
}

export async function pushOfflineManifest(): Promise<number> {
    if (!isEffectivelyOnline()) return 0;
    const fileIds=await offlineIds();
    await api.put('/files/offline-manifest',{file_ids:fileIds});
    return fileIds.length;
}

export async function pullOfflineManifest(onProgress?: (done:number,total:number)=>void): Promise<{downloaded:number;failed:number}> {
    if (!isEffectivelyOnline()) throw new Error('برای همگام‌سازی باید آنلاین باشی.');
    const {data}=await api.get<{files:TelegramFile[]}>('/files/offline-manifest');
    const existing=new Set(await offlineIds());
    const missing=(data.files||[]).filter(file=>!existing.has(file.id));
    let downloaded=0,failed=0;
    for(const file of missing){
        try{
            if(file.file_type==='text')await cacheTextFile(file);
            else await saveFileOffline(file,undefined,{skipManifest:true});
            downloaded+=1;
        }catch{failed+=1}
        onProgress?.(downloaded+failed,missing.length);
    }
    return {downloaded,failed};
}

export async function queueOfflineText(name: string, content: string, folderId: number | null): Promise<OfflineTextDraft> {
    const id = -Date.now();
    const createdAt = new Date().toISOString();
    const draft: OfflineTextDraft = { id, name, content, folderId, createdAt, ownerUserId: activeUserId() };
    const file: TelegramFile = {
        id, user_id: activeUserId() || 0, folder_id: folderId, file_id: `offline-${Math.abs(id)}`, file_unique_id: `offline-${Math.abs(id)}`,
        file_name: name, description: 'در انتظار همگام‌سازی', file_size: new Blob([content]).size,
        mime_type: 'text/markdown', file_type: 'text', duration: null, width: null, height: null,
        created_at: createdAt, updated_at: createdAt, stream_url: '', thumbnail_url: null,
    };
    await transaction<IDBValidKey>(TEXT_OUTBOX_STORE, 'readwrite', store => store.put(draft));
    await transaction<IDBValidKey>(TEXT_STORE, 'readwrite', store => store.put({ id, file, content, savedAt: createdAt, ownerUserId: activeUserId() } satisfies OfflineText));
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
    return draft;
}

export async function updateOfflineTextDraft(id: number, content: string): Promise<void> {
    const draft = (await listOfflineTextDrafts()).find(item => item.id === id);
    const cached = await getOfflineText(id);
    if (!draft || !cached) throw new Error('یادداشت آفلاین پیدا نشد.');
    await transaction<IDBValidKey>(TEXT_OUTBOX_STORE, 'readwrite', store => store.put({ ...draft, content }));
    await transaction<IDBValidKey>(TEXT_STORE, 'readwrite', store => store.put({ ...cached, content, file: { ...cached.file, file_size: new Blob([content]).size, updated_at: new Date().toISOString() } } satisfies OfflineText));
    window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
}

export async function syncOfflineTextOutbox(): Promise<{ synced: number; failed: number }> {
    if (!isEffectivelyOnline()) return { synced: 0, failed: 0 };
    if (textOutboxSyncing) return { synced: 0, failed: 0 };
    textOutboxSyncing = true;
    try {
    const drafts = (await listOfflineTextDrafts()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    let synced = 0; let failed = 0;
    for (const draft of drafts) {
        try {
            const form = new FormData();
            form.append('upload', new File([draft.content], draft.name, { type: 'text/markdown;charset=utf-8' }), draft.name);
            if (draft.folderId !== null) form.append('folder_id', String(draft.folderId));
            const { data: file } = await api.post<TelegramFile>('/files/upload', form);
            await transaction<IDBValidKey>(TEXT_STORE, 'readwrite', store => store.put({ id: file.id, file, content: draft.content, savedAt: new Date().toISOString(), ownerUserId: activeUserId() } satisfies OfflineText));
            await transaction<undefined>(TEXT_STORE, 'readwrite', store => store.delete(draft.id) as IDBRequest<undefined>);
            await transaction<undefined>(TEXT_OUTBOX_STORE, 'readwrite', store => store.delete(draft.id) as IDBRequest<undefined>);
            synced += 1;
        } catch { failed += 1; }
    }
    if (synced) window.dispatchEvent(new Event(OFFLINE_CHANGED_EVENT));
    return { synced, failed };
    } finally { textOutboxSyncing = false; }
}

export async function cacheAllTextNotes(): Promise<void> {
    if (!isEffectivelyOnline()) return;
    const cached = new Map((await listOfflineTexts()).map(item => [item.id, item.file.updated_at]));
    let page = 1;
    let afterId:number|undefined;
    while (page <= 20) {
        const { data } = await api.get<{ files: TelegramFile[]; total: number; per_page: number }>('/files', { params: { file_type: 'text', page, per_page: 100, after_id:afterId } });
        if (!data.files.length) break;
        afterId=data.files[data.files.length-1].id;
        const changed = data.files.filter(file => cached.get(file.id) !== file.updated_at);
        let cursor = 0;
        await Promise.all(Array.from({ length: Math.min(3, changed.length) }, async () => {
            while (cursor < changed.length && isEffectivelyOnline()) {
                const file = changed[cursor++];
                await cacheTextFile(file).catch(() => undefined);
            }
        }));
        if (page * data.per_page >= data.total) break;
        page += 1;
    }
}
