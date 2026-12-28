export default function LyricsSource({ url, className = '' }: { url: string; className?: string }) {
    const kashoob = url.startsWith('https://kashoob.com/');
    return <footer className={`select-text space-y-1 text-sm leading-6 ${className}`}>
        <div className="text-dark-300">{kashoob ? 'منبع متن در کاشوب' : 'منبع متن در LRCLIB'}</div>
        <a href={url} target="_blank" rel="noopener noreferrer"
            className="block break-all text-primary-200 underline underline-offset-4" dir="ltr">
            {url}
        </a>
    </footer>;
}
