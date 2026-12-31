import { takeTimings } from './timing';
/**
 * API client and hooks for the Komod backend.
 */
import axios, { type AxiosRequestConfig } from 'axios';
import { useMemo } from 'react';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { cachedCurrentUser, clearCurrentAccountSession, syncCurrentAccount, updateCurrentAccountTokens } from './accounts';
import { queueOfflineMutation, shouldQueueOffline } from './offlineMutations';
import { isEffectivelyOnline, markServerReachable, markServerUnreachable } from './connectivity';
import { getServerOrigin } from './serverOrigin';
import { constrainedNetwork, retryOrigin } from './networkQuality';
import { moveFilesInList, moveFoldersInList, removeFilesFromList, removeFoldersFromList, updateFileInList, updateFolderInList } from './libraryCache';

export { getServerOrigin };
export const resolveServerUrl = (value: string) => value.startsWith('/') ? `${getServerOrigin()}${value}` : value;

// Types
export interface User {
    can_attach_kashoob?: boolean;
    id: number;
    telegram_id: number;
    username: string | null;
    first_name: string | null;
    last_name: string | null;
    created_at: string;
    last_active: string;
    display_name?: string | null;
    is_active?: boolean;
    is_admin?: boolean;
    can_use_monitors?: boolean;
    can_create_rooms?: boolean;
    storage_channel_configured?: boolean;
    login_username?: string | null;
    has_profile_photo?: boolean;
    profile_photo_updated_at?: string | null;
}

export interface AuthSession { id: string; device_name: string; device_model?: string | null; user_agent?: string | null; ip_address?: string | null; created_at: string; last_seen_at: string; current: boolean; }
export interface PasswordRegistrationResponse { status:'pending_approval'; message:string; username:string; }
export interface Workspace { user_id: number; telegram_id: number; name: string; username?: string | null; permission: 'owner' | 'read' | 'write'; folder_ids: number[]; file_ids: number[]; }
export interface AdminUser extends User { total_size: number; file_count: number; session_count: number; tts_daily_limit:number; tts_max_chars:number; tts_used_today:number; tts_total_jobs:number; tts_total_chars:number; stt_daily_limit:number; stt_max_seconds:number; stt_used_today:number; stt_total_jobs:number; stt_total_seconds:number; link_hourly_limit:number; link_daily_limit:number; link_monthly_limit:number; }
export interface AdminStats { active_users: number; total_users: number; total_files: number; total_size: number; tts_jobs_today:number; tts_total_jobs:number; tts_total_chars:number; stt_jobs_today:number; stt_total_jobs:number; stt_total_seconds:number; }
export interface ServiceHealthItem { key:string; label:string; status:'healthy'|'warning'|'error'|'disabled'; message:string; queued:number; active:number; latency_ms?:number|null; }
export interface StuckJob { id:string; kind:string; title:string; state:string; progress:number; updated_at:string; }
export interface AdminHealth { timings?:{label:string;count:number;p50:number;p95:number}[]; checked_at:string; overall:'healthy'|'warning'|'error'; services:ServiceHealthItem[]; stuck_jobs:StuckJob[]; }
export interface AdminErrorLog { id:number; error_id:string; method:string; path:string; message:string; resolved:boolean; created_at:string; }
export interface InstagramConnectionHealth { checked_at:string; token_ok:boolean; account_matches:boolean; messages_subscribed:boolean; username?:string|null; error?:string|null; }
export interface InstagramTokenStatus { has_token:boolean; source:'database'|'env'|'none'; expires_at?:string|null; days_remaining?:number|null; last_refreshed_at?:string|null; last_error?:string|null; last_error_at?:string|null; needs_refresh:boolean; }
export interface InstagramInboxStatus { configured:boolean; reply_configured:boolean; callback_url:string; total_senders:number; pending_senders:number; default_hourly_limit:number; default_daily_limit:number; default_monthly_limit:number; connection_health?:InstagramConnectionHealth|null; token_status?:InstagramTokenStatus|null; }
export interface InstagramInboxSender { id:number; instagram_user_id:string; username?:string|null; display_name?:string|null; pairing_code:string; telegram_user_id?:number|null; telegram_id?:number|null; telegram_name?:string|null; approved:boolean; blocked:boolean; save_to_library:boolean; selected_destination_id?:number|null; selected_destination_name?:string|null; hourly_limit:number; daily_limit:number; monthly_limit:number; hourly_used:number; daily_used:number; monthly_used:number; pairing_message_sent:boolean; received_count:number; forwarded_count:number; last_message_at?:string|null; created_at:string; }
export interface RoomMember { user_id:number; telegram_id:number; name:string; username?:string|null; role:'owner'|'controller'|'viewer'; }
export interface RoomMessage { id:number; user_id:number; name:string; content:string; created_at:string; client_id?:string|null; pending?:boolean; }
export interface WatchRoom { id:string; name:string; theme:string; has_password:boolean; max_members:number; chat_enabled:boolean; voice_enabled:boolean; queue_visible_to_viewers:boolean; current_index:number; playback_position:number; playback_rate:number; is_playing:boolean; state_updated_at:string; expires_at:string; created_at:string; owner_user_id:number; owner_name:string; my_role:'owner'|'controller'|'viewer'|null; members:RoomMember[]; items:TelegramFile[]; messages?:RoomMessage[]; }
export interface RoomCreatePayload { name:string; theme:string; password?:string; expires_in_minutes:number; max_members:number; chat_enabled:boolean; voice_enabled:boolean; queue_visible_to_viewers?:boolean; playlist_id?:number; file_ids:number[]; allowed_users:string[]; controllers:string[]; }
export interface AccountPreferences { delete_storage_files: boolean; youtube_caption_template: string; instagram_caption_template: string; incoming_routing_mode:'all'|'type'; incoming_folder_id:number|null; incoming_type_folders:Partial<Record<'text'|'video'|'audio'|'image'|'document',number|null>>; }
export interface TagDefinition { name: string; color: string; category?: string; parent?:string; hidden?:boolean; manual?:boolean; file_count?: number; }
export interface TagSettings { tags: TagDefinition[]; excluded_tags: string[]; show_file_tags: boolean; display_limit: number; }
export interface SavedFilter {
    id: string;
    name: string;
    query: string;
    file_types: Array<'video'|'audio'|'image'|'document'|'text'>;
    favorite_only: boolean;
    sort: string;
}
export interface VaultStatus { configured: boolean; }
export interface StorageChannelItem { channel_id:number; title?:string|null; active:boolean; }
export interface StorageChannel { configured: boolean; channel_id?: number | null; title?: string | null; channels:StorageChannelItem[]; }
export interface TTSVoice { value: string; label: string; description: string; gender: 'female'|'male'; pitch: 'low'|'medium'|'high'; }
export interface TTSModelOption { value:string; label:string; description:string; profile:'quality'|'economy'|'custom'; cost:number; }
export interface AIModelOption { value:string; label:string; description:string; profile?:'quality'|'economy'|'custom'; cost:number; }
export interface SpeechQuota { limit:number; used:number; remaining:number|null; }
export interface TTSSettings { voice: string; style: string; speed: number; model: string; stt_model:string; stt_mode:'verbatim'|'smart'; text_model:string; ai_routing_mode:'auto'|'economy'|'quality'|'manual'; custom_tts_models:string[]; custom_stt_models:string[]; custom_text_models:string[]; auto_expression: boolean; gender: 'all'|'female'|'male'; pitch: 'all'|'medium'|'low'|'high'; use_case: 'general'|'audiobook'|'podcast'|'story'|'education'|'news'|'advertising'|'accessibility'; folder_id: number|null; available: boolean; personal_key_count?: number; voices: TTSVoice[]; models:TTSModelOption[]; stt_models:AIModelOption[]; text_models:AIModelOption[]; model_costs:Record<string,number>; can_edit_model_costs:boolean; quota:{tts:SpeechQuota;stt:SpeechQuota}; }
export interface AIModelCatalog { tts_models:string[]; stt_models:string[]; text_models:string[]; models:TTSModelOption[]; stt_models_available:AIModelOption[]; text_models_available:AIModelOption[]; costs:Record<string,number>; can_edit:boolean; }
export interface GeminiKeySummary { count:number; masked:string[]; }
export interface GeminiKeyHealth { masked:string; status:'healthy'|'limited'|'denied'|'unreachable'|'error'; message:string; }
export interface FileMetadataSuggestion { title:string; description:string; tags:string[]; }
export interface SmartSearchExpansion { query:string; terms:string[]; }
export interface RelatedFilesResult { files:TelegramFile[]; terms:string[]; }
export interface FileInsights { summary:string; key_points:string[]; topics:string[]; }
export interface FolderSuggestion { folder_id:number; name:string; path:string; reason:string; confidence:number; }
export interface FileQuestionTurn { role:'user'|'assistant'; content:string; }
export interface TTSJobStatus { id: string; state: 'queued'|'paused'|'synthesizing'|'merging'|'uploading'|'done'|'error'|'cancelled'; message: string; progress: number; chunks_total: number; chunks_done: number; title: string; model?:string; file_id?: number; stream_url?: string; created_at: string; finished_at?: string; }
export interface STTJobStatus { id:string; source_file_id:number; title:string; output_mode?:'temporary'|'save'; model?:string; state:'queued'|'downloading'|'transcribing'|'saving'|'done'|'error'|'cancelled'; message:string; progress:number; content?:string; file_id?:number; created_at:string; finished_at?:string; }

export interface Folder {
    has_active_share?: boolean | null;
    id: number;
    name: string;
    description: string | null;
    parent_id: number | null;
    user_id: number;
    created_at: string;
    updated_at: string;
    file_count: number;
    is_favorite?: boolean;
    is_pinned?: boolean;
    is_default?: boolean;
    is_hidden?: boolean;
    is_blurred?: boolean;
    color?: string | null;
    icon?: string | null;
    cover_file_id?: number | null;
    cover_url?: string | null;
    children?: Folder[];
}

export interface TelegramFile {
    /** Local-only handle. Object URLs are owned by the active viewer. */
    offlineBlob?: Blob;
    id: number;
    user_id: number;
    folder_id: number | null;
    file_id: string;
    file_unique_id: string;
    file_name: string;
    description: string | null;
    prefer_text_view?: boolean;
    artist?: string | null;
    _packCaption?: string;
    file_size: number;
    mime_type: string | null;
    file_type: 'video' | 'audio' | 'document' | 'image' | 'text';
    duration: number | null;
    width: number | null;
    height: number | null;
    created_at: string;
    updated_at: string;
    stream_url: string;
    thumbnail_url: string | null;
    last_pos?: number;
    public_hash?: string;
    public_stream_url?: string;
    public_expires_at?: string | null;
    public_allow_download?: boolean;
    public_view_limit?: number | null;
    public_view_count?: number;
    public_password_protected?: boolean;
    _queueEntryId?: string;
    _playlistId?: number;
    _playlistItemId?: number;
    is_favorite?: boolean;
    is_pinned?: boolean;
    is_hidden?: boolean;
    is_blurred?: boolean;
    is_shortcut?: boolean;
    audio_stream_url?: string | null;
    audio_variant_size?: number | null;
    compatible_video_stream_url?: string | null;
    compatible_video_size?: number | null;
    tags?: string[];
}

export interface FileListResponse {
    files: TelegramFile[];
    total: number;
    page: number;
    per_page: number;
    search_mode?: 'exact' | 'fuzzy';
    suggestions?: string[];
}

export interface LibraryChangeDetail {
    updatedFiles?: TelegramFile[];
    deletedFileIds?: number[];
    movedFileIds?: number[];
    targetFolderId?: number | null;
}

// Axios-only metadata. These hooks update caches themselves, including
// accumulated pages that no longer have an active query observer.
const managed: Pick<AxiosRequestConfig,'timeout'> & {libraryManaged:true} = {libraryManaged:true};
const publishLibraryChange = (detail: LibraryChangeDetail) => {
    window.dispatchEvent(new CustomEvent<LibraryChangeDetail>('komod-library-changed', { detail }));
};
export interface PlayerState { files: TelegramFile[]; current_index: number; repeat_mode: 'off'|'all'|'one'; position: number; updated_at?: string|null; }

export interface ActivityFeed {
    continue_watching: TelegramFile[];
    recent: TelegramFile[];
    favorites: TelegramFile[];
}

export interface PlaylistItem {
    id: number;
    position: number;
    added_at: string;
    file: TelegramFile;
}

export interface PlaylistSummary {
    id: number;
    name: string;
    description: string | null;
    item_count: number;
    total_duration: number;
    cover_url: string | null;
    cover_file_id: number | null;
    cover_media_ids: number[];
    cover_is_manual: boolean;
    cover_urls: string[];
    audio_count: number;
    video_count: number;
    preview_names: string[];
    position?: number;
    created_at: string;
    updated_at: string;
}

export interface Playlist extends PlaylistSummary {
    items: PlaylistItem[];
}

export interface PackItem {
    id: number;
    position: number;
    caption: string | null;
    added_at: string;
    file: TelegramFile;
}

export interface PackSummary {
    id: number;
    name: string;
    description: string | null;
    parent_folder_id: number | null;
    item_count: number;
    cover_file_id: number | null;
    cover_position_x: number;
    cover_position_y: number;
    cover_zoom: number;
    hide_member_files: boolean;
    is_blurred: boolean;
    cover_url: string | null;
    cover_urls: string[];
    preview_names: string[];
    type_counts: Record<string, number>;
    position: number;
    created_at: string;
    updated_at: string;
}

export interface Pack extends PackSummary { items: PackItem[]; }

export type SortField = 'name' | 'type' | 'size' | 'duration' | 'created' | 'updated' | 'count';
export type SortDirection = 'asc' | 'desc';
export interface SortCriterion { field: SortField; direction: SortDirection; }
export const serializeSort = (criteria: SortCriterion[]): string =>
    criteria.map(({ field, direction }) => `${field}:${direction}`).join(',');

export const canPreviewText = (file: TelegramFile): boolean =>
    file.file_type === 'text' || (file.file_type === 'document' && (
        file.mime_type?.startsWith('text/') ||
        ['application/json', 'application/xml'].includes(file.mime_type || '') ||
        /\.(txt|md|json|csv|log|xml|ya?ml)$/i.test(file.file_name)
    ));

export interface BotInfo {
    username: string;
    name?: string;
    server_version: string;
}

export interface LoginCodeResponse {
    code: string;
    expires_at: string;
}

export interface StorageStats {
    total_size: number;
    total_files: number;
    by_type: Array<{ type: TelegramFile['file_type']; count: number; size: number }>;
    limit: number;
}

export interface AuthResponse {
    access_token: string;
    refresh_token: string;
    user: User;
}
export interface CredentialsStatus { enabled: boolean; username?: string | null; two_factor_enabled: boolean; recovery_available: boolean; }
export interface TwoFactorSetup { secret:string; provisioning_uri:string; setup_token:string; }

export function getKomodDeviceId(): string {
    const storageKey = 'komod-device-id';
    const existing = localStorage.getItem(storageKey);
    if (existing) return existing;
    const generated = typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(storageKey, generated);
    return generated;
}

