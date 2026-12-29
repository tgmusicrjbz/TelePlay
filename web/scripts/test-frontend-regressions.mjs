import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { JSDOM } from 'jsdom';
import { compactClasses } from './compact-classes.mjs';

async function verifyCompactClasses() {
    const plugin = compactClasses(async () => [path.resolve('src/components/FileBrowser.tsx')]);
    await plugin.buildStart();
    const utilities = { tailwind: { layer: 'utilities' } };
    const rule = { selector: '.items-center', raws: utilities };
    const pseudo = { selector: '.items-center:hover', raws: utilities };
    const reserved = { selector: '._a', raws: {} };
    const css = plugin.config().css.postcss.plugins.at(-1);
    css.OnceExit({
        source: { input: { file: '/src/index.css' } },
        walkRules: visit => [reserved, rule, pseudo].forEach(visit),
    });
    const alias = rule.selector.split(',.')[1];
    assert.ok(alias && alias !== '_a');
    assert.equal(pseudo.selector, '.items-center:hover,.' + alias + ':hover');

    const repeated = 'items-center custom-preserved-class';
    const source = [
        'const __komodClass0 = "untouched";',
        'export const render = flag => [',
        '  {className: "' + repeated + '"},',
        '  {className: flag ? "' + repeated + '" : "unchanged"},',
        '  {className: `items-center prefix-${flag} ${flag ? "items-center" : ""} suffix`},',
        '  {title: "items-center", className: __komodClass0}',
        '];',
    ].join('\n');
    const {code} = plugin.renderChunk(source, {fileName: 'fixture.js'});
    assert.equal(code.split('custom-preserved-class').length, 2);
    const {render} = await import('data:text/javascript,' + encodeURIComponent(code));
    assert.deepEqual(render(true), [
        {className: alias + ' custom-preserved-class'},
        {className: alias + ' custom-preserved-class'},
        {className: alias + ' prefix-true ' + alias + ' suffix'},
        {title: 'items-center', className: 'untouched'},
    ]);
    assert.equal(render(false)[1].className, 'unchanged');

    const fixture = `export const props = {className: "items-center", title: "رنگ تب", label: "رنگ تب"};
        export const call = fn => fn("رنگ تب", "رنگ تب");
        export const lazy = () => import("رنگ تب");`;
    const result = plugin.renderChunk(fixture, {fileName:'props.js'});
    assert.ok(result.code.includes('import("رنگ تب")'));
    const module = await import('data:text/javascript,' + encodeURIComponent(result.code));
    assert.equal(module.props.title, 'رنگ تب');
    assert.deepEqual(module.call((...values)=>values), ['رنگ تب','رنگ تب']);
    const access = plugin.renderChunk(`
        export const props={className:'items-center', 'aria-label':'پیام', file_type:'audio'};
        export const read=f=>[f?.file_type,f?.file_type,f?.file_type,f?.file_type];
        export const write=f=>{ f.file_type='video';return f.file_type };
    `,{fileName:'access.js',name:'example'});
    const fields = await import('data:text/javascript,' + encodeURIComponent(access.code));
    assert.deepEqual(fields.read(undefined), Array(4).fill(undefined));
    assert.deepEqual(fields.read(fields.props), Array(4).fill('audio'));
    assert.equal(fields.write(fields.props),'video');
    assert.equal(fields.props.file_type,'video');

    const vendor = plugin.renderChunk(`
        export const options = {className:"items-center", longSettingName:5};
        export const read = o=>[o?.longSettingName,o.longSettingName,o.longSettingName,o.longSettingName];
    `,{fileName:'data.js',name:'data-vendor'});
    const library = await import('data:text/javascript,' + encodeURIComponent(vendor.code));
    assert.deepEqual(library.options,{className:'items-center',longSettingName:5});
    assert.deepEqual(library.read(library.options),[5,5,5,5]);
}

