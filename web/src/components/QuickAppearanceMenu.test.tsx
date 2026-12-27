import { fireEvent, render, screen } from '@testing-library/react';
import { useAppearance } from '../lib/appearance';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import QuickAppearanceMenu from './QuickAppearanceMenu';

vi.mock('../lib/api',()=>({useFolderTree:()=>({data:[]})}));
vi.mock('../lib/store',()=>({useAppStore:(selector:(state:Record<string,unknown>)=>unknown)=>selector({activeSection:'files',setActiveSection:vi.fn(),setCurrentFolderId:vi.fn(),setBreadcrumbs:vi.fn()})}));

describe('QuickAppearanceMenu',()=>{
 beforeEach(()=>useAppearance.setState(({prefs})=>({prefs:{...prefs,design:'classic'}})));
 it('applies a quick color to the selected tab without overwriting the global color',()=>{
  useAppearance.setState(({prefs})=>({prefs:{...prefs,design:'notionyar',colors:{global:'#336699'}}}));
  render(<QuickAppearanceMenu onAdvanced={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'دسترسی سریع'}));
  fireEvent.click(screen.getByRole('button',{name:'کمد من'}));
  fireEvent.click(screen.getByRole('button',{name:'رنگ آبی'}));
  expect(useAppearance.getState().prefs.colors).toEqual({global:'#336699',files:'#3b82f6'});
  fireEvent.click(screen.getByRole('button',{name:'بازنشانی'}));
  expect(useAppearance.getState().prefs.colors).toEqual({global:'#336699'});
  fireEvent.keyDown(document,{key:'Escape'});
  expect(screen.getByRole('button',{name:'دسترسی سریع'})).toHaveFocus();
 });
 it('opens and closes with the same trigger',()=>{
  render(<QuickAppearanceMenu onAdvanced={vi.fn()}/>);
  const trigger=screen.getByRole('button',{name:'دسترسی سریع'});
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog',{name:'دسترسی سریع'})).toBeInTheDocument();
  fireEvent.click(trigger);
  expect(screen.queryByRole('dialog',{name:'دسترسی سریع'})).not.toBeInTheDocument();
 });
 it('lets the user add a theme to the quick menu',()=>{
  localStorage.removeItem('komod-quick-modes');
  render(<QuickAppearanceMenu onAdvanced={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'دسترسی سریع'}));
  fireEvent.click(screen.getByRole('button',{name:'انتخاب گزینه‌های منوی سریع'}));
  fireEvent.click(screen.getByRole('button',{name:'اقیانوسی'}));
  expect(screen.getAllByRole('button',{name:'اقیانوسی'})).toHaveLength(2);
  expect(JSON.parse(localStorage.getItem('komod-quick-modes')||'[]')).toContain('ocean');
 });
 it('pins a flat palette and switches to it from the classic design',()=>{
  localStorage.removeItem('komod-quick-palettes');
  localStorage.setItem('komod-quick-modes',JSON.stringify(['black','ocean']));
  render(<QuickAppearanceMenu onAdvanced={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'دسترسی سریع'}));
  fireEvent.click(screen.getByRole('button',{name:'انتخاب گزینه‌های منوی سریع'}));
  fireEvent.click(screen.getByRole('checkbox',{name:'سیگنال'}));
  expect(JSON.parse(localStorage.getItem('komod-quick-palettes')!)).toEqual(['signal']);
  fireEvent.click(screen.getByRole('button',{name:'پایان ویرایش'}));
  fireEvent.click(screen.getByRole('button',{name:'سیگنال'}));
  expect(useAppearance.getState().prefs).toMatchObject({design:'notionyar',palette:'signal'});
  expect(screen.queryByRole('button',{name:'مرکبات'})).toBeNull();
  expect(screen.getByRole('button',{name:'مشکی'})).toHaveAttribute('aria-pressed','false');
  fireEvent.click(screen.getByRole('button',{name:'اقیانوسی'}));
  expect(useAppearance.getState().prefs.design).toBe('classic');
  expect(localStorage.getItem('komod-appearance-mode')).toBe('ocean');
  expect(screen.getByRole('button',{name:'اقیانوسی'})).toHaveAttribute('aria-pressed','true');
  expect(screen.getByRole('button',{name:'سیگنال'})).toHaveAttribute('aria-pressed','false');
  localStorage.removeItem('komod-quick-palettes');
  localStorage.removeItem('komod-quick-modes');
  localStorage.removeItem('komod-appearance-mode');
 });
 it('allows editing classic shortcuts while Signal is active',()=>{
  useAppearance.setState(({prefs})=>({prefs:{...prefs,design:'notionyar',palette:'signal'}}));
  localStorage.setItem('komod-quick-modes','[]');
  render(<QuickAppearanceMenu onAdvanced={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'دسترسی سریع'}));
  fireEvent.click(screen.getByRole('button',{name:'انتخاب گزینه‌های منوی سریع'}));
  fireEvent.click(screen.getByRole('button',{name:'ذغالی'}));
  fireEvent.click(screen.getByRole('button',{name:'پایان ویرایش'}));
  expect(screen.getByRole('button',{name:'ذغالی'})).toBeVisible();
  expect(useAppearance.getState().prefs.design).toBe('notionyar');
  localStorage.removeItem('komod-quick-modes');
 });
 it('offers saved custom colors in the quick menu',()=>{
  localStorage.setItem('komod-saved-colors',JSON.stringify([{color:'#123ABC',name:'آبی شخصی'}]));
  render(<QuickAppearanceMenu onAdvanced={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'دسترسی سریع'}));
  fireEvent.click(screen.getByRole('button',{name:'انتخاب گزینه‌های منوی سریع'}));
  fireEvent.click(screen.getByRole('button',{name:'آبی شخصی'}));
  fireEvent.click(screen.getByRole('button',{name:'رنگ آبی شخصی'}));
  expect(localStorage.getItem('komod-color-theme')).toBe('custom');
  expect(localStorage.getItem('komod-custom-color')).toBe('#123ABC');
 });
});
