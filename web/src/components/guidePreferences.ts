function guideKey(name: string) {
    return 'komod-guide:' + (localStorage.getItem('komod-current-account') || 'local') + ':' + name;
}

export function guidesDisabled() {
    return localStorage.getItem(guideKey('disabled')) === '1';
}

export function setGuidesDisabled(disabled: boolean) {
    dismissGuideOffer();
    if (disabled) localStorage.setItem(guideKey('disabled'), '1');
    else localStorage.removeItem(guideKey('disabled'));
}

export function shouldOfferGuide() {
    return !guidesDisabled() && !localStorage.getItem(guideKey('intro')) && !localStorage.getItem(guideKey('files'));
}

export function dismissGuideOffer() {
    localStorage.setItem(guideKey('intro'), '1');
}