async function verifyStyledStartup(indexSource, bootSource, bootStyles) {
    const html = indexSource.replace('/src/boot.css', '/assets/index-test.css');
    const { window } = new JSDOM(html, { runScripts: 'outside-only', url: 'https://komod.test/' });
    try {
        const { document } = window;
        Object.defineProperty(document, 'readyState', { configurable: true, value: 'loading' });
        let ready = false;
        window.addEventListener('komod-app-ready', () => { ready = true; });
        window.eval(bootSource);

        const root = document.querySelector('#root');
        root.appendChild(document.createElement('main'));
        await Promise.resolve();
        assert.equal(ready, false, 'a rendered root without the main stylesheet is not ready');
        assert.equal(window.getComputedStyle(root).visibility, 'hidden');

        document.querySelector('link[href="/assets/index-test.css"]').dispatchEvent(new window.Event('error'));
        const retry = document.querySelector('link[href$="/assets/index-test.css?retry=1"]');
        assert.ok(retry, 'a failed stylesheet gets a fresh request');
        retry.dispatchEvent(new window.Event('load'));
        const secondRetry = document.querySelector('link[href$="/assets/index-test.css?retry=2"]');
        assert.ok(secondRetry, 'a stylesheet without the readiness marker gets another attempt');
        const appliedStyles = document.createElement('style');
        appliedStyles.textContent = bootStyles;
        document.head.appendChild(appliedStyles);
        secondRetry.dispatchEvent(new window.Event('load'));
        assert.equal(ready, true, 'a successful stylesheet retry completes startup');
        assert.equal(window.getComputedStyle(root).visibility, 'visible');
    } finally {
        window.close();
    }
}

await verifyCompactClasses();

const vite = await createServer({
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
});

