import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import path from 'node:path';
import vm from 'node:vm';

const origin = 'https://komod.test';
const dist = path.resolve(process.cwd(), 'dist');
const source = await readFile(path.join(dist, 'sw.js'), 'utf8');
const listeners = new Map();
let networkOnline = true;

const requestUrl = input => new URL(typeof input === 'string' ? input : input.url, origin).toString();
class ServiceWorkerRequest extends Request {
    constructor(input, init) {
        super(requestUrl(input), init);
    }
}

class MemoryCache {
    records = new Map();
    async match(input) {
        const response = this.records.get(requestUrl(input));
        return response?.clone();
    }
    async put(input, response) {
        this.records.set(requestUrl(input), response.clone());
    }
    async add(input) {
        const response = await mockFetch(input);
        if (!response.ok) throw new Error(`Unable to cache ${requestUrl(input)}`);
        await this.put(input, response);
    }
    async addAll(inputs) {
        const responses = await Promise.all(inputs.map(input => mockFetch(input)));
        if (responses.some(response => !response.ok)) throw new Error('Atomic cache fill failed');
        await Promise.all(inputs.map((input, index) => this.put(input, responses[index])));
    }
    async keys() {
        return [...this.records.keys()].map(url => new ServiceWorkerRequest(url));
    }
    async delete(input) {
        return this.records.delete(requestUrl(input));
    }
}

