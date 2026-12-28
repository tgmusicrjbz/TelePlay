import type { Preferences } from './appearance';
import type { CardDisplayPreferences } from './cardDisplay';
import type { AppearanceMode, ActiveTheme } from './theme';

export type VisualDefaults = {
    appearance: Preferences;
    cards: CardDisplayPreferences;
    showTags?:boolean;
    tagLimit?:number;
    mini: 'badge'|'bar';
    view: 'grid'|'dense'|'compact'|'list';
    transfers: 'row'|'open';
    root: 'files'|'folder';
    classicMode: AppearanceMode;
    classicTheme: ActiveTheme;
    customColor?: string;
};

// Keep the server fallback separate from explicit device/account choices.
let defaults: VisualDefaults | null = null;
export function getDefaults(){return defaults}
export function installDefaults(next:VisualDefaults|null){
    defaults=next;
    for(const event of ['komod-card-display-changed','komod-mini-player-default-changed','komod-root-mode-changed','komod-transfer-panel-default-changed']){
        window.dispatchEvent(new Event(event));
    }
}
export function miniDefault(){
    return (localStorage.getItem('komod-mini-player-default')??defaults?.mini)==='bar'?'bar':'badge';
}
export function rootDefault(){
    return (localStorage.getItem('komod-root-files-mode')??defaults?.root)==='files'?'files':'folder';
}
export function viewDefault():VisualDefaults['view']{
    const choice=localStorage.getItem('komod-cabinet-view')??defaults?.view;
    return choice==='list'||choice==='dense'||choice==='compact'?choice:'grid';
}
