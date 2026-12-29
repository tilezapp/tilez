import {
    describeValue,
    type Choice,
    type CommandInfo,
    type DataSource,
    type Driver,
    type DriverDevice,
    type Host,
    type Reading,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
    type ValueInfo,
    type ValueKind,
} from '@tilez/driver-sdk';
import { DemoHome, type DemoDevice, type Override } from './demo_home.ts';
import { DAY, HOUR, localTimeOf, MINUTE, random } from './demo_world.ts';

// The demo driver (docs/specs/demo-driver.md, issue #32): a simulated home with no network and no
// credentials (DM-1, DM-2). A source names a device and one of its values, as on Hubitat (DM-17),
// and may ask for a number's history (DM-18). Values follow the clock (DM-3), which a connection
// may fix to a time of day and a season for screenshots (DM-5). Commands change the home and are
// kept in the host's storage (DM-14), answered after a short delay (DM-15).

const STORAGE_KEY = 'demo-state';
const DEFAULT_SEED = 'casa';
/** A fixed clock still moves over this long, so that the dashboard looks alive (DM-5). */
const LIVELY = 10 * MINUTE;

/**
 * The points of a history (DM-18): how often, and the first and the last point's time, given now and
 * the last step before it. The past hours and days end now; today starts at midnight; yesterday is
 * the whole day before, to its last step before midnight.
 */
const HISTORIES: Readonly<Record<string, { every: number; span: (now: number, last: number) => [from: number, to: number] }>> = {
    '1h': { every: MINUTE, span: (now, last) => [last - HOUR + MINUTE, now] },
    '24h': { every: 5 * MINUTE, span: (now, last) => [last - DAY + 5 * MINUTE, now] },
    '7d': { every: HOUR, span: (now, last) => [last - 7 * DAY + HOUR, now] },
    today: { every: 5 * MINUTE, span: (now) => [localTimeOf(now).midnight, now] },
    yesterday: {
        every: 5 * MINUTE,
        span: (now) => {
            const { midnight } = localTimeOf(now);

            return [localTimeOf(midnight - HOUR).midnight, midnight - 5 * MINUTE];
        },
    },
};

/** What the editor lists beside a value whose reading says little in words. */
const DETAILS: Partial<Readonly<Record<ValueKind, string>>> = {
    forecast: 'the forecast tile’s',
    history: 'for a graph',
    image: 'a picture, for the image tile',
};

const optionalText = (value: unknown) : string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** The minutes of a `clock` such as "12:30"; undefined for "live" or none. */
function clockMinute(value: unknown) : number | undefined {
    const match = typeof value === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value) : null;

    return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}

export class DemoDriver implements Driver {
    #host!: Host;
    #seed = DEFAULT_SEED;
    #clock: number | undefined;
    #season: 'summer' | 'winter' | undefined;
    #home!: DemoHome;
    #sources: DataSource[] = [];

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        this.#host = host;
        this.#seed = optionalText(config.seed) ?? DEFAULT_SEED;
        this.#clock = clockMinute(config.clock);
        this.#season = config.season === 'summer' || config.season === 'winter' ? config.season : undefined;