let browserDeviceModel = localStorage.getItem('komod-device-model') || '';
const userAgentData = (navigator as Navigator & {userAgentData?: {getHighEntropyValues?: (hints:string[])=>Promise<{model?:string}>}}).userAgentData;
const deviceModelReady = userAgentData?.getHighEntropyValues
    ? userAgentData.getHighEntropyValues(['model']).then(value=>{
        if (value.model?.trim()) { browserDeviceModel=value.model.trim().slice(0,80);localStorage.setItem('komod-device-model',browserDeviceModel); }
    }).catch(()=>undefined)
    : Promise.resolve();

// API client
export const api = axios.create({
    baseURL: `${getServerOrigin()}/api`,
    timeout: 15000,
});

const MEDIA_URL_KEYS = new Set(['stream_url', 'thumbnail_url', 'cover_url', 'public_stream_url', 'audio_stream_url', 'compatible_video_stream_url']);
const resolveResponseMediaUrls = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(resolveResponseMediaUrls);
    if (!value || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    Object.entries(record).forEach(([key, item]) => {
        if (MEDIA_URL_KEYS.has(key) && typeof item === 'string') {
            const resolved = resolveServerUrl(item);
            const vaultToken = sessionStorage.getItem('komod-vault-token');
            record[key] = vaultToken && key !== 'public_stream_url' && !resolved.startsWith('blob:')
                ? `${resolved}${resolved.includes('?') ? '&' : '?'}vault_token=${encodeURIComponent(vaultToken)}`
                : resolved;
        }
        else if (key === 'cover_urls' && Array.isArray(item)) record[key] = item.map(url => typeof url === 'string' ? resolveServerUrl(url) : url);
        else resolveResponseMediaUrls(item);
    });
    return value;
};

// Add auth token to requests
api.interceptors.request.use(async (config) => {
    if (String(config.url||'').startsWith('/auth/') && !browserDeviceModel)
        await Promise.race([deviceModelReady,new Promise<void>(resolve=>window.setTimeout(resolve,1500))]);
    config.headers['X-Komod-Device-ID'] = getKomodDeviceId();
    if (browserDeviceModel && String(config.url||'').startsWith('/auth/')) config.headers['X-Komod-Device-Model'] = browserDeviceModel;
    const token = localStorage.getItem('access_token');
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
        if (config.baseURL===location.origin+'/api' && /^\/(?:files|folders|packs|playlists)\b/.test(config.url||'')) {
            const times=takeTimings();
            if (times) config.headers['X-Komod-Timing']=times;
        }
    }
    const vaultToken = sessionStorage.getItem('komod-vault-token');
    if (vaultToken) config.headers['X-Komod-Vault-Token'] = vaultToken;
    const workspace = localStorage.getItem('komod-active-workspace');
    if (workspace && !String(config.url || '').startsWith('/auth') && !String(config.url || '').startsWith('/accounts') && !String(config.url || '').startsWith('/admin') && !String(config.url || '').startsWith('/files/public-shares')) {
        config.headers['X-Workspace-User'] = workspace;
    }
    const method = String(config.method || 'get').toLowerCase();
    if (workspace && localStorage.getItem('komod-active-workspace-permission') === 'read' && !['get', 'head', 'options'].includes(method)) {
        return Promise.reject(new Error('این کمد با دسترسی فقط مشاهده باز شده و امکان تغییر ندارد.'));
    }
    return config;
});

// Queue for failed requests during token refresh
let isRefreshing = false;
let consecutiveNetworkFailures = 0;
let failedQueue: Array<{
    resolve: (token: string) => void;
    reject: (error: any) => void;
}> = [];

const processQueue = (error: any, token: string | null = null) => {
    failedQueue.forEach((prom) => {
        if (error) {
            prom.reject(error);
        } else {
            prom.resolve(token!);
        }
    });

    failedQueue = [];
};

const AUTH_CHALLENGE_ENDPOINTS = [
    '/auth/password/login', '/auth/telegram-token', '/auth/telegram-webapp', '/auth/verify-code',
];
export const isTwoFactorChallenge = (error:any):boolean =>
    Number(error?.response?.status)===401 && (
        String(error?.response?.headers?.['x-komod-otp-required']||'').toLowerCase()==='true' ||
        String(error?.response?.data?.detail||'').includes('تأیید دومرحله‌ای')
    );

// Handle 401 and 429 errors
api.interceptors.response.use(
    (response) => {
        consecutiveNetworkFailures = 0;
        markServerReachable();
        window.dispatchEvent(new Event('komod-server-reachable'));
        resolveResponseMediaUrls(response.data);
        const method=String(response.config.method||'get').toLowerCase();
        const requestPath=String(response.config.url||'');
        // Player checkpoints, AI reads and import status updates are not library edits.
        if (!('libraryManaged' in response.config) && ['post','put','patch','delete'].includes(method)
            && /^\/(?:(?:folders|packs)(?:\/.*)?|files\/(?:\d+(?:\/(?:text|description|text-first|share))?|upload|batch-(?:delete|move|update)|public-shares\/revoke))$/.test(requestPath)){
            queueMicrotask(()=>window.dispatchEvent(new CustomEvent('komod-library-changed',{detail:{method,url:requestPath}})));
        }
        return response;
    },
    async (error) => {
        const originalRequest = error.config;

        const errorId = String(error.response?.data?.error_id || error.response?.headers?.['x-request-id'] || '').trim();
        if (errorId && error.response?.status >= 500) {
            const responseData=error.response?.data;
            const detail = String(responseData&&typeof responseData==='object'&&responseData.detail ? responseData.detail : 'یک خطای پیش‌بینی‌نشده رخ داد.');
            if (!detail.includes(errorId)) error.response.data = {...(responseData&&typeof responseData==='object'?responseData:{}),detail:`${detail} کد پیگیری: ${errorId}`,error_id:errorId};
        }

        if (!error.response && error.code !== 'ERR_CANCELED') {
            consecutiveNetworkFailures += 1;
            // A single slow request, especially a large media transfer, does
            // not mean that the whole device is offline.
            if (!navigator.onLine || consecutiveNetworkFailures >= 3) {
                markServerUnreachable();
                window.dispatchEvent(new Event('komod-server-unreachable'));
            }
        }

        // Axios does not retry requests by itself. A brief VPN handover often
        // drops exactly one connection, so retry one idempotent API read after
        // a short pause. Never replay writes, cancellations, explicit offline
        // mode, or long timeouts: those need user intent or React Query's own
        // normal retry policy.
        const requestMethod = String(originalRequest?.method || 'get').toLowerCase();
        const backup = retryOrigin(originalRequest?.baseURL || '', originalRequest?.url || '');
        if (
            (error.code === 'ERR_NETWORK' || (backup && (error.code === 'ECONNABORTED' || [502,503,504].includes(error.response?.status))))
            && originalRequest && !originalRequest.signal?.aborted
            && ['get', 'head', 'options'].includes(requestMethod)
            && !originalRequest?._komodNetworkRetry
            && isEffectivelyOnline()
        ) {
            originalRequest._komodNetworkRetry = true;
            if (backup) originalRequest.baseURL = backup;
            await new Promise(resolve => window.setTimeout(resolve, 350));
            return api(originalRequest);
        }

        const isAuthChallenge = error.response?.status===401 && AUTH_CHALLENGE_ENDPOINTS.some(path=>String(originalRequest?.url||'').includes(path));
        if(isAuthChallenge)return Promise.reject(error);
        if (error.response?.status === 401 && !originalRequest._retry) {
            if (originalRequest.url.includes('/auth/refresh')) {
                // Refresh token itself failed/expired - clear everything
                clearCurrentAccountSession();
                localStorage.removeItem('access_token');
                localStorage.removeItem('refresh_token');
                localStorage.removeItem('user');
                if (!window.location.pathname.startsWith('/login') && !window.location.pathname.startsWith('/auth')) {
                    window.location.href = '/login';
                }
                return Promise.reject(error);
            }

            originalRequest._retry = true;
            if (isRefreshing) {
                return new Promise(function (resolve, reject) {
                    failedQueue.push({ resolve, reject });
                })
                    .then((token) => {
                        originalRequest.headers['Authorization'] = 'Bearer ' + token;
                        return api(originalRequest);
                    })
                    .catch((err) => {
                        return Promise.reject(err);
                    });
            }

            isRefreshing = true;

            try {
                const refreshToken = localStorage.getItem('refresh_token');
                if (!refreshToken) {
                    throw new Error('No refresh token available');
                }

                const { data } = await axios.post(`${getServerOrigin()}/api/auth/refresh`, {
                    refresh_token: refreshToken,
                }, { timeout: 8000 });

                const { access_token, refresh_token } = data;
                if (!access_token || !refresh_token) throw new Error('Invalid session refresh response');

                localStorage.setItem('access_token', access_token);
                localStorage.setItem('refresh_token', refresh_token);
                updateCurrentAccountTokens(access_token, refresh_token);

                api.defaults.headers.common['Authorization'] = 'Bearer ' + access_token;
                originalRequest.headers['Authorization'] = 'Bearer ' + access_token;

                processQueue(null, access_token);
                return api(originalRequest);
            } catch (err) {
                processQueue(err, null);
                const responseStatus = (err as { response?: { status?: number } })?.response?.status;
                if (!responseStatus || ![400, 401, 403].includes(responseStatus)) {
                    // A timeout/offline response must never sign the user out. Keep
                    // both tokens so the app can recover as soon as the network does.
                    return Promise.reject(err);
                }
                localStorage.removeItem('access_token');
                localStorage.removeItem('refresh_token');
                localStorage.removeItem('user');
                clearCurrentAccountSession();
                
                // فقط اگر در صفحه لاگین یا کال‌بک نیستیم ریدایرکت کن
                if (!window.location.pathname.startsWith('/login') && !window.location.pathname.startsWith('/auth')) {
                    window.location.href = '/login';
                }
                
                return Promise.reject(err);
            } finally {
                isRefreshing = false;
            }
        } else if (error.response?.status === 429) {
            console.log('[API] 429 Too Many Requests - rate limited');
            error.message = 'Too many requests. Please wait a moment and try again.';
        }
        
        return Promise.reject(error);
    }
);

async function runOrQueueMetadataMutation<T>(
    request:()=>Promise<T>,
    queued:Parameters<typeof queueOfflineMutation>[0],
    fallback:()=>T,
):Promise<T>{
    if(localStorage.getItem('komod-active-workspace-permission')==='read')throw new Error('این کمد فقط قابل مشاهده است.');
    if(!isEffectivelyOnline()){
        queueOfflineMutation(queued);return fallback();
    }
    try{return await request()}catch(error){if(!shouldQueueOffline(error))throw error;queueOfflineMutation(queued);return fallback()}
}
const offlineTempIds=new WeakMap<object,number>();
const offlineTempId=(value:object)=>{let id=offlineTempIds.get(value);if(!id){id=-Date.now();offlineTempIds.set(value,id)}return id};

// ============== Auth Hooks ==============

export const useCurrentUser = (enabled = true) => {
    return useQuery({
        queryKey: ['currentUser'],
        queryFn: async ({signal}) => {
            const { data } = await api.get<User>('/auth/me', { timeout: constrainedNetwork() ? 12000 : 8000, signal });
            return data;
        },
        enabled: enabled && !!localStorage.getItem('access_token'),
        initialData: cachedCurrentUser,
        initialDataUpdatedAt: 0,
        retry: (failureCount, error: any) => {
            const status = error?.response?.status;
            return isEffectivelyOnline() && failureCount < 2 && (!status || status === 429 || status >= 500);
        },
    });
};

export const useLoginWithCode = () => {
    return useMutation({
        mutationFn: async (payload: {code:string;otp?:string}) => {
            const { data } = await api.post<AuthResponse>('/auth/verify-code', payload);
            return data;
        },
    });
};

export const useLogoutAll = () => {
    return useMutation({
        mutationFn: async () => {
            await api.post('/auth/logout-all');
        },
    });
};

export const useBotInfo = () => {
    return useQuery({
        queryKey: ['botInfo'],
        queryFn: async () => {
            const { data } = await api.get<BotInfo>('/auth/bot/info');
            return data;
        },
        staleTime: Infinity,
    });
};

export const useGenerateLoginCode = () => {
    return useMutation({
        mutationFn: async () => {
            const { data } = await api.post<LoginCodeResponse>('/auth/generate-code');
            return data;
        },
    });
};

export const useVerifyLoginCode = () => {
    return useMutation({
        mutationFn: async (payload: {code:string;otp?:string}) => {
            const { data } = await api.post<AuthResponse>('/auth/verify-code', payload);
            return data;
        },
    });
};

// ============== Files Hooks ==============

export const useFiles = (folderId?: number | null, fileType?: string, search?: string, page = 1, sort = '', favoriteOnly = false, includePlaylistCovers = false, includeHidden = false, hiddenOnly = false, allLevels = false, enabled = true, exactTag?:string) => {
    const snapshotKey = () => libraryFileCacheKey(folderId,fileType,search,page,sort,favoriteOnly,includePlaylistCovers,includeHidden,hiddenOnly,allLevels);
    const cacheable = page === 1 && !search && !exactTag;
    const client = useQueryClient();
    const keyFor = (n:number) => ['files', folderId, fileType, search, n, sort, favoriteOnly, includePlaylistCovers, includeHidden, hiddenOnly, allLevels, ...(exactTag?[exactTag]:[])];
    return useQuery({
        queryKey: keyFor(page),
        queryFn: async ({signal}) => {
            const params: Record<string, any> = {};
            if (folderId !== undefined) params.folder_id = folderId;
            if (fileType) params.file_type = fileType;
            if (search) params.search = search;
            params.page = page;
            params.per_page = 50;
            if(page>1){
                const previous=client.getQueryState<FileListResponse>(keyFor(page-1));
                const data=previous?.data;
                if(!previous?.isInvalidated && data?.page===page-1 && data.files.length===data.per_page){
                    params.after_id=data.files[data.files.length-1]?.id;
                }
            }
            if (sort) params.sort = sort;
            if (favoriteOnly) params.favorite_only = true;
            if (includePlaylistCovers) params.include_playlist_covers = true;
            if (includeHidden) params.include_hidden = true;
            if (hiddenOnly) params.hidden_only = true;
            if (allLevels) params.all_levels = true;
            if (exactTag) params.exact_tag = exactTag;
            const cacheKey = cacheable ? snapshotKey() : undefined;
            if(offlineRequested()) return (cacheKey?readJsonCache<FileListResponse>(cacheKey):undefined) || {files:[],total:0,page,per_page:50,search_mode:'exact' as const,suggestions:[]};
            const { data } = await api.get<FileListResponse>('/files', { params, signal });
            if (!validFilePage(data)) throw new Error('پاسخ فهرست فایل‌ها ناقص است.');
            if(cacheKey)writeJsonCache(cacheKey,data);
            return data;
        },
        initialData: () => cacheable?readJsonCache<FileListResponse>(snapshotKey()):undefined,
        initialDataUpdatedAt: 0,
        staleTime: 30000,
        gcTime: search || page > 1 ? 60_000 : 5 * 60_000,
        enabled,
    });
};

export interface AudioInfo {
    acoustid_configured?:boolean;
    custom?: boolean;
    source_url?: string;
    can_attach_kashoob?: boolean;
    artist: string | null;
    lyrics: string | null;
}

