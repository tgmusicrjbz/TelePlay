export default function PlayerSeekIcon({ backward = false, className = "" }: { backward?: boolean; className?: string }) {
    return <svg className={`komod-seek-icon ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4 10a8.3 8.3 0 1 1 .8 6.5M4 10V4.5M4 10h5.5"
            transform={backward ? undefined : 'translate(24 0) scale(-1 1)'}
            stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        <text x="12" y="13" textAnchor="middle" dominantBaseline="central" fill="currentColor" fontSize="7.6" fontWeight="650">10</text>
    </svg>;
}
