import { beforeEach, describe, expect, it } from 'vitest';
import { applyAppearanceMode, applyCustomTheme, applyTheme, colorThemes, getStoredAppearanceMode, getStoredTheme, isLightAppearance, type ColorTheme } from './theme';

const readLuminance = (property: string) => {
    const weights = [0.2126, 0.7152, 0.0722];
    const color = document.documentElement.style.getPropertyValue(property);
    expect(color).toMatch(/^\d+ \d+ \d+$/);
    return color.split(' ').reduce((sum, channel, index) => {
        const srgb = Number(channel) / 255;
        const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
        return sum + weights[index] * linear;
    }, 0);
};

describe('theme settings', () => {
    beforeEach(() => {
        localStorage.clear();
        document.documentElement.className = '';
        document.documentElement.removeAttribute('data-appearance');
        document.documentElement.removeAttribute('style');
    });

    it('falls back safely when stored values are invalid', () => {
        localStorage.setItem('komod-appearance-mode', 'unknown');
        localStorage.setItem('komod-color-theme', 'unknown');
        expect(getStoredAppearanceMode()).toBe('dark');
        expect(getStoredTheme()).toBe('violet');
    });

    it('applies light and dark appearance classes consistently', () => {
        applyAppearanceMode('paper');
        expect(isLightAppearance('paper')).toBe(true);
        expect(document.documentElement).toHaveClass('light');
        expect(document.documentElement).not.toHaveClass('dark');
        expect(document.documentElement.dataset.appearance).toBe('paper');
        expect(document.documentElement.style.colorScheme).toBe('light');
        applyAppearanceMode('black');
        expect(document.documentElement).toHaveClass('dark');
        expect(document.documentElement).not.toHaveClass('light');
    });

    it('applies prepared and custom color shades', () => {
        applyTheme('blue');
        expect(document.documentElement.style.getPropertyValue('--primary-500')).toBe('59 130 246');
        applyCustomTheme('#336699');
        expect(document.documentElement.style.getPropertyValue('--primary-500')).toBe('51 102 153');
        expect(localStorage.getItem('komod-custom-color')).toBe('#336699');
    });

    it('keeps light-theme accent labels and solid fills readable for preset and custom accents', () => {
        const checkContrast = () => {
            for (const shade of [400, 500, 600, 700]) {
                expect(1.05 / (readLuminance(`--light-fill-${shade}`) + 0.05)).toBeGreaterThanOrEqual(4.5);
            }
            // A tinted light surface with the luminance of #ddd.
            expect((0.723 + 0.05) / (readLuminance('--light-accent-ink') + 0.05)).toBeGreaterThanOrEqual(4.5);
        };
        for (const preset of Object.keys(colorThemes) as ColorTheme[]) {
            applyTheme(preset);
            checkContrast();
        }
        for (const custom of ['#ffffff', '#ffff00', '#000000', '#00ff00']) {
            applyCustomTheme(custom);
            checkContrast();
        }
    });
});