const recentArtists=new Map<string,string>();
export function useAudioInfo(file?: TelegramFile | null, findLyrics=false) {
    const id = file?.file_type === 'audio' ? file.id : 0;
    const client=useQueryClient();
    const key=['audio-info', localStorage.getItem('komod-current-account'), file?.user_id, id, file?.file_unique_id, localStorage.getItem('komod-active-workspace-permission')];
    const cached=client.getQueryData<AudioInfo>(key);
    const lookup=findLyrics&&!file?.is_hidden;
    // Keep only the track identity in this tab. Never store lyrics or vault metadata.
    const memoKey=id>0&&!file?.is_hidden&&file?.file_unique_id&&key[1]
        ? JSON.stringify([...key,file.file_name]) : null;
    const remembered=memoKey?recentArtists.get(memoKey):undefined;
    return useQuery({
        queryKey: lookup?[...key,'lookup']:key,
        initialData:lookup&&cached?.lyrics?cached:undefined,
        placeholderData:(lookup?cached:undefined)??(remembered?{artist:remembered,lyrics:null}:undefined),
        enabled: id > 0 && Boolean(localStorage.getItem('access_token')),
        queryFn: async ({signal}) => {
            const {data}=await api.get<AudioInfo>(`/stream/${id}/audio-info`, {signal, timeout: 30000, params:lookup?{lookup:true}:undefined});
            if(memoKey&&!signal.aborted){
                recentArtists.delete(memoKey);
                if(data.artist)recentArtists.set(memoKey,data.artist);
                if(recentArtists.size>100)recentArtists.delete(recentArtists.keys().next().value!);
            }
            if(lookup&&data.lyrics&&!signal.aborted)client.setQueryData(key,data);
            return data;
        },
        staleTime: query => file?.is_hidden ? 0 : query.state.data?.lyrics ? 30 * 60_000 : 5 * 60_000,
        gcTime: file?.is_hidden ? 0 : 60 * 60_000,
        retry: false,
    });
}

export const useFile = (fileId: number, enabled = true) => {
    return useQuery({
        queryKey: ['file', fileId],
        queryFn: async ({signal}) => {
            const { data } = await api.get<TelegramFile>(`/files/${fileId}`, {signal});
            return data;
        },
        enabled: enabled && !!fileId,
    });
};

export const useUpdateFile = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationKey: ['edit-file'],
        mutationFn: async ({ id, ...data }: { id: number; file_name?: string; artist?: string | null; description?: string | null; folder_id?: number | null; is_favorite?: boolean; is_pinned?: boolean; is_hidden?: boolean; is_blurred?: boolean; tags?: string[] }) => {
            const cached=queryClient.getQueryData<TelegramFile>(['file',id]);
            // A description editor must only report success after the server
            // has persisted the text. Quietly queueing this change made the UI
            // look saved while the database still contained the old caption.
            if ('artist' in data) return (await api.patch<TelegramFile>(`/files/${id}`, data,managed)).data;
            if (Object.prototype.hasOwnProperty.call(data, 'description')) {
                const expected=String(data.description||'').trim();
                const updated=(await api.put<TelegramFile>(`/files/${id}/description`,{description:expected},managed)).data;
                if(String(updated.description||'')!==expected)throw new Error('سرور مقدار ذخیره‌شده توضیحات را تأیید نکرد.');
                return updated;
            }
            return runOrQueueMetadataMutation(
                async()=>(await api.patch<TelegramFile>(`/files/${id}`,data,managed)).data,
                {entity:data.tags!==undefined?'tag':'folder',method:'patch',url:`/files/${id}`,payload:data,baseUpdatedAt:cached?.updated_at},
                ()=>({...cached,id,...data,updated_at:new Date().toISOString()} as TelegramFile),
            );
        },
        onMutate: async ({id,...data}) => {
            // Leave unrelated in-flight pages alone. They may have no data yet.
            const affected = {queryKey:['files'], predicate:({state}:{state:{data:unknown}})=>
                !!(state.data as FileListResponse|undefined)?.files.some(file=>file.id===id)};
            await Promise.all([queryClient.cancelQueries({queryKey:['file',id]}),queryClient.cancelQueries(affected)]);
            const detail=queryClient.getQueryData<TelegramFile>(['file',id]);
            const lists=queryClient.getQueriesData<FileListResponse>(affected);
            queryClient.setQueryData<TelegramFile>(['file',id],current=>current?{...current,...data}:current);
            lists.forEach(([key,current])=>{const moved=Object.prototype.hasOwnProperty.call(data,'folder_id')?moveFilesInList(current,[id],data.folder_id??null,key[1],Boolean(key[10])):current;queryClient.setQueryData(key,updateFileInList(moved,id,data))});
            return {detail,lists};
        },
        onError: (_error,{id,...changes},context) => {
            queryClient.setQueryData(['file',id],context?.detail);
            context?.lists.forEach(([key,before])=>{
                const previous=before?.files.find(file=>file.id===id);
                if (!previous) return;
                // Another star or edit may already have succeeded in the same list.
                queryClient.setQueryData<FileListResponse>(key,current=>{
                    if (!current) return;
                    if ('folder_id' in changes && !current.files.some(file=>file.id===id)) {
                        const files=current.files.slice();
                        files.splice(before!.files.indexOf(previous),0,previous);
                        return {...current,files,total:current.total+1};
                    }
                    return {...current,files:current.files.map(file=>file.id===id?previous:file)};
                });
            });
        },
        onSuccess: (updated,variables) => {
            queryClient.setQueryData(['file',variables.id],updated);
            queryClient.setQueriesData<InfiniteData<FileListResponse>>({queryKey:['chat-drawer']}, history=>{
                if (!history?.pages.some(page=>page.files.some(file=>file.id===variables.id))) return history;
                return {...history,pages:history.pages.map(page=>updateFileInList(page,variables.id,updated)!)};
            });
            if('artist' in variables||'file_name' in variables){
                queryClient.invalidateQueries({queryKey:['audio-info',localStorage.getItem('komod-current-account'),updated.user_id,updated.id]});
            }
            queryClient.setQueriesData<FileListResponse>({queryKey:['files'],predicate:({state})=>
                !!(state.data as FileListResponse|undefined)?.files.some(file=>file.id===variables.id)},current =>
                updateFileInList(current, variables.id, updated));
            const favoriteOnly = 'is_favorite' in variables && Object.keys(variables).length === 2;
            // A star cannot change ordinary list membership or folder counts.
            // Reconcile favorite filters and lists sorted by modification date.
            queryClient.invalidateQueries({queryKey:['files'], predicate:({queryKey:key}) =>
                !favoriteOnly || key[6] === true || String(key[5]).includes('updated')});
            if ('folder_id' in variables || 'is_hidden' in variables) {
                queryClient.invalidateQueries({ queryKey: ['folders'] });
                queryClient.invalidateQueries({ queryKey: ['folderTree'] });
            }
            if ('file_name' in variables || 'is_hidden' in variables) queryClient.invalidateQueries({queryKey:['packs']});
            if ('tags' in variables || 'description' in variables || 'is_hidden' in variables)
                queryClient.invalidateQueries({ queryKey: ['tag-settings'] });
            queryClient.invalidateQueries({ queryKey: ['activity'] });
            queryClient.setQueriesData<Pack>({queryKey:['packs','detail']}, pack => {
                if (!pack?.items.some(item=>item.file.id===updated.id)) return pack;
                return {...pack,items:pack.items.map(item=>item.file.id===updated.id?{...item,file:updated}:item)};
            });
            publishLibraryChange({ updatedFiles: [updated] });
        },
    });
};

const removeFilesFromCachedPack = (pack: Pack | undefined, ids: Set<number>) => {
    if (!pack) return pack;
    const items = pack.items.filter(item => !ids.has(item.file.id));
    const typeCounts = items.reduce<Record<string, number>>((counts, item) => {
        counts[item.file.file_type] = (counts[item.file.file_type] || 0) + 1;
        return counts;
    }, {});
    return {
        ...pack,
        items,
        item_count: items.length,
        preview_names: items.slice(0, 2).map(item => item.file.file_name),
        type_counts: typeCounts,
        cover_file_id: pack.cover_file_id && ids.has(pack.cover_file_id) ? null : pack.cover_file_id,
    };
};

/** Return page one immediately. Callers explicitly request subsequent pages. */
export const useAllFiles = (fileType?: string, search?: string, sort = 'created:desc', enabled = true, folderId?:number|null) => {
    const query = useInfiniteQuery({
        queryKey: ['all-files-picker', fileType, search, sort, folderId ?? (folderId===null?'root':'all'), packCacheScope()],
        initialPageParam: {page:1, after:undefined as number|undefined},
        queryFn: async ({signal, pageParam}) => (await api.get<FileListResponse>('/files', {
            params: {file_type:fileType || undefined, search:search || undefined, sort,
                     per_page:100, all_levels:folderId===undefined, folder_id:folderId??undefined, root_only:folderId===null||undefined, page:pageParam.page, after_id:pageParam.after},
            signal,
        })).data,
        getNextPageParam: last => last.files.length && last.page * last.per_page < last.total
            ? {page:last.page+1, after:last.files[last.files.length-1].id} : undefined,
        enabled,
        staleTime: 30_000,
        gcTime: 60_000,
    });
    const data = useMemo(() => query.data && ({
        ...query.data.pages[0], files: query.data.pages.flatMap(page => page.files),
    }), [query.data]);
    return {data, isFetching:query.isFetching, hasNextPage:query.hasNextPage, fetchNextPage:query.fetchNextPage};
};

type ProfilePhotoState = { has_profile_photo:boolean; profile_photo_updated_at:string|null };
const updateCachedProfile=(client:ReturnType<typeof useQueryClient>,state:ProfilePhotoState|Pick<User,"display_name">)=>{
    client.setQueryData<User>(['currentUser'],current=>{
        if(!current)return current;
        const next={...current,...state};syncCurrentAccount(next);return next;
    });
};
function useProfileChange<T, R extends ProfilePhotoState|Pick<User,'display_name'>>(
    field:'name'|'photo', send:(value:T)=>Promise<R>
){
    const client=useQueryClient();
    const account=localStorage.getItem('komod-current-account');
    const isCurrent=()=>account===localStorage.getItem('komod-current-account');
    return useMutation({
        scope:{id:'profile-'+account+'-'+field},
        mutationFn:async(value:T)=>{
            if(!isCurrent())throw new Error('Account changed');
            return send(value);
        },
        onSuccess:state=>{if(isCurrent())updateCachedProfile(client,state)},
    });
}

export const useUpdateDisplayName=()=>useProfileChange('name',async(display_name:string)=>
    (await api.patch<{display_name:string}>('/accounts/profile',{display_name})).data
);
export const useUpdateProfilePhoto=()=>useProfileChange('photo',async(file:globalThis.File)=>{
    const form=new FormData();
    form.append('upload',file,file.name);
    return (await api.post<ProfilePhotoState>('/accounts/profile-photo',form)).data;
});
export const useDeleteProfilePhoto=()=>useProfileChange('photo',async(_:void)=>{
    await api.delete('/accounts/profile-photo');
    return {has_profile_photo:false,profile_photo_updated_at:null} satisfies ProfilePhotoState;
});

export const useSuggestFileMetadata = () => useMutation({
    mutationFn: async (id:number) => (await api.post<FileMetadataSuggestion>(`/files/${id}/ai-metadata`)).data,
});

export const useExpandSmartSearch = () => useMutation({
    mutationFn: async (query:string) => (await api.post<SmartSearchExpansion>('/files/search/expand',{query})).data,
});

export const useRelatedFiles = () => useMutation({
    mutationFn: async (id:number) => (await api.post<RelatedFilesResult>(`/files/${id}/related`)).data,
});

export const useFileInsights = () => useMutation({
    mutationFn: async (id:number) => (await api.post<FileInsights>(`/files/${id}/ai-insights`)).data,
});

export const useSuggestFileFolders = () => useMutation({
    mutationFn: async (id:number) => (await api.post<{suggestions:FolderSuggestion[]}>(`/files/${id}/ai-folder-suggestions`)).data,
});

export const useAskFileQuestion = () => useMutation({
    mutationFn: async ({id,question,history,signal,onText}:{
        id:number;question:string;history:FileQuestionTurn[];signal?:AbortSignal;onText?:(text:string)=>void;
    }) => {
        let offset=0, partial='';
        // The XHR progress event may end in the middle of a JSON frame.
        const {data}=await api.post(`/files/${id}/ask`,{question,history},{
            params:{stream:1}, signal, timeout:120000,
            onDownloadProgress:({event})=>{
                const text=event?.target?.responseText;
                if (!text || signal?.aborted) return;
                let end;
                while ((end=text.indexOf('\n',offset))!==-1) {
                    try { partial+=JSON.parse(text.slice(offset,end)).delta || ''; }
                    catch { return; } // Old servers may return formatted JSON.
                    offset=end+1;
                }
                if (partial) onText?.(partial);
            },
        });
        // Cached answers and older servers return a single JSON object.
        const frame=typeof data==='string'?JSON.parse(data.trim().split('\n').pop()!):data;
        if (!frame?.answer) throw new Error(frame?.error || 'پاسخ کامل دریافت نشد.');
        return {answer:String(frame.answer)};
    },
});

export const useDeleteFile = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (id: number) => {
            await api.delete(`/files/${id}`,managed);
            return id;
        },
        onMutate: async id => {
            await Promise.all([queryClient.cancelQueries({queryKey:['files']}),queryClient.cancelQueries({queryKey:['packs','detail']})]);
            const files=queryClient.getQueriesData<FileListResponse>({queryKey:['files']});
            const packs=queryClient.getQueriesData<Pack>({queryKey:['packs','detail']});
            files.forEach(([key,current])=>queryClient.setQueryData(key,removeFilesFromList(current,[id])));
            queryClient.setQueriesData<Pack>({queryKey:['packs','detail']},pack=>removeFilesFromCachedPack(pack,new Set([id])));
            return {files,packs};
        },
        onError: (_error,_id,context) => {context?.files.forEach(([key,data])=>queryClient.setQueryData(key,data));context?.packs.forEach(([key,data])=>queryClient.setQueryData(key,data));},
        onSuccess: id => {
            queryClient.setQueriesData<Pack>({ queryKey: ['packs', 'detail'] }, pack => removeFilesFromCachedPack(pack, new Set([id])));
            queryClient.invalidateQueries({ queryKey: ['files'] });
            queryClient.invalidateQueries({ queryKey: ['packs'] });
            queryClient.invalidateQueries({ queryKey: ['playlists'] });
            queryClient.invalidateQueries({queryKey:['folders']});
            queryClient.invalidateQueries({queryKey:['folderTree']});
            publishLibraryChange({ deletedFileIds: [id] });
        },
    });
};

