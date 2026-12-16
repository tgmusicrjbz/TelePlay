import axios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

describe('session refresh at startup', () => {
    beforeEach(() => {
        localStorage.clear();
        localStorage.setItem('access_token', 'previous');
        localStorage.setItem('refresh_token', 'refresh');
    });

    const read = () => api.get('/files', {
        adapter: async config => { throw { config, response: { status: 401 } }; },
    });

    it('releases all waiting requests after a refresh timeout and allows a later attempt', async () => {
        const refresh = vi.spyOn(axios, 'post').mockRejectedValue(new Error('timeout'));
        const results = await Promise.allSettled([read(), read()]);
        expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh.mock.calls[0][2]?.timeout).toBe(8000);
        expect(localStorage.getItem('access_token')).toBe('previous');
        expect(localStorage.getItem('refresh_token')).toBe('refresh');
        await expect(read()).rejects.toThrow('timeout');
        expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('does not replace saved tokens with a proxy response', async () => {
        vi.spyOn(axios, 'post').mockResolvedValue({ data: '<html>Sign in</html>' });
        await expect(read()).rejects.toThrow('Invalid session refresh response');
        expect(localStorage.getItem('access_token')).toBe('previous');
    });
});
