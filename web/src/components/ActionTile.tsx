import { Pencil, ExternalLink, Play, Download, DownloadCloud, Link, Edit, FolderInput, Globe, ShieldOff, HardDriveDownload, Heart, Pin, Tags, AudioLines, Send, Palette, Boxes, Sparkles, UploadCloud } from 'lucide-react';

export default function ActionTile({icon,label,onClick,danger=false,disabled=false,expanded}:{expanded?:boolean;disabled?:boolean;icon:React.ReactElement;label:string;onClick:()=>void|Promise<void>;danger?:boolean}){
    const tone = danger || icon.type === ShieldOff ? 'danger'
        : [Download, DownloadCloud, HardDriveDownload, Play].includes(icon.type as typeof Play) ? 'green'
        : [Edit, Pencil, Boxes, FolderInput, Pin, Tags].includes(icon.type as typeof Play) ? 'gold'
        : [Heart, Sparkles, AudioLines, Palette].includes(icon.type as typeof Play) ? 'pink'
        : [Send, Link, Globe, UploadCloud, ExternalLink].includes(icon.type as typeof Play) ? 'blue' : 'theme';
    return <button data-action={label} data-tone={tone} disabled={disabled} aria-expanded={expanded} onClick={()=>void onClick()} className={`context-action-tile disabled:opacity-60 flex min-h-14 min-w-0 items-center gap-2 rounded-2xl border px-3 py-2 text-right text-xs transition-colors ${danger?'border-red-500/20 bg-dark-800/55 text-red-400 hover:bg-red-500/10':'border-primary-400/15 bg-dark-800/55 text-dark-200 hover:border-primary-400/30 hover:bg-primary-500/10'}`}><span className={`context-action-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${danger?'bg-red-500/10':'bg-primary-500/15 text-[rgb(var(--accent-ink,var(--primary-300)))]'} [&>svg]:h-6 [&>svg]:w-6`}>{icon}</span><span className="min-w-0 leading-5">{label}</span></button>;
}
