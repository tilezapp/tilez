import { describe, expect, it } from 'vitest';
import { browserName } from '../../src/pairing/browser_name.ts';

describe('browser name', () => {
    it('is the browser and the system its User-Agent names', () => {
        expect(browserName('Mozilla/5.0 (Linux; Android 14; SM-X210) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36')).toBe('Chrome on Android');
        expect(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0 Safari/537.36 Edg/141.0')).toBe('Edge on Windows');
        expect(browserName(undefined)).toBe('Browser');
    });

    it('says iPad for a Safari presenting itself as a Mac, when its page told so', () => {
        const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';

        expect(browserName(ipad)).toBe('Safari on Mac');
        expect(browserName(ipad, { isIPad: true })).toBe('Safari on iPad');
        expect(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0 Safari/537.36', { isIPad: true })).toBe('Chrome on Windows');
    });
});
