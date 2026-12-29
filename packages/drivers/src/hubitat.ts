import {
    describeValue,
    kindOfValue,
    selectReadings,
    type Choice,
    type CommandArgument,
    type CommandInfo,
    type DataSource,
    type Driver,
    type DriverDevice,
    type Host,
    type HostWebSocket,
    type Reading,
    type Role,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
    type ThermostatState,
    type ValueInfo,
} from '@tilez/driver-sdk';
import { hexToHsv } from '@tilez/util';

// Hubitat Elevation through its Maker API, ported from the legacy `HubitatDataService.cs`.
//
// - A refresh reads `devices/all` and reports every registered device; a source names its device
//   with `device` (the Maker API's id). Its reading is the device's attributes (`switch`, `level`,
//   `temperature`, …); `attribute` picks one, as with the other drivers.
// - While the runtime keeps refreshing, the hub's `/eventsocket` WebSocket reports changes as they
//   happen. When refreshes stop (the app in the background, or no shown screen uses the hub), the
//   socket is closed after `IDLE_MS`; the next refresh opens it again. Lost connections reconnect
//   with back-off.
// - Commands are the Maker API's device commands (`on`, `off`, `setLevel` with an argument, …),
//   refused when the device does not list them. `setColor` takes `#rrggbb`, as from every driver
//   (light-tile.md LT-4), and is sent as the hub's color map.
// - A light or a thermostat read whole is its role's record (device-roles.md DR-2); a thermostat's
//   adds the set point that applies to its attributes, and takes `set_setpoint` and `set_mode`.
//
// The legacy service's socket loop returned for good when an event came for a device in its pause
// after a command, which ended live updates until the app restarted. The pause after a command is
// the runtime's lease now; this driver applies every event.

/** No refresh for this long: nothing uses the hub, so the event socket is closed. */
export const IDLE_MS = 120_000;
const WATCH_MS = 10_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;

interface Device {
    attributes: Record<string, unknown>;
    /** Commands the device accepts; undefined when not known (only seen in an event so far). */
    commands: Set<string> | undefined;
}

function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deviceIdOf(source: DataSource) : string | undefined {
    const { device } = source;

    return (typeof device === 'number' && Number.isFinite(device)) || (typeof device === 'string' && device !== '') ? String(device) : undefined;
}

/** Units of the attributes whose unit the Maker API does not change with the hub's settings. */
const UNITS: Readonly<Record<string, string>> = { level: '%', battery: '%', humidity: '%', power: 'W', energy: 'kWh', illuminance: 'lux', voltage: 'V' };

/**
 * `#rrggbb` as the Maker API's `setColor` takes it: a map of hue and saturation, 0–100 each, and the
 * level the light has (light-tile.md LT-4); a full brightness where it has none.
 */
export function colorMap(arg: unknown, level: unknown) : string {
    const hsv = typeof arg === 'string' ? hexToHsv(arg) : undefined;
    if (!hsv) {
        throw new Error('setColor takes a color as #rrggbb');
    }
    const kept = Number(level);

    return JSON.stringify({ hue: Math.round(hsv.h / 3.6), saturation: Math.round(hsv.s * 100), level: Number.isFinite(kept) && kept > 0 ? Math.round(kept) : 100 });
}

/** The attribute each set-point command sets. */
const SETPOINT_ATTRIBUTES: Readonly<Record<string, string>> = {
    setHeatingSetpoint: 'heatingSetpoint',
    setCoolingSetpoint: 'coolingSetpoint',
    setThermostatSetpoint: 'thermostatSetpoint',
};

/** The attributes a command sets, as the hub will report them (a level, tone or color switches the light on). */
function expectedAttributes(name: string, arg: unknown) : Record<string, unknown> {
    switch (name) {
        case 'on':
        case 'off':
            return { switch: name };
        case 'setLevel': {
            const level = Number(arg);
            return Number.isFinite(level) ? { level: Math.round(level), switch: level > 0 ? 'on' : 'off' } : {};
        }
        case 'setColorTemperature': {
            const kelvin = Number(arg);
            return Number.isFinite(kelvin) ? { colorTemperature: Math.round(kelvin), colorMode: 'CT', switch: 'on' } : {};
        }
        case 'setColor': {
            const hsv = typeof arg === 'string' ? hexToHsv(arg) : undefined;
            return hsv ? { hue: Math.round(hsv.h / 3.6), saturation: Math.round(hsv.s * 100), colorMode: 'RGB', switch: 'on' } : {};
        }
        case 'setHeatingSetpoint':
        case 'setCoolingSetpoint':
        case 'setThermostatSetpoint': {
            const setpoint = Number(arg);
            const attribute = SETPOINT_ATTRIBUTES[name];
            return attribute !== undefined && Number.isFinite(setpoint) ? { [attribute]: setpoint } : {};
        }
        case 'setThermostatMode':
            return typeof arg === 'string' ? { thermostatMode: arg } : {};
        default:
            return {};
    }
}

