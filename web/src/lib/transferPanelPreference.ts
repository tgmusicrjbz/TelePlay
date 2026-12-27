import {getDefaults} from './visualDefaults';
export type TransferPanelDefault = 'open' | 'row';

export const TRANSFER_PANEL_DEFAULT_KEY = 'komod-transfer-panel-default';
export const TRANSFER_PANEL_DEFAULT_CHANGED = 'komod-transfer-panel-default-changed';

export function getTransferPanelDefault(): TransferPanelDefault {
    const stored = localStorage.getItem(TRANSFER_PANEL_DEFAULT_KEY)??getDefaults()?.transfers;
    return stored === 'row' || stored === 'column' ? 'row' : 'open';
}

export function setTransferPanelDefault(value: TransferPanelDefault) {
    localStorage.setItem(TRANSFER_PANEL_DEFAULT_KEY, value);
    window.dispatchEvent(new Event(TRANSFER_PANEL_DEFAULT_CHANGED));
}

export function defaultTransferPanelMode(): 'open' | 'collapsed' {
    const preference = getTransferPanelDefault();
    return preference === 'row' ? 'collapsed' : 'open';
}
