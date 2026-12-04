import { beforeEach, describe, expect, it } from 'vitest';
import { defaultTransferPanelMode, getTransferPanelDefault, setTransferPanelDefault, TRANSFER_PANEL_DEFAULT_KEY } from './transferPanelPreference';

describe('transfer panel default', () => {
    beforeEach(() => localStorage.removeItem(TRANSFER_PANEL_DEFAULT_KEY));
    it('uses the detailed view until the user chooses another default', () => {
        expect(getTransferPanelDefault()).toBe('open');
        setTransferPanelDefault('row');
        expect(defaultTransferPanelMode()).toBe('collapsed');
        localStorage.setItem(TRANSFER_PANEL_DEFAULT_KEY,'column');
        expect(defaultTransferPanelMode()).toBe('collapsed');
    });
});