const numberOf = (value: unknown) : number | null => ((typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value)) ? Number(value) : null);

const HEATING_MODES: ReadonlySet<string> = new Set(['heat', 'emergency heat']);

/**
 * The set point that applies, and the commands that set it, following the mode (DR-7): the heating
 * one in heat mode, the cooling one in cool mode; else the device's own, else the heating one.
 */
function setpointOf(attributes: Readonly<Record<string, unknown>>) : { attribute: string; commands: readonly string[] } {
    const mode = String(attributes.thermostatMode ?? '');
    if (HEATING_MODES.has(mode)) {
        return { attribute: 'heatingSetpoint', commands: ['setHeatingSetpoint'] };
    }
    if (mode === 'cool') {
        return { attribute: 'coolingSetpoint', commands: ['setCoolingSetpoint'] };
    }

    return { attribute: 'thermostatSetpoint' in attributes ? 'thermostatSetpoint' : 'heatingSetpoint', commands: ['setThermostatSetpoint', 'setHeatingSetpoint'] };
}

/** The modes a thermostat lists: `supportedThermostatModes` is a list, or its text (`[heat, cool]`, or JSON). */
function modesOf(value: unknown) : string[] {
    const listed = Array.isArray(value) ? value : typeof value === 'string' ? value.replace(/^\s*\[|\]\s*$/g, '').split(',') : [];

    return listed.map((each) => String(each).trim().replace(/^"|"$/g, '')).filter((each) => each !== '');
}

/** The Maker API does not say the hub's scale: a set point or room above 45° is in Fahrenheit (mine). */
const unitOf = (degrees: number | null) : '°C' | '°F' => (degrees !== null && degrees > 45 ? '°F' : '°C');

/** A thermostat's role record (DR-5), from its attributes. */
function thermostatRecord(attributes: Readonly<Record<string, unknown>>) : Record<string, unknown> {
    const temperature = numberOf(attributes.temperature);
    const setpoint = numberOf(attributes[setpointOf(attributes).attribute]);
    const mode = typeof attributes.thermostatMode === 'string' ? attributes.thermostatMode : undefined;
    const operating = attributes.thermostatOperatingState;
    const state: ThermostatState | undefined = mode === 'off' ? 'off' : operating === 'heating' || operating === 'cooling' ? operating : typeof operating === 'string' ? 'idle' : undefined;
    const humidity = numberOf(attributes.humidity);

    return {
        temperature,
        setpoint,
        ...(mode ? { mode } : {}),
        ...(state ? { state } : {}),
        ...(humidity !== null ? { humidity } : {}),
        unit: unitOf(setpoint ?? temperature),
    };
}

/** A thermostat's role commands (DR-6), where the device lists what they turn into. */
function thermostatCommands(device: Device) : CommandInfo[] {
    const commands: CommandInfo[] = [];
    const setpoint = setpointOf(device.attributes);
    if (setpoint.commands.some((command) => device.commands?.has(command))) {
        const unit = unitOf(numberOf(device.attributes[setpoint.attribute]) ?? numberOf(device.attributes.temperature));
        commands.push({ name: 'set_setpoint', label: 'Set the set point', argument: { kind: 'number', unit } });
    }
    const modes = modesOf(device.attributes.supportedThermostatModes);
    if (device.commands?.has('setThermostatMode') && modes.length > 0) {
        const values = modes.map((mode) => ({ value: mode, label: `${mode.slice(0, 1).toUpperCase()}${mode.slice(1)}` }));
        commands.push({ name: 'set_mode', label: 'Set the mode', argument: { kind: 'text', values } });
    }

    return commands;
}

/** The arguments of the commands that take one, for the editor. */
const COMMAND_ARGUMENTS: Readonly<Record<string, CommandArgument>> = {
    setLevel: { kind: 'number', unit: '%', min: 0, max: 100 },
    setColorTemperature: { kind: 'number', unit: 'K' },
    setHeatingSetpoint: { kind: 'number', unit: '°' },
    setCoolingSetpoint: { kind: 'number', unit: '°' },
    setThermostatSetpoint: { kind: 'number', unit: '°' },
    setPosition: { kind: 'number', unit: '%', min: 0, max: 100 },
    setSpeed: { kind: 'text' },
    setThermostatMode: { kind: 'text' },
};

