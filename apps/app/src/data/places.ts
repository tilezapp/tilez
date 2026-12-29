import type { Bridge } from '@tilez/bridge';
import type { Dashboard } from '@tilez/model';
import { loadFromDevice, loadFromServer, loadFromUrl } from './dashboard.ts';
import { availableStores, listStore, readStoreSettings, type StoreEntry, type StoreInfo, type StoreKind } from './stores.ts';

// The places a device's dashboards are in, for Home (docs/specs/accounts-and-storage.md AS-4): this
// device, the hub it is linked to, its home on Tilez Cloud, a web address. Each is listed whatever the
// "current store" of the settings is, and a dashboard is opened from wherever it is.

/** A place and its dashboards; `error` when they could not be listed (the hub not answering, say). */
export interface Place {
    store: StoreInfo;
    /** In a few words, where a dashboard of this place is: "On this device". */
    where: string;
    entries: StoreEntry[];
    error?: string;
}

const WHERE: Record<StoreKind, string> = {
    device: 'On this device',
    casa: 'On your Tilez Hub',
    cloud: 'In Tilez Cloud',
    url: 'From a web address',
};

/** Every place this device is linked to, with its dashboards, in the order of the settings' stores. */
export async function listPlaces(bridge: Bridge) : Promise<Place[]> {
    const stores = await availableStores(bridge);

    return Promise.all(stores.map(async (store) : Promise<Place> => {
        try {
            return { store, where: WHERE[store.kind], entries: await listStore(bridge, store.kind) };
        } catch (error) {
            return { store, where: WHERE[store.kind], entries: [], error: error instanceof Error ? error.message : String(error) };
        }
    }));
}

/** Opens a dashboard from its place: it becomes the one this device shows (its source), and is returned. */
export async function openDashboard(bridge: Bridge, kind: StoreKind, name: string) : Promise<Dashboard> {
    switch (kind) {
        case 'device':
            return loadFromDevice(bridge, name);

        case 'casa':
        case 'cloud':
            return loadFromServer(bridge, name, kind);

        case 'url': {
            const { url } = await readStoreSettings(bridge);

            return loadFromUrl(bridge, { kind: 'url', url: url?.url ?? name, ...(url?.authorization ? { authorization: url.authorization } : {}) });
        }
    }
}
