import {afterEach,expect,it} from 'vitest';
import {applyVisualDefaults} from './applyVisualDefaults';
import {defaultCardDisplay,getCardDisplayPreferences} from './cardDisplay';
import {readAppearance,preferenceKey,updateAppearance,useAppearance} from './appearance';
import {miniDefault,rootDefault,type VisualDefaults} from './visualDefaults';
import {useAppStore} from './store';

afterEach(()=>{
    localStorage.clear();
    applyVisualDefaults(null);
});

it('uses published values for unset choices and preserves a personal color reset and view',()=>{
    localStorage.setItem('access_token','test');
    localStorage.setItem('komod-current-account','17');
    const key=preferenceKey();
    const data:VisualDefaults={
        appearance:{...readAppearance(key),chatColor:'#128843',chatPaper:'night',palette:'pulse'},
        cards:{...defaultCardDisplay,fileSize:false},mini:'bar',root:'files',
        view:'list',transfers:'row',classicMode:'dark',classicTheme:'blue',
    };
    applyVisualDefaults(data);
    expect(useAppearance.getState().prefs.chatPaper).toBe('night');
    expect(getCardDisplayPreferences().fileSize).toBe(false);
    expect(miniDefault()).toBe('bar');
    expect(rootDefault()).toBe('files');
    expect(useAppStore.getState().viewMode).toBe('list');
    expect(localStorage.getItem(key)).toBeNull();
    updateAppearance({chatColor:undefined,palette:'citrus'});
    useAppStore.getState().setViewMode('dense');
    applyVisualDefaults(data);
    expect(useAppearance.getState().prefs.chatColor).toBeUndefined();
    expect(useAppearance.getState().prefs.palette).toBe('citrus');
    expect(useAppStore.getState().viewMode).toBe('dense');
    applyVisualDefaults(null);
    expect(getCardDisplayPreferences().fileSize).toBe(true);
    expect(useAppStore.getState().viewMode).toBe('dense');
});
