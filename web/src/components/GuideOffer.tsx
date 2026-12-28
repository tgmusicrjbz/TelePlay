import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { dismissGuideOffer, setGuidesDisabled, shouldOfferGuide } from './guidePreferences';

export default function GuideOffer({ onStart }: { onStart: () => void }) {
    const [visible, setVisible] = useState(shouldOfferGuide);
    useEffect(() => {
        if (visible) dismissGuideOffer();
    }, [visible]);

    if (!visible) return null;
    return <aside aria-label="آشنایی با کمد" className="mx-auto mb-4 flex max-w-7xl flex-wrap items-center justify-between gap-x-3 rounded-2xl border border-primary-400/20 bg-primary-500/[.06] px-3 py-2">
        <div className="flex w-full items-center justify-between gap-2 sm:w-auto">
            <span className="text-sm font-semibold">چطور فایل اضافه کنم و پیداش کنم؟</span>
            <button type="button" className="flex min-h-11 shrink-0 items-center gap-1 text-sm font-bold text-primary-200"
                onClick={() => { setVisible(false); onStart(); }}>شروع<ArrowLeft size={16}/></button>
        </div>
        <div className="flex w-full items-center justify-between gap-4 text-xs text-dark-300 sm:w-auto">
            <button type="button" className="min-h-10 hover:text-white" onClick={() => setVisible(false)}>فعلاً رد کن</button>
            <button type="button" className="min-h-10 hover:text-white" onClick={() => { setGuidesDisabled(true); setVisible(false); }}>غیرفعال کردن راهنما</button>
        </div>
    </aside>;
}