export const useDeleteFiles = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (ids: number[]) => {
            const unique=[...new Set(ids)];
            const chunks=Array.from({length:Math.ceil(unique.length/100)},(_,index)=>unique.slice(index*100,(index+1)*100));
            const deleted:number[]=[];
            for(const chunk of chunks){
                const response=await api.post<{deleted_ids?:number[]}>('/files/batch-delete', chunk as any,managed);
                deleted.push(...(response.data.deleted_ids||chunk));
            }
            return deleted;
        },
        onMutate: async ids => {
            await Promise.all([queryClient.cancelQueries({queryKey:['files']}),queryClient.cancelQueries({queryKey:['packs','detail']})]);
            const files=queryClient.getQueriesData<FileListResponse>({queryKey:['files']});
            const packs=queryClient.getQueriesData<Pack>({queryKey:['packs','detail']});
            files.forEach(([key,current])=>queryClient.setQueryData(key,removeFilesFromList(current,ids)));
            queryClient.setQueriesData<Pack>({queryKey:['packs','detail']},pack=>removeFilesFromCachedPack(pack,new Set(ids)));
            return {files,packs};
        },
        onError: (_error,ids,context) => {
            context?.files.forEach(([key,data])=>queryClient.setQueryData(key,data));
            context?.packs.forEach(([key,data])=>queryClient.setQueryData(key,data));
            // Earlier batches may already have committed.
            if (ids.length > 100) window.dispatchEvent(new Event('komod-library-changed'));
        },
        onSuccess: ids => {
            queryClient.setQueriesData<Pack>({ queryKey: ['packs', 'detail'] }, pack => removeFilesFromCachedPack(pack, new Set(ids)));
            queryClient.invalidateQueries({ queryKey: ['files'] });
            queryClient.invalidateQueries({ queryKey: ['folders'] });
            queryClient.invalidateQueries({ queryKey: ['storage'] });
            queryClient.invalidateQueries({ queryKey: ['packs'] });
            queryClient.invalidateQueries({ queryKey: ['playlists'] });
            publishLibraryChange({ deletedFileIds: ids });
        },
    });
};

export const useMoveFiles = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ ids, folderId }: { ids: number[]; folderId: number | null }) => {
            await runOrQueueMetadataMutation(async()=>{await api.post('/files/batch-move',{ids,folder_id:folderId},managed)},{entity:'folder',method:'post',url:'/files/batch-move',payload:{ids,folder_id:folderId}},()=>undefined);
        },
        onMutate: async variables => {
            await queryClient.cancelQueries({queryKey:['files']});
            const files=queryClient.getQueriesData<FileListResponse>({queryKey:['files']});
            files.forEach(([key,current])=>queryClient.setQueryData(key,moveFilesInList(current,variables.ids,variables.folderId,key[1],Boolean(key[10]))));
            return {files};
        },
        onError: (_error,_variables,context) => context?.files.forEach(([key,data])=>queryClient.setQueryData(key,data)),
        onSuccess: (_result, variables) => {
            queryClient.invalidateQueries({ queryKey: ['files'] });
            queryClient.invalidateQueries({ queryKey: ['folders'] });
            queryClient.invalidateQueries({ queryKey: ['folderTree'] });
            publishLibraryChange({ movedFileIds: variables.ids, targetFolderId: variables.folderId });
        },
    });
};

export const useRecentFiles = (limit = 20, sort = '') => {
    return useQuery<FileListResponse>({
        queryKey: ['files', 'recent', limit, sort],
        queryFn: async ({signal}) => {
             const { data } = await api.get<FileListResponse>('/files/recent', { params: { limit, sort: sort || undefined }, signal });
             return data;
        },
    });
};

export const useContinueWatching = (limit = 20, sort = '') => {
    return useQuery<FileListResponse>({
        queryKey: ['files', 'continue-watching', limit, sort],
        queryFn: async ({signal}) => {
             const { data } = await api.get<FileListResponse>('/files/continue-watching', { params: { limit, sort: sort || undefined }, signal });
             return data;
        },
    });
};

export const useActivityFeed = (enabled = true, limit = 50) => {
    return useQuery<ActivityFeed>({
        queryKey: ['activity', limit],
        queryFn: async ({signal}) => {
            try {
                const { data } = await api.get<ActivityFeed>('/files/activity', { params: { limit }, signal });
                return data;
            } catch (error) {
                if(signal.aborted)throw error;
                const [recent, watching] = await Promise.all([
                    api.get<FileListResponse>('/files/recent', { params: { limit }, signal }),
                    api.get<FileListResponse>('/files/continue-watching', { params: { limit }, signal }),
                ]);
                return { recent: recent.data.files, continue_watching: watching.data.files, favorites: [] };
            }
        },
        enabled,
        staleTime: 15000,
    });
};

export const useStorageStats = () => {
    return useQuery<StorageStats>({
        queryKey: ['storage'],
        queryFn: async ({signal}) => {
             const { data } = await api.get<StorageStats>('/files/storage', {signal});
             return data;
        },
        staleTime: 60000,
    });
};

export const useUpdateProgress = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ fileId, position, duration }: { fileId: number; position: number; duration?: number }) => {
            await api.post(`/files/${fileId}/progress`, { position, duration });
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['activity'] });
        },
    });
};

// ============== Folders Hooks ==============

export const useMoveFolders = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ ids, folderId }: { ids: number[]; folderId: number | null }) => {
            await runOrQueueMetadataMutation(async()=>{await api.post('/folders/batch-move',{ids,folder_id:folderId},managed)},{entity:'folder',method:'post',url:'/folders/batch-move',payload:{ids,folder_id:folderId}},()=>undefined);
        },
        onMutate: async variables => {
            await queryClient.cancelQueries({queryKey:['folders']});
            const folders=queryClient.getQueriesData<Folder[]>({queryKey:['folders']});
            folders.forEach(([key,current])=>queryClient.setQueryData(key,moveFoldersInList(current,variables.ids,variables.folderId,key[1])));
            return {folders};
        },
        onError: (_error,_variables,context) => context?.folders.forEach(([key,data])=>queryClient.setQueryData(key,data)),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['folders'] });
            queryClient.invalidateQueries({ queryKey: ['folderTree'] });
        },
    });
};

export const useFolders = (parentId?: number | null, sort = '', favoriteOnly = false, includeHidden = false, enabled = true, firstPageSort?: string) => {
    const client = useQueryClient();
    const snapshotKey = () => libraryFolderCacheKey(parentId,sort,favoriteOnly,includeHidden);
    return useQuery({
        queryKey: ['folders', parentId, sort, favoriteOnly, includeHidden],
        enabled,
        queryFn: async ({signal}) => {
            const cacheKey = snapshotKey();
            const params: Record<string, any> = {};
            if (parentId !== undefined) params.parent_id = parentId;
            if (sort) params.sort = sort;
            if (favoriteOnly) params.favorite_only = true;
            if (includeHidden) params.include_hidden = true;
            if(offlineRequested()) return readJsonCache<Folder[]>(cacheKey)||[];
            if (firstPageSort !== undefined && parentId === null && !includeHidden && !favoriteOnly
                && !client.getQueryData(['folders', parentId, sort, favoriteOnly, includeHidden])) {
                try {
                    const {data} = await api.get<{folders:Folder[]; page:FileListResponse; folder_id:number|null}>('/files/bootstrap', {
                        params:{folder_sort:sort, file_sort:firstPageSort}, signal,
                    });
                    if (signal.aborted) throw new axios.CanceledError();
                    if (!validLibraryRows(data?.folders) || !validFilePage(data.page)) throw new Error('Invalid library response');
                    const key = [data.folder_id, undefined, undefined, 1, firstPageSort, false, false, false, false, false] as const;
                    client.setQueryData(['files', ...key], data.page);
                    writeJsonCache(libraryFileCacheKey(...key), data.page);
                    writeJsonCache(cacheKey, data.folders);
                    return data.folders;
                } catch (error) {
                    // Older deployments may not yet expose the combined endpoint.
                    if (!axios.isAxiosError(error) || ![404,422].includes(error.response?.status ?? 0)) throw error;
                }
            }
            const { data } = await api.get<Folder[]>('/folders', { params, signal });
            if (!validLibraryRows(data)) throw new Error('پاسخ فهرست کشوها ناقص است.');
            writeJsonCache(cacheKey,data);
            return data;
        },
        initialData:()=>readJsonCache<Folder[]>(snapshotKey()),
        initialDataUpdatedAt:0,
        staleTime: 60000,
    });
};

export const useFolderTree = (includeHidden = false, enabled = true, mediaOnly = false) => {
    const snapshotKey = () => libraryFolderTreeCacheKey(includeHidden)+(mediaOnly?':media':'');
    return useQuery({
        queryKey: mediaOnly ? ['folderTree',includeHidden,'media'] : ['folderTree',includeHidden],
        queryFn: async ({signal}) => {
            const cacheKey = snapshotKey();
            if(offlineRequested()) return readJsonCache<Folder[]>(cacheKey)||[];
            const { data } = await api.get<Folder[]>('/folders/tree', { params: { include_hidden:includeHidden||undefined, media_only:mediaOnly||undefined }, signal });
            if (!validLibraryRows(data)) throw new Error('پاسخ فهرست کشوها ناقص است.');
            writeJsonCache(cacheKey,data);
            return data;
        },
        initialData:()=>readJsonCache<Folder[]>(snapshotKey()),
        initialDataUpdatedAt:0,
        staleTime: 60000,
        enabled,
    });
};

export const useCreateFolder = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (data: { name: string; description?: string; parent_id?: number | null; color?:string|null; icon?:string|null }) => {
            const tempId=-Date.now();const now=new Date().toISOString();
            return runOrQueueMetadataMutation(async()=>(await api.post<Folder>('/folders',data,managed)).data,{entity:'folder',method:'post',url:'/folders',payload:data,tempId},()=>({id:tempId,name:data.name,description:data.description||null,parent_id:data.parent_id??null,color:data.color||null,icon:data.icon||null,user_id:cachedCurrentUser()?.id||0,created_at:now,updated_at:now,file_count:0,children:[]}));
        },
        onSuccess: (folder) => {
            queryClient.setQueriesData<Folder[]>({predicate:query=>query.queryKey[0]==='folders'&&query.queryKey[1]===folder.parent_id},current=>current&&!current.some(item=>item.id===folder.id)?[folder,...current]:current);
            queryClient.invalidateQueries({ queryKey: ['folders'] });
            queryClient.invalidateQueries({ queryKey: ['folderTree'] });
        },
    });
};

export const useUpdateFolder = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, ...data }: { id: number; name?: string; description?: string; parent_id?: number | null; is_favorite?: boolean; is_pinned?: boolean; is_hidden?: boolean; is_blurred?: boolean; color?: string | null; icon?: string | null; cover_file_id?: number | null }) => {
            const cached=queryClient.getQueriesData<Folder[]>({queryKey:['folders']}).flatMap(([,items])=>items||[]).find(item=>item.id===id);
            return runOrQueueMetadataMutation(async()=>(await api.patch<Folder>(`/folders/${id}`,data,managed)).data,{entity:'folder',method:'patch',url:`/folders/${id}`,payload:data,baseUpdatedAt:cached?.updated_at},()=>({...cached,id,...data,updated_at:new Date().toISOString()} as Folder));
        },
        onMutate: async ({id,...data}) => {
            await Promise.all([queryClient.cancelQueries({queryKey:['folders']}),queryClient.cancelQueries({queryKey:['folderTree']})]);
            const folders=queryClient.getQueriesData<Folder[]>({queryKey:['folders']});
            const trees=queryClient.getQueriesData<Folder[]>({queryKey:['folderTree']});
            folders.forEach(([key,current])=>{const moved=Object.prototype.hasOwnProperty.call(data,'parent_id')?moveFoldersInList(current,[id],data.parent_id??null,key[1]):current;queryClient.setQueryData(key,updateFolderInList(moved,id,data))});
            trees.forEach(([key,current])=>queryClient.setQueryData(key,updateFolderInList(current,id,data)));
            return {folders,trees};
        },
        onError: (_error,_variables,context) => {context?.folders.forEach(([key,value])=>queryClient.setQueryData(key,value));context?.trees.forEach(([key,value])=>queryClient.setQueryData(key,value));},
        onSuccess: (folder) => {
            queryClient.setQueriesData<Folder[]>({queryKey:['folders']},current=>current?.map(item=>item.id===folder.id?folder:item));
            queryClient.invalidateQueries({ queryKey: ['folders'] });
            queryClient.invalidateQueries({ queryKey: ['folderTree'] });
        },
    });
};

export const useDeleteFolder = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, deleteContents }: { id: number; deleteContents: boolean }) => {
            const params = { delete_contents: deleteContents };
            const cached=queryClient.getQueriesData<Folder[]>({queryKey:['folders']}).flatMap(([,items])=>items||[]).find(item=>item.id===id);
            await runOrQueueMetadataMutation(async()=>{await api.delete(`/folders/${id}`,{...managed,params});return id},{entity:'folder',method:'delete',url:`/folders/${id}?delete_contents=${deleteContents}`,baseUpdatedAt:cached?.updated_at},()=>id);
            return id;
        },
        onMutate: async ({id}) => {
            await Promise.all([queryClient.cancelQueries({queryKey:['folders']}),queryClient.cancelQueries({queryKey:['folderTree']})]);
            const folders=queryClient.getQueriesData<Folder[]>({queryKey:['folders']});
            const trees=queryClient.getQueriesData<Folder[]>({queryKey:['folderTree']});
            folders.forEach(([key,current])=>queryClient.setQueryData(key,removeFoldersFromList(current,[id])));
            trees.forEach(([key,current])=>queryClient.setQueryData(key,removeFoldersFromList(current,[id])));
            return {folders,trees};
        },
        onError: (_error,_variables,context) => {context?.folders.forEach(([key,data])=>queryClient.setQueryData(key,data));context?.trees.forEach(([key,data])=>queryClient.setQueryData(key,data));},
        onSuccess: (id) => {
            queryClient.setQueriesData<Folder[]>({queryKey:['folders']},current=>current?.filter(item=>item.id!==id));
            queryClient.invalidateQueries({ queryKey: ['folders'] });
            queryClient.invalidateQueries({ queryKey: ['folderTree'] });
            queryClient.invalidateQueries({ queryKey: ['packs'] });
            queryClient.invalidateQueries({ queryKey: ['files'] });
        },
    });
};

export const useDeleteFolders = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ ids, deleteContents }: { ids: number[]; deleteContents: boolean }) => {
            await runOrQueueMetadataMutation(async()=>{await api.post('/folders/batch-delete',ids,{...managed,params:{delete_contents:deleteContents}})},{entity:'folder',method:'post',url:`/folders/batch-delete?delete_contents=${deleteContents}`,payload:ids},()=>undefined);
        },
        onMutate: async ({ids}) => {
            await Promise.all([queryClient.cancelQueries({queryKey:['folders']}),queryClient.cancelQueries({queryKey:['folderTree']})]);
            const folders=queryClient.getQueriesData<Folder[]>({queryKey:['folders']});
            const trees=queryClient.getQueriesData<Folder[]>({queryKey:['folderTree']});
            folders.forEach(([key,current])=>queryClient.setQueryData(key,removeFoldersFromList(current,ids)));
            trees.forEach(([key,current])=>queryClient.setQueryData(key,removeFoldersFromList(current,ids)));
            return {folders,trees};
        },
        onError: (_error,_variables,context) => {context?.folders.forEach(([key,data])=>queryClient.setQueryData(key,data));context?.trees.forEach(([key,data])=>queryClient.setQueryData(key,data));},
        onSuccess: () => {
             queryClient.invalidateQueries({ queryKey: ['folders'] });
             queryClient.invalidateQueries({ queryKey: ['folderTree'] });
             queryClient.invalidateQueries({ queryKey: ['packs'] });
            queryClient.invalidateQueries({ queryKey: ['files'] });
             queryClient.invalidateQueries({ queryKey: ['storage'] });
        },
    });
};

