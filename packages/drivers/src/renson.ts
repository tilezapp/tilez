import { PollingDriver, type Choice, type CommandInfo, type DataSource, type Reading, type ReadingsShape, type SourceDescription, type SourceOptions } from '@tilez/driver-sdk';

// Renson Healthbox 3.0 ventilation, ported from the legacy `renson.ts` (local API, renson-driver
// spec RE-1 to RE-11). Polls `/v2/api/data/current` and reports one reading per room, tagged
// `device: <room number>`: the air flow of its first valve, and its sensors' temperature,
// humidity, CO2 and VOC, where it has them. A configured API key is sent first and then every hour.
// The boost of the rooms that sources name is read per room, at most every 30 s (RE-9).

const API_KEY_EVERY_MS = 60 * 60 * 1000;
const BOOST_EVERY_MS = 30_000;

/** A room's boost, as last read. */
interface BoostState {
    readonly isOn: boolean;
    /** Seconds, as the Healthbox said at `readAt`. */
    readonly remaining: number;
    readonly readAt: number;
}

/** The sensor types the Healthbox reports, and the value and parameter each gives. */
const SENSORS: Readonly<Record<string, { value: string; parameter: string }>> = {
    'indoor temperature': { value: 'temperature', parameter: 'temperature' },
    'indoor relative humidity': { value: 'humidity', parameter: 'humidity' },
    'indoor volatile organic compounds': { value: 'voc', parameter: 'concentration' },
    'indoor CO2': { value: 'co2', parameter: 'concentration' },
};

const UNITS: Readonly<Record<string, string>> = { flow_rate: 'm³/h', temperature: '°C', humidity: '%', co2: 'ppm', voc: 'ppm', boostRemaining: 's' };

/** The boost's one command, for a status tile: its states are the argument's values (RE-11). */
const SET_BOOST: CommandInfo = {
    name: 'set_boost',
    label: 'Boost on or off',
    argument: { kind: 'text', values: [{ value: 'true', label: 'Boost' }, { value: 'false', label: 'No boost' }] },
};

/** Whether a command boosts (true) or ends a boost (false); undefined where it is none of them. */
function boostWanted(name: string, arg: unknown, isBoostSource: boolean) : boolean | undefined {
    switch (name) {
        case 'boost':
            return true;

        case 'end_boost':
            return false;

        case 'set_boost':
            return arg === true || arg === 'true' || arg === 'on' ? true : arg === false || arg === 'false' || arg === 'off' ? false : undefined;

        // A switch tile's, not listed: it sends them without choosing.
        case 'on':
        case 'off':
            return isBoostSource ? name === 'on' : undefined;

        default:
            return undefined;
    }
}

/** The room a source names, if any. */
function roomOf(tagValue: unknown) : string | undefined {
    return (typeof tagValue === 'string' || typeof tagValue === 'number') && String(tagValue) !== '' ? String(tagValue) : undefined;
}

function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A list as the API gives it, which may also be a single item. */
function asList(value: unknown) : unknown[] {
    if (Array.isArray(value)) {
        return value;
    }

    return value === undefined || value === null ? [] : [value];
}

