type Link = EventTarget & {saveData?:boolean; effectiveType?:string; rtt?:number; downlink?:number};
export const networkLink = () => (navigator as Navigator & {connection?:Link}).connection;
let slowUntil = 0;

export function recordProbe(milliseconds: number) {
    slowUntil = milliseconds >= 1800 ? Date.now() + 90000 : 0;
    window.dispatchEvent(new Event('komod-network-quality'));
}

export function constrainedNetwork() {
    const link = networkLink();
    return Date.now() < slowUntil || !!link?.saveData || /2g|3g/.test(link?.effectiveType ?? '')
        || (link?.rtt ?? 0) >= 600 || (link?.downlink ?? Infinity) < 1.5;
}

// Only this pair of operator-approved domains shares the production backend.
// Never substitute a user-saved server, a native app server or a local API.
export function backupOrigin(primary: string, configured = import.meta.env.VITE_KOMOD_BACKUP_ORIGIN ?? 'https://komod.up.railway.app') {
    if (primary !== location.origin || primary !== 'https://komod.rjbzmhd.ir'
        || configured !== 'https://komod.up.railway.app') return '';
    return configured as string;
}

export function retryOrigin(base: string, path: string) {
    const backup = backupOrigin(location.origin);
    return backup && base === location.origin + '/api'
        && /^\/(?:auth\/me|files(?:\/bootstrap|\/\d+|\/activity|\/storage)?|folders(?:\/tree)?|packs|playlists)$/.test(path)
        ? backup + '/api' : '';
}
