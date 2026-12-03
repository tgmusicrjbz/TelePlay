export default function EmbeddedImageStrip({content}:{content:string}) {
    const images=Array.from(content.matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g),match=>({alt:match[1],url:match[2]}));
    if(!images.length)return null;
    const token=localStorage.getItem('access_token')||'';
    return <div dir="rtl" className="my-2 flex max-w-full gap-2 overflow-x-auto rounded-xl border border-white/10 bg-dark-950/30 p-2" aria-label="تصاویر داخل متن">
        {images.map((image,index)=><img key={`${image.url}-${index}`} src={image.url.startsWith('/api/')?`${image.url}${image.url.includes('?')?'&':'?'}token=${encodeURIComponent(token)}`:image.url} alt={image.alt} loading="lazy" className="h-24 max-w-36 shrink-0 rounded-lg object-contain"/>)}
    </div>;
}