        let saved: [string, Override][] = [];
        try {
            const text = await host.storage.get(STORAGE_KEY);
            const parsed: unknown = text === undefined ? [] : JSON.parse(text);
            saved = Array.isArray(parsed) ? parsed.filter((entry): entry is [string, Override] => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1]?.at === 'number') : [];
        } catch {
            // What was kept cannot be read: the home starts from its routines.
        }
        this.#home = new DemoHome(this.#seed, saved, this.#clock === undefined ? 0 : LIVELY + 5 * MINUTE);
    }

    register(source: DataSource) : void {
        this.#sources.push(source);
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        const now = this.#now();
        for (const source of due) {
            const device = this.#device(source.device);
            if (!device) {
                this.#host.fail(source, `the demo home has no device "${String(source.device ?? '')}"`);
            } else if (device.fails && random(this.#seed, 'broken', Math.floor(now / (2 * MINUTE))) < 0.4) {
                // The broken plug's readings fail now and then (DM-16).
                this.#host.fail(source, `${device.label} does not answer`);
            } else {
                this.#host.notify(source);
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const device = this.#device(source.device);
        if (!device) {
            return null;
        }

        const now = this.#now();
        const name = optionalText(source.value);
        if (name === undefined) {
            // The device as a record: its values, without a forecast or a history.
            const record = Object.fromEntries(Object.entries(device.values).filter(([, value]) => value.gives.kind !== 'forecast' && value.gives.kind !== 'history').map(([key, value]) => [key, value.read(now)]));
            return [{ value: record }];
        }

        const value = device.values[name];
        if (!value) {
            return null;
        }
        if (value.gives.kind === 'history') {
            return value.read(now) as Reading[];
        }

        // A value that has none at a time (tomorrow's prices before they are out) gives no reading then.
        const readingAt = (time: number, withTime: boolean) : Reading[] => {
            const read = value.read(time);

            return read === undefined ? [] : [withTime ? { time, value: read } : { value: read }];
        };

        const history = HISTORIES[String(source.history ?? '')];
        if (history && value.gives.kind === 'number') {
            const readings: Reading[] = [];
            const last = Math.floor(now / history.every) * history.every;
            const [from, to] = history.span(now, last);

            for (let time = from; time <= Math.min(to, last); time += history.every) {
                readings.push(...readingAt(time, true));
            }
            if (to === now && now > last) {
                readings.push(...readingAt(now, true));
            }

            return readings;
        }

        return readingAt(now, false);
    }

    async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        const device = this.#device(source?.device);
        if (!device) {
            throw new Error('the source names no device of the demo home');
        }
        if (!device.commands.some((command) => command.name === name)) {
            return false;
        }

        // About 0.2 s, now and then 1 s, as a real device (DM-15).
        await this.#host.sleep(Math.random() < 0.1 ? 1000 : 200);
        if (device.fails) {
            throw new Error(`${device.label} does not answer`);
        }

        const done = this.#home.command(device, name, arg, this.#now());
        if (done && name !== 'refresh') {
            await this.#host.storage.set(STORAGE_KEY, JSON.stringify([...this.#home.overrides]));
        }
        // The house's power and the energy follow every command.
        for (const each of this.#sources) {
            this.#host.notify(each);
        }

        return done;
    }

    async listDevices() : Promise<DriverDevice[]> {
        return this.#home.devices.map((device) => ({ id: device.id, name: device.label, kind: device.kind, place: device.room }));
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        const now = this.#now();
        if (parameter === 'device') {
            return this.#home.devices.map((device) => {
                const kinds = new Set<ValueKind>([device.role ?? 'record', ...Object.values(device.values).map((value) => value.gives.kind)]);
                return { value: device.id, label: device.label, detail: `${device.kind} · ${device.room}`, offers: [...kinds] };
            });
        }
        if (parameter !== 'value') {
            return [];
        }

        const device = this.#device(chosen.device);
        if (!device) {
            throw new Error('choose a device first');
        }

        return Object.entries(device.values).map(([name, value]) => ({
            value: name,
            label: value.label,
            detail: DETAILS[value.gives.kind] ?? describeValue(value.read(now), value.gives.unit),
            gives: value.gives,
        }));
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const device = this.#device(options.device);
        if (!device) {
            throw new Error('choose a device first');
        }

        const name = optionalText(options.value);
        const value = name === undefined ? undefined : device.values[name];
        const gives: ValueInfo | undefined = name === undefined ? { kind: device.role ?? 'record' } : value?.gives;
        const commands: CommandInfo[] = [...device.commands];

        return { ...(gives ? { gives } : {}), commands };
    }

    async test() : Promise<TestResult> {
        const { minute } = localTimeOf(this.#now());
        const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

        return { ok: true, detail: `A simulated home with ${this.#home.devices.length} devices; it is ${time} there.` };
    }

    async dispose() : Promise<void> {
        this.#sources = [];
    }

    #device(id: unknown) : DemoDevice | undefined {
        return typeof id === 'string' ? this.#home.devices.find((device) => device.id === id) : undefined;
    }

    /** The demo's time: now, or today at the fixed clock, on a summer or winter day (DM-5). */
    #now() : number {
        const real = Date.now();
        let time = real;
        if (this.#season) {
            const local = localTimeOf(time);
            const year = new Date(local.dayIndex * DAY).getUTCFullYear();
            const day = Date.UTC(year, this.#season === 'summer' ? 6 : 0, 15) / DAY;
            time = localTimeOf(day * DAY + 12 * HOUR).midnight + (time - local.midnight);
        }
        if (this.#clock !== undefined) {
            time = localTimeOf(time).midnight + this.#clock * MINUTE + (real % LIVELY);
        }

        return time;
    }
}