// ============== Utilities ==============

export const formatFileSize = (bytes: number): string => {
    const units = ['بایت', 'کیلوبایت', 'مگابایت', 'گیگابایت', 'ترابایت'];
    let size = bytes;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
        size /= 1024;
        unitIndex++;
    }
    return `${size.toLocaleString('fa-IR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}\u00a0${units[unitIndex]}`;
};

export const formatDuration = (seconds: number | null): string => {
    if (!seconds) return '';
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
};

export const useUploadFile = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ file, folderId, embedded, kashoobSourceUrl, onProgress, signal }: { file: globalThis.File; folderId: number | null; embedded?: boolean; kashoobSourceUrl?: string; onProgress?: (percent: number) => void; signal?: AbortSignal }) => {
            const form = new FormData();
            form.append('upload', file, file.name);
            if (folderId !== null) form.append('folder_id', String(folderId));
            if (embedded) form.append('embedded', 'true');
            if (kashoobSourceUrl) form.append('kashoob_source_url', kashoobSourceUrl);
            const { data } = await api.post<TelegramFile>('/files/upload', form, {
                ...managed,
                signal,
                ...(kashoobSourceUrl ? { timeout: 300_000 } : {}),
                onUploadProgress: event => onProgress?.(Math.min(100, Math.round((event.loaded / Math.max(1, event.total || file.size)) * 100))),
            });
            return data;
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['packs'] });
            queryClient.invalidateQueries({ queryKey: ['files'] });
            queryClient.invalidateQueries({ queryKey: ['folders'] });
            queryClient.invalidateQueries({ queryKey: ['storage'] });
            queryClient.invalidateQueries({ queryKey: ['activity'] });
        },
    });
};

export type MediaStudioOperation = 'compress'|'convert'|'extract_audio'|'trim'|'merge';
export interface MediaStudioCapabilities { available:boolean; engine?:string|null; max_batch:number; max_concurrent:number; operations:MediaStudioOperation[]; formats:{video:string[];audio:string[];image:string[]}; codecs:string[]; codec_compatibility:Record<string,string[]>; presets:string[]; compression_profiles?:Record<string,{video_crf:number;video_height:number;fps:number;audio_bitrate:number;image_quality:number;image_size:number}> }
export interface MediaStudioJob { id:string; state:'queued'|'preparing'|'processing'|'saving'|'done'|'error'|'cancelled'; progress:number; message:string; title:string; operation:MediaStudioOperation; file_ids:number[]; result:{file_id?:number;file_name?:string;file_type?:string;size?:number;source_size?:number;stream_url?:string}; created_at:string; updated_at:string; finished_at?:string|null }
export const useMediaStudioCapabilities=()=>useQuery<MediaStudioCapabilities>({queryKey:['mediaStudio','capabilities'],queryFn:async()=>(await api.get('/media-studio/capabilities')).data,staleTime:300_000});
export const useMediaStudioJobs=(enabled=true)=>useQuery<MediaStudioJob[]>({queryKey:['mediaStudio','jobs'],queryFn:async()=>(await api.get('/media-studio/jobs')).data,enabled,refetchInterval:query=>query.state.data?.some(job=>['queued','preparing','processing','saving'].includes(job.state))?1800:false});
export const useCreateMediaStudioJob=()=>{const client=useQueryClient();return useMutation({mutationFn:async(payload:{operation:MediaStudioOperation;file_ids:number[];title:string;folder_id?:number|null;options:Record<string,unknown>})=>(await api.post<MediaStudioJob>('/media-studio/jobs',payload)).data,onSuccess:()=>{client.invalidateQueries({queryKey:['mediaStudio','jobs']})}})};
export const useCancelMediaStudioJob=()=>{const client=useQueryClient();return useMutation({mutationFn:async(id:string)=>(await api.delete(`/media-studio/jobs/${id}`)).data,onSuccess:()=>client.invalidateQueries({queryKey:['mediaStudio','jobs']})})};
export const useDeleteMediaStudioJob=()=>{const client=useQueryClient();return useMutation({mutationFn:async(id:string)=>(await api.delete(`/media-studio/jobs/${id}`)).data,onSuccess:()=>client.invalidateQueries({queryKey:['mediaStudio','jobs']})})};
export const useRetryMediaStudioJob=()=>{const client=useQueryClient();return useMutation({mutationFn:async(id:string)=>(await api.post(`/media-studio/jobs/${id}/retry`)).data,onSuccess:()=>client.invalidateQueries({queryKey:['mediaStudio','jobs']})})};
export const useClearMediaStudioHistory=()=>{const client=useQueryClient();return useMutation({mutationFn:async()=>(await api.delete<{deleted:number}>('/media-studio/jobs/history')).data,onSuccess:()=>client.invalidateQueries({queryKey:['mediaStudio','jobs']})})};

// ============== Mixed-media Pack Hooks ==============

const packCacheScope = () => localStorage.getItem('komod-active-workspace') || cachedCurrentUser()?.id || 'guest';
const packCacheKey = (parentFolderId:number|null,allFolders:boolean) => `komod-packs:${packCacheScope()}:${allFolders?'all':parentFolderId??'root'}`;
const readPackCache = (key:string) => readJsonCache<PackSummary[]>(key);
export const usePacks = (parentFolderId: number | null, allFolders = false, enabled = true) => {
    const snapshotKey = () => packCacheKey(parentFolderId,allFolders);
    return useQuery<PackSummary[]>({
        queryKey: ['packs', allFolders ? 'all' : parentFolderId],
        enabled,
        initialData:()=>readPackCache(snapshotKey()),
        staleTime:30_000,
        queryFn: async () => {
            const cacheKey = snapshotKey();
            if(!isEffectivelyOnline())return readPackCache(cacheKey)||[];
            try {
                const {data}=await api.get<PackSummary[]>('/packs',{params:{parent_folder_id:parentFolderId??undefined,all_folders:allFolders||undefined}});
                if (!validLibraryRows(data)) throw new Error('پاسخ فهرست جعبه‌ها ناقص است.');
                writeJsonCache(cacheKey,data);
                return data;
            }
            catch(error){const cached=readPackCache(cacheKey);if(cached)return cached;throw error}
        },
    });
};

export const useTextFirstMode = () => {
    const queryClient=useQueryClient();
    return useMutation({
        mutationFn:async({id,enabled}:{id:number;enabled:boolean})=>(await api.post<{enabled:boolean;media_file:TelegramFile}>(`/files/${id}/text-first`,{enabled},managed)).data,
        onSuccess:(result,variables)=>{
            queryClient.setQueryData(['file',variables.id],result.media_file);
            queryClient.setQueriesData<FileListResponse>({queryKey:['files']},current=>current?{
                ...current,files:current.files.map(file=>file.id===variables.id?result.media_file:file),
            }:current);
            queryClient.invalidateQueries({queryKey:['files']});
            queryClient.invalidateQueries({queryKey:['packs','detail']});
            publishLibraryChange({updatedFiles:[result.media_file]});
        },
    });
};

export const usePack = (id: number | null) => useQuery<Pack>({
    queryKey: ['packs', 'detail', id],
    queryFn: async () => (await api.get<Pack>(`/packs/${id}`)).data,
    enabled: id !== null,
});

const usePackMutation = <TVariables>(request: (variables: TVariables) => Promise<Pack>) => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: request,
        onSuccess: (pack: Pack) => {
            queryClient.setQueryData(['packs', 'detail', pack.id], pack);
            queryClient.setQueriesData<PackSummary[]>({
                predicate: query => query.queryKey[0] === 'packs' && query.queryKey[1] !== 'detail',
            }, current => current?.map(item => item.id === pack.id ? { ...item, ...pack } : item));
            queryClient.invalidateQueries({ queryKey: ['packs'] });
            queryClient.invalidateQueries({ queryKey: ['files'] });
        },
    });
};

export const useCreatePack = () => usePackMutation(async (payload: { name: string; description?: string; parent_folder_id: number | null; hide_member_files?: boolean; file_ids: number[] }) =>
    (await api.post<Pack>('/packs', payload, { ...managed, timeout: 60_000 })).data);
export const useUpdatePack = () => usePackMutation(async ({ id, ...payload }: { id: number; name?: string; description?: string; parent_folder_id?: number | null; cover_file_id?: number | null; cover_position_x?:number; cover_position_y?:number; cover_zoom?:number; hide_member_files?: boolean; is_blurred?:boolean }) =>
    (await api.patch<Pack>(`/packs/${id}`, payload,managed)).data);
export const useAddPackItems = () => usePackMutation(async ({ id, fileIds }: { id: number; fileIds: number[] }) =>
    (await api.post<Pack>(`/packs/${id}/items`, { file_ids: fileIds }, { ...managed, timeout: 60_000 })).data);
export const useRemovePackItem = () => usePackMutation(async ({ id, itemId }: { id: number; itemId: number }) =>
    (await api.delete<Pack>(`/packs/${id}/items/${itemId}`, { ...managed, timeout: 30_000 })).data);
export const useRemovePackItems = () => usePackMutation(async ({ id, itemIds }: { id: number; itemIds: number[] }) =>
    (await api.post<Pack>(`/packs/${id}/items/batch-remove`, { item_ids: itemIds }, { ...managed, timeout: 30_000 })).data);
export const useReorderPack = () => usePackMutation(async ({ id, itemIds }: { id: number; itemIds: number[] }) =>
    (await api.put<Pack>(`/packs/${id}/reorder`, { item_ids: itemIds },managed)).data);
export const useDeletePack = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (value: number | { id:number; deleteFiles?:boolean }) => {
            const id=typeof value==='number'?value:value.id;
            if(typeof value!=='number'&&value.deleteFiles){
                const pack=(await api.get<Pack>(`/packs/${id}`)).data;
                const ids=[...new Set(pack.items.map(item=>item.file.id))];
                for(let index=0;index<ids.length;index+=100) await api.post('/files/batch-delete',ids.slice(index,index+100));
            }
            await api.delete(`/packs/${id}`,managed);
            return id;
        },
        onSuccess: id => {
            queryClient.removeQueries({ queryKey: ['packs', 'detail', id] });
            queryClient.setQueriesData<PackSummary[]>({predicate:query=>query.queryKey[0]==='packs'&&query.queryKey[1]!=='detail'},current=>current?.filter(item=>item.id!==id));
            queryClient.invalidateQueries({ queryKey: ['packs'] });
            queryClient.invalidateQueries({ queryKey: ['files'] });
        },
    });
};

// ============== Playlist Hooks ==============

const playlistCacheScope = () => {
    const owner = localStorage.getItem('komod-active-workspace') || cachedCurrentUser()?.id || 'guest';
    return String(owner);
};
const libraryFileCacheKey = (folderId?:number|null,fileType?:string,search?:string,page=1,sort='',favoriteOnly=false,includePlaylistCovers=false,includeHidden=false,hiddenOnly=false,allLevels=false) =>
    `komod-files:${playlistCacheScope()}:${folderId===undefined?'all':folderId===null?'root':folderId}:${fileType||'-'}:${search||'-'}:${page}:${sort||'-'}:${Number(favoriteOnly)}${Number(includePlaylistCovers)}${Number(includeHidden)}${Number(hiddenOnly)}${Number(allLevels)}`;
const libraryFolderCacheKey = (parentId?:number|null,sort='',favoriteOnly=false,includeHidden=false) =>
    `komod-folders:${playlistCacheScope()}:${parentId===undefined?'all':parentId===null?'root':parentId}:${sort||'-'}:${Number(favoriteOnly)}${Number(includeHidden)}`;
const libraryFolderTreeCacheKey = (includeHidden=false) => `komod-folder-tree:${playlistCacheScope()}:${Number(includeHidden)}`;
const playlistCatalogCacheKey = () => `komod-playlists:${playlistCacheScope()}`;
const playlistDetailCacheKey = (id: number) => `komod-playlist:${playlistCacheScope()}:${id}`;
// A reverse proxy can serve its login page with HTTP 200. Never let an
// invalid response replace the last usable snapshot or reach the renderer.
const validLibraryRows = (rows:unknown) => Array.isArray(rows) && rows.every(item=>Number.isInteger(item?.id));
const validFilePage = (page:FileListResponse) => validLibraryRows(page?.files)
    && page.files.every(file=>typeof file.file_name==='string') && page.page>0 && page.per_page>0 && page.total>=0;

const readJsonCache = <T>(key: string): T | undefined => {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return undefined;
        const data = JSON.parse(raw);
        if (key.startsWith('komod-files:') && !validFilePage(data)) return undefined;
        if (/^komod-(folders|folder-tree|packs|playlists):/.test(key) && !validLibraryRows(data)) return undefined;
        return data as T;
    } catch { return undefined; }
};
const writeJsonCache = (key: string, value: unknown) => {
    try {
        const json=JSON.stringify(value);
        // Only evict reproducible library snapshots. Explicit offline saves,
        // edits awaiting sync, account data and player state are independent.
        const prefix=key.split(':').slice(0,2).join(':')+':';
        const bounded=key.startsWith('komod-files:')||key.startsWith('komod-folders:');
        const keys=bounded?Object.keys(localStorage).filter(k=>k!==key&&k.startsWith(prefix)):[];
        while(keys.length>=30)localStorage.removeItem(keys.shift()!);
        try { localStorage.setItem(key,json); }
        catch {
            while(keys.length){
                localStorage.removeItem(keys.shift()!);
                try {localStorage.setItem(key,json);break} catch { /* try next snapshot */ }
            }
        }
    } catch { /* Storage may be full or disabled. */ }
};
const cachePlaylistCatalog = (playlists: PlaylistSummary[]) => writeJsonCache(playlistCatalogCacheKey(), playlists);
function playlistSummary(playlist: Playlist): PlaylistSummary {
    const {items: _items, ...summary} = playlist;
    return summary;
}
const cachePlaylist = (playlist: Playlist) => {
    writeJsonCache(playlistDetailCacheKey(playlist.id), playlist);
    const catalog = readJsonCache<PlaylistSummary[]>(playlistCatalogCacheKey()) || [];
    const summary = playlistSummary(playlist);
    cachePlaylistCatalog(catalog.some(item => item.id === playlist.id)
        ? catalog.map(item => item.id === playlist.id ? summary : item)
        : [summary, ...catalog]);
};
const offlineRequested = () => !isEffectivelyOnline();

export const usePlaylists = () => useQuery<PlaylistSummary[]>({
    queryKey: ['playlists'],
    queryFn: async () => {
        const cached = readJsonCache<PlaylistSummary[]>(playlistCatalogCacheKey());
        if (offlineRequested()) return cached || [];
        try {
            const data = (await api.get<PlaylistSummary[]>('/playlists')).data;
            cachePlaylistCatalog(data);
            return data;
        } catch (error) {
            if (cached) return cached;
            throw error;
        }
    },
    initialData: () => readJsonCache<PlaylistSummary[]>(playlistCatalogCacheKey()),
    initialDataUpdatedAt: 0,
});

