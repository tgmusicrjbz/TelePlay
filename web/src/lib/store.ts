/**
 * AppState management using Zustand
 */
import { create } from 'zustand';
import { TelegramFile, Folder } from './api';
import { moveQueueEntry, nextQueueIndex, previousQueueIndex, shuffleItems, shuffleRemainingQueue } from './playerQueue';

type QueueFile = TelegramFile & { _queueEntryId?: string };
type QueueSource = 'playlist' | 'other';

let queueEntrySequence = 0;
function createQueueEntry(file: TelegramFile): QueueFile {
    const queueEntryId = globalThis.crypto?.randomUUID?.()
        || `${Date.now().toString(36)}-${(++queueEntrySequence).toString(36)}`;
    return { ...file, _queueEntryId: queueEntryId };
}

function normalizeQueueEntries(files: TelegramFile[]): QueueFile[] {
    return files.map((file) => file._queueEntryId ? file as QueueFile : createQueueEntry(file));
}

type SavedPlayerState = {
    version: 1;
    queue: TelegramFile[];
    queueIndex: number;
    current: TelegramFile | null;
    repeatMode: 'off' | 'all' | 'one';
    autoAdvance: boolean;
    queueSource?: QueueSource;
    minimized?: boolean;
};

function playerStorageKey() {
    let account = 'guest';
    try {
        const user = JSON.parse(localStorage.getItem('user') || '{}');
        account = String(user.telegram_id || user.id || account);
    } catch { /* use isolated guest state */ }
    const workspace = localStorage.getItem('komod-active-workspace') || 'own';
    return `komod-player-state:${account}:${workspace}`;
}

export function playerWasDismissed() { try {return localStorage.getItem(`${playerStorageKey()}:closed`) === 'true'} catch {return false} }
function setPlayerDismissed(closed: boolean) {
    if (closed) localStorage.setItem(`${playerStorageKey()}:closed`, 'true');
    else localStorage.removeItem(`${playerStorageKey()}:closed`);
}

function restorableMedia(file: unknown): file is TelegramFile {
    if (!file || typeof file !== 'object') return false;
    const item = file as TelegramFile;
    return Number.isFinite(item.id)
        && ['audio', 'video'].includes(item.file_type)
        && typeof item.file_name === 'string'
        && item.file_name.trim().length > 0
        && typeof item.stream_url === 'string'
        && item.stream_url.length > 0
        && !item.offlineBlob && !item.stream_url.startsWith('blob:');
}

function loadPlayerState(): SavedPlayerState {
    const empty: SavedPlayerState = { version: 1, queue: [], queueIndex: -1, current: null, repeatMode: 'off', autoAdvance: true, queueSource: 'other' };
    try {
        const raw = JSON.parse(localStorage.getItem(playerStorageKey()) || 'null') as Partial<SavedPlayerState> | null;
        if (!raw || raw.version !== 1 || playerWasDismissed()) return empty;
        const queue = Array.isArray(raw.queue) ? normalizeQueueEntries(raw.queue.filter(restorableMedia).slice(0, 250)) : [];
        const requestedIndex = Number(raw.queueIndex);
        const queueIndex = queue.length ? Math.min(Math.max(Number.isInteger(requestedIndex) ? requestedIndex : 0, 0), queue.length - 1) : -1;
        // The current file must be the exact queue occurrence. This matters when
        // the same track appears more than once and one occurrence is reordered.
        const current = queue[queueIndex] || (restorableMedia(raw.current) ? createQueueEntry(raw.current) : null);
        const repeatMode = ['off', 'all', 'one'].includes(String(raw.repeatMode)) ? raw.repeatMode as SavedPlayerState['repeatMode'] : 'off';
        return { version: 1, queue, queueIndex, current, repeatMode, autoAdvance: raw.autoAdvance !== false, queueSource: raw.queueSource === 'playlist' ? 'playlist' : 'other', minimized: raw.minimized !== false };
    } catch {
        return empty;
    }
}

const restoredPlayer = loadPlayerState();