/** What an attribute gives: on and off for `switch`, a level for `level`, otherwise by its value. */
function attributeGives(name: string, value: unknown) : ValueInfo | undefined {
    if (name === 'switch') {
        return { kind: 'onOff' };
    }
    if (name === 'level') {
        return { kind: 'level', unit: '%' };
    }

    return kindOfValue(value, UNITS[name]);
}

/**
 * What the device is, from its attributes (device-roles.md §3): a thermostat where it has a mode or a
 * set point; a light where it switches and dims, or has white tones or colors. Undefined where that
 * cannot be told: its record is then only a record.
 */
function roleOf(attributes: Readonly<Record<string, unknown>>) : Role | undefined {
    if (['thermostatMode', 'thermostatSetpoint', 'heatingSetpoint', 'coolingSetpoint'].some((name) => name in attributes)) {
        return 'thermostat';
    }
    if ('switch' in attributes && ['level', 'colorTemperature', 'hue'].some((name) => name in attributes)) {
        return 'light';
    }

    return undefined;
}

function commandsOf(value: unknown) : Set<string> {
    const names = Array.isArray(value)
        ? value.map((item) => (isRecord(item) ? item.command : item)).filter((name): name is string => typeof name === 'string')
        : [];

    return new Set(names);
}

export class HubitatDriver implements Driver {
    #host!: Host;
    #apiBase = '';
    #token = '';
    #socketUrl = '';
    #sourcesByDevice = new Map<string, DataSource[]>();
    #devices = new Map<string, Device>();
    #lastRefresh = Number.NEGATIVE_INFINITY;
    #running = false;
    #socket: HostWebSocket | undefined;
    #disposed = false;

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        if (typeof config.host !== 'string' || config.host === '') {
            throw new Error('hubitat: "host" is required');
        }
        if ((typeof config.appId !== 'number' && typeof config.appId !== 'string') || config.appId === '') {
            throw new Error('hubitat: "appId" is required (the Maker API app\'s id)');
        }
        if (typeof config.token !== 'string' || config.token === '') {
            throw new Error('hubitat: "token" is required (the Maker API access token)');
        }