export const useReorderPlaylistCatalog = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (playlistIds: number[]) => runOrQueueMetadataMutation(
            async()=>(await api.put<PlaylistSummary[]>('/playlists/reorder/catalog',{playlist_ids:playlistIds})).data,
            {entity:'playlist',method:'put',url:'/playlists/reorder/catalog',payload:{playlist_ids:playlistIds}},
            ()=>{const current=queryClient.getQueryData<PlaylistSummary[]>(['playlists'])||[];const byId=new Map(current.map(item=>[item.id,item]));return playlistIds.map((id,index)=>({...byId.get(id)!,position:index})).filter(Boolean)},
        ),
        onMutate: async (playlistIds) => {
            await queryClient.cancelQueries({ queryKey: ['playlists'] });
            const previous = queryClient.getQueryData<PlaylistSummary[]>(['playlists']);
            if (previous) {
                const byId = new Map(previous.map(item => [item.id, item]));
                const ordered = playlistIds.map((id, index) => ({ ...byId.get(id)!, position: index })).filter(Boolean);
                const missing = previous.filter(item => !playlistIds.includes(item.id));
                queryClient.setQueryData(['playlists'], [...ordered, ...missing]);
            }
            return { previous };
        },
        onError: (_error, _ids, context) => {
            if (context?.previous) queryClient.setQueryData(['playlists'], context.previous);
        },
        onSuccess: data => { queryClient.setQueryData(['playlists'], data); cachePlaylistCatalog(data); },
    });
};

export const useLogoutOthers = () => {
    const queryClient = useQueryClient();
    return useMutation({ mutationFn: async () => (await api.post<{revoked:number}>('/auth/logout-others')).data, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sessions'] }) });
};

export const usePasswordLogin = () => useMutation({
    mutationFn: async (payload: { username: string; password: string; otp?:string }) => (await api.post<AuthResponse>('/auth/password/login', payload)).data,
});

export const useRegisterAccount = () => useMutation({
    mutationFn: async (payload: { username: string; password: string; display_name:string }) => (await api.post<PasswordRegistrationResponse>('/auth/password/register', payload)).data,
});

export const useCredentials = (enabled = true) => useQuery({
    queryKey: ['credentials'],
    queryFn: async () => (await api.get<CredentialsStatus>('/auth/credentials')).data,
    enabled,
    staleTime: 60_000,
});

export const useUpdateCredentials = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (payload: { username: string; current_password?: string; new_password?: string }) => (await api.put<AuthResponse>('/auth/credentials', payload)).data,
        onSuccess: data => {
            localStorage.setItem('access_token', data.access_token);
            localStorage.setItem('refresh_token', data.refresh_token);
            localStorage.setItem('user', JSON.stringify(data.user));
            queryClient.setQueryData(['currentUser'], data.user);
            queryClient.invalidateQueries({ queryKey: ['credentials'] });
            queryClient.invalidateQueries({ queryKey: ['sessions'] });
        },
    });
};

export const useSetupTwoFactor = () => useMutation({
    mutationFn: async () => (await api.post<TwoFactorSetup>('/auth/2fa/setup')).data,
});

export const useEnableTwoFactor = () => {
    const queryClient=useQueryClient();
    return useMutation({mutationFn:async(payload:{setup_token:string;code:string;current_password?:string})=>(await api.post('/auth/2fa/enable',payload)).data,onSuccess:()=>queryClient.invalidateQueries({queryKey:['credentials']})});
};

export const useDisableTwoFactor = () => {
    const queryClient=useQueryClient();
    return useMutation({mutationFn:async(payload:{code?:string;current_password?:string})=>(await api.post('/auth/2fa/disable',payload)).data,onSuccess:()=>queryClient.invalidateQueries({queryKey:['credentials']})});
};

export const useImportLink = () => useMutation({
    mutationFn: async (payload: { url: string; folder_id?: number | null; new_folder_name?: string; quality?: 'auto' | 'audio' | '480' | '720' | '1080'; save_to_library?:boolean; send_to_telegram?:boolean; destination_ids?:number[]; title?:string; author?:string; batch_id?:string }) =>
        (await api.post<{ message: string; queue_position: number; job_id: string; title?:string }>('/files/import-link', payload)).data,
});

export const playlistQuery = (id: number | null) => ({
    queryKey: ['playlists', id],
    queryFn: async () => {
        if (id === null) throw new Error('پلی‌لیست انتخاب نشده است.');
        const cached = readJsonCache<Playlist>(playlistDetailCacheKey(id));
        if (offlineRequested()) {
            if (cached) return cached;
            throw new Error('این پلی‌لیست هنوز برای استفاده آفلاین آماده نشده است.');
        }
        try {
            const data = (await api.get<Playlist>(`/playlists/${id}`)).data;
            cachePlaylist(data);
            return data;
        } catch (error) {
            if (cached) return cached;
            throw error;
        }
    },
});

export const usePlaylist = (id: number | null) => useQuery<Playlist>({
    ...playlistQuery(id),
    enabled: id !== null,
    initialData: () => id === null ? undefined : readJsonCache<Playlist>(playlistDetailCacheKey(id)),
    initialDataUpdatedAt: 0,
});

const usePlaylistMutation = <TVariables>(request: (variables: TVariables) => Promise<Playlist>, queued:(variables:TVariables,current?:Playlist)=>Parameters<typeof queueOfflineMutation>[0], fallback:(variables:TVariables,current?:Playlist)=>Playlist) => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async(variables:TVariables)=>{
            const id=Number((variables as any)?.id);const current=Number.isFinite(id)?queryClient.getQueryData<Playlist>(['playlists',id]):undefined;
            return runOrQueueMetadataMutation(()=>request(variables),queued(variables,current),()=>fallback(variables,current));
        },
        onSuccess: (playlist: Playlist) => {
            cachePlaylist(playlist);
            queryClient.setQueryData(['playlists', playlist.id], playlist);
            queryClient.setQueryData<PlaylistSummary[]>(['playlists'],current=>current?.some(item=>item.id===playlist.id)?current.map(item=>item.id===playlist.id?playlistSummary(playlist):item):[playlistSummary(playlist),...(current||[])]);
            // The mutation returned the complete detail. Only the catalog order can change.
            queryClient.invalidateQueries({ queryKey: ['playlists'], exact: true });
        },
    });
};

export const useCreatePlaylist = () => usePlaylistMutation(async (payload: { name: string; description?: string }) =>
    (await api.post<Playlist>('/playlists', payload)).data,
    payload=>({entity:'playlist',method:'post',url:'/playlists',payload,tempId:offlineTempId(payload)}),
    payload=>{const now=new Date().toISOString();return{id:offlineTempId(payload),name:payload.name,description:payload.description||null,item_count:0,total_duration:0,cover_url:null,cover_file_id:null,cover_media_ids:[],cover_is_manual:false,cover_urls:[],audio_count:0,video_count:0,preview_names:[],created_at:now,updated_at:now,items:[]}}
);

export const useUpdatePlaylist = () => usePlaylistMutation(async ({ id, ...payload }: { id: number; name?: string; description?: string; cover_file_id?: number | null; cover_media_ids?: number[] | null }) =>
    (await api.patch<Playlist>(`/playlists/${id}`, payload)).data,
    ({id,...payload},current)=>({entity:'playlist',method:'patch',url:`/playlists/${id}`,payload,baseUpdatedAt:current?.updated_at}),
    ({id,...payload},current)=>({...current,id,...payload,updated_at:new Date().toISOString()} as Playlist)
);

export const useAddPlaylistItems = () => usePlaylistMutation(async ({ id, fileIds, allowDuplicates = false }: { id: number; fileIds: number[]; allowDuplicates?: boolean }) =>
    (await api.post<Playlist>(`/playlists/${id}/items`, { file_ids: fileIds, allow_duplicates: allowDuplicates })).data,
    ({id,fileIds,allowDuplicates},current)=>({entity:'playlist',method:'post',url:`/playlists/${id}/items`,payload:{file_ids:fileIds,allow_duplicates:allowDuplicates},baseUpdatedAt:current?.updated_at,conflictUrl:`/playlists/${id}`}),
    (_variables,current)=>current as Playlist
);

export const useRemovePlaylistItem = () => usePlaylistMutation(async ({ id, itemId }: { id: number; itemId: number }) =>
    (await api.delete<Playlist>(`/playlists/${id}/items/item/${itemId}`)).data,
    ({id,itemId},current)=>({entity:'playlist',method:'delete',url:`/playlists/${id}/items/item/${itemId}`,baseUpdatedAt:current?.updated_at,conflictUrl:`/playlists/${id}`}),
    ({itemId},current)=>({...current,items:(current?.items||[]).filter(item=>item.id!==itemId),item_count:Math.max(0,(current?.item_count||0)-1),updated_at:new Date().toISOString()} as Playlist)
);

export const useReorderPlaylist = () => {
    const queryClient = useQueryClient();
    type Variables = { id: number; itemIds: number[] };
    const applyOrder = (current: Playlist | undefined, itemIds: number[], server?: Playlist) => {
        const source = server || current;
        if (!source) return source;
        const byId = new Map(source.items.map(item => [item.id, item]));
        // The requested order is authoritative.  Some database drivers can return a
        // just-updated relationship in its previous in-session order; accepting that
        // response made a dropped row visibly jump back to its old position.
        const items = itemIds
            .map((itemId, position) => {
                const item = byId.get(itemId);
                return item ? { ...item, position } : null;
            })
            .filter((item): item is PlaylistItem => item !== null);
        return items.length === itemIds.length ? { ...source, items } : source;
    };
    return useMutation({
        mutationFn: async ({ id, itemIds }: Variables) => {
            const current = queryClient.getQueryData<Playlist>(['playlists', id]);
            const server = await runOrQueueMetadataMutation(
                async () => (await api.put<Playlist>(`/playlists/${id}/reorder`, { item_ids: itemIds })).data,
                { entity: 'playlist', method: 'put', url: `/playlists/${id}/reorder`, payload: { item_ids: itemIds }, baseUpdatedAt: current?.updated_at, conflictUrl: `/playlists/${id}` },
                () => applyOrder(current, itemIds) as Playlist,
            );
            return applyOrder(current, itemIds, server) as Playlist;
        },
        onMutate: async ({ id, itemIds }) => {
            await queryClient.cancelQueries({ queryKey: ['playlists', id] });
            const previous = queryClient.getQueryData<Playlist>(['playlists', id]);
            const optimistic = applyOrder(previous, itemIds);
            if (optimistic) queryClient.setQueryData(['playlists', id], optimistic);
            return { previous };
        },
        onError: (_error, { id }, context) => {
            if (context?.previous) queryClient.setQueryData(['playlists', id], context.previous);
        },
        onSuccess: (playlist) => {
            queryClient.setQueryData(['playlists', playlist.id], playlist);
            queryClient.invalidateQueries({ queryKey: ['playlists'], exact: true });
        },
    });
};

export const useShufflePlaylist = () => usePlaylistMutation(async (id: number) =>
    (await api.post<Playlist>(`/playlists/${id}/shuffle`)).data,
    (id,current)=>({entity:'playlist',method:'post',url:`/playlists/${id}/shuffle`,baseUpdatedAt:current?.updated_at,conflictUrl:`/playlists/${id}`}),
    (_id,current)=>current as Playlist
);

export const useDeletePlaylist = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (id: number) => { const current=queryClient.getQueryData<Playlist>(['playlists',id]);return runOrQueueMetadataMutation(async()=>{await api.delete(`/playlists/${id}`);return id},{entity:'playlist',method:'delete',url:`/playlists/${id}`,baseUpdatedAt:current?.updated_at},()=>id); },
        onSuccess: (id) => {
            queryClient.removeQueries({ queryKey: ['playlists', id] });
            queryClient.invalidateQueries({ queryKey: ['playlists'] });
        },
    });
};

export interface BatchFileEdit {
    prefer_text_view?: boolean;
    ids: number[];
    description_mode?: 'set' | 'append' | 'clear';
    description?: string;
    cleanup_links?: boolean;
    cleanup_mentions?: boolean;
    cleanup_hashtags?: boolean;
    rename_mode?: 'prefix' | 'suffix' | 'replace';
    rename_value?: string;
    rename_search?: string;
    tags_add?: string[];
    tags_remove?: string[];
    tags_replace?: string[];
    is_hidden?: boolean;
}

export const useBatchUpdateFiles = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (payload: BatchFileEdit) => {
            return runOrQueueMetadataMutation(
                async()=>(await api.post<{message:string;updated:number;files:TelegramFile[]}>('/files/batch-update',payload,managed)).data,
                {entity:'tag',method:'post',url:'/files/batch-update',payload},
                ()=>({message:'تغییرات برای همگام‌سازی ذخیره شد.',updated:payload.ids.length,files:[]}),
            );
        },
        onSuccess: (result) => {
            queryClient.invalidateQueries({queryKey:['packs']});
            const byId=new Map(result.files.map(file=>[file.id,file]));
            result.files.forEach(file=>queryClient.setQueryData(['file',file.id],file));
            queryClient.setQueriesData<FileListResponse>({ queryKey: ['files'] }, current => current
                ? {...current,files:current.files.map(item=>byId.get(item.id)||item)}
                : current);
            queryClient.invalidateQueries({ queryKey: ['files'] });
            queryClient.invalidateQueries({ queryKey: ['folders'] });
            queryClient.invalidateQueries({ queryKey: ['tag-settings'] });
            if(result.files.length)publishLibraryChange({updatedFiles:result.files});
        },
    });
};

const persianDate = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
});
const persianTime = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', hour12: false,
});

export const formatPersianDate = (value: string): string => {
    const normalized = /Z$|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value}Z`;
    const date = new Date(normalized);
    return Number.isNaN(date.getTime()) ? '—' : `${persianDate.format(date)} • ${persianTime.format(date)}`;
};

export const getFileIcon = (fileType: string): string => {
    switch (fileType) {
        case 'video': return '🎬';
        case 'audio': return '🎵';
        case 'image': return '🖼️';
        case 'document': return '📄';
        default: return '📎';
    }
};

export const formatIranTime = (value: string): string => {
    if (!value) return '—';
    const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`;
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('fa-IR', {
        timeZone: 'Asia/Tehran',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(date);
};

const cacheTagSettings = (settings: TagSettings) => {
    localStorage.setItem('komod-tag-settings', JSON.stringify(settings));
    window.dispatchEvent(new Event('komod-tag-settings-changed'));
    return settings;
};

export const useTagSettings = (enabled=true) => useQuery<TagSettings>({
    enabled,
    queryKey: ['tag-settings'],
    queryFn: async () => cacheTagSettings((await api.get<TagSettings>('/accounts/tags')).data),
});

export const useSavedFilters = (enabled=true) => useQuery<SavedFilter[]>({
    enabled,
    queryKey: ['saved-filters'],
    queryFn: async () => {
        const {data}=await api.get<SavedFilter[]>('/accounts/saved-filters');
        if (!Array.isArray(data)) throw new Error('پاسخ فیلترها ناقص است.');
        return data;
    },
});

export const useUpdateSavedFilters = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (filters: SavedFilter[]) => (await api.put<SavedFilter[]>('/accounts/saved-filters', {filters})).data,
        onSuccess: data => queryClient.setQueryData(['saved-filters'], data),
    });
};

export const useUpdateTagSettings = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (payload: TagSettings & {rename?:{previous:string;name:string}}) => cacheTagSettings((await api.put<TagSettings>('/accounts/tags',payload)).data),
        onSuccess: (data,payload) => {
            queryClient.setQueryData(['tag-settings'], data);
            if(payload.rename) invalidateTaggedFiles(queryClient);
        },
    });
};

