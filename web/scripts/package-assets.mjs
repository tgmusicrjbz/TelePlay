// Package two prior *public* builds when the Railway BuildKit cache is warm.
import { mkdir, readFile, readdir, writeFile, rm, copyFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';

const root = process.argv[2] || 'dist';
const history = process.argv[3];
const assets = path.join(root, 'assets');
const {build_id: id} = JSON.parse(await readFile(path.join(root, 'build-info.json')));
if (!/^[a-f0-9]{12}$/.test(id)) throw Error('Invalid build identifier');
const versioned = /^[\w.-]+-[\w-]{8,}\.(js|css|woff2?|ttf|png|webp|svg|jpe?g)$/;
const current = (await readdir(assets)).filter(name => versioned.test(name));
// A release upload may supply the last verified build when the remote cache is cold.
const seed = path.resolve('previous-assets');
for (const name of await readdir(seed).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
})) {
    if (versioned.test(name) && !current.includes(name)) {
        await copyFile(path.join(seed, name), path.join(assets, name));
    }
}
if (history) {
    await mkdir(history, {recursive:true});
    const releases = (await readdir(history, {withFileTypes:true}))
        .filter(entry => entry.isDirectory() && /^[a-f0-9]{12}$/.test(entry.name) && entry.name !== id);
    const old = await Promise.all(releases.map(async ({name}) => {
        const dir = path.join(history, name);
        return {dir, time:(await stat(dir)).mtimeMs};
    }));
    old.sort((a,b) => b.time - a.time);
    const seen = new Set(current);
    for (const {dir} of old.slice(0,2)) {
        for (const name of await readdir(dir)) {
            if (!versioned.test(name) || seen.has(name)) continue;
            await copyFile(path.join(dir,name), path.join(assets,name));
            seen.add(name);
        }
    }
    const dir = path.join(history, id);
    await mkdir(dir, {recursive:true});
    for (const name of current) await copyFile(path.join(assets,name), path.join(dir,name));
    for (const stale of old.slice(2)) await rm(stale.dir, {recursive:true});
}
for (const name of await readdir(assets)) {
    if (!versioned.test(name) || !/\.(js|css|svg)$/.test(name)) continue;
    const file = path.join(assets,name);
    const data = await readFile(file);
    if (data.length < 1024) continue;
    await writeFile(file+'.br', brotliCompressSync(data, {params:{[constants.BROTLI_PARAM_QUALITY]:6}}));
    await writeFile(file+'.gz', gzipSync(data, {level:9}));
}
