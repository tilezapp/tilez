// The text messages between a display and the hub (README.md): JSON, one per WebSocket text frame,
// each with its `type`. A receiver drops a message it cannot read, and one of a type it does not
// know, so that a newer side can add messages without breaking an older one.

/** The protocol's version, which the display says in its hello. */
export const PROTOCOL_VERSION = 1;

/** The picture formats: QOI for the interface, JPEG (JFIF, full range) for photos. */
export type PictureFormat = 'qoi' | 'jpeg';

export const PICTURE_FORMATS: readonly PictureFormat[] = ['qoi', 'jpeg'];

/** What a display is, as it says in its hello. */
export interface DisplayInfo {
    /** The board's own id, the same after a restart: its MAC address in hex, for example. */
    readonly id: string;
    /** Which board it is: `4b`. */
    readonly board: string;
    /** Its firmware's version: the apps' version it was built with. */
    readonly firmware: string;
    /** Its screen, in pixels. */
    readonly width: number;
    readonly height: number;
    /** The formats it draws; formats it names that this side does not know are left out. */
    readonly formats: readonly PictureFormat[];
}

export type TouchPhase = 'down' | 'move' | 'up';

/** Why the hub turns a display away: a wrong PIN, a request to join that lapsed, a token it does not know, a protocol it does not speak, too many displays. */
export type RefusalReason = 'pin' | 'lapsed' | 'removed' | 'protocol' | 'full';

/** How a display that has no token joins: by typing the PIN, or by the code it shows, allowed on the admin page. */
export type JoiningMode = 'pin' | 'code';

/** A tile's place on the screen, in the display's pixels, and whether a tap on it does something. */
export interface TilePlace {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly tappable: boolean;
}

export type DisplayMessage =
    | { readonly type: 'hello'; readonly protocol: number; readonly display: DisplayInfo; readonly token?: string }
    | { readonly type: 'join'; readonly pin?: string }
    | { readonly type: 'touch'; readonly phase: TouchPhase; readonly x: number; readonly y: number }
    | { readonly type: 'drawn'; readonly picture: number };

export type HubMessage =
    | { readonly type: 'welcome'; readonly protocol: number; readonly name: string }
    | { readonly type: 'joining'; readonly mode: JoiningMode; readonly code?: string }
    | { readonly type: 'joined'; readonly token: string }
    | { readonly type: 'refused'; readonly reason: RefusalReason }
    | { readonly type: 'tiles'; readonly tiles: readonly TilePlace[] }
    | { readonly type: 'backlight'; readonly level: number }
    | { readonly type: 'update'; readonly version: string; readonly url: string };

/** A message read, or why it could not be: the receiver then drops it. */
export type Parsed<T> = { readonly ok: true; readonly message: T } | { readonly ok: false; readonly reason: string };

const MAX_TEXT = 256;
const MAX_COORDINATE = 65535;
const MAX_PICTURE_ID = 0xffffffff;
const TOUCH_PHASES: readonly TouchPhase[] = ['down', 'move', 'up'];
const REFUSAL_REASONS: readonly RefusalReason[] = ['pin', 'lapsed', 'removed', 'protocol', 'full'];
const JOINING_MODES: readonly JoiningMode[] = ['pin', 'code'];

/** The text frame of a message, either way. */
export function encodeMessage(message: DisplayMessage | HubMessage) : string {
    return JSON.stringify(message);
}

/** A display's message, as the hub reads it. */
export function parseDisplayMessage(text: string) : Parsed<DisplayMessage> {
    const fields = objectOf(text);

    if (fields === undefined) {
        return refused('not a JSON object');
    }

    switch (fields.type) {
        case 'hello':
            return helloOf(fields);

        case 'join': {
            if (fields.pin !== undefined && !isText(fields.pin)) {
                return refused('join: pin is not a text');
            }

            return read({ type: 'join', ...(fields.pin === undefined ? {} : { pin: fields.pin }) });
        }

        case 'touch': {
            if (!isOneOf(fields.phase, TOUCH_PHASES) || !isWhole(fields.x, MAX_COORDINATE) || !isWhole(fields.y, MAX_COORDINATE)) {
                return refused('touch: phase, x or y is wrong');
            }

            return read({ type: 'touch', phase: fields.phase, x: fields.x, y: fields.y });
        }

        case 'drawn': {
            if (!isWhole(fields.picture, MAX_PICTURE_ID)) {
                return refused('drawn: picture is not a picture id');
            }

            return read({ type: 'drawn', picture: fields.picture });
        }

        default:
            return refused(`unknown type ${JSON.stringify(fields.type)}`);
    }
}

