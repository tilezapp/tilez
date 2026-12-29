import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { DriverCatalog } from '@tilez/driver-host';
import type { Dashboard } from '@tilez/model';
import { loadDrivers } from '../drivers/drivers.ts';
import { setupFlowOf } from '../drivers/setup/setup_flows.ts';
import { Working } from '../drivers/setup/steps.tsx';
import type { StyleLibraryState } from '../data/style_library.ts';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError } from '../ui/chrome_page.tsx';
import type { NewSourceTile } from './dashboard_edits.ts';
import { TilePicker } from './edit_dialogs.tsx';
import { systemsOf, type SystemRow } from './from_systems.ts';
import type { CatalogType } from './tile_catalog.ts';

// Tiles from the dashboard's systems, from Add a tile (editor-usability.md EU-29): the connections
// whose driver has a setup flow are listed below the tile types, and each opens that flow's "What to
// show" for the screen being edited, as a connection's page does (driver-setup.md DS-5).

/** The drivers, loaded when the dialog that needs them opens (a bridge call, possibly remote). */
function useDriverCatalog(shell: Bridge) : DriverCatalog | undefined {
    const [catalog, setCatalog] = useState<DriverCatalog>();

    useEffect(() => {
        let isCurrent = true;

        void loadDrivers(shell).then((loaded) => {
            if (isCurrent) {
                setCatalog(loaded);
            }
        });

        return () => {
            isCurrent = false;
        };
    }, [shell]);

    return catalog;
}

/** The dashboard's systems to make tiles from; none until the drivers are loaded. */
function useSystems(shell: Bridge, dashboard: Dashboard) : SystemRow[] {
    const catalog = useDriverCatalog(shell);

    return useMemo(
        () => (catalog ? systemsOf(dashboard.connections, (driver) => catalog.resolve(driver), (driver, builtIn) => setupFlowOf(driver, builtIn) !== undefined) : []),
        [catalog, dashboard.connections],
    );
}

export interface AddTilePickerProps {
    shell: Bridge;
    dashboard: Dashboard;
    onPick: (type: CatalogType, library: StyleLibraryState) => void;
    onPickSystem: (name: string) => void;
    onClose: () => void;
}

/** Add a tile: the tile types, then the dashboard's systems (EU-28, EU-29). */
export function AddTilePicker({ shell, dashboard, onPick, onPickSystem, onClose }: AddTilePickerProps) : ReactNode {
    const systems = useSystems(shell, dashboard);

    return <TilePicker onPick={onPick} systems={systems} onPickSystem={onPickSystem} onClose={onClose} />;
}

export interface ChooseFromSystemProps {
    shell: Bridge;
    dashboard: Dashboard;
    /** The connection whose things are offered. */
    name: string;
    /** The screen being edited, which the tiles go to. */
    screenIndex: number;
    onAdd: (tiles: NewSourceTile[]) => void;
    /** Not now: back to Add a tile. */
    onBack: () => void;
}

/** A connection's "What to show", for the screen being edited (EU-29); what is ticked becomes tiles. */
export function ChooseFromSystem({ shell, dashboard, name, screenIndex, onAdd, onBack }: ChooseFromSystemProps) : ReactNode {
    const catalog = useDriverCatalog(shell);
    const connection = dashboard.connections[name];
    const resolved = catalog && connection ? catalog.resolve(connection.driver) : undefined;
    const flow = connection && resolved?.ok ? setupFlowOf(connection.driver, resolved.builtIn) : undefined;

    if (connection && resolved?.ok && flow) {
        return <flow.Choose shell={shell} resolved={resolved} dashboard={dashboard} name={name} config={connection.config} screenIndex={screenIndex} onAdd={onAdd} onSkip={onBack} />;
    }

    // While the drivers load; or why there is nothing to choose from.
    let problem: string | undefined;

    if (!connection) {
        problem = `There is no connection named ${name}.`;
    } else if (resolved && !resolved.ok) {
        problem = `This connection does not work here: ${resolved.reason}`;
    } else if (resolved?.ok && !flow) {
        problem = 'This connection has no list of things to show.';
    }

    return (
        <ChromeDialog
            title="What to show"
            onClose={onBack}
            focusesField={false}
            fillsPhone
            footer={
                <Button variant="outline" onClick={onBack}>
                    Back
                </Button>
            }
        >
            {problem ? <ChromeError text={problem} /> : <Working text="Loading…" />}
        </ChromeDialog>
    );
}
