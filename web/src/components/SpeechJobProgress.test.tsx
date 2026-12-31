import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import SpeechJobProgress from './SpeechJobProgress';

describe('SpeechJobProgress', () => {
    it('shows the outcome once and omits empty queue progress', () => {
        const {rerender} = render(<SpeechJobProgress state="queued" progress={0} message="در صف"/>);
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        rerender(<SpeechJobProgress state="done" progress={100} message="متن آماده است"/>);
        expect(screen.getByText('متن آماده است')).toBeVisible();
        expect(screen.queryByText('آماده')).not.toBeInTheDocument();
        rerender(<SpeechJobProgress state="error" progress={45} message="ارسال به تلگرام ناموفق بود"/>);
        expect(screen.getByText('ارسال به تلگرام ناموفق بود')).toBeVisible();
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    it('exposes accessible progress and clamps invalid percentages', () => {
        const { rerender } = render(<SpeechJobProgress progress={135} state="transcribing" />);
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
        expect(screen.getByRole('progressbar').firstElementChild).toHaveStyle({ width: '100%' });

        expect(screen.getByText('۱۰۰٪')).toBeInTheDocument();
        rerender(<SpeechJobProgress progress={-5} state="error" />);
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(screen.getByText('ناموفق')).toBeVisible();
    });
});