function folderIdFromLocation(): number | null {
    if (window.location.pathname !== '/') return null;
    const raw = new URLSearchParams(window.location.search).get('folder');
    const id = raw ? Number(raw) : NaN;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function fileTypesFromLocation(): string[] {
    if (window.location.pathname !== '/') return [];
    const allowed = new Set(['video', 'audio', 'image', 'document', 'text', 'pack']);
    return (new URLSearchParams(window.location.search).get('type') || '').split(',').filter(type => allowed.has(type));
}

function syncPreviewUrl(file: TelegramFile | null) {
    const url = new URL(window.location.href);
    if (file) url.searchParams.set('preview', String(file.id));
    else url.searchParams.delete('preview');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

interface AppState {
    // Current navigation
    currentFolderId: number | null;
    setCurrentFolderId: (id: number | null) => void;

    // Breadcrumb path
    breadcrumbs: Array<{ id: number | null; name: string }>;
    setBreadcrumbs: (breadcrumbs: Array<{ id: number | null; name: string }>) => void;

    // Selection
    selectedFileIds: Set<number>;
    selectedFolderIds: Set<number>;
    selectFile: (id: number, multi?: boolean) => void;
    deselectFile: (id: number) => void;
    selectFolder: (id: number, multi?: boolean) => void;
    deselectFolder: (id: number) => void;
    clearSelection: () => void;
    selectAll: (fileIds: number[], folderIds?: number[]) => void;

    // View mode
    viewMode: 'grid' | 'dense' | 'compact' | 'list';
    setViewMode: (mode: 'grid' | 'dense' | 'compact' | 'list') => void;

    // Modals
    previewFile: TelegramFile | null;
    setPreviewFile: (file: TelegramFile | null) => void;
    contentPreviewFile: TelegramFile | null;
    setContentPreviewFile: (file: TelegramFile | null) => void;
    isContentPreviewMinimized: boolean;
    setContentPreviewMinimized: (minimized: boolean) => void;
    contentPreviewHistory: TelegramFile[];
    openLinkedContentFile: (file: TelegramFile) => void;
    goBackContentPreview: () => void;
    detailsFile: TelegramFile | null;
    setDetailsFile: (file: TelegramFile | null) => void;
    aiToolsFile: TelegramFile | null;
    setAIToolsFile: (file: TelegramFile | null) => void;

    renameFile: TelegramFile | null;
    setRenameFile: (file: TelegramFile | null) => void;

    renameFolder: Folder | null;
    setRenameFolder: (folder: Folder | null) => void;

    descriptionItem: { type: 'file'; item: TelegramFile; mode?: 'edit' | 'preview' } | { type: 'folder'; item: Folder; mode?: 'edit' | 'preview' } | null;
    setDescriptionItem: (item: { type: 'file'; item: TelegramFile; mode?: 'edit' | 'preview' } | { type: 'folder'; item: Folder; mode?: 'edit' | 'preview' } | null) => void;

    moveItems: { files: TelegramFile[], folders: Folder[] } | null;
    setMoveItems: (items: { files: TelegramFile[], folders: Folder[] } | null) => void;
    setMoveFiles: (files: TelegramFile[]) => void;

    showNewFolder: boolean;
    setShowNewFolder: (show: boolean) => void;

    deleteConfirm: { type: 'file' | 'folder' | 'multiple'; items: (TelegramFile | Folder)[] } | null;
    setDeleteConfirm: (item: { type: 'file' | 'folder' | 'multiple'; items: (TelegramFile | Folder)[] } | null) => void;

    // Clipboard
    clipboard: { mode: 'copy' | 'cut'; files: TelegramFile[]; folders: Folder[] } | null;
    setClipboard: (clipboard: { mode: 'copy' | 'cut'; files: TelegramFile[]; folders: Folder[] } | null) => void;

    // Player state
    isPlayerMinimized: boolean;
    playerRestoredFromStorage: boolean;
    setPlayerMinimized: (minimized: boolean) => void;
    playQueue: TelegramFile[];
    originalQueue: TelegramFile[] | null;
    queueIndex: number;
    queueSource: QueueSource;
    repeatMode: 'off' | 'all' | 'one';
    autoAdvance: boolean;
    startQueue: (files: TelegramFile[], index?: number, source?: QueueSource, restored?: boolean, shuffled?: boolean) => void;
    playQueueItem: (index: number) => void;
    playNext: () => boolean;
    playPrevious: () => boolean;
    shuffleQueue: () => void;
    reverseQueue: () => void;
    removeQueueItem: (index: number) => void;
    moveQueueItem: (from: number, to: number) => void;
    appendQueueItems: (files: TelegramFile[]) => void;
    setRepeatMode: (mode: 'off' | 'all' | 'one') => void;
    setAutoAdvance: (enabled: boolean) => void;
    clearQueue: () => void;

    // Search
    searchQuery: string;
    setSearchQuery: (query: string) => void;

    // Filter
    fileTypeFilter: string[];
    setFileTypeFilter: (type: string | null | string[]) => void;

    // Context menu - only one can be open at a time, with position for fixed positioning
    activeContextMenu: { type: 'file'; item: TelegramFile; x: number; y: number; anchorTop?: number; packId?: number; packItemId?: number } | { type: 'folder'; item: Folder; x: number; y: number; anchorTop?: number } | null;
    setActiveContextMenu: (menu: { type: 'file'; item: TelegramFile; x: number; y: number; anchorTop?: number; packId?: number; packItemId?: number } | { type: 'folder'; item: Folder; x: number; y: number; anchorTop?: number } | null) => void;
    selectedFiles: TelegramFile[];
    setSelectedFiles: (files: TelegramFile[]) => void;
    playlistFile: TelegramFile | null;
    setPlaylistFile: (file: TelegramFile | null) => void;
    playlistFiles: TelegramFile[];
    setPlaylistFiles: (files: TelegramFile[]) => void;

    // Navigation Section
    activeSection: 'files' | 'playlists' | 'rooms' | 'activity' | 'downloads' | 'settings';
    setActiveSection: (section: 'files' | 'playlists' | 'rooms' | 'activity' | 'downloads' | 'settings') => void;

    // Toast Notifications
    toasts: Array<{ id: string; message: string; type: 'success' | 'error' | 'info' }>;
    addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
    removeToast: (id: string) => void;

    // Drag Selection Box
    selectionBox: { x1: number; y1: number; x2: number; y2: number; active: boolean } | null;
    setSelectionBox: (box: { x1: number; y1: number; x2: number; y2: number; active: boolean } | null) => void;
}

export const useAppStore = create<AppState>((set) => ({
    // Navigation
    currentFolderId: folderIdFromLocation(),
    setCurrentFolderId: (id) => set({ currentFolderId: id }),

    // Breadcrumbs
    breadcrumbs: [{ id: null, name: 'کمد من' }],
    setBreadcrumbs: (breadcrumbs) => set({ breadcrumbs }),

    // Navigation Section
    activeSection: window.location.pathname.startsWith('/playlist') ? 'playlists' : window.location.pathname.startsWith('/rooms') ? 'rooms' : window.location.pathname.startsWith('/studio') || window.location.pathname.startsWith('/settings') ? 'settings' : window.location.pathname.startsWith('/downloads') ? 'downloads' : window.location.pathname.startsWith('/activity') ? 'activity' : 'files',
    setActiveSection: (section) => set({
        activeSection: section,
        currentFolderId: null,
        breadcrumbs: [{ id: null, name: section === 'files' ? 'کمد من' : section === 'playlists' ? 'پلی‌لیست‌ها' : section === 'rooms' ? 'هم‌پخش' : section === 'activity' ? 'فعالیت' : section === 'downloads' ? 'دانلودها' : 'تنظیمات' }],
        searchQuery: '',
        fileTypeFilter: [],
        selectedFileIds: new Set(),
        selectedFolderIds: new Set(),
    }),

    // Selection
    selectedFileIds: new Set(),
    selectedFolderIds: new Set(),
    selectFile: (id, multi = false) => set((state) => {
        if (multi) {
            const newSet = new Set(state.selectedFileIds);
            if (newSet.has(id)) newSet.delete(id);
            else newSet.add(id);
            return { selectedFileIds: newSet };
        }
        return { selectedFileIds: new Set([id]), selectedFolderIds: new Set() };
    }),
    deselectFile: (id) => set((state) => {
        const newSet = new Set(state.selectedFileIds);
        newSet.delete(id);
        return { selectedFileIds: newSet };
    }),
    selectFolder: (id, multi = false) => set((state) => {
        if (multi) {
            const newSet = new Set(state.selectedFolderIds);
            if (newSet.has(id)) newSet.delete(id);
            else newSet.add(id);
            return { selectedFolderIds: newSet };
        }
        return { selectedFolderIds: new Set([id]), selectedFileIds: new Set() };
    }),
    deselectFolder: (id) => set((state) => {
        const newSet = new Set(state.selectedFolderIds);
        newSet.delete(id);
        return { selectedFolderIds: newSet };
    }),
    clearSelection: () => set({ selectedFileIds: new Set(), selectedFolderIds: new Set() }),
    selectAll: (fileIds, folderIds = []) => set({
        selectedFileIds: new Set(fileIds),
        selectedFolderIds: new Set(folderIds)
    }),

    // View mode
    viewMode: 'grid',
    setViewMode: (mode) => set({ viewMode: mode }),

    // Modals
    previewFile: restoredPlayer.current,
    // Opening a file is an explicit user action, so show the full player. The
    // state restored during app bootstrap is assigned above and stays paused
    // and minimized until the user presses play.
    setPreviewFile: (file) => {
        try {setPlayerDismissed(!file)} catch { /* Playback works without storage. */ }
        set(file
            ? { previewFile: file, playQueue: [], originalQueue: null, queueIndex: -1, queueSource: 'other', isPlayerMinimized: false, playerRestoredFromStorage: false }
            : { previewFile: null, playQueue: [], originalQueue: null, queueIndex: -1, queueSource: 'other', isPlayerMinimized: false, playerRestoredFromStorage: false });
    },
    contentPreviewFile: null,
    isContentPreviewMinimized: false,
    contentPreviewHistory: [],
    setContentPreviewFile: (file) => { if(!file)sessionStorage.removeItem('komod-pack-preview-origin'); syncPreviewUrl(file); set(file ? { contentPreviewFile: file, isContentPreviewMinimized: false } : { contentPreviewFile: null, contentPreviewHistory: [], isContentPreviewMinimized: false }); },
    setContentPreviewMinimized: (isContentPreviewMinimized) => set({isContentPreviewMinimized}),
    openLinkedContentFile: (file) => { syncPreviewUrl(file); set((state) => ({
        contentPreviewFile: file,
        isContentPreviewMinimized: false,
        contentPreviewHistory: state.contentPreviewFile
            ? [...state.contentPreviewHistory, state.contentPreviewFile].slice(-20)
            : state.contentPreviewHistory,
    })); },
    goBackContentPreview: () => set((state) => {
        const previous = state.contentPreviewHistory[state.contentPreviewHistory.length - 1];
        if (!previous) return state;
        syncPreviewUrl(previous);
        return { contentPreviewFile: previous, contentPreviewHistory: state.contentPreviewHistory.slice(0, -1) };
    }),
    detailsFile: null,
    setDetailsFile: (file) => set({ detailsFile: file }),
    aiToolsFile: null,
    setAIToolsFile: (file) => set({ aiToolsFile: file }),

    renameFile: null,
    setRenameFile: (file) => set({ renameFile: file }),

    renameFolder: null,
    setRenameFolder: (folder) => set({ renameFolder: folder }),

    descriptionItem: null,
    setDescriptionItem: (item) => set({ descriptionItem: item }),

    moveItems: null,
    setMoveItems: (items) => set({ moveItems: items }),
    setMoveFiles: (files) => set({ moveItems: { files, folders: [] } }),
    selectedFiles: [],
    setSelectedFiles: (files) => set({ selectedFiles: files }),
    playlistFile: null,
    setPlaylistFile: (file) => set({ playlistFile: file, playlistFiles: file ? [file] : [] }),
    playlistFiles: [],
    setPlaylistFiles: (files) => set({ playlistFiles: files, playlistFile: files[0] || null }),

    showNewFolder: false,
    setShowNewFolder: (show) => set({ showNewFolder: show }),

    deleteConfirm: null,
    setDeleteConfirm: (item) => set({ deleteConfirm: item }),

    // Clipboard
    clipboard: null,
    setClipboard: (clipboard) => set({ clipboard }),

    // Player state
    isPlayerMinimized: Boolean(restoredPlayer.current) && restoredPlayer.minimized !== false,
    playerRestoredFromStorage: Boolean(restoredPlayer.current),
    setPlayerMinimized: (minimized) => set({ isPlayerMinimized: minimized }),
    playQueue: restoredPlayer.queue,
    originalQueue: null,
    queueIndex: restoredPlayer.queueIndex,
    queueSource: restoredPlayer.queueSource || 'other',
    repeatMode: restoredPlayer.repeatMode,
    autoAdvance: restoredPlayer.autoAdvance,
    startQueue: (files, index = 0, queueSource = 'other', restored = false, shuffled = false) => set((state) => {
        try {setPlayerDismissed(false)} catch { /* optional persistence */ }
        const entries = normalizeQueueEntries(files);
        const originalQueue = shuffled && entries.length > 1 ? entries : null;
        const queue = originalQueue ? shuffleItems(originalQueue) : entries;
        const safeIndex = queue.length ? Math.min(Math.max(index, 0), queue.length - 1) : -1;
        return { playQueue: queue, originalQueue, queueIndex: safeIndex, queueSource, previewFile: queue[safeIndex] || null, isPlayerMinimized: restored, playerRestoredFromStorage: restored, autoAdvance: queue.length > 1 ? true : state.autoAdvance };
    }),
    playQueueItem: (index) => set((state) => {
        if (index < 0 || index >= state.playQueue.length) return state;
        return { queueIndex: index, previewFile: state.playQueue[index], playerRestoredFromStorage: false };
    }),
    playNext: () => {
        let changed = false;
        set((state) => {
            const next = nextQueueIndex(state.playQueue.length, state.queueIndex, state.repeatMode);
            if (next === null) return state;
            changed = true;
            return { queueIndex: next, previewFile: state.playQueue[next], playerRestoredFromStorage: false };
        });
        return changed;
    },
    playPrevious: () => {
        let changed = false;
        set((state) => {
            const previous = previousQueueIndex(state.playQueue.length, state.queueIndex, state.repeatMode);
            if (previous === null) return state;
            changed = true;
            return { queueIndex: previous, previewFile: state.playQueue[previous], playerRestoredFromStorage: false };
        });
        return changed;
    },
    shuffleQueue: () => set((state) => {
        if (state.playQueue.length < 2) return state;
        if (state.originalQueue) {
            const queueIndex = state.originalQueue.indexOf(state.playQueue[state.queueIndex]);
            if (queueIndex >= 0) return { playQueue: state.originalQueue, queueIndex, originalQueue: null };
        }
        const result = shuffleRemainingQueue(state.playQueue, state.queueIndex);
        return { playQueue: result.queue, originalQueue: state.playQueue, queueIndex: result.currentIndex, previewFile: result.queue[result.currentIndex] || state.previewFile, autoAdvance: true };
    }),
    reverseQueue: () => set((state) => {
        if (state.playQueue.length < 2) return state;
        const next = [...state.playQueue].reverse();
        const queueIndex = state.playQueue.length - 1 - state.queueIndex;
        return { playQueue: next, originalQueue: null, queueIndex, previewFile: next[queueIndex] || state.previewFile };
    }),
    removeQueueItem: (index) => set((state) => {
        if (index < 0 || index >= state.playQueue.length || index === state.queueIndex) return state;
        const next = state.playQueue.filter((_, itemIndex) => itemIndex !== index);
        const queueIndex = index < state.queueIndex ? state.queueIndex - 1 : state.queueIndex;
        return { playQueue: next, originalQueue: null, queueIndex, previewFile: next[queueIndex] || state.previewFile };
    }),
    moveQueueItem: (from, to) => set((state) => {
        const result = moveQueueEntry(state.playQueue, from, to, state.queueIndex);
        if (!result) return state;
        return { playQueue: result.queue, originalQueue: null, queueIndex: result.currentIndex, previewFile: result.queue[result.currentIndex] || state.previewFile };
    }),
    appendQueueItems: (files) => set((state) => {
        const existing = new Set(state.playQueue.map(item => item.id));
        const additions = files.filter(item => !existing.has(item.id) && ['audio','video'].includes(item.file_type));
        return additions.length ? {originalQueue:null,playQueue:[...state.playQueue,...additions.map(createQueueEntry)]} : state;
    }),
    setRepeatMode: (repeatMode) => set({ repeatMode }),
    setAutoAdvance: (autoAdvance) => set({ autoAdvance }),
    clearQueue: () => set({ playQueue: [], originalQueue: null, queueIndex: -1, queueSource: 'other' }),

    // Search
    searchQuery: '',
    setSearchQuery: (query) => set({ searchQuery: query }),

    // Filter
    fileTypeFilter: fileTypesFromLocation(),
    setFileTypeFilter: (type) => set((state) => {
        if (type === null) return { fileTypeFilter: [] };
        if (Array.isArray(type)) return { fileTypeFilter: type.filter(Boolean) };
        return {
            fileTypeFilter: state.fileTypeFilter.includes(type)
                ? state.fileTypeFilter.filter((item) => item !== type)
                : [...state.fileTypeFilter, type],
        };
    }),

    // Context menu - only one can be open at a time
    activeContextMenu: null,
    setActiveContextMenu: (menu) => set({ activeContextMenu: menu }),

    // Toast Notifications
    toasts: [],
    addToast: (message, type = 'success') => set((state) => {
        if (state.toasts.some(toast => toast.message === message && toast.type === type)) return state;
        const id = Math.random().toString(36).substring(2, 9);
        return { toasts: [...state.toasts.slice(-1), { id, message, type }] };
    }),
    removeToast: (id) => set((state) => ({
        toasts: state.toasts.filter((t) => t.id !== id),
    })),

    // Drag Selection Box
    selectionBox: null,
    setSelectionBox: (box) => set({ selectionBox: box }),
}));

let lastSavedPlayerState = '';
useAppStore.subscribe((state, previous) => {
    if (state.playQueue === previous.playQueue && state.previewFile === previous.previewFile &&
        state.queueIndex === previous.queueIndex && state.repeatMode === previous.repeatMode &&
        state.queueSource === previous.queueSource && state.autoAdvance === previous.autoAdvance &&
        state.isPlayerMinimized === previous.isPlayerMinimized) return;
    try {
        const queue = state.playQueue.filter(restorableMedia).slice(0, 250);
        const current = restorableMedia(state.previewFile) ? state.previewFile : null;
        const payload: SavedPlayerState = {
            version: 1,
            queue,
            queueIndex: queue.length ? Math.min(Math.max(state.queueIndex, 0), queue.length - 1) : -1,
            current,
            repeatMode: state.repeatMode,
            autoAdvance: state.autoAdvance,
            queueSource: state.queueSource,
            minimized: state.isPlayerMinimized,
        };
        const serialized = JSON.stringify(payload);
        if (serialized === lastSavedPlayerState) return;
        lastSavedPlayerState = serialized;
        if (!current && !queue.length) localStorage.removeItem(playerStorageKey());
        else localStorage.setItem(playerStorageKey(), serialized);
    } catch {
        // Playback must continue even when browser storage is unavailable/full.
    }
});

window.addEventListener('storage', event => {
    if (event.key === `${playerStorageKey()}:closed` && event.newValue === 'true') useAppStore.getState().setPreviewFile(null);
});
