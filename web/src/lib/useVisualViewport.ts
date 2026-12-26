import { useEffect, useState } from 'react';

// Ignore pinch zoom. The layout should only follow a resized or panned viewport at normal scale.
export function useVisualViewport(enabled: boolean) {
    const [bounds, setBounds] = useState<{ height: number; top: number } | null>(null);
    useEffect(() => {
        const viewport = window.visualViewport;
        if (!enabled || !viewport) return;
        const sync = () => setBounds(viewport.scale === 1 ? { height: viewport.height, top: viewport.offsetTop } : null);
        sync();
        viewport.addEventListener('resize', sync);
        viewport.addEventListener('scroll', sync);
        return () => {
            viewport.removeEventListener('resize', sync);
            viewport.removeEventListener('scroll', sync);
        };
    }, [enabled]);
    return enabled ? bounds : null;
}
