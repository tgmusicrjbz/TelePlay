export type TransferPanelDefault = 'open' | 'row' | 'column';

export const TRANSFER_PANEL_DEFAULT_KEY = 'komod-transfer-panel-default';
export const TRANSFER_PANEL_DEFAULT_CHANGED = 'komod-transfer-panel-default-changed';

export function getTransferPanelDefault(): TransferPanelDefault {
    const stored = localStorage.getItem(TRANSFER_PANEL_DEFAULT_KEY);
    return stored === 'row' || stored === 'column' ? stored : 'open';
}

export function setTransferPanelDefault(value: TransferPanelDefault) {
    localStorage.setItem(TRANSFER_PANEL_DEFAULT_KEY, value);
    window.dispatchEvent(new Event(TRANSFER_PANEL_DEFAULT_CHANGED));
}

export function defaultTransferPanelMode(): 'open' | 'collapsed' | 'column' {
    const preference = getTransferPanelDefault();
    return preference === 'row' ? 'collapsed' : preference;
}
