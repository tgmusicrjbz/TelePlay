export type ImportPlatform = 'youtube' | 'instagram' | 'pinterest' | 'castbox';
export type ImportQuality = 'auto' | 'audio' | '480' | '720' | '1080';
export type ImportMetadata = { title?: string | null; author?: string | null };

export function extractImportUrls(value: string) {
    const starts = Array.from(value.matchAll(/https?:\/\//gi), match => match.index ?? -1)
        .filter(index => index >= 0);
    const urls = starts.map((start, index) => {
        const candidate = value.slice(start, starts[index + 1] ?? value.length).replace(/\\([()])/g, '$1');
        let depth = 0;
        let end = candidate.length;
        for (let position = 0; position < candidate.length; position++) {
            const char = candidate[position];
            if (/\s/.test(char) || '<>[]{}'.includes(char) || char === '"' || char === "'") { end = position; break; }
            if (char === '(') depth++;
            if (char === ')') {
                if (depth === 0) { end = position; break; }
                depth--;
            }
        }
        return candidate.slice(0, end).replace(/[،,.;!?]+$/g, '');
    }).filter(Boolean);
    return [...new Set(urls)];
}

export type ImportStatus = {
    id: string;
    source: 'link' | 'drive';
    url: string;
    title?: string;
    author?: string;
    quality?: string;
    folder_id?: number | null;
    created_at?: string;
    state: 'queued' | 'downloading' | 'saving' | 'paused' | 'cancelled' | 'done' | 'error';
    message: string;
    saved?: number;
    progress?: number;
};

export function classifyImportUrl(raw: string): ImportPlatform | null {
    try {
        const parsed = new URL(raw);
        if (!['http:', 'https:'].includes(parsed.protocol)) return null;
        const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
        if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) return 'youtube';
        if (host === 'instagram.com' || host.endsWith('.instagram.com')) return 'instagram';
        if (host === 'pin.it' || host === 'pinterest.com' || host.endsWith('.pinterest.com')) return 'pinterest';
        if (host === 'castbox.fm' || host === 'd.castbox.fm') return 'castbox';
    } catch {
        // The input can be incomplete while the user is typing.
    }
    return null;
}

export function compactImportTitle(value: string, max = 72) {
    const clean = value.replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function castboxTitleFromUrl(url: string): string | null {
    try {
        const path = decodeURIComponent(new URL(url).pathname);
        const match = path.match(/^\/(?:episode|channel)\/(.+?)(?:-id\d+(?:-id\d+)?)?\/?$/);
        return match ? compactImportTitle(match[1].replace(/-/g, ' ')) : null;
    } catch { return null; }
}

export function importSourceLabel(job: Pick<ImportStatus, 'source' | 'url' | 'title'>) {
    if (job.title) return compactImportTitle(job.title);
    if (job.source === 'drive') return 'گوگل درایو';
    const platform = classifyImportUrl(job.url);
    return platform === 'youtube' ? 'یوتیوب'
        : platform === 'pinterest' ? 'پینترست'
            : platform === 'instagram' ? 'اینستاگرام'
                : platform === 'castbox' ? castboxTitleFromUrl(job.url) || 'کست‌باکس'
                : 'لینک';
}

export function mergeImportStatuses(current: ImportStatus[], incoming: ImportStatus[]) {
    const merged = new Map<string, ImportStatus>();
    current.forEach(item => merged.set(item.id, item));
    incoming.forEach(item => merged.set(item.id, { ...merged.get(item.id), ...item }));
    return Array.from(merged.values());
}

export function visibleImportStatuses(jobs: ImportStatus[], dismissedIds: ReadonlySet<string>) {
    return jobs.filter(job => !dismissedIds.has(job.id));
}
