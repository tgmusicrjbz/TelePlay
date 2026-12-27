import { useState, type ImgHTMLAttributes } from 'react';
import { ImageOff } from 'lucide-react';

export default function CoverImage({ src, alt, ...props }: ImgHTMLAttributes<HTMLImageElement>) {
    const [loaded, setLoaded] = useState<string>();
    const [failed, setFailed] = useState<string>();
    if (failed === src) return <ImageOff aria-label="کاور در دسترس نیست" className="h-5 w-5 text-dark-400"/>;
    return <>
        {loaded !== src && <span aria-hidden="true" className="playlist-cover-shimmer pointer-events-none absolute inset-0 bg-dark-800"/>}
        <img {...props} src={src} alt={alt} style={{...props.style, opacity:loaded === src ? 1 : 0}}
            onLoad={event=>{setLoaded(src); props.onLoad?.(event)}}
            onError={event=>{setFailed(src); props.onError?.(event)}}/>
    </>;
}
