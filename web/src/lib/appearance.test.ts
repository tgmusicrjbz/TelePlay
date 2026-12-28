import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appearanceTab, loadAccountAppearance, preferenceKey, readAppearance, renderAppearance, setAccent, updateAppearance, useAppearance } from './appearance';
import themes from '../notionyar/themes.css?raw';

const root = document.documentElement;
const sheet = document.createElement('style');
sheet.textContent = themes;

describe('NotionYar appearance', () => {
    beforeEach(() => {
        document.head.append(sheet);
        localStorage.clear();
        localStorage.setItem('access_token', 'test');
        localStorage.setItem('komod-current-account', '11');
        loadAccountAppearance();
        useAppearance.setState({ prefs: readAppearance(preferenceKey()) });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        root.removeAttribute('style');
        root.removeAttribute('class');
        for (const key of ['appearance', 'nyPalette', 'nyTheme']) delete root.dataset[key];
        localStorage.clear();
        sheet.remove();
    });

    it('follows the system without writing preferences and restores legacy choices', () => {
        localStorage.setItem('komod-appearance-mode', 'paper');
        localStorage.setItem('komod-color-theme', 'custom');
        localStorage.setItem('komod-custom-color', '#ff0055');
        const prefs = readAppearance(preferenceKey());
        expect(prefs.mode).toBe('light');
        prefs.mode = 'system';
        prefs.palette = 'citrus';
        renderAppearance(prefs, 'files', true);
        expect(root).toHaveClass('ny', 'dark');
        expect(root.style.getPropertyValue('--dark-900')).toBe('32 44 38');
        renderAppearance(prefs, 'files', false);
        expect(root).toHaveClass('light');
        expect(root.style.getPropertyValue('--ny-custom')).toBe('#087f5b');
        expect(localStorage.getItem(preferenceKey())).toBeNull();
        expect(localStorage.getItem('komod-custom-color')).toBe('#ff0055');
        renderAppearance({ ...prefs, design: 'classic' }, 'files', false);
        expect(root).not.toHaveClass('ny');
        expect(root.dataset.appearance).toBe('paper');
        expect(root.style.getPropertyValue('--dark-900')).toBe('');
        expect(root.style.getPropertyValue('--primary-500')).toBe('255 0 85');
    });

    it('isolates tabs, accounts and resets across reloads', () => {
        setAccent('global', '#ffffff');
        setAccent('speech', '#000000');
        const read = () => readAppearance(preferenceKey());
        renderAppearance(read(), appearanceTab('settings', 'tts'), false);
        expect(root.style.getPropertyValue('--ny-contrast')).toBe('#fff');
        expect(root.style.getPropertyValue('--ny-custom')).toBe('#000000');
        renderAppearance(read(), appearanceTab('settings', 'home'), false);
        expect(root.style.getPropertyValue('--ny-contrast')).toBe('#000');
        expect(appearanceTab('settings', 'studio')).toBe('studio');
        expect(appearanceTab('downloads', 'tts')).toBe('downloads');
        localStorage.setItem('komod-current-account', '22');
        loadAccountAppearance();
        expect(useAppearance.getState().prefs.colors).toEqual({});
        updateAppearance({ design: 'classic' });
        localStorage.setItem('komod-current-account', '11');
        loadAccountAppearance();
        expect(useAppearance.getState().prefs.design).toBe('notionyar');
        setAccent('speech', '');
        expect(read().colors).toEqual({ global: '#ffffff' });
        setAccent('global', '');
        expect(read().colors).toEqual({});
    });

    it('ignores unsafe values and clamps saved scale', () => {
        localStorage.setItem(preferenceKey(), JSON.stringify({
            palette: '__proto__', mode: 'bright', scale: 25, colors: { global: 'red', files: '#012345', login: '#ffffff' },
            chatPaper: '__proto__', chatStyle: 'unknown', chatColor: 'invalid',
        }));
        expect(readAppearance(preferenceKey())).toEqual({
            chatPaper:'plain', chatStyle:'round', chatColor:undefined,
            dock:['speech','playlists','files','downloads','settings'], dockStyle:'morph', design: 'notionyar', palette: 'midnight', mode: 'dark', scale: 1.5, colors: { files: '#012345' },
        });
        localStorage.setItem(preferenceKey(), '{');
        expect(readAppearance(preferenceKey()).scale).toBe(1);
    });

    it('keeps live preferences when the browser cannot persist a change', () => {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
        setAccent('playlists', '#ffee00');
        expect(useAppearance.getState().unsaved).toBe(true);
        expect(useAppearance.getState().prefs.colors.playlists).toBe('#ffee00');
    });
});

it('retains valid custom dock order while protecting settings and cabinet',()=>{
    const key=preferenceKey();
    const save=(dock:string[])=>localStorage.setItem(key,JSON.stringify({dock,dockStyle:'classic'}));
    save(['settings','rooms','rooms','unknown','files']);
    expect(readAppearance(key)).toMatchObject({dock:['settings','rooms','files'],dockStyle:'classic'});
    save(['activity','files']);
    expect(readAppearance(key).dock).toContain('settings');
    save(['studio','settings']);
    expect(readAppearance(key).dock).toContain('files');
    localStorage.removeItem(key);
});