function invalidateTaggedFiles(client: ReturnType<typeof useQueryClient>) {
    for(const key of ['files','file','caption-tags','playlists','activity']) client.invalidateQueries({queryKey:[key]});
}

export const useCaptionTags = (enabled:boolean) => useQuery({
    queryKey:['caption-tags'], enabled,
    queryFn:async()=> (await api.get<Array<{name:string;count:number}>>('/accounts/tags/captions')).data,
});

export const useRemoveCaptionTags = () => {
    const client = useQueryClient();
    return useMutation({
        mutationFn:async(names:string[]) => (await api.post<{updated:number}>('/accounts/tags/captions/remove',{names})).data,
        onSuccess:()=>invalidateTaggedFiles(client),
    });
};

export const useDeleteTag = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (name: string) => cacheTagSettings((await api.delete<TagSettings>(`/accounts/tags/${encodeURIComponent(name)}`)).data),
        onSuccess: data => {
            queryClient.setQueryData(['tag-settings'], data);
            invalidateTaggedFiles(queryClient);
        },
    });
};

export const useDeleteTags = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (names: string[]) => cacheTagSettings((await api.post<TagSettings>('/accounts/tags/delete-batch', {names})).data),
        onSuccess: data => {
            queryClient.setQueryData(['tag-settings'], data);
            invalidateTaggedFiles(queryClient);
        },
    });
};

export const useSessions = (enabled = true) => useQuery({ queryKey: ['sessions'], queryFn: async () => (await api.get<AuthSession[]>('/auth/sessions')).data, enabled, staleTime: 30_000 });
export interface SecurityEvent {
    id: number;
    event_type: string;
    success: boolean;
    suspicious: boolean;
    target_type?: string | null;
    ip_address?: string | null;
    device?: string | null;
    created_at: string;
}
export interface PublicShareItem {
    file_id:number;
    file_name:string;
    file_type:TelegramFile['file_type'];
    file_size:number;
    public_hash:string;
    expires_at?:string|null;
    expired:boolean;
    password_protected:boolean;
    allow_download:boolean;
    view_limit?:number|null;
    view_count:number;
    created_at:string;
}
export const usePublicShares = () => useQuery({
    queryKey:['public-shares'],
    queryFn:async()=>(await api.get<PublicShareItem[]>('/files/public-shares')).data,
});
export const useRevokePublicShares = () => { const queryClient=useQueryClient(); return useMutation({
    mutationFn:async(fileIds:number[])=>{
        const unique=[...new Set(fileIds)];
        const chunks=Array.from({length:Math.ceil(unique.length/200)},(_,index)=>unique.slice(index*200,(index+1)*200));
        const results=await Promise.all(chunks.map(chunk=>api.post<{revoked:number;file_ids:number[]}>('/files/public-shares/revoke',{file_ids:chunk})));
        return results.reduce((total,response)=>({revoked:total.revoked+response.data.revoked,file_ids:[...total.file_ids,...response.data.file_ids]}),{revoked:0,file_ids:[] as number[]});
    },
    onSuccess:(result)=>{
        const revokedIds=new Set(result.file_ids||[]);
        queryClient.setQueryData<PublicShareItem[]>(['public-shares'],current=>(current||[]).filter(item=>!revokedIds.has(item.file_id)));
        queryClient.invalidateQueries({queryKey:['public-shares']});
        queryClient.invalidateQueries({queryKey:['files']});
        queryClient.invalidateQueries({queryKey:['security-events']});
    },
}); };
export const useSecurityEvents = (enabled = true) => useQuery({
    queryKey: ['security-events'],
    queryFn: async () => (await api.get<SecurityEvent[]>('/accounts/security-events?limit=30')).data,
    enabled,
    staleTime: 30_000,
});
export const useClearSecurityEvents = () => { const queryClient=useQueryClient(); return useMutation({
    mutationFn: async () => (await api.delete('/accounts/security-events')).data,
    onSuccess: () => queryClient.invalidateQueries({queryKey:['security-events']}),
}); };
export const useRevokeSession = () => {
    const queryClient = useQueryClient();
    return useMutation({ mutationFn: async (id: string) => api.delete(`/auth/sessions/${id}`), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sessions'] }) });
};
export const useWorkspaces = (enabled = true) => useQuery({ queryKey: ['workspaces'], enabled, staleTime: 60_000, queryFn: async () => {
    const spaces = (await api.get<Workspace[]>('/accounts/workspaces')).data;
    const active = Number(localStorage.getItem('komod-active-workspace') || 0);
    const selected = spaces.find(space => space.user_id === active);
    if (selected) localStorage.setItem('komod-active-workspace-permission', selected.permission);
    else localStorage.removeItem('komod-active-workspace-permission');
    return spaces;
} });
export const useWorkspaceGrants = (enabled = true) => useQuery({ queryKey: ['workspaceGrants'], queryFn: async () => (await api.get<Workspace[]>('/accounts/grants')).data, enabled, staleTime: 30_000 });
export const useGrantWorkspace = () => {
    const queryClient = useQueryClient();
    return useMutation({ mutationFn: async (payload: { telegram_id?: number; identifier?: string; permission: 'read' | 'write'; folder_ids?: number[]; file_ids?: number[] }) => (await api.post<Workspace>('/accounts/grants', payload)).data, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['workspaceGrants'] }) });
};
export const useRevokeWorkspace = () => {
    const queryClient = useQueryClient();
    return useMutation({ mutationFn: async (id: number) => api.delete(`/accounts/grants/${id}`), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['workspaceGrants'] }) });
};
export const useRooms = () => useQuery({queryKey:['rooms'],queryFn:async({signal})=>(await api.get<WatchRoom[]>('/rooms',{signal})).data,staleTime:15_000,refetchOnMount:'always',refetchOnWindowFocus:false});
export const useRoom = (id:string|null) => useQuery({queryKey:['room',id],queryFn:async({signal})=>(await api.get<WatchRoom>(`/rooms/${id}`,{signal})).data,enabled:Boolean(id),staleTime:5_000,refetchOnMount:'always',refetchOnWindowFocus:false});
export const useCreateRoom = () => {const client=useQueryClient();return useMutation({mutationFn:async(payload:RoomCreatePayload)=>(await api.post<WatchRoom>('/rooms',payload)).data,onSuccess:()=>client.invalidateQueries({queryKey:['rooms']})})};
export const useJoinRoom = () => {const client=useQueryClient();return useMutation({mutationFn:async({id,password}:{id:string;password?:string})=>(await api.post<WatchRoom>(`/rooms/${id}/join`,{password})).data,onSuccess:room=>{client.setQueryData(['room',room.id],room);client.invalidateQueries({queryKey:['rooms']})}})};
export const useDeleteRoom = () => {const client=useQueryClient();return useMutation({mutationFn:async(id:string)=>{await api.delete(`/rooms/${id}`);return id},onSuccess:id=>{client.removeQueries({queryKey:['room',id]});client.invalidateQueries({queryKey:['rooms']})}})};
export const useUpdateRoom = () => {const client=useQueryClient();return useMutation({mutationFn:async({id,...payload}:{id:string}&Record<string,unknown>)=>(await api.patch<WatchRoom>(`/rooms/${id}`,payload)).data,onSuccess:room=>{client.setQueryData(['room',room.id],room);client.invalidateQueries({queryKey:['rooms']})}})};
export const useUpdateRoomMembers = () => {const client=useQueryClient();return useMutation({mutationFn:async({id,members}:{id:string;members:Array<{identifier:string;role:'viewer'|'controller'}>})=>(await api.put<WatchRoom>(`/rooms/${id}/members`,{members})).data,onSuccess:room=>client.setQueryData(['room',room.id],room)})};
export const useUpdateRoomItems = () => {const client=useQueryClient();return useMutation({mutationFn:async({id,file_ids}:{id:string;file_ids:number[]})=>(await api.put<WatchRoom>(`/rooms/${id}/items`,{file_ids})).data,onSuccess:room=>{client.setQueryData(['room',room.id],room);client.invalidateQueries({queryKey:['rooms']})}})};
export const useAdminUsers = (enabled: boolean) => useQuery({ queryKey: ['adminUsers'], queryFn: async () => (await api.get<AdminUser[]>('/admin/users')).data, enabled, retry: 2, staleTime: 30_000 });
export const useAdminStats = (enabled: boolean) => useQuery({ queryKey: ['adminStats'], queryFn: async () => (await api.get<AdminStats>('/admin/stats')).data, enabled, retry: 2, staleTime: 30_000 });
export const useAdminHealth = (enabled: boolean) => useQuery({ queryKey: ['adminHealth'], queryFn: async () => (await api.get<AdminHealth>('/admin/health')).data, enabled, retry: 1, staleTime: 10_000, refetchInterval: enabled ? 30_000 : false });
export const useAdminErrors = (enabled: boolean) => useQuery({ queryKey: ['adminErrors'], queryFn: async () => (await api.get<AdminErrorLog[]>('/admin/errors')).data, enabled, retry: 1, staleTime: 15_000 });
export const useResolveAdminError = () => { const queryClient=useQueryClient(); return useMutation({ mutationFn: async(errorId:string)=>(await api.patch(`/admin/errors/${errorId}`)).data, onSuccess:()=>queryClient.invalidateQueries({queryKey:['adminErrors']}) }); };
export const useClearAdminErrors = () => { const queryClient=useQueryClient(); return useMutation({ mutationFn: async()=>(await api.delete('/admin/errors')).data, onSuccess:()=>queryClient.invalidateQueries({queryKey:['adminErrors']}) }); };
export interface AdminBotMessage {
    key:string; title:string; category:string; default:string; value:string;
    customized:boolean; variables:string[];
}
export const useAdminBotMessages = (enabled=true) => useQuery({
    queryKey:['adminBotMessages'], enabled,
    queryFn:async()=>(await api.get<AdminBotMessage[]>('/admin/bot-messages')).data,
});
export const useUpdateAdminBotMessage = () => { const queryClient=useQueryClient(); return useMutation({
    mutationFn:async({key,value}:{key:string;value:string})=>(await api.put(`/admin/bot-messages/${key}`,{value})).data,
    onSuccess:()=>queryClient.invalidateQueries({queryKey:['adminBotMessages']}),
}); };
export const useResetAdminBotMessage = () => { const queryClient=useQueryClient(); return useMutation({
    mutationFn:async(key:string)=>(await api.delete(`/admin/bot-messages/${key}`)).data,
    onSuccess:()=>queryClient.invalidateQueries({queryKey:['adminBotMessages']}),
}); };
export interface AdminTelegramGroup {
    chat_id:number; title:string; approved:boolean; chat_type:string; requested_at:string;
    requested_by?:{telegram_id:number;name:string}|null;
    tts_enabled:boolean; stt_enabled:boolean; link_enabled:boolean;
    stt_ask_prompt:boolean; link_notify_enabled:boolean;
    tts_daily_limit:number; stt_daily_limit:number; link_daily_limit:number;
    member_tts_daily_limit:number; member_stt_daily_limit:number; member_link_daily_limit:number; voice_name:string;
    usage:{tts_count:number;stt_count:number;link_count:number};
    usage_periods:{seven_days:{tts_count:number;stt_count:number;link_count:number};thirty_days:{tts_count:number;stt_count:number;link_count:number};active_members:number};
}
export type AdminTelegramGroupUpdate = Partial<Pick<AdminTelegramGroup,'approved'|'tts_enabled'|'stt_enabled'|'link_enabled'|'stt_ask_prompt'|'link_notify_enabled'|'tts_daily_limit'|'stt_daily_limit'|'link_daily_limit'|'member_tts_daily_limit'|'member_stt_daily_limit'|'member_link_daily_limit'|'voice_name'>>;
export const useAdminTelegramGroups = (enabled=true) => useQuery({queryKey:['adminTelegramGroups'],enabled,queryFn:async()=>(await api.get<AdminTelegramGroup[]>('/admin/groups',{timeout:30000})).data});
export const useUpdateAdminTelegramGroup = () => {const queryClient=useQueryClient();return useMutation({mutationFn:async({chatId,payload}:{chatId:number;payload:AdminTelegramGroupUpdate})=>(await api.patch<AdminTelegramGroup>(`/admin/groups/${chatId}`,payload)).data,onSuccess:()=>queryClient.invalidateQueries({queryKey:['adminTelegramGroups']})})};
export const useRemoveAdminTelegramGroup = () => {const queryClient=useQueryClient();return useMutation({mutationFn:async(chatId:number)=>(await api.delete(`/admin/groups/${chatId}`)).data,onSuccess:()=>queryClient.invalidateQueries({queryKey:['adminTelegramGroups']})})};
export const useAdminTelegramOptions = () => useQuery({queryKey:['adminTelegramOptions'],queryFn:async()=>(await api.get<{link_notify_enabled:boolean}>('/admin/groups/options')).data});
export const useUpdateAdminTelegramOptions = () => {const queryClient=useQueryClient();return useMutation({mutationFn:async(payload:{link_notify_enabled:boolean})=>(await api.patch('/admin/groups/options',payload)).data,onSuccess:()=>queryClient.invalidateQueries({queryKey:['adminTelegramOptions']})})};
export const useAccountPreferences = (enabled = true) => useQuery({ queryKey: ['accountPreferences'], queryFn: async () => (await api.get<AccountPreferences>('/accounts/preferences')).data, enabled, staleTime: 60_000 });
export const useVaultStatus = (enabled = true) => useQuery({ queryKey: ['vaultStatus'], queryFn: async () => (await api.get<VaultStatus>('/accounts/vault')).data, enabled, staleTime: 30_000 });
export const useSetVaultPassword = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (password: string) => (await api.put<{token:string}>('/accounts/vault', { password })).data,
        onSuccess: data => { sessionStorage.setItem('komod-vault-token', data.token); queryClient.invalidateQueries({queryKey:['vaultStatus']}); },
    });
};
export const useUnlockVault = () => useMutation({
    mutationFn: async (password: string) => (await api.post<{token:string}>('/accounts/vault/unlock', { password })).data,
    onSuccess: data => sessionStorage.setItem('komod-vault-token', data.token),
});
export const useUpdateAccountPreferences = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (payload: Partial<AccountPreferences>) => (await api.put<AccountPreferences>('/accounts/preferences', payload)).data,
        onMutate: async payload => {
            await queryClient.cancelQueries({queryKey:['accountPreferences']});
            const previous=queryClient.getQueryData<AccountPreferences>(['accountPreferences']);
            queryClient.setQueryData<AccountPreferences>(['accountPreferences'],current=>({...current,...payload} as AccountPreferences));
            return {previous};
        },
        onError: (_error,_payload,context) => { if(context?.previous) queryClient.setQueryData(['accountPreferences'],context.previous); },
        onSuccess: data => queryClient.setQueryData(['accountPreferences'], data),
    });
};
export const useStorageChannel = (enabled = true) => useQuery({ queryKey: ['storageChannel'], queryFn: async () => (await api.get<StorageChannel>('/accounts/storage-channel')).data, enabled, staleTime: 60_000 });
export const useSetStorageChannel = () => { const queryClient=useQueryClient(); return useMutation({ mutationFn: async (channel_id:number)=>(await api.put<StorageChannel>('/accounts/storage-channel',{channel_id})).data, onSuccess:()=>queryClient.invalidateQueries({queryKey:['storageChannel']}) }); };
export const useResetStorageChannel = () => { const queryClient=useQueryClient(); return useMutation({ mutationFn: async()=>api.delete('/accounts/storage-channel'), onSuccess:()=>queryClient.invalidateQueries({queryKey:['storageChannel']}) }); };
export const useRemoveStorageChannel = () => { const queryClient=useQueryClient(); return useMutation({ mutationFn: async(channel_id:number)=>api.delete(`/accounts/storage-channel/${channel_id}`), onSuccess:()=>queryClient.invalidateQueries({queryKey:['storageChannel']}) }); };
export const useUpdateAdminUser = () => {
    const queryClient = useQueryClient();
    return useMutation({ mutationFn: async ({ id, ...payload }: { id: number; display_name?: string|null; is_active?: boolean; tts_daily_limit?:number; tts_max_chars?:number; stt_daily_limit?:number; stt_max_seconds?:number; link_hourly_limit?:number; link_daily_limit?:number; link_monthly_limit?:number; can_use_monitors?:boolean; can_create_rooms?:boolean }) => (await api.patch<AdminUser>(`/admin/users/${id}`, payload)).data, onSuccess: (updated) => { queryClient.setQueryData<AdminUser[]>(['adminUsers'], current=>current?.map(item=>item.id===updated.id?updated:item)); queryClient.invalidateQueries({ queryKey: ['adminUsers'] }); queryClient.invalidateQueries({queryKey:['adminStats']}); } });
};
export const useAddAdminUser = () => {
    const queryClient = useQueryClient();
    return useMutation({ mutationFn: async (payload: { telegram_id:number; display_name?:string }) => (await api.post<AdminUser>('/admin/users', payload)).data, onSuccess: () => { queryClient.invalidateQueries({queryKey:['adminUsers']}); queryClient.invalidateQueries({queryKey:['adminStats']}); } });
};
export const useRemoveAdminUser = () => {
    const queryClient = useQueryClient();
    return useMutation({ mutationFn: async (id:number) => api.delete(`/admin/users/${id}`), onSuccess: () => { queryClient.invalidateQueries({queryKey:['adminUsers']}); queryClient.invalidateQueries({queryKey:['adminStats']}); } });
};

