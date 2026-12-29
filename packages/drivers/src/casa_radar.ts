import { isRadarFrames, type DataSource, type Driver, type Host, type RadarFrames, type RadarMap, type Reading, type SourceDescription, type SourceOptions, type TestResult } from '@tilez/driver-sdk';
import { SERVICE_TIMEOUT_MS, serviceRefusal, TILEZ_CLOUD_URL } from './casa_services.ts';
import { NO_PLACE, numberOf, placeOf } from './place.ts';
import { radarMapOf } from './radar_map.ts';

// "Tilez radar" (docs/specs/radar-tile.md RD-17, RD-22): the weather radar around a place, from Tilez
// Cloud, which draws it from the weather institutes' own data. Each source names its place and zoom,
// and gives the frames of the past two hours as a `RadarFrames`, for the radar tile. Without a key.
//
// The driver reads only the lists of frames, every five minutes, once for the sources that show the
// same area. Each frame's picture is an address on Tilez Cloud, which the page loads, as an image
// tile's picture is (RD-7).

/** A list is used again for this long: less than the five minutes between a source's turns, so that each turn gets a new one. */
const FRESH_MS = 4 * 60_000;
const ZOOM = { least: 3, most: 9, usual: 6 } as const;
/** The connection's test asks for the radar of Brussels. */
const TEST_PLACE = { lat: 50.85, lon: 4.35 } as const;

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

/** The part of an address on Tilez Cloud that says what a source shows: its place, zoom and drawing. */
function areaOf(source: SourceOptions) : string {
    const place = placeOf(source);

    if (!place) {
        throw new Error(`this radar ${NO_PLACE}`);
    }

    const zoom = Math.min(ZOOM.most, Math.max(ZOOM.least, Math.round(numberOf(source.zoom) ?? ZOOM.usual)));

    return `lat=${place.lat}&lon=${place.lon}&zoom=${zoom}${source.smooth === false ? '&smooth=0' : ''}`;
}

export class CasaRadarDriver implements Driver {
    #host!: Host;
    #map: RadarMap = radarMapOf(undefined);
    /** The radar last had of each area, and when. */
    readonly #radars = new Map<string, { at: number; value: RadarFrames }>();

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        this.#host = host;
        this.#map = radarMapOf(typeof config.mapKey === 'string' && config.mapKey.trim() !== '' ? config.mapKey.trim() : undefined);
    }

    register(_source: DataSource) : void {
        // A source is read from its own options.
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        const byArea = new Map<string, DataSource[]>();

        for (const source of due) {
            try {
                const area = areaOf(source);

                byArea.set(area, [...(byArea.get(area) ?? []), source]);
            } catch (error) {
                this.#host.fail(source, messageOf(error));
            }
        }

        await Promise.all([...byArea].map(([area, sources]) => this.#refreshArea(area, sources)));
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const radar = this.#radars.get(areaOf(source))?.value;

        return radar ? [{ value: radar }] : null;
    }

    async describeSource(_options: SourceOptions) : Promise<SourceDescription> {
        return { gives: { kind: 'radar' }, commands: [] };
    }

    /** Whether Tilez Cloud's radar answers; the place is each tile's, so it is asked for Brussels. */
    async test() : Promise<TestResult> {
        try {
            const { frames } = await this.#load(areaOf(TEST_PLACE));

            return frames.length > 0
                ? { ok: true, detail: 'Tilez Cloud\'s radar answers. Each radar tile has its own place and zoom.' }
                : { ok: false, reason: 'Tilez Cloud has no radar pictures now.' };
        } catch (error) {
            return { ok: false, reason: messageOf(error) };
        }
    }

    async dispose() : Promise<void> {
        this.#radars.clear();
    }

    /** One area's frames, for the sources that show it; an area that fails leaves the others alone. */
    async #refreshArea(area: string, sources: readonly DataSource[]) : Promise<void> {
        const known = this.#radars.get(area);

        try {
            if (!known || Date.now() - known.at >= FRESH_MS) {
                this.#radars.set(area, { at: Date.now(), value: await this.#load(area) });
            }
        } catch (error) {
            for (const source of sources) {
                this.#host.fail(source, messageOf(error));
            }

            return;
        }

        for (const source of sources) {
            this.#host.notify(source);
        }
    }

    async #load(area: string) : Promise<RadarFrames> {
        const response = await this.#host.fetch(`${TILEZ_CLOUD_URL}/api/radar?${area}`, { timeoutMs: SERVICE_TIMEOUT_MS });

        if (!response.ok) {
            throw new Error(await serviceRefusal(response, 'radar'));
        }

        const answer = (await response.json()) as object | null;
        const value: unknown = { ...answer, map: this.#map };

        if (!isRadarFrames(value)) {
            throw new Error('Tilez Cloud sent something else than its radar');
        }

        // The pictures' addresses come as paths on the server.
        return { ...value, frames: value.frames.map(({ time, image }) => ({ time, image: `${TILEZ_CLOUD_URL}${image}` })) };
    }
}
