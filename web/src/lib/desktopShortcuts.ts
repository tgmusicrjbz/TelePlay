import { useEffect, useState } from 'react';

const desktopQuery = '(min-width: 768px) and (hover: hover) and (pointer: fine)';

export function supportsDesktopShortcuts() {
    if (typeof window === 'undefined') return false;
    return typeof window.matchMedia === 'function'
        ? window.matchMedia(desktopQuery).matches
        : window.innerWidth >= 768;
}

export function useDesktopShortcuts() {
    const [supported, setSupported] = useState(supportsDesktopShortcuts);
    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return;
        const query = window.matchMedia(desktopQuery);
        const sync = () => setSupported(query.matches);
        sync();
        if (typeof query.addEventListener === 'function') {
            query.addEventListener('change', sync);
            return () => query.removeEventListener('change', sync);
        }
        query.addListener(sync);
        return () => query.removeListener(sync);
    }, []);
    return supported;
}
