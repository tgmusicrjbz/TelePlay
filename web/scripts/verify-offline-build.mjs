import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(process.cwd(), 'dist');
const worker = await readFile(path.join(root, 'sw.js'), 'utf8');
const indexHtml = await readFile(path.join(root, 'index.html'), 'utf8');
const buildInfo = JSON.parse(await readFile(path.join(root, 'build-info.json'), 'utf8'));
const bootSource = await readFile(path.join(root, 'boot.js'), 'utf8');
const appSource = await readFile(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
const recoverySource = await readFile(path.resolve(process.cwd(), 'src/lib/appRecovery.ts'), 'utf8');
const parseAssetList = name => {
    const match = worker.match(new RegExp(`const ${name} = (\\[[^;]+\\]);`));
    if (!match) throw new Error(`${name} was not injected into the service worker.`);
    return JSON.parse(match[1]);
};

async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    return (await Promise.all(entries.map(async entry => {
        const target = path.join(directory, entry.name);
        return entry.isDirectory() ? walk(target) : [target];
    }))).flat();
}

if (worker.includes('__KOMOD_BUILD_ID__') || worker.includes('__KOMOD_CORE_BUILD_ASSETS__') || worker.includes('__KOMOD_OPTIONAL_BUILD_ASSETS__')) {
    throw new Error('Offline asset placeholder was not replaced.');
}
if (!/^[a-f0-9]{12}$/.test(buildInfo.build_id) || !indexHtml.includes(`<meta name="komod-build-id" content="${buildInfo.build_id}"`) || !worker.includes(`const BUILD_ID = '${buildInfo.build_id}'`)) {
    throw new Error('Displayed, published and offline build identifiers differ.');
}
const library = indexHtml.match(/<meta name="komod-library-module" content="([^"]+)"/)?.[1];
if (!library || !worker.includes(JSON.stringify(library)) || !bootSource.includes('komod-library-module')) {
    throw new Error('Missing authenticated library preload or offline asset.');
}
if (!indexHtml.includes('<script async src="/boot.js"></script>')) {
    throw new Error('The external boot script is missing from the application shell.');
}
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(indexHtml)) {
    throw new Error('Executable inline scripts weaken the production Content Security Policy.');
}
if (!bootSource.includes("serviceWorker.register('/sw.js'")) {
    throw new Error('The service worker is not registered during the earliest boot stage.');
}
if (!bootSource.includes('/index.html?recover_probe=') || bootSource.includes('caches.delete(') || bootSource.includes('.unregister(')) {
    throw new Error('Early boot must verify the HTML and preserve installed offline shells.');
}
if (appSource.includes('clearBrokenAppShell(') || !recoverySource.includes('options.resetUiState && await originIsReachable()')) {
    throw new Error('Cache deletion must be limited to explicit, online resets.');
}
if (!worker.includes('previousShell') || !worker.includes("key.startsWith('komod-shell-')")) {
    throw new Error('Service worker does not retain the previous shell for open offline clients.');
}
if (!worker.includes('warmOptionalAssets') || !worker.includes('WARM_OFFLINE')) {
    throw new Error('Service worker does not retry warming optional offline screens.');
}
if (worker.includes("cache.put('/index.html', response.clone())") && worker.includes('refreshShell')) {
    throw new Error('Service worker mutates cached HTML outside an atomic shell installation.');
}

const cacheable = (await walk(path.join(root, 'assets')))
    .map(file => `/${path.relative(root, file).replace(/\\/g, '/')}`)
    .filter(file => /\.(?:js|css|woff2|png|jpe?g|webp|svg)$/i.test(file));
const missing = cacheable.filter(file => !worker.includes(JSON.stringify(file)));

if (missing.length) {
    throw new Error(`Service worker is missing ${missing.length} build asset(s):\n${missing.join('\n')}`);
}

const sizes = await Promise.all(cacheable.map(file => stat(path.join(root, file.slice(1)))));
const totalBytes = sizes.reduce((sum, item) => sum + item.size, 0);
const coreAssets = parseAssetList('CORE_BUILD_ASSETS');
const optionalAssets = parseAssetList('OPTIONAL_BUILD_ASSETS');
const duplicateAssets = coreAssets.filter(file => optionalAssets.includes(file));
if (duplicateAssets.length) throw new Error(`Assets appear in both core and optional lists: ${duplicateAssets.join(', ')}`);
const unclassified = cacheable.filter(file => !coreAssets.includes(file) && !optionalAssets.includes(file));
if (unclassified.length) throw new Error(`Unclassified offline assets: ${unclassified.join(', ')}`);
const coreSizes = await Promise.all(coreAssets.map(file => stat(path.join(root, file.slice(1)))));
const coreBytes = coreSizes.reduce((sum, item) => sum + item.size, 0);
if (coreBytes > 1024 * 1024) throw new Error(`Mandatory boot shell is ${(coreBytes / 1024).toFixed(1)} KiB; limit is 1024 KiB.`);
const maximumBytes = 3 * 1024 * 1024;
if (totalBytes > maximumBytes) throw new Error(`Offline shell is ${(totalBytes / 1024 / 1024).toFixed(2)} MiB; limit is 3 MiB.`);
console.log(`Offline shell verified: ${coreAssets.length} mandatory assets (${(coreBytes / 1024).toFixed(1)} KiB), ${optionalAssets.length} background assets, ${(totalBytes / 1024 / 1024).toFixed(2)} MiB total.`);
