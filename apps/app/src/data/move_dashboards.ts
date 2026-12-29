import type { Bridge } from '@tilez/bridge';
import type { Dashboard } from '@tilez/model';
import type { ServerStore } from './casa_server.ts';
import { loadFromServer, readSource } from './dashboard.ts';
import { removeDeviceDashboard } from './device_store.ts';
import { readStartDashboard, writeStartDashboard } from './start_dashboard.ts';
import { copyToStore } from './stores.ts';

// Moving this device's dashboards to the hub or Tilez Cloud once it is linked (docs/specs/
// accounts-and-storage.md AS-12, AS-15; the owner, QAS-2: they move, so that each is in one place):
// each is copied there under its name and then removed from this device. The dashboard shown and the
// one that opens at start follow it. One whose name is taken there stays on this device.

export interface MoveResult {
    moved: string[];
    /** Their names are taken there: they stay on this device. */
    kept: string[];
    /** The dashboard shown, read again from its new place; undefined when it did not move. */
    shown?: Dashboard;
}

export async function moveFromDevice(bridge: Bridge, names: readonly string[], to: ServerStore) : Promise<MoveResult> {
    const result: MoveResult = { moved: [], kept: [] };
    const source = await readSource(bridge);
    const start = await readStartDashboard(bridge);

    for (const name of names) {
        if (!(await copyToStore(bridge, { kind: 'device', name }, { kind: to, name }))) {
            result.kept.push(name);
            continue;
        }

        await removeDeviceDashboard(bridge, name);
        result.moved.push(name);

        if (start?.kind === 'device' && start.name === name) {
            await writeStartDashboard(bridge, { kind: to, name });
        }

        // Shown now: read from its new place, so that its saves go there.
        if (source?.kind === 'device' && source.name === name) {
            result.shown = await loadFromServer(bridge, name, to);
        }
    }

    return result;
}