/** The hub's message, as a display reads it. */
export function parseHubMessage(text: string) : Parsed<HubMessage> {
    const fields = objectOf(text);

    if (fields === undefined) {
        return refused('not a JSON object');
    }

    switch (fields.type) {
        case 'welcome': {
            if (!isWhole(fields.protocol, 0xffff) || fields.protocol < 1 || !isText(fields.name)) {
                return refused('welcome: protocol or name is wrong');
            }

            return read({ type: 'welcome', protocol: fields.protocol, name: fields.name });
        }

        case 'joining': {
            if (!isOneOf(fields.mode, JOINING_MODES) || (fields.mode === 'code' && !isText(fields.code))) {
                return refused('joining: mode or code is wrong');
            }

            return read({ type: 'joining', mode: fields.mode, ...(fields.mode === 'code' ? { code: fields.code as string } : {}) });
        }

        case 'joined': {
            if (!isText(fields.token)) {
                return refused('joined: token is not a text');
            }

            return read({ type: 'joined', token: fields.token });
        }

        case 'refused': {
            if (!isOneOf(fields.reason, REFUSAL_REASONS)) {
                return refused('refused: unknown reason');
            }

            return read({ type: 'refused', reason: fields.reason });
        }

        case 'tiles': {
            const tiles = Array.isArray(fields.tiles) ? fields.tiles.map(tilePlaceOf) : undefined;

            if (tiles === undefined || tiles.some((tile) => tile === undefined)) {
                return refused('tiles: a tile\'s place is wrong');
            }

            return read({ type: 'tiles', tiles: tiles as TilePlace[] });
        }

        case 'backlight': {
            if (!isWhole(fields.level, 100)) {
                return refused('backlight: level is not 0 to 100');
            }

            return read({ type: 'backlight', level: fields.level });
        }

        case 'update': {
            if (!isText(fields.version) || !isText(fields.url, 2048)) {
                return refused('update: version or url is wrong');
            }

            return read({ type: 'update', version: fields.version, url: fields.url });
        }

        default:
            return refused(`unknown type ${JSON.stringify(fields.type)}`);
    }
}

function helloOf(fields: Readonly<Record<string, unknown>>) : Parsed<DisplayMessage> {
    const display = isRecord(fields.display) ? fields.display : undefined;

    if (!isWhole(fields.protocol, 0xffff) || fields.protocol < 1) {
        return refused('hello: protocol is not a version');
    }

    if (display === undefined || !isText(display.id, 64) || !isText(display.board, 32) || !isText(display.firmware, 32)) {
        return refused('hello: display\'s id, board or firmware is wrong');
    }

    if (!isWhole(display.width, 4096) || !isWhole(display.height, 4096) || display.width < 1 || display.height < 1 || !Array.isArray(display.formats)) {
        return refused('hello: display\'s size or formats are wrong');
    }

    if (fields.token !== undefined && !isText(fields.token)) {
        return refused('hello: token is not a text');
    }

    const formats = PICTURE_FORMATS.filter((format) => (display.formats as unknown[]).includes(format));
    const info: DisplayInfo = { id: display.id, board: display.board, firmware: display.firmware, width: display.width, height: display.height, formats };

    return read({ type: 'hello', protocol: fields.protocol, display: info, ...(fields.token === undefined ? {} : { token: fields.token }) });
}

function tilePlaceOf(value: unknown) : TilePlace | undefined {
    if (!isRecord(value) || !isWhole(value.x, MAX_COORDINATE) || !isWhole(value.y, MAX_COORDINATE) || !isWhole(value.width, MAX_COORDINATE) || !isWhole(value.height, MAX_COORDINATE) || typeof value.tappable !== 'boolean') {
        return undefined;
    }

    return { x: value.x, y: value.y, width: value.width, height: value.height, tappable: value.tappable };
}

function objectOf(text: string) : Readonly<Record<string, unknown>> | undefined {
    try {
        const value: unknown = JSON.parse(text);

        return isRecord(value) ? value : undefined;
    } catch {
        // Not JSON: the caller says so.
        return undefined;
    }
}

const read = <T,>(message: T) : Parsed<T> => ({ ok: true, message });
const refused = (reason: string) : { readonly ok: false; readonly reason: string } => ({ ok: false, reason });
const isRecord = (value: unknown) : value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = MAX_TEXT) : value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const isWhole = (value: unknown, max: number) : value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
const isOneOf = <T extends string,>(value: unknown, options: readonly T[]) : value is T => typeof value === 'string' && (options as readonly string[]).includes(value);
