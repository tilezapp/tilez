import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isRadarFrames, type DataSource, type RadarFrames } from '@tilez/driver-sdk';
import { createTestHost, type RecordedResponse } from '@tilez/driver-sdk/testing';
import { CasaRadarDriver } from '../src/casa_radar.ts';
import { checkDriverConfig, DRIVER_SOURCE_SCHEMAS } from '../src/config.ts';
import { demoRadar } from '../src/demo_radar.ts';
import { BUILT_IN_MANIFESTS, RETIRED_DRIVERS } from '../src/manifests.ts';
import { radarMapOf } from '../src/radar_map.ts';

// Tilez Cloud's radar (docs/specs/radar-tile.md RD-17), against a stand-in for its list of frames.

const NOW = Date.parse('2026-12-25T13:05:00Z');
const ANSWER = {
    lat: 51,
    lon: 4.35,
    zoom: 7,
    size: 512,
    credit: 'KMI/RMI, CC BY 4.0, modified',
    frames: [
        { time: NOW - 900_000, image: '/api/radar/images/1/7/51/4.35/smooth.png' },
        { time: NOW - 300_000, image: '/api/radar/images/2/7/51/4.35/smooth.png' },
    ],
};
const HOME = { lat: 51, lon: 4.35, zoom: 7 };
const radar = (id = 'r', area: Record<string, unknown> = HOME) : DataSource => ({ id, ...area });

/** What the stand-in answers: for the place and zoom asked for, as Tilez Cloud does. */
function answerTo(url: string) : RecordedResponse {
    const [, lat, lon, zoom] = /lat=(.+)&lon=(.+)&zoom=(\d+)/.exec(url)!;

    return { body: JSON.stringify({ ...ANSWER, lat: Number(lat), lon: Number(lon), zoom: Number(zoom) }) };
}

async function started(respond: (url: string) => RecordedResponse = answerTo, config: Record<string, unknown> = {}) : Promise<{ driver: CasaRadarDriver; test: ReturnType<typeof createTestHost> }> {
    const test = createTestHost({ manifest: BUILT_IN_MANIFESTS['casa-radar'], config, http: respond });
    const driver = new CasaRadarDriver();

    await driver.init(config, test.host);

    return { driver, test };
}

