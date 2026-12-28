import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { defaultDock, useAppearance } from '../lib/appearance';
import DockSettings from './DockSettings';

it('offers only unused tabs for new slots and preserves the required destinations',()=>{
    const {prefs,key}=useAppearance.getState();
    const saved=localStorage.getItem(key);
    try {
        useAppearance.setState({prefs:{...prefs,dock:defaultDock,dockStyle:'morph'}});
        render(<DockSettings/>);
        fireEvent.click(screen.getByLabelText('سبک نمایش'));
        fireEvent.click(screen.getByRole('option',{name:'کلاسیک'}));
        expect(useAppearance.getState().prefs.dockStyle).toBe('classic');
        fireEvent.click(screen.getByLabelText('حذف متن و صدا'));
        fireEvent.click(screen.getByLabelText('افزودن بخش'));
        expect(screen.queryByRole('option',{name:'تنظیمات'})).toBeNull();
        expect(screen.queryByRole('option',{name:'کمد من'})).toBeNull();
        fireEvent.click(screen.getByRole('option',{name:'فعالیت'}));
        expect(useAppearance.getState().prefs.dock).toEqual([...defaultDock.slice(1),'activity']);
        fireEvent.click(screen.getByText('بازنشانی نوار پایین'));
        expect(useAppearance.getState().prefs.dock).toEqual(defaultDock);
    } finally {
        useAppearance.setState({prefs});
        if(saved===null)localStorage.removeItem(key);
        else localStorage.setItem(key,saved);
    }
});
