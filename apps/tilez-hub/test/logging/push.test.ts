import { describe, expect, it } from 'vitest';
import { isPushSecret, isReceiving, newPushSecret, splitPushUrl } from '../../src/logging/push.ts';

// A device's push to the hub (data-logging DL-13, DL-14): its address and its secret.

const SECRET = '0123456789abcdef0123456789abcdef';
const QUERY = '&stationtype=AMBWeatherV4.2.9&PASSKEY=made-up&tempf=68.0';

describe('a push to the hub (data-logging DL-13, DL-14)', () => {
    it('finds the name and the secret in the path, the readings after them', () => {
        expect(splitPushUrl(`/push/station/${SECRET}?${QUERY}`)).toEqual({ name: 'station', secret: SECRET, query: QUERY });
        // A path without "?": the station appends its readings with "&".
        expect(splitPushUrl(`/push/station/${SECRET}${QUERY}`)).toEqual({ name: 'station', secret: SECRET, query: QUERY.slice(1) });
        expect(splitPushUrl(`/push/station/${SECRET}/`)).toEqual({ name: 'station', secret: SECRET, query: '' });
        expect(splitPushUrl('/push/station')).toBeUndefined();
        expect(splitPushUrl(`/push/station/${SECRET}/more`)).toBeUndefined();
        expect(splitPushUrl('/api/hub/logging')).toBeUndefined();
    });

    it('takes a secret only as it is', () => {
        expect(isPushSecret(SECRET, SECRET)).toBe(true);
        expect(isPushSecret(`${SECRET}0`, SECRET)).toBe(false);
        expect(isPushSecret('', '')).toBe(false);
        expect(isPushSecret(SECRET, undefined)).toBe(false);
        expect(newPushSecret()).toMatch(/^[0-9a-f]{32}$/);
        expect(newPushSecret()).not.toBe(newPushSecret());
    });

    it('knows the drivers that receive', () => {
        expect(isReceiving('ambient-weather')).toBe(true);
        expect(isReceiving('webserver')).toBe(true);
        expect(isReceiving('hubitat')).toBe(false);
        expect(isReceiving('nothing')).toBe(false);
    });
});
