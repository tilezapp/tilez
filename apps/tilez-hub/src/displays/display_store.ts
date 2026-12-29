import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DisplayInfo } from '@tilez/display-protocol';
import { renameFileSync } from '@tilez/server-core';

// What the hub keeps of each display that joined (docs/specs/displays.md DY-13, DY-14): what it said
// of itself in its last hello, and the dashboard chosen for it on the admin page. In the display's
// own folder, <data>/clients/<id>/display.json, which goes with it when it is removed.

export interface DisplayRecord {
    readonly board: string;
    readonly firmware: string;
    readonly width: number;
    readonly height: number;
    readonly formats: readonly string[];
    /** The dashboard chosen for it on the admin page, by its id; none until one is chosen. */
    readonly dashboard?: string;
}

export interface DisplayStore {
    get(id: string) : DisplayRecord | undefined;
    /** What the display said of itself in its hello; the dashboard chosen stays. */
    saw(id: string, info: DisplayInfo) : void;
    /** The dashboard chosen for it, by id, or none; false when the hub has no such display. */
    setDashboard(id: string, dashboard: string | undefined) : boolean;
}

const FILE = 'display.json';

/** Keeps each display's record in its client folder, as `clientDir` gives it (the pairing store's). */
export function createDisplayStore(clientDir: (id: string) => string) : DisplayStore {
    const fileOf = (id: string) : string => path.join(clientDir(id), FILE);

    function read(id: string) : DisplayRecord | undefined {
        const file = fileOf(id);

        if (!existsSync(file)) {
            return undefined;
        }

        try {
            return JSON.parse(readFileSync(file, 'utf8')) as DisplayRecord;
        } catch {
            // A file cut short or edited by hand: the display says again what it is at its next hello.
            return undefined;
        }
    }

    function write(id: string, record: DisplayRecord) : void {
        const file = fileOf(id);
        const temporary = `${file}.tmp`;

        mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
        renameFileSync(temporary, file);
    }

    return {
        get: read,

        saw(id, info) {
            const before = read(id);

            write(id, {
                board: info.board,
                firmware: info.firmware,
                width: info.width,
                height: info.height,
                formats: info.formats,
                ...(before?.dashboard === undefined ? {} : { dashboard: before.dashboard }),
            });
        },

        setDashboard(id, dashboard) {
            const before = read(id);

            if (!before) {
                return false;
            }

            const { dashboard: _before, ...rest } = before;

            write(id, { ...rest, ...(dashboard === undefined ? {} : { dashboard }) });

            return true;
        },
    };
}
