import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AddToolsMenu from './AddToolsMenu';

const renderMenu = (overrides: Partial<Parameters<typeof AddToolsMenu>[0]> = {}) => {
    const props: Parameters<typeof AddToolsMenu>[0] = {
        open: true,
        onClose: vi.fn(),
        onUpload: vi.fn(),
        onCreateText: vi.fn(),
        onCreateFolder: vi.fn(),
        onImportLink: vi.fn(),
        onImportDrive: vi.fn(),
        onOpenTTS: vi.fn(),
        onOpenSTT: vi.fn(),
        onWatchTogether: vi.fn(),
        ...overrides,
    };
    render(<AddToolsMenu {...props} />);
    return props;
};

describe('AddToolsMenu', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('shows compact shortcut badges only with a desktop pointer', () => {
        const media = (matches: boolean) => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() });
        vi.stubGlobal('matchMedia', vi.fn().mockReturnValue(media(false)));
        const { unmount } = render(<AddToolsMenu open onClose={vi.fn()} onUpload={vi.fn()} onCreateText={vi.fn()} onCreateFolder={vi.fn()} onImportLink={vi.fn()} onImportDrive={vi.fn()} onOpenTTS={vi.fn()} onOpenSTT={vi.fn()} onWatchTogether={vi.fn()} />);
        expect(screen.queryByText('Ctrl+Alt+1')).not.toBeInTheDocument();
        unmount();
        vi.stubGlobal('matchMedia', vi.fn().mockReturnValue(media(true)));
        renderMenu();
        expect(screen.getByText('Ctrl+Alt+1').tagName).toBe('KBD');
    });

    it('does not mount a dialog while closed', () => {
        renderMenu({ open: false });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('closes before starting the selected tool', () => {
        const calls: string[] = [];
        renderMenu({ onClose: () => calls.push('close'), onImportLink: () => calls.push('import') });
        fireEvent.click(screen.getByRole('button', { name: 'ذخیره از لینک' }));
        expect(calls).toEqual(['close', 'import']);
    });
});
