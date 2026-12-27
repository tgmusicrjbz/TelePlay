import { Fragment, lazy, memo, Suspense } from 'react';
import { api, TelegramFile } from '../lib/api';
import { useAppStore } from '../lib/store';

function inlineMarkdown(text: string) {
    return text.split(/(!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|<a\s+href=["'][^"']+["'][^>]*>.*?<\/a>|<(?:strong|b)>.*?<\/(?:strong|b)>|<(?:em|i)>.*?<\/(?:em|i)>|https?:\/\/[^\s<]+|\{\{[^{}]+\}\}|\$[^$\n]+\$|\*\*[^*]+\*\*|__[^_]+__|<u>.*?<\/u>|~~[^~]+~~|`[^`]+`|\*[^*]+\*)/gi).map((part, index) => {
        const image = part.match(/^!\[([^\]]*)\]\(([^)]+)\)$/); if (image) { const token=localStorage.getItem('access_token')||''; const source=image[2].startsWith('/api/')?`${image[2]}${image[2].includes('?')?'&':'?'}token=${encodeURIComponent(token)}`:image[2]; return <img key={index} src={source} alt={image[1]} loading="lazy" decoding="async" className="my-4 max-h-[70vh] max-w-full rounded-2xl border border-white/[.07] object-contain shadow-xl"/>; }
        const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/); if (link) {
            const internal=link[2].match(/^komod:\/\/file\/(\d+)$/i);
            if(internal)return <button type="button" key={index} onClick={()=>void openInternalFile(Number(internal[1]))} className="inline-flex max-w-full items-center gap-1 break-words font-medium text-primary-200 underline decoration-primary-400/40 underline-offset-4 transition hover:text-primary-100">{link[1]}</button>;
            return <a key={index} href={link[2]} target="_blank" rel="noreferrer" className="break-all font-medium text-sky-300 underline decoration-sky-500/40 underline-offset-4 transition hover:text-sky-200">{link[1]}</a>;
        }
        const htmlLink=part.match(/^<a\s+href=["']([^"']+)["'][^>]*>(.*?)<\/a>$/i); if(htmlLink)return <a key={index} href={htmlLink[1]} target="_blank" rel="noreferrer" className="break-words font-medium text-sky-300 underline decoration-sky-500/40 underline-offset-4 transition hover:text-sky-200">{htmlLink[2]}</a>;
        if(/^https?:\/\//i.test(part))return <a key={index} href={part} target="_blank" rel="noreferrer" className="break-all font-medium text-sky-300 underline decoration-sky-500/40 underline-offset-4 transition hover:text-sky-200">{part}</a>;
        const htmlStrong=part.match(/^<(?:strong|b)>(.*?)<\/(?:strong|b)>$/i); if(htmlStrong)return <strong key={index} className="font-extrabold text-amber-200">{htmlStrong[1]}</strong>;
        const htmlEmphasis=part.match(/^<(?:em|i)>(.*?)<\/(?:em|i)>$/i); if(htmlEmphasis)return <em key={index} className="text-violet-200">{htmlEmphasis[1]}</em>;
        if (part.startsWith('**') || part.startsWith('__')) return <strong key={index} className="font-extrabold text-amber-200">{part.slice(2, -2)}</strong>;
        if (part.startsWith('~~')) return <del key={index} className="text-rose-300/70 decoration-rose-400/70">{part.slice(2, -2)}</del>;
        if (part.startsWith('<u>')) return <u key={index} className="decoration-primary-400/70 decoration-2 underline-offset-4">{part.slice(3, -4)}</u>;
        if (part.startsWith('`')) return <code key={index} dir="ltr" className="mx-0.5 break-all rounded-md border border-cyan-400/15 bg-cyan-400/10 px-1.5 py-0.5 font-mono text-[.9em] text-cyan-200">{part.slice(1, -1)}</code>;
        if (part.startsWith('{{')) return <span key={index} dir="ltr" className="mx-1 inline-flex rounded-md border border-fuchsia-400/20 bg-fuchsia-400/10 px-1.5 py-0.5 font-mono text-[.9em] text-fuchsia-200">{part.slice(2, -2)}</span>;
        if (part.startsWith('$')) return <MathFormula key={index} source={part.slice(1, -1)}/>;
        if (part.startsWith('*')) return <em key={index} className="text-violet-200">{part.slice(1, -1)}</em>;
        return <Fragment key={index}>{part}</Fragment>;
    });
}

export const MarkdownInline = memo(function MarkdownInline({content}:{content:string}) {
    return <>{content.split(/\r?\n/).map((line,index)=><Fragment key={index}>{index>0&&<br/>}{inlineMarkdown(line)}</Fragment>)}</>;
});

export async function openInternalFile(id:number) {
    const store=useAppStore.getState();
    try {
        const {data}=await api.get<TelegramFile>(`/files/${id}`);
        if(data.file_type==='audio'||data.file_type==='video')store.setPreviewFile(data);
        else store.openLinkedContentFile(data);
    } catch {
        store.addToast('این فایل پیدا نشد یا دیگر به آن دسترسی نداری.','error');
    }
}

const Formula = lazy(() => import('./MathFormula'));
export function MathFormula(props:{source:string;displayMode?:boolean}) {
    return <Suspense fallback={<span dir="ltr">{props.source}</span>}><Formula {...props}/></Suspense>;
}