        this.#host = host;
        this.#apiBase = `http://${config.host}/apps/api/${encodeURIComponent(String(config.appId))}`;
        this.#token = config.token;
        this.#socketUrl = `ws://${config.host}/eventsocket`;
    }

    register(source: DataSource) : void {
        const id = deviceIdOf(source);
        if (id === undefined) {
            return;
        }

        const sources = this.#sourcesByDevice.get(id) ?? [];
        sources.push(source);
        this.#sourcesByDevice.set(id, sources);
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        this.#lastRefresh = Date.now();
        this.#keepLive();

        let listed: unknown;
        try {
            const response = await this.#host.fetch(this.#url('devices/all'), { timeoutMs: REQUEST_TIMEOUT_MS });
            if (!response.ok) {
                throw new Error(`devices/all answered ${response.status}`);
            }
            listed = await response.json();
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            for (const source of due) {
                this.#host.fail(source, reason);
            }

            return;
        }

        for (const item of Array.isArray(listed) ? listed : []) {
            if (!isRecord(item) || (typeof item.id !== 'string' && typeof item.id !== 'number')) {
                continue;
            }

            const id = String(item.id);
            this.#devices.set(id, { attributes: isRecord(item.attributes) ? { ...item.attributes } : {}, commands: commandsOf(item.commands) });
            for (const source of this.#sourcesByDevice.get(id) ?? []) {
                this.#host.notify(source);
            }
        }

        for (const source of due) {
            const id = deviceIdOf(source);
            if (id === undefined) {
                this.#host.fail(source, 'the source names no "device"');
            } else if (!this.#devices.has(id)) {
                this.#host.fail(source, `the hub has no device ${id}, or the Maker API app does not include it`);
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        const id = deviceIdOf(source);
        const device = id === undefined ? undefined : this.#devices.get(id);

        if (!device) {
            return null;
        }

        const whole = roleOf(device.attributes) === 'thermostat' ? { ...device.attributes, ...thermostatRecord(device.attributes) } : { ...device.attributes };

        return selectReadings([{ value: whole }], source);
    }

    async command(given: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        const id = source ? deviceIdOf(source) : undefined;
        if (id === undefined) {
            throw new Error('the source names no "device"');
        }

        const device = this.#devices.get(id);
        // The thermostat's commands (tiles.md TP-6, DR-6): the set-point command for the mode, among those the device lists.
        const setpointCommand = given === 'set_setpoint' && device ? setpointOf(device.attributes).commands.find((command) => device.commands?.has(command)) : undefined;
        const name = setpointCommand ?? (given === 'set_mode' ? 'setThermostatMode' : given);
        if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name) || (device?.commands !== undefined && !device.commands.has(name))) {
            return false;
        }

        const argument = name === 'setColor' ? colorMap(arg, device?.attributes.level) : arg;
        const secondary = argument === undefined || argument === null ? '' : `/${encodeURIComponent(String(argument))}`;
        const response = await this.#host.fetch(this.#url(`devices/${encodeURIComponent(id)}/${name}${secondary}`), { timeoutMs: REQUEST_TIMEOUT_MS });
        if (!response.ok) {
            throw new Error(`${name} answered ${response.status}`);
        }

        // What the hub will report: kept until its event or the next refresh confirms it.
        if (device) {
            Object.assign(device.attributes, expectedAttributes(name, arg));
        }

        return true;
    }

    async listDevices() : Promise<DriverDevice[]> {
        const response = await this.#host.fetch(this.#url('devices'), { timeoutMs: REQUEST_TIMEOUT_MS });
        if (!response.ok) {
            throw new Error(`devices answered ${response.status}`);
        }

        const listed: unknown = await response.json();
        const devices: DriverDevice[] = [];
        for (const item of Array.isArray(listed) ? listed : []) {
            if (!isRecord(item) || (typeof item.id !== 'string' && typeof item.id !== 'number')) {
                continue;
            }

            const label = typeof item.label === 'string' && item.label !== '' ? item.label : undefined;
            devices.push({
                id: String(item.id),
                name: label ?? (typeof item.name === 'string' ? item.name : String(item.id)),
                ...(typeof item.type === 'string' ? { kind: item.type } : {}),
                ...(typeof item.room === 'string' && item.room !== '' ? { place: item.room } : {}),
            });
        }

        return devices;
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        if (parameter === 'device') {
            const [devices, attributes] = await Promise.all([this.listDevices(), this.#allAttributes()]);

            return devices.map((device) => {
                const detail = [device.kind, device.place].filter((part) => part !== undefined).join(' · ');
                // What the device is, and what its attributes give, so that a light is offered devices that switch (T-10).
                const own = attributes.get(device.id) ?? {};
                const offers = [...new Set(Object.entries(own).flatMap(([name, value]) => {
                    const gives = name === 'dataType' || Array.isArray(value) ? undefined : attributeGives(name, value);

                    return gives ? [gives.kind] : [];
                }))];

                return { value: device.id, label: device.name, ...(detail !== '' ? { detail } : {}), ...(offers.length > 0 ? { offers: [roleOf(own) ?? 'record', ...offers] } : {}) };
            });
        }
        if (parameter !== 'attribute') {
            return [];
        }

        const device = await this.#fetchDevice(chosen.device);

        // `devices/all` puts the type of one attribute among them (`dataType`, `values`); not attributes.
        const attributes = Object.entries(device.attributes).filter(([name, value]) => name !== 'dataType' && !Array.isArray(value) && !isRecord(value));

        return attributes.map(([name, value]) => {
            const gives = attributeGives(name, value);

            return { value: name, label: name, detail: describeValue(value, UNITS[name]), ...(gives ? { gives } : {}) };
        });
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const device = await this.#fetchDevice(options.device);
        const attribute = typeof options.attribute === 'string' && options.attribute !== '' ? options.attribute : undefined;
        const gives: ValueInfo | undefined = attribute === undefined ? { kind: roleOf(device.attributes) ?? 'record' } : attributeGives(attribute, device.attributes[attribute]);
        const role = thermostatCommands(device);
        // The hub's own mode command takes the modes too, for a tile that names it (TH-1).
        const modes = role.find((command) => command.name === 'set_mode')?.argument;
        const own = [...(device.commands ?? [])].map((name) : CommandInfo => {
            const argument = name === 'setThermostatMode' && modes ? modes : COMMAND_ARGUMENTS[name];

            return argument ? { name, argument } : { name };
        });
        const commands: CommandInfo[] = [...(roleOf(device.attributes) === 'thermostat' ? role : []), ...own];

        return { ...(gives ? { gives } : {}), commands };
    }

    async test() : Promise<TestResult> {
        try {
            const devices = await this.listDevices();

            return { ok: true, detail: `The hub lists ${devices.length === 1 ? 'one device' : `${devices.length} devices`} for this Maker API app.` };
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : String(error) };
        }
    }

    async dispose() : Promise<void> {
        this.#disposed = true;
        await this.#socket?.close();
    }

    /** Every device's attributes, by id, from `devices/all`; empty when the hub does not answer it. */
    async #allAttributes() : Promise<Map<string, Record<string, unknown>>> {
        const attributes = new Map<string, Record<string, unknown>>();
        try {
            const response = await this.#host.fetch(this.#url('devices/all'), { timeoutMs: REQUEST_TIMEOUT_MS });
            const listed: unknown = response.ok ? await response.json() : [];
            for (const item of Array.isArray(listed) ? listed : []) {
                if (isRecord(item) && (typeof item.id === 'string' || typeof item.id === 'number') && isRecord(item.attributes)) {
                    attributes.set(String(item.id), item.attributes);
                }
            }
        } catch {
            // Without it the devices are listed all the same, only not marked with what they give.
        }

        return attributes;
    }

    /** A device as `devices/all` lists it, read now: its attributes and commands. */
    async #fetchDevice(device: unknown) : Promise<Device> {
        const id = deviceIdOf({ id: '', device });
        if (id === undefined) {
            throw new Error('choose a device first');
        }

        const response = await this.#host.fetch(this.#url('devices/all'), { timeoutMs: REQUEST_TIMEOUT_MS });
        if (!response.ok) {
            throw new Error(`devices/all answered ${response.status}`);
        }

        const listed: unknown = await response.json();
        const item = (Array.isArray(listed) ? listed : []).find((entry) => isRecord(entry) && String(entry.id) === id);
        if (!isRecord(item)) {
            throw new Error(`the hub has no device ${id}, or the Maker API app does not include it`);
        }

        return { attributes: isRecord(item.attributes) ? { ...item.attributes } : {}, commands: commandsOf(item.commands) };
    }

    #url(path: string) : string {
        return `${this.#apiBase}/${path}?access_token=${encodeURIComponent(this.#token)}`;
    }

    #isLive() : boolean {
        return !this.#disposed && Date.now() - this.#lastRefresh < IDLE_MS;
    }

    /** Starts the event socket's loop unless it runs. */
    #keepLive() : void {
        if (this.#running) {
            return;
        }

        this.#running = true;
        void this.#run().finally(() => {
            this.#running = false;
        });
    }

    /** Keeps the event socket open while the hub is in use, reconnecting with back-off. */
    async #run() : Promise<void> {
        let retryMs = FIRST_RETRY_MS;
        while (this.#isLive()) {
            try {
                await this.#listen();
                retryMs = FIRST_RETRY_MS;
            } catch (error) {
                this.#host.log(`event socket: ${error instanceof Error ? error.message : String(error)}; again in ${retryMs / 1000} s`);
            }
            if (!this.#isLive()) {
                break;
            }

            await this.#host.sleep(retryMs);
            retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
        }
    }

    /** One connection: open, apply events, close when idle. Resolves when the socket closed. */
    async #listen() : Promise<void> {
        const socket = await this.#host.ws(this.#socketUrl);
        this.#socket = socket;
        let closed = false;
        const closing = new Promise<void>((resolve) => {
            socket.onClose(() => {
                closed = true;
                resolve();
            });
        });
        socket.onMessage((message) => this.#apply(message));

        while (!closed) {
            if (!this.#isLive()) {
                await socket.close();
                break;
            }
            await Promise.race([closing, this.#host.sleep(WATCH_MS)]);
        }
        await closing;
        this.#socket = undefined;
    }

    /** One event of the socket: `{ source: "DEVICE", deviceId, name, value, … }`. */
    #apply(message: string | Uint8Array) : void {
        if (typeof message !== 'string') {
            return;
        }

        let event: unknown;
        try {
            event = JSON.parse(message);
        } catch {
            return;
        }
        if (!isRecord(event) || event.source !== 'DEVICE' || typeof event.name !== 'string' || (typeof event.deviceId !== 'number' && typeof event.deviceId !== 'string')) {
            return;
        }

        const id = String(event.deviceId);
        const sources = this.#sourcesByDevice.get(id);
        if (!sources) {
            return;
        }

        const device = this.#devices.get(id) ?? { attributes: {}, commands: undefined };
        device.attributes[event.name] = event.value;
        this.#devices.set(id, device);
        for (const source of sources) {
            this.#host.notify(source);
        }
    }
}