/** The number of `item.parameter[name].value`, if it is one. */
function parameterValue(item: unknown, name: string) : number | undefined {
    const parameters = isRecord(item) && isRecord(item.parameter) ? item.parameter : undefined;
    const parameter = parameters?.[name];
    const value = isRecord(parameter) ? parameter.value : undefined;

    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The rooms of `/v2/api/data/current` as readings, and their names by number. */
export function parseCurrentData(data: unknown) : { readings: Reading[]; names: Record<string, string> } {
    const rooms = isRecord(data) && isRecord(data.room) ? data.room : {};
    const readings: Reading[] = [];
    const names: Record<string, string> = {};

    for (const [number, room] of Object.entries(rooms)) {
        if (!isRecord(room)) {
            continue;
        }

        const values: Record<string, number> = {};
        const flowRate = parameterValue(asList(room.actuator)[0], 'flow_rate');
        if (flowRate !== undefined) {
            values.flow_rate = flowRate;
        }

        for (const sensor of asList(room.sensor)) {
            const known = isRecord(sensor) && typeof sensor.type === 'string' ? SENSORS[sensor.type] : undefined;
            const value = known ? parameterValue(sensor, known.parameter) : undefined;
            if (known && value !== undefined) {
                values[known.value] = value;
            }
        }

        if (typeof room.name === 'string' && room.name.trim() !== '') {
            names[number] = room.name.trim();
        }

        readings.push({ tags: { device: number }, value: values });
    }

    return { readings, names };
}

export class RensonDriver extends PollingDriver {
    #baseUrl = '';
    #key: string | undefined;
    #keySentAt: number | undefined;
    #names: Record<string, string> = {};
    /** The rooms of the last poll, without their boost. */
    #rooms: Reading[] = [];
    /** The rooms that sources name, whose boost is read (RE-9). */
    #roomsInUse = new Set<string>();
    #boosts = new Map<string, BoostState>();

    override register(source: DataSource) : void {
        super.register(source);

        const room = roomOf(source.tagValue);
        if (room !== undefined) {
            this.#roomsInUse.add(room);
        }
    }

    /** A room's readings, with its boost read for them first (RE-10). */
    override async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        await this.#readBoostFor(chosen.tagValue);

        return super.choices(parameter, chosen);
    }

    /** A source on the boost takes `set_boost` (RE-11); the room's others, `boost` and `end_boost` (RE-7). */
    override async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        await this.#readBoostFor(options.tagValue);
        const description = await super.describeSource(options);

        return options.attribute === 'boost' ? { ...description, commands: [SET_BOOST] } : description;
    }

    protected override _shape() : ReadingsShape {
        return { tag: 'device', tagLabels: this.#names, units: UNITS };
    }

    protected override _commands() : SourceDescription['commands'] {
        return [
            { name: 'boost', label: 'Boost the room' },
            { name: 'end_boost', label: 'End the boost' },
        ];
    }

    /** Boosts the source's room, or ends its boost, as the legacy `set_boost` did (RE-7, RE-11). */
    async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        const enable = boostWanted(name, arg, source?.attribute === 'boost');
        if (enable === undefined) {
            return false;
        }

        const room = roomOf(source?.tagValue);
        if (room === undefined) {
            throw new Error('renson: a boost needs a room');
        }

        const path = `/v1/api/boost/${encodeURIComponent(room)}`;
        const response = await this.host.fetch(`${this.#baseUrl}${path}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enable }),
            timeoutMs: 10_000,
        });
        if (!response.ok) {
            throw new Error(`${path} answered ${response.status}`);
        }

        // Read back at once, so that tiles show it (RE-9).
        await this.#readBoost(room, 0);
        this.#publish();

        return true;
    }

    protected override _configure(config: Readonly<Record<string, unknown>>) : void {
        if (typeof config.host !== 'string' || config.host === '') {
            throw new Error('renson: "host" is required');
        }

        const port = typeof config.port === 'number' && config.port !== 80 ? `:${config.port}` : '';
        this.#baseUrl = `http://${config.host}${port}`;
        this.#key = typeof config.key === 'string' && config.key !== '' ? config.key : undefined;
    }

    protected override async _refresh() : Promise<void> {
        if (this.#key !== undefined && (this.#keySentAt === undefined || Date.now() - this.#keySentAt > API_KEY_EVERY_MS)) {
            await this.#sendKey(this.#key);
            this.#keySentAt = Date.now();
        }

        const response = await this.host.fetch(`${this.#baseUrl}/v2/api/data/current`, { timeoutMs: 10_000 });
        if (!response.ok) {
            throw new Error(`/v2/api/data/current answered ${response.status}`);
        }

        const { readings, names } = parseCurrentData(await response.json());
        this.#names = names;
        this.#rooms = readings;
        await Promise.all([...this.#roomsInUse].map((room) => this.#readBoost(room, BOOST_EVERY_MS)));
        this.#publish();
    }

    /** The rooms' readings, each with its boost where it was read. */
    #publish() : void {
        this.setReadings(
            this.#rooms.map((reading) => {
                const boost = this.#boosts.get(reading.tags?.device ?? '');

                return boost && typeof reading.value === 'object' ? { ...reading, value: { ...reading.value, boost: boost.isOn, boostRemaining: boost.remaining } } : reading;
            }),
        );
    }

    /** The boost of the room a source being chosen names, read for the editor's choices. */
    async #readBoostFor(tagValue: unknown) : Promise<void> {
        const room = roomOf(tagValue);
        if (room === undefined) {
            return;
        }
        if (this.#rooms.length === 0) {
            await this._refresh();
        }

        await this.#readBoost(room, BOOST_EVERY_MS);
        this.#publish();
    }

    /**
     * Reads a room's boost unless it was read less than `maxAgeMs` ago. A failure leaves the last
     * one as it was, and is logged rather than failing the room's other values (RE-9).
     */
    async #readBoost(room: string, maxAgeMs: number) : Promise<void> {
        const known = this.#boosts.get(room);
        if (known && Date.now() - known.readAt < maxAgeMs) {
            return;
        }

        const path = `/v1/api/boost/${encodeURIComponent(room)}`;
        try {
            const response = await this.host.fetch(`${this.#baseUrl}${path}`, { timeoutMs: 10_000 });
            if (!response.ok) {
                throw new Error(`${path} answered ${response.status}`);
            }

            const boost = await response.json();
            if (!isRecord(boost) || typeof boost.enable !== 'boolean') {
                throw new Error(`${path} answered without "enable"`);
            }

            const remaining = typeof boost.remaining === 'number' && Number.isFinite(boost.remaining) ? boost.remaining : 0;
            this.#boosts.set(room, { isOn: boost.enable, remaining, readAt: Date.now() });
        } catch (error) {
            this.host.log(`renson: reading the boost of room ${room} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** The Healthbox's API key (RE-3), which it takes as a JSON string. */
    async #sendKey(key: string) : Promise<void> {
        const response = await this.host.fetch(`${this.#baseUrl}/v2/api/api_key`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(key),
            timeoutMs: 10_000,
        });
        if (!response.ok) {
            throw new Error(`/v2/api/api_key answered ${response.status}`);
        }
    }
}