export const useInstagramInboxStatus = (enabled:boolean) => useQuery<InstagramInboxStatus>({
    queryKey:['instagram-inbox-status'],
    queryFn:async()=>(await api.get<InstagramInboxStatus>('/instagram/status')).data,
    enabled,
});
export const useInstagramInboxSenders = (enabled:boolean) => useQuery<InstagramInboxSender[]>({
    queryKey:['instagram-inbox-senders'],
    queryFn:async()=>(await api.get<InstagramInboxSender[]>('/instagram/senders')).data,
    enabled,
});
export const useUpdateInstagramInboxSender = () => {
    const queryClient=useQueryClient();
    return useMutation({
        mutationFn:async({id,...payload}:{id:number;telegram_user_id?:number;approved?:boolean;blocked?:boolean;save_to_library?:boolean;hourly_limit?:number;daily_limit?:number;monthly_limit?:number;display_name?:string})=>(await api.patch<InstagramInboxSender>(`/instagram/senders/${id}`,payload)).data,
        onSuccess:updated=>{queryClient.setQueryData<InstagramInboxSender[]>(['instagram-inbox-senders'],rows=>rows?.map(row=>row.id===updated.id?{...row,...updated,daily_used:row.daily_used,monthly_used:row.monthly_used}:row));queryClient.invalidateQueries({queryKey:['instagram-inbox-senders']});queryClient.invalidateQueries({queryKey:['instagram-inbox-status']});},
    });
};
export const useRetryInstagramPairingMessage = () => useMutation({
    mutationFn:async(id:number)=>(await api.post<{sent:boolean}>(`/instagram/senders/${id}/pairing-message`)).data,
});
export const useUpdateInstagramDefaults = () => {
    const queryClient=useQueryClient();
    return useMutation({
        mutationFn:async(payload:{hourly_limit:number;daily_limit:number;monthly_limit:number})=>(await api.put<{hourly_limit:number;daily_limit:number;monthly_limit:number}>('/instagram/settings',payload)).data,
        onSuccess:data=>queryClient.setQueryData<InstagramInboxStatus>(['instagram-inbox-status'],current=>current?{...current,default_hourly_limit:data.hourly_limit,default_daily_limit:data.daily_limit,default_monthly_limit:data.monthly_limit}:current),
    });
};
export const useResetInstagramDailyUsage = () => {
    const queryClient=useQueryClient();
    return useMutation({
        mutationFn:async(id?:number)=>(await api.post(id?`/instagram/senders/${id}/reset-daily`:'/instagram/senders/reset-daily')).data,
        onSuccess:(_data,id)=>queryClient.setQueryData<InstagramInboxSender[]>(['instagram-inbox-senders'],rows=>rows?.map(row=>id&&row.id!==id?row:{...row,daily_used:0})),
    });
};
export const useRefreshInstagramToken = () => {
    const queryClient=useQueryClient();
    return useMutation({
        mutationFn:async()=>(await api.post<{refreshed:boolean;error?:string|null;token_status:InstagramTokenStatus;connection_health:InstagramConnectionHealth}>('/instagram/token/refresh')).data,
        onSuccess:data=>{
            queryClient.setQueryData<InstagramInboxStatus>(['instagram-inbox-status'],current=>current?{...current,reply_configured:current.reply_configured||data.token_status.has_token,token_status:data.token_status,connection_health:data.connection_health}:current);
            queryClient.invalidateQueries({queryKey:['instagram-inbox-status']});
        },
    });
};

export const useTTSSettings = () => useQuery<TTSSettings>({
    queryKey: ['tts-settings'],
    queryFn: async () => (await api.get<TTSSettings>('/tts/settings')).data,
    staleTime: 10 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchOnMount: 'always',
});
export const useUpdateTTSSettings = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (payload: Pick<TTSSettings, 'voice'|'model'> & Partial<Pick<TTSSettings, 'style'|'speed'|'stt_model'|'stt_mode'|'text_model'|'ai_routing_mode'|'auto_expression'|'gender'|'pitch'|'use_case'|'folder_id'>>) => (await api.put<TTSSettings>('/tts/settings', payload, {timeout:45_000})).data,
        onSuccess: data => queryClient.setQueryData(['tts-settings'], data),
    });
};
export const useAIModelCatalog = (enabled=true) => useQuery<AIModelCatalog>({
    queryKey:['ai-model-catalog'],
    refetchOnMount:'always',
    queryFn:async()=>(await api.get<AIModelCatalog>('/tts/model-catalog')).data,
    enabled,
});
export const useUpdateAIModelCatalog = () => {
    const queryClient=useQueryClient();
    return useMutation({
        mutationFn:async(payload:Pick<AIModelCatalog,'tts_models'|'stt_models'|'text_models'|'costs'>)=>(await api.put<AIModelCatalog>('/tts/model-catalog',payload)).data,
        onSuccess:data=>{queryClient.setQueryData(['ai-model-catalog'],data);queryClient.invalidateQueries({queryKey:['tts-settings']});},
    });
};
export const useGeminiKeys = (enabled=true) => useQuery<GeminiKeySummary>({queryKey:['gemini-personal-keys'],queryFn:async()=>(await api.get('/tts/personal-keys')).data,enabled,staleTime:10*60*1000});
export const useUpdateGeminiKeys = () => {const queryClient=useQueryClient();return useMutation({mutationFn:async(keys:string[])=>(await api.put<GeminiKeySummary>('/tts/personal-keys',{keys})).data,onSuccess:data=>{queryClient.setQueryData(['gemini-personal-keys'],data);queryClient.invalidateQueries({queryKey:['tts-settings']})}})};
export const useDeleteGeminiKeys = () => {const queryClient=useQueryClient();return useMutation({mutationFn:async()=>(await api.delete<GeminiKeySummary>('/tts/personal-keys')).data,onSuccess:data=>{queryClient.setQueryData(['gemini-personal-keys'],data);queryClient.invalidateQueries({queryKey:['tts-settings']})}})};
export const useTestGeminiKeys = () => useMutation({mutationFn:async()=>(await api.post<{results:GeminiKeyHealth[]}>('/tts/personal-keys/test')).data.results});
export const useTTSJobs = (enabled=true) => useQuery<TTSJobStatus[]>({
    queryKey: ['tts-jobs'],
    queryFn: async () => (await api.get<TTSJobStatus[]>('/tts/jobs')).data,
    enabled,
    refetchInterval: query => {
        const jobs = query.state.data || [];
        return jobs.some(job => !['done','error','cancelled'].includes(job.state)) ? 1500 : false;
    },
});
export const useCreateTTSJob = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (payload: {text:string;title:string;model?:string;folder_id?:number|null;voice?:string;style?:string;speed?:number;auto_expression?:boolean;gender?:TTSSettings['gender'];pitch?:TTSSettings['pitch'];use_case?:TTSSettings['use_case'];output_mode?:'save'|'preview'|'telegram'}) => (await api.post<{job_id:string;queue_position:number;message:string;quota_cost:number;quota_remaining:number|null}>('/tts/jobs', payload)).data,
        onSuccess: (result,payload) => {
            queryClient.setQueryData<TTSJobStatus[]>(['tts-jobs'],current => {
                if(current?.some(job=>job.id===result.job_id))return current;
                const queued={id:result.job_id,title:payload.title,state:'queued',message:'منتظر نوبت',progress:0,created_at:new Date().toISOString()} as TTSJobStatus;
                return [queued,...(current||[])];
            });
            queryClient.invalidateQueries({queryKey:['tts-jobs']}); queryClient.invalidateQueries({queryKey:['tts-settings']});
        },
    });
};
export const useControlTTSJob = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({id,action}:{id:string;action:'pause'|'cancel'}) => (await api.post<TTSJobStatus>(`/tts/jobs/${id}/${action}`)).data,
        onSuccess: () => queryClient.invalidateQueries({queryKey:['tts-jobs']}),
    });
};
export const useDismissTTSJob = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (id:string) => api.delete(`/tts/jobs/${id}`),
        onMutate: async (id) => {
            await queryClient.cancelQueries({queryKey:['tts-jobs']});
            const previous=queryClient.getQueryData<TTSJobStatus[]>(['tts-jobs']);
            queryClient.setQueryData<TTSJobStatus[]>(['tts-jobs'],items=>items?.filter(item=>item.id!==id));
            return {previous};
        },
        onError: (_error,_id,context) => queryClient.setQueryData(['tts-jobs'],context?.previous),
    });
};
export const useClearFinishedTTSJobs = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async () => (await api.delete<{removed:number}>('/tts/jobs')).data,
        onMutate: async () => {
            await queryClient.cancelQueries({queryKey:['tts-jobs']});
            const previous=queryClient.getQueryData<TTSJobStatus[]>(['tts-jobs']);
            queryClient.setQueryData<TTSJobStatus[]>(['tts-jobs'],items=>items?.filter(item=>!['done','error','cancelled'].includes(item.state)));
            return {previous};
        },
        onError: (_error,_variables,context) => queryClient.setQueryData(['tts-jobs'],context?.previous),
    });
};

export const useSTTJobs = (enabled=true) => useQuery<STTJobStatus[]>({
    queryKey:['stt-jobs'], queryFn:async()=>(await api.get<STTJobStatus[]>('/stt/jobs')).data,
    enabled,
    refetchInterval:query=>(query.state.data||[]).some(job=>!['done','error','cancelled'].includes(job.state))?1500:false,
});
export const useCreateSTTJob = () => { const queryClient=useQueryClient(); return useMutation({
    mutationFn:async(payload:{file_id:number;title:string;model?:string;lyrics_mode?:boolean;prompt?:string;post_prompts?:string[];folder_id?:number|null;output_mode:'temporary'|'save'})=>(await api.post<{job_id:string;queue_position:number;message:string}>('/stt/jobs',payload)).data,
    onSuccess:(result,payload)=>{queryClient.setQueryData<STTJobStatus[]>(['stt-jobs'],current=>{if(current?.some(job=>job.id===result.job_id))return current;const queued={id:result.job_id,title:payload.title,state:'queued',message:'منتظر نوبت',progress:0,created_at:new Date().toISOString(),source_file_id:payload.file_id,output_mode:payload.output_mode} as STTJobStatus;return[queued,...(current||[])]});queryClient.invalidateQueries({queryKey:['stt-jobs']});queryClient.invalidateQueries({queryKey:['tts-settings']});},
}); };
export const useCancelSTTJob = () => { const queryClient=useQueryClient(); return useMutation({
    mutationFn:async(id:string)=>(await api.post<STTJobStatus>(`/stt/jobs/${id}/cancel`)).data,
    onSuccess:()=>queryClient.invalidateQueries({queryKey:['stt-jobs']}),
}); };
export const useDismissSTTJob = () => { const queryClient=useQueryClient(); return useMutation({
    mutationFn:async(id:string)=>api.delete(`/stt/jobs/${id}`),
    onMutate:async(id)=>{await queryClient.cancelQueries({queryKey:['stt-jobs']});const previous=queryClient.getQueryData<STTJobStatus[]>(['stt-jobs']);queryClient.setQueryData<STTJobStatus[]>(['stt-jobs'],items=>items?.filter(item=>item.id!==id));return{previous}},
    onError:(_error,_id,context)=>queryClient.setQueryData(['stt-jobs'],context?.previous),
}); };
export const useClearFinishedSTTJobs = () => { const queryClient=useQueryClient(); return useMutation({
    mutationFn:async()=>(await api.delete<{removed:number}>('/stt/jobs')).data,
    onMutate:async()=>{await queryClient.cancelQueries({queryKey:['stt-jobs']});const previous=queryClient.getQueryData<STTJobStatus[]>(['stt-jobs']);queryClient.setQueryData<STTJobStatus[]>(['stt-jobs'],items=>items?.filter(item=>!['done','error','cancelled'].includes(item.state)));return{previous}},
    onError:(_error,_variables,context)=>queryClient.setQueryData(['stt-jobs'],context?.previous),
}); };
export const useRefineSTTText = () => useMutation({
    mutationFn: async ({content,prompt,onStatus}:{content:string;prompt:string;onStatus?:(message:string,progress:number)=>void}) => {
        const started=(await api.post<{job_id:string;message:string;progress:number}>('/stt/refine/jobs',{content,prompt},{timeout:30_000})).data;
        onStatus?.(started.message,started.progress);
        for(let attempt=0;attempt<1200;attempt++){
            await new Promise(resolve=>window.setTimeout(resolve,1000));
            const status=(await api.get<{state:string;message:string;progress:number;content?:string}>(`/stt/refine/jobs/${started.job_id}`,{timeout:30_000})).data;
            onStatus?.(status.message,status.progress);
            if(status.state==='done'&&status.content)return{content:status.content};
            if(status.state==='error')throw new Error(status.message||'ویرایش متن انجام نشد.');
        }
        throw new Error('ویرایش متن بیشتر از ۲۰ دقیقه طول کشید؛ متن را کوتاه‌تر کن یا دوباره تلاش کن.');
    },
});

export const sendFilesToTelegram = async (ids:number[], destinationIds:number[] = []) =>
    (await api.post<{sent:number;failed:number[]}>('/files/send-to-telegram', {ids,destination_ids:destinationIds})).data;
