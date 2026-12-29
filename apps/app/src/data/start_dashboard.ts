import type { Bridge } from '@tilez/bridge';
import { readSource, type DashboardSource } from './dashboard.ts';
import type { StoreKind } from './stores.ts';

// What the app opens at launch (docs/specs/accounts-and-storage.md AS-8, AS-23): Home, unless a
// dashboard is set to open at start. Kept in `start.json`. A device updated from before Home has
// none: the first read sets the dashboard it shows as its start, so that a wall tablet goes on
// showing its dashboard and does not land on Home; a device with no dashboard yet gets Home.

export const START_PATH = 'start.json';

/** The dashboard that opens at launch: where it is, and its name (a web address's is its address). */
export interface StartDashboard {
    kind: StoreKind;
    name: string;
}

interface StoredStart {
    dashboard: StartDashboard | null;
}

const isStartDashboard = (value: unknown) : value is StartDashboard => {
    const candidate = value as Partial<StartDashboard> | null | undefined;

    return typeof candidate?.name === 'string' && (candidate.kind === 'device' || candidate.kind === 'casa' || candidate.kind === 'cloud' || candidate.kind === 'url');
};

/** A source as the start's dashboard: where it is and its name. */
export const startOf = (source: DashboardSource) : StartDashboard => (source.kind === 'url' ? { kind: 'url', name: source.url } : { kind: source.kind, name: source.name });

async function write(bridge: Bridge, stored: StoredStart) : Promise<void> {
    await bridge.storage.write(START_PATH, new TextEncoder().encode(`${JSON.stringify(stored, null, 2)}\n`));
}

/** The dashboard that opens at launch; null: Home. The first read on a device sets it (above). */
export async function readStartDashboard(bridge: Bridge) : Promise<StartDashboard | null> {
    const stored = await bridge.storage.read(START_PATH);

    if (stored) {
        try {
            const parsed = JSON.parse(new TextDecoder().decode(stored)) as Partial<StoredStart>;

            return isStartDashboard(parsed.dashboard) ? parsed.dashboard : null;
        } catch {
            // Not readable: as if it were the first read.
        }
    }

    const source = await readSource(bridge);
    const dashboard = source ? startOf(source) : null;

    await write(bridge, { dashboard });

    return dashboard;
}

/** Sets the dashboard that opens at launch; null: Home (AS-8). */
export async function writeStartDashboard(bridge: Bridge, dashboard: StartDashboard | null) : Promise<void> {
    await write(bridge, { dashboard });
}

/** Whether `a` and `b` are the same dashboard in the same place. */
export const isSameDashboard = (a: StartDashboard | null | undefined, b: StartDashboard | null | undefined) : boolean => a !== null && a !== undefined && b !== null && b !== undefined && a.kind === b.kind && a.name === b.name;

/** What the launch does (AS-8, AS-23): stay as it is, go to Home, or open the start's dashboard first. */
export type LaunchAction = { kind: 'stay' } | { kind: 'home' } | { kind: 'open'; dashboard: StartDashboard };

/**
 * The launch's choice, for an app opened at its start: a shell's dashboard (`/dash`, no # in the
 * address). Home when no dashboard opens at start and the device has one to show (with none, the
 * first start); the start's dashboard when it is not the one shown last; else as it is.
 */
export function launchAction(route: string, start: StartDashboard | null, shown: StartDashboard | undefined) : LaunchAction {
    if (route !== '/dash') {
        return { kind: 'stay' };
    }

    if (start === null) {
        return shown ? { kind: 'home' } : { kind: 'stay' };
    }

    return isSameDashboard(start, shown) ? { kind: 'stay' } : { kind: 'open', dashboard: start };
}