try {
    const indexSource = await readFile(path.resolve(process.cwd(), 'index.html'), 'utf8');
    const bootSource = await readFile(path.resolve(process.cwd(), 'public/boot.js'), 'utf8');
    const bootStyles = await readFile(path.resolve(process.cwd(), 'src/boot.css'), 'utf8');
    const workerSource = await readFile(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
    const contextMenuSource = await readFile(path.resolve(process.cwd(), 'src/components/GlobalContextMenu.tsx'), 'utf8');
    const contentPreviewSource = await readFile(path.resolve(process.cwd(), 'src/components/ContentPreview.tsx'), 'utf8');
    const browserSource = await readFile(path.resolve(process.cwd(), 'src/components/FileBrowser.tsx'), 'utf8');
    const sidebarSource = await readFile(path.resolve(process.cwd(), 'src/components/Sidebar.tsx'), 'utf8');
    const playlistSource = await readFile(path.resolve(process.cwd(), 'src/components/PlaylistBrowser.tsx'), 'utf8');
    const packCardSource = await readFile(path.resolve(process.cwd(), 'src/components/PackCard.tsx'), 'utf8');
    const speechSource = await readFile(path.resolve(process.cwd(), 'src/components/TTSSettingsPanel.tsx'), 'utf8');
    const apiSource = await readFile(path.resolve(process.cwd(), 'src/lib/api.ts'), 'utf8');
    const mediaPlayerSource = await readFile(path.resolve(process.cwd(), 'src/components/MediaPlayer.tsx'), 'utf8');
    const storeSource = await readFile(path.resolve(process.cwd(), 'src/lib/store.ts'), 'utf8');
    const stylesSource = (await Promise.all(['src/index.css','src/components/player-viewport.css'].map(file=>readFile(path.resolve(process.cwd(),file),'utf8')))).join('\n');
    assert.equal(indexSource.includes('data-komod-boot'), false, 'the application shell must not block first paint with a boot splash');
    assert.equal(indexSource.includes('در حال باز کردن کمد…'), false, 'the old cabinet boot message must not be rendered before React');
    assert.equal(bootSource.includes('void recoverApplication(true);'), true, 'stalled startup must attempt bounded automatic recovery');
    assert.equal(bootSource.includes('}, 3000);'), true, 'startup status must not flash during a normal sub-three-second boot');
    assert.equal(indexSource.includes('@keyframes komod-spin'), true, 'recovery loading feedback must not depend on the main application stylesheet');
    assert.equal(indexSource.includes('data-komod-startup-copy'), true, 'the boot spinner must remain visible while startup copy changes');
    assert.equal(bootSource.includes('/index.html?recover_probe='), true, 'manual recovery must verify the application shell when health checks are slow');
    assert.equal(bootSource.includes('راه‌اندازی بیشتر از معمول طول کشیده؛ اتصال سرور یا VPN را بررسی کن.'), false, 'slow startup alone must not be mislabeled as an internet or VPN failure');
    assert.equal(workerSource.includes("url.searchParams.has('recover')"), true, 'manual recovery navigation must get a chance to bypass a stale cached shell');
    assert.equal(bootSource.includes('new MutationObserver(() => { if (rootHasContent()) finishReady(); })'), true, 'startup status must disappear as soon as React renders');
    assert.equal(workerSource.includes('}).then(() => self.skipWaiting())'), false, 'an update must not activate and reload an active player without confirmation');
    await verifyStyledStartup(indexSource, bootSource, bootStyles);
    const downloadActionIndex = contextMenuSource.indexOf('<ActionTile icon={<Download/>} label="دانلود"');
    const moreActionsIndex = contextMenuSource.indexOf("{showMore?'بستن گزینه‌های بیشتر':'گزینه‌های بیشتر'}");
    assert.ok(downloadActionIndex >= 0 && downloadActionIndex < moreActionsIndex, 'file download must stay in the immediately visible action group');
    assert.equal(contextMenuSource.includes('privateFileLink(file)'), false, 'device download must not call the removed privateFileLink helper');
    assert.equal(contextMenuSource.includes('downloadFileToDevice(file)'), true, 'device download must publish tracked progress');
    assert.equal(browserSource.includes('startQueue(index >= 0 ? queue : [file], index >= 0 ? index : 0)'), true, 'opening a recent file outside the current folder must play that file');
    assert.equal(sidebarSource.includes("url.searchParams.set('settings','tts')"), true, 'speech navigation must persist its destination in the URL');
    assert.equal(sidebarSource.includes('komod-bottom-dock'), true, 'mobile navigation must use the floating bottom dock');
    assert.equal(stylesSource.includes('.komod-dock-item.is-active'), true, 'the active bottom navigation destination must have a distinct visual state');
    assert.equal(stylesSource.includes('(orientation: landscape) and (max-height: 500px)'), true, 'the bottom dock must compact itself on short landscape screens');
    assert.equal(browserSource.includes("setViewMode('compact')"), true, 'the cabinet must offer the extra-small card view');
    assert.equal(playlistSource.includes('جست‌وجو در این پلی‌لیست…'), true, 'playlist details must include track search');
    assert.equal(playlistSource.includes('reorderedVisible'), true, 'filtered playlist reordering must preserve hidden track positions');
    assert.equal(playlistSource.includes('maxHeight: window.innerHeight - edge * 2'), true, 'playlist menus must stay inside the desktop viewport');
    assert.equal(playlistSource.includes('const railClearance = window.innerWidth >= 768 ? 112 : edge'), true, 'desktop playlist menus must stay clear of the right navigation rail');
    assert.equal(playlistSource.includes('style={{zIndex:2147483000}}'), true, 'playlist menus must render above the persistent navigation rail');
    assert.equal(packCardSource.includes('data-pack-menu-actions className="grid grid-cols-2'), true, 'pack actions must use a compact two-column menu');
    assert.equal(packCardSource.includes('max-h-[calc(100dvh-1.25rem)] overflow-hidden'), true, 'pack menus must remain inside the viewport');
    assert.equal(packCardSource.includes('window.innerHeight-desktopMenuHeight-10'), true, 'desktop pack menus must clamp their vertical position to the viewport');
    assert.equal(playlistSource.includes('createPortal(<SheetPresence>{menu &&'), true, 'the playlist-detail three-dot menu must escape the page stacking context');
    assert.equal(playlistSource.includes('data-playlist-detail-desktop-menu'), true, 'the playlist-detail menu must open beside its trigger on desktop');
    assert.equal(browserSource.includes('aria-label="انتخاب نوع محتوا"'), false, 'the cabinet must not use the redundant files/folders segmented bar');
    assert.equal(browserSource.includes('cabinet-command-bar'), true, 'the cabinet must expose the consolidated command bar');
    assert.equal(browserSource.includes('cabinet-command-bar relative z-[100] flex w-full items-center'), true, 'the cabinet command bar must fill its row and stay above cabinet cards');
    assert.equal(browserSource.includes('aria-haspopup="menu" aria-expanded={showViewDropdown} aria-label="انتخاب نما"'), true, 'mobile cabinet view selection must use a compact icon control');
    assert.equal(browserSource.includes('role="menu" aria-label="نماهای کمد" className="absolute left-0 top-full z-[90] mt-2 flex w-44 max-w-[calc(100vw-2rem)] flex-col'), true, 'mobile cabinet view options must stay in one bounded column');
    assert.equal(browserSource.includes('className="mx-auto w-full max-w-7xl animate-fade-in"'), true, 'cabinet empty state must align with the content width');
    assert.equal(browserSource.includes('sm:flex" aria-label="انتخاب نما"'), true, 'desktop cabinet view icons must remain side by side');
    assert.equal(browserSource.includes('فایل‌ها و کشوها، کنار هم و آمادهٔ دسترسی'), false, 'the redundant cabinet subtitle must stay removed');
    assert.match(browserSource, /hasSelectionActions && <button[^\n]+aria-label="کارهای بیشتر"/, 'mobile selection overflow must be gated by available actions');
    assert.match(browserSource, /mobileMore && hasSelectionActions && <CabinetPopover anchor=\{mobileMore\}/, 'mobile selection overflow must use the anchored, keyboard-dismissible popover');
    assert.match(browserSource, /data-selection-action-menu className="flex flex-nowrap[^"]+overflow-x-auto/, 'mobile selection overflow must keep the touch actions in a single scrollable row');
    const fileCardSource = await readFile(path.resolve(process.cwd(), 'src/components/FileCard.tsx'), 'utf8');
    assert.match(fileCardSource, /!selectionMode && <div className="relative z-30\b[^"]*">\s*<button\s+aria-label="گزینه‌های فایل"/, 'list cards must hide their overflow menu while multi-selection is active');
    assert.equal(contentPreviewSource.includes('onClick={()=>{setReaderToolsVisible(false);setReaderActionsVisible(value=>!value)}'), true, 'text reader overflow button must close display settings before toggling its actions');
    assert.equal(contentPreviewSource.includes('data-minimized-reader-badge'), true, 'a minimized text reader must render as a floating badge');
    assert.equal(contentPreviewSource.includes('h-14 w-[8.5rem] touch-none select-none items-center rounded-full'), true, 'the minimized text badge must match the compact media badge and remain draggable');
    assert.equal(contentPreviewSource.includes('if(isContentPreviewMinimized&&minimizedMediaPresent)return null'), true, 'the standalone text badge must defer to the unified media tray when both items are minimized');
    assert.equal(contentPreviewSource.includes('document.activeElement instanceof HTMLElement)document.activeElement.blur()'), true, 'restoring text must clear the temporary focus ring');
    assert.equal(contentPreviewSource.includes('absolute -right-1 -top-1 flex h-5 w-5'), true, 'the minimized text badge must have a small corner close button');
    assert.equal(speechSource.includes("window.confirm('همه موارد پایان‌یافته"), false, 'clearing speech history must not open a browser confirmation popup');
    assert.equal(apiSource.includes("queryClient.setQueryData<TTSJobStatus[]>(['tts-jobs'],items=>items?.filter"), true, 'TTS history deletion must update the UI optimistically');
    assert.equal(speechSource.includes('createSTT.mutateAsync(payload)'), true, 'new STT jobs must update the shared history query immediately');
    assert.equal(apiSource.includes("!['done','error','cancelled'].includes(job.state)"), true, 'STT history must keep polling while jobs are active');
    assert.equal(speechSource.includes("localStorage.getItem('komod-stt-picker-view')"), true, 'the STT cabinet picker must persist its selected view');
    assert.equal(speechSource.includes('نتایج جست‌وجو در همه کمد'), true, 'the STT picker must distinguish global search from folder browsing');
    assert.equal(speechSource.includes('فایل قابل تبدیل'), false, 'STT folder counts must use concise file wording');
    assert.equal(speechSource.includes('تبدیل مستقل به صف اضافه شد'), false, 'STT enqueue feedback must not describe jobs as independent');
    const sttView = speechSource.slice(speechSource.indexOf("{speechMode === 'stt' && <>"));
    assert.match(sttView, /aria-label="مسیر کار"[\s\S]+\{sttModelCard\}/, 'the STT model card must render below the workflow navigation');
    assert.equal(mediaPlayerSource.includes('data-player-audio-actions'), true, 'audio controls must expose the mobile utility row');
    assert.equal(mediaPlayerSource.includes('data-player-loading-spinner'), true, 'player loading must use the visual spinner without redundant status copy');
    const coverStart = mediaPlayerSource.indexOf('<div data-player-cover ');
    const trackInfoStart = mediaPlayerSource.indexOf('<div data-player-track-info>', coverStart);
    assert.ok(coverStart >= 0 && trackInfoStart > coverStart, 'the audio cover must precede its track information');
    assert.match(
        mediaPlayerSource,
        /const eq = <span className={`eq-bars [\s\S]*?role={loadingAudio \? 'status' : undefined}/,
        'the track indicator must animate in place and announce when audio is loading',
    );
    assert.match(mediaPlayerSource.slice(trackInfoStart), /className="audio-meta">{eq}<div className="audio-track-name">\s*<h2 className="audio-title"/, 'the audio indicator belongs above the track title');
    assert.equal(storeSource.includes("queueSource: QueueSource"), true, 'player queues must retain whether they came from a playlist');
    assert.equal(mediaPlayerSource.includes("className=\"counter-pill\" data-track-counter"), true, 'track counter must appear for every playback queue');
    assert.match(mediaPlayerSource, /document\.addEventListener\('click', closeOutside, true\)/, 'player panels must dismiss on clicks outside their contents');
    const compactTrayWidths = mediaPlayerSource.match(/hasMinimizedReader \? 'w-\[([\d.]+)rem\]' : 'w-\[([\d.]+)rem\]'/);
    assert.ok(compactTrayWidths && Number(compactTrayWidths[1]) > Number(compactTrayWidths[2]), 'the compact tray must grow only when it contains both minimized items');
    assert.equal(mediaPlayerSource.includes('data-mini-player-badge={isMinimized'), true, 'minimized media must render directly as a badge');
    assert.equal(mediaPlayerSource.includes('aria-label="نمایش نوار پخش پایین"'), true, 'the compact badge must be able to open the full bottom mini-player');
    assert.equal(mediaPlayerSource.includes('aria-label="جمع‌کردن به نشان کوچک"'), false, 'keep the bar free of the badge toggle');
    assert.equal(mediaPlayerSource.includes('isMiniPlayerBadge'), false, 'restoring media must not flash an intermediate expanded mini player');
    assert.equal(mediaPlayerSource.includes('aria-label="بستن پخش"'), true, 'the minimized media badge must have a small corner close button');
    assert.ok(mediaPlayerSource.includes(`h-full w-[${compactTrayWidths[2]}rem] shrink-0 items-center`), 'the collapsed player badge must fit the tray width for media alone');
    assert.equal(mediaPlayerSource.includes('data-minimized-items-tray={isMinimized && hasMinimizedReader'), true, 'simultaneous text and media badges must render inside one component tray');
    assert.equal(mediaPlayerSource.includes("miniPlayerMode === 'bar'"), true, 'the old bottom mini-player layout must remain available as a second mode');
    assert.equal(mediaPlayerSource.includes('transition-colors duration-150'), true, 'restoring media must not animate the rounded badge frame into the full player');
    assert.equal(mediaPlayerSource.includes('document.activeElement instanceof HTMLElement) document.activeElement.blur()'), true, 'restoring media must clear the temporary focus ring');
    assert.equal(stylesSource.includes('@media (orientation: landscape) and (max-height: 620px)'), true, 'short landscape players must use the compact control layout');
    const playerStyles = await readFile(path.resolve(process.cwd(), 'src/components/komod-player.css'), 'utf8');
    assert.match(playerStyles, /@container komod-player \(max-height: 480px\) and \(min-width: 480px\)/, 'the player must use its own dimensions for landscape layout');

    const { moveQueueEntry, nextQueueIndex, previousQueueIndex } = await vite.ssrLoadModule('/src/lib/playerQueue.ts');

    assert.equal(nextQueueIndex(3, 0, 'off'), 1, 'next advances inside the queue');
    assert.equal(nextQueueIndex(3, 2, 'off'), null, 'next stops at the end when repeat is off');
    assert.equal(nextQueueIndex(3, 2, 'all'), 0, 'next wraps only when queue repeat is enabled');
    assert.equal(previousQueueIndex(3, 0, 'off'), null, 'previous stops at the beginning when repeat is off');
    assert.equal(previousQueueIndex(3, 0, 'all'), 2, 'previous wraps only when queue repeat is enabled');

    const movedCurrent = moveQueueEntry(['a', 'b', 'c'], 1, 2, 1);
    assert.deepEqual(movedCurrent, { queue: ['a', 'c', 'b'], currentIndex: 2 }, 'moving the active item keeps it active');
    const movedAcrossCurrent = moveQueueEntry(['a', 'b', 'c', 'd'], 0, 3, 2);
    assert.deepEqual(movedAcrossCurrent, { queue: ['b', 'c', 'd', 'a'], currentIndex: 1 }, 'moving an earlier item adjusts the active index');
    assert.equal(moveQueueEntry(['a'], 0, 0, 0), null, 'no-op moves do not mutate the queue');

    console.log('Frontend regression checks passed: boot shell, file actions, compact cabinet and landscape player, speech history, playlist search, queue boundaries, repeat and reordering.');
} finally {
    await vite.close();
}