const stores = new Map();
const cacheStorage = {
    async open(name) {
        if (!stores.has(name)) stores.set(name, new MemoryCache());
        return stores.get(name);
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(input) {
        for (const cache of stores.values()) {
            const response = await cache.match(input);
            if (response) return response;
        }
    },
};

async function mockFetch(input) {
    if (!networkOnline) throw new TypeError('Network unavailable');
    const url = new URL(requestUrl(input));
    const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    try {
        const body = await readFile(path.join(dist, relative));
        const type = relative.endsWith('.html') ? 'text/html; charset=utf-8'
            : relative.endsWith('.js') ? 'text/javascript; charset=utf-8'
                : relative.endsWith('.css') ? 'text/css; charset=utf-8'
                    : 'application/octet-stream';
        return new Response(body, { status: 200, headers: { 'Content-Type': type } });
    } catch {
        return new Response('missing', { status: 404 });
    }
}

const context = vm.createContext({
    AbortController,
    Headers,
    btoa,
    crypto: webcrypto,
    Request: ServiceWorkerRequest,
    Response,
    URL,
    URLSearchParams,
    caches: cacheStorage,
    clearTimeout,
    console,
    fetch: mockFetch,
    setTimeout,
    self: {
        location: new URL(origin),
        clients: { claim: async () => undefined },
        skipWaiting: async () => undefined,
        addEventListener(type, listener) { listeners.set(type, listener); },
    },
});
vm.runInContext(source, context, { filename: 'dist/sw.js' });

const runExtendableEvent = async (type, extra = {}) => {
    let pending;
    listeners.get(type)?.({ ...extra, waitUntil(value) { pending = Promise.resolve(value); } });
    if (pending) await pending;
};

await runExtendableEvent('install');
await runExtendableEvent('activate');
const shellNames = (await cacheStorage.keys()).filter(name => name.startsWith('komod-shell-'));
if (shellNames.length !== 1 || shellNames[0].includes('__KOMOD')) throw new Error('A versioned shell cache was not installed.');

async function requestArtwork(token) {
    let result;
    listeners.get('fetch')({
        request: { method: 'GET', destination: 'image', url: `${origin}/api/stream/1/thumbnail?artwork=1&v=2&workspace=4&token=${token}` },
        respondWith(value) { result = value; },
    });
    return (await result)?.text();
}
context.fetch = async () => new Response('preview', { headers: {
    'Cache-Control': 'private, no-store', 'Content-Length': '7', 'Date': new Date().toUTCString(),
} });
if (await requestArtwork('first') !== 'preview') throw new Error('Artwork fallback was not displayed.');
context.fetch = async () => new Response('original', { headers: {
    'Cache-Control': 'private, max-age=604800', 'Content-Length': '8', 'Date': new Date().toUTCString(),
} });
if (await requestArtwork('first') !== 'original') throw new Error('Fallback thumbnail was cached as original artwork.');
context.fetch = mockFetch;
networkOnline = false;
if (await requestArtwork('rotated') !== 'original') throw new Error('Full artwork is unavailable offline.');
let navigationResponse;
listeners.get('fetch')?.({
    request: { method: 'GET', mode: 'navigate', destination: 'document', url: `${origin}/downloads` },
    respondWith(value) { navigationResponse = Promise.resolve(value); },
    waitUntil() {},
});
const navigation = await navigationResponse;
const offlineHtml = await navigation?.text();
if (!navigation?.ok || !offlineHtml?.includes('کمد | درایو ابری تلگرام')) {
    throw new Error('Offline navigation did not return the installed application shell.');
}

let compactLinkIntercepted = false;
listeners.get('fetch')?.({
    request: { method: 'GET', mode: 'navigate', destination: 'document', url: `${origin}/l/example-token` },
    respondWith() { compactLinkIntercepted = true; },
    waitUntil() {},
});
if (compactLinkIntercepted) {
    throw new Error('Compact media links are being replaced by the cached application shell.');
}

const versionedBoot = offlineHtml.match(/src="(\/boot\.js\?v=[a-f0-9]+)"/)?.[1];
if (!versionedBoot) throw new Error('Offline HTML does not reference a versioned boot script.');
let bootResponse;
listeners.get('fetch')?.({
    request: { method: 'GET', mode: 'cors', destination: 'script', url: origin + versionedBoot },
    respondWith(value) { bootResponse = Promise.resolve(value); },
    waitUntil() {},
});
const offlineBoot = await bootResponse;
if (!offlineBoot?.ok || !(await offlineBoot.text()).includes("serviceWorker.register('/sw.js'")) {
    throw new Error('The early boot and recovery script is unavailable offline.');
}

const coreMatch = source.match(/const CORE_BUILD_ASSETS = (\[[^;]+\]);/);
const coreAssets = coreMatch ? JSON.parse(coreMatch[1]) : [];
for (const asset of coreAssets) {
    let assetResponse;
    listeners.get('fetch')?.({
        request: { method: 'GET', mode: 'cors', destination: asset.endsWith('.css') ? 'style' : 'script', url: `${origin}${asset}` },
        respondWith(value) { assetResponse = Promise.resolve(value); },
        waitUntil() {},
    });
    const response = await assetResponse;
    if (!response?.ok) throw new Error(`Core asset is unavailable offline: ${asset}`);
}

await runExtendableEvent('message', { data: { type: 'WARM_OFFLINE' } });
console.log(`Offline runtime verified: navigation and ${coreAssets.length} mandatory assets work with the network unavailable.`);

// A retained release is older in insertion order, so global match would
// select its stale boot script even when a complete update is installed.
const current = stores.get(shellNames[0]);
const previous = new MemoryCache();
await previous.put('/boot.js', new Response('stale', { headers: { 'Content-Type': 'text/javascript' } }));
stores.clear();
stores.set('komod-shell-previous', previous);
stores.set(shellNames[0], current);
const requestResource = (path, destination, referrer = '', clientId = '') => new Promise(resolve => {
    listeners.get('fetch')({
        clientId,
        request: { method: 'GET', mode: destination === 'document' ? 'navigate' : 'cors', destination, referrer, url: origin + path },
        respondWith: resolve, waitUntil() {},
    });
});
if ((await (await requestResource('/boot.js', 'script')).text()) === 'stale') throw new Error('Stale boot script');
if (!(await requestResource('/?recover=1', 'document')).ok) throw new Error('Recovery lost offline navigation');
// Truncated HTML may have valid headers and even the root and boot tags.
const complete = await current.match('/index.html');
const broken = new Response('<div id="root"></div><script src="/boot.js"></script>', {headers:{'Content-Type':'text/html'}});
await current.put('/index.html',broken);
if (!(await (await requestResource('/', 'document')).text()).includes('</html>')) throw new Error('Broken primary shell blocked its backup');
await current.put('/',broken);
await previous.put('/index.html',complete);
if (!(await (await requestResource('/', 'document')).text()).includes('</html>')) throw new Error('Broken shell blocked a retained release');
await previous.delete('/index.html');
networkOnline = true;
if (!(await (await requestResource('/', 'document')).text()).includes('</html>')) throw new Error('No fallback to network after cache corruption');
await current.put('/index.html',complete);
await current.put('/',complete);
// With no Referrer header only the tab doing recovery should bypass cache.
context.self.clients.get = async id => ({url: origin + (id === 'retry' ? '/?recover=1' : '/')});
let requests = 0;
context.fetch = async input => { requests++; return mockFetch(input); };
await requestResource(versionedBoot, 'script', '', 'normal');
if (requests !== 0) throw new Error('A normal tab bypassed its installed boot script');
await requestResource(versionedBoot, 'script', '', 'retry');
if (requests !== 1) throw new Error('Recovery relied on a suppressed referrer');
context.fetch = mockFetch;
for (const type of ['style', 'script']) {
    const asset = coreAssets.find(name => name.endsWith(type === 'style' ? '.css' : '.js'));
    const expected = await (await current.match(asset)).text();
    await current.put(asset, new Response('broken', { headers: { 'Content-Type': type === 'style' ? 'text/css' : 'text/javascript' } }));
    const retry = type === 'style' ? asset + '?retry=1' : asset;
    const referrer = type === 'style' ? origin : origin + '/?recover=1';
    const fresh = await requestResource(retry, type, referrer);
    if (await fresh.text() !== expected) throw new Error('Recovery reused broken ' + type);
    networkOnline = false;
    for (const url of [origin, origin + '/?recover=2']) {
        if (await (await requestResource(asset, type, url)).text() !== expected) throw new Error('Offline repair failed for ' + type);
    }
    networkOnline = true;
}
const originalOpen = cacheStorage.open;
cacheStorage.open = async () => { throw new Error('Storage disabled'); };
try {
    for (const [url, type] of [['/index.html', 'document'], ['/boot.js', 'script']]) {
        if (!(await requestResource(url, type)).ok) throw new Error('Cache failure blocked ' + url);
    }
} finally {
    cacheStorage.open = originalOpen;
}
context.fetch = async () => new Response('<html>proxy login</html>', { headers: { 'Content-Type': 'text/html' } });
if (!(await (await requestResource('/?recover=2', 'document')).text()).includes('id="root"')) {
    throw new Error('Invalid recovery response replaced the shell');
}
console.log('Verified retained versions, unavailable storage and invalid recovery responses.');
