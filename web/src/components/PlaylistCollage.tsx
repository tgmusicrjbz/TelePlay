import { useState } from 'react';
import { Music } from 'lucide-react';

export function PlaylistCoverTile({ src, className, eager, onError }: { src: string; className: string; eager?: boolean; onError?: () => void }) {
    const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading');
    return <span className={`relative block overflow-hidden ${className}`}>
        {state === 'loading' && <span data-playlist-cover-loading className="playlist-cover-shimmer absolute inset-0 bg-dark-800/75" />}
        {state === 'failed'
            ? <span className="absolute inset-0 grid place-items-center bg-dark-800 text-primary-300"><Music className="h-1/2 w-1/2" /></span>
            : <img loading={eager ? 'eager' : 'lazy'} decoding="async" src={src} alt="" className={`absolute inset-0 h-full w-full object-cover ${state === 'loaded' ? '' : 'opacity-0'}`}
                onLoad={() => setState('loaded')} onError={() => { setState('failed'); onError?.(); }}/>}
    </span>;
}

export default function PlaylistCollage({ urls, customUrl, large, medium, square, compact }: {
    urls?: string[];
    customUrl?: string | null;
    large?: boolean;
    medium?: boolean;
    square?: boolean;
    compact?: boolean;
}) {
    const token = localStorage.getItem('access_token');
    const auth = (url: string) => token ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}` : url;
    const distinct = [...new Set(urls || [])].slice(0, 4);
    const single = customUrl || (compact && distinct.length === 1 ? distinct[0] : null);
    const size = compact ? 'h-12 w-12 rounded-lg' : `rounded-2xl shadow-lg shadow-black/20 ${square || large ? 'aspect-square w-full' : medium ? 'h-20 w-20 sm:h-24 sm:w-24' : 'h-16 w-16'}`;
    const imageStyle = 'min-h-0 min-w-0 h-full w-full object-cover';

    return <span aria-hidden="true" className={`${size} grid shrink-0 grid-cols-2 grid-rows-2 overflow-hidden bg-gradient-to-br from-primary-500/30 to-pink-500/20`}>
        {single ? <PlaylistCoverTile key={single} src={auth(single)} className={`col-span-2 row-span-2 ${imageStyle}`} />
            : distinct.length ? Array.from({ length: 4 }, (_, index) => {
                const url = distinct[index];
                return url ? <PlaylistCoverTile key={url} src={auth(url)} className={imageStyle} />
                    : <span key={index} className="grid place-items-center bg-dark-800/60 text-dark-500"><Music className="h-1/2 w-1/2" /></span>;
            }) : (
                <span data-cover-placeholder className="col-span-2 row-span-2 grid place-items-center bg-gradient-to-br from-primary-500/20 via-dark-800 to-pink-500/20">
                    <Music className={compact ? 'h-5 w-5' : 'h-8 w-8'} />
                </span>
            )}
    </span>;
}