const shownBy = async (driver: CasaRadarDriver, source: DataSource) : Promise<RadarFrames> => (await driver.read(source))?.[0]?.value as RadarFrames;

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('Tilez radar', () => {
    it('gives the frames of Tilez Cloud, their pictures\' addresses there, and the map', async () => {
        const { driver, test } = await started();

        await driver.refresh([radar()]);

        expect(test.requests.map((request) => request.url)).toEqual(['https://cloud.tilezapp.com/api/radar?lat=51&lon=4.35&zoom=7']);
        expect(test.notified).toEqual(['r']);

        const value = await shownBy(driver, radar());

        expect(isRadarFrames(value)).toBe(true);
        expect(value).toMatchObject({ zoom: 7, credit: ANSWER.credit, map: { darken: true } });
        expect(value.frames[0]).toEqual({ time: NOW - 900_000, image: 'https://cloud.tilezapp.com/api/radar/images/1/7/51/4.35/smooth.png' });
    });

    it('shows other places and zooms on one connection, and asks once for tiles with the same (RD-22)', async () => {
        const { driver, test } = await started();
        const closer = radar('closer', { ...HOME, zoom: 9 });
        const newYork = radar('new-york', { lat: 40.71, lon: -74.01 });

        await driver.refresh([radar(), radar('same'), closer, newYork]);

        expect(test.requests.map((request) => request.url.split('?')[1])).toEqual(['lat=51&lon=4.35&zoom=7', 'lat=51&lon=4.35&zoom=9', 'lat=40.71&lon=-74.01&zoom=6']);
        expect([...test.notified].sort()).toEqual(['closer', 'new-york', 'r', 'same']);
        expect(await shownBy(driver, radar())).toMatchObject({ lat: 51, zoom: 7 });
        expect(await shownBy(driver, closer)).toMatchObject({ lat: 51, zoom: 9 });
        expect(await shownBy(driver, newYork)).toMatchObject({ lat: 40.71, lon: -74.01, zoom: 6 });
    });

    it('asks again at each turn, five minutes after the one before, not for a tile added in between', async () => {
        const { driver, test } = await started();

        await driver.refresh([radar()]);
        vi.setSystemTime(NOW + 60_000);
        await driver.refresh([radar('added')]);
        expect(test.requests).toHaveLength(1);

        // The turn is counted from when the one before began, so a little under five minutes after its answer.
        vi.setSystemTime(NOW + 5 * 60_000 - 2000);
        await driver.refresh([radar()]);
        expect(test.requests).toHaveLength(2);
    });

    it('takes a zoom of 3 to 9, 6 when left out, and asks for blocks when not smooth', async () => {
        const { driver, test } = await started();

        await driver.refresh([radar('r', { lat: 51, lon: 4.35, smooth: false })]);
        expect(test.requests[0]?.url).toMatch(/&zoom=6&smooth=0$/);

        const schema = DRIVER_SOURCE_SCHEMAS['casa-radar'];

        expect(schema.safeParse({ lat: 1, lon: 1, zoom: 10 }).success).toBe(false);
        expect(schema.safeParse({ lat: 1, lon: 1, zoom: 9 }).success).toBe(true);
        expect(schema.safeParse({ zoom: 9 }).success).toBe(false);
    });

    it('needs no settings, and takes a map key, for CARTO\'s map', async () => {
        expect(checkDriverConfig('casa-radar', {})).toEqual([]);

        const { driver } = await started(undefined, { mapKey: 'abc' });

        await driver.refresh([radar()]);
        expect(await shownBy(driver, radar())).toMatchObject({ map: { darken: false, credit: expect.stringContaining('CARTO') } });
    });

    it('fails only the tiles whose area cannot be had, or that have no place, with the reason', async () => {
        const { driver, test } = await started((url) => (url.includes('zoom=9') ? { status: 502, body: '{"error":"The radar cannot be had now."}' } : answerTo(url)));

        // A tile from when the place was the connection's.
        await driver.refresh([radar('before', { read: 'radar' }), radar('closer', { ...HOME, zoom: 9 }), radar()]);

        expect(test.failures).toEqual([
            { sourceId: 'before', reason: expect.stringMatching(/no place yet: fill in its latitude and longitude/) },
            { sourceId: 'closer', reason: 'The radar cannot be had now.' },
        ]);
        expect(test.notified).toEqual(['r']);
    });

    it('says that it gives a radar, and in its test whether Tilez Cloud answers', async () => {
        const { driver } = await started();

        expect(await driver.describeSource(HOME)).toMatchObject({ gives: { kind: 'radar' } });
        expect(await driver.test()).toMatchObject({ ok: true, detail: expect.stringMatching(/answers/) });

        const failing = await started(() => ({ status: 502, body: '{"error":"The radar cannot be had now."}' }));

        expect(await failing.driver.test()).toEqual({ ok: false, reason: 'The radar cannot be had now.' });
    });

    it('gives a place without radar its map all the same (RD-16)', async () => {
        const { driver, test } = await started(() => ({ body: JSON.stringify({ ...ANSWER, frames: [], credit: '' }) }));

        await driver.refresh([radar()]);
        expect(test.notified).toEqual(['r']);
        expect(await shownBy(driver, radar())).toMatchObject({ frames: [], map: { darken: true } });
    });

    it('replaces RainViewer\'s driver, which says so', () => {
        expect(BUILT_IN_MANIFESTS).not.toHaveProperty('rainviewer');
        expect(RETIRED_DRIVERS.rainviewer).toMatch(/add a Tilez radar connection/);
    });
});

describe('the map under the rain', () => {
    it('is OpenStreetMap\'s, darkened, without a key; CARTO\'s dark map with one, its key in the address', () => {
        expect(radarMapOf(undefined)).toMatchObject({ size: 256, darken: true, credit: '© OpenStreetMap contributors' });
        expect(radarMapOf('a b')).toEqual({ url: 'https://basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}@2x.png?key=a%20b', size: 512, darken: false, credit: '© OpenStreetMap contributors, © CARTO' });
    });
});

describe('the demo home\'s radar', () => {
    it('gives 13 frames ten minutes apart up to now, drawn, at the demo\'s place', () => {
        const value = demoRadar(NOW);

        expect(isRadarFrames(value)).toBe(true);
        expect(value.frames).toHaveLength(13);
        expect(value.frames.at(-1)?.time).toBe(Date.parse('2026-12-25T13:00:00Z'));
        expect(value.frames[1]!.time - value.frames[0]!.time).toBe(600_000);
        expect(value.frames[0]?.image).toMatch(/^data:image\/svg\+xml,/);
        // The same time, the same picture: every device shows the same.
        expect(demoRadar(NOW).frames[5]?.image).toBe(value.frames[5]?.image);
    });
});
