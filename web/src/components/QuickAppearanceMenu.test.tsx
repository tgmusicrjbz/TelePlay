import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import QuickAppearanceMenu from './QuickAppearanceMenu';

vi.mock('../lib/api',()=>({useFolderTree:()=>({data:[]})}));
vi.mock('../lib/store',()=>({useAppStore:(selector:(state:Record<string,()=>void>)=>unknown)=>selector({setActiveSection:vi.fn(),setCurrentFolderId:vi.fn(),setBreadcrumbs:vi.fn()})}));

describe('QuickAppearanceMenu',()=>{
 it('opens and closes with the same trigger',()=>{
  render(<QuickAppearanceMenu onAdvanced={vi.fn()}/>);
  const trigger=screen.getByRole('button',{name:'دسترسی سریع'});
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog',{name:'دسترسی سریع'})).toBeInTheDocument();
  fireEvent.click(trigger);
  expect(screen.queryByRole('dialog',{name:'دسترسی سریع'})).not.toBeInTheDocument();
 });
});
