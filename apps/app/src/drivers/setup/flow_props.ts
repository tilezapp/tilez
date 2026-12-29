import type { Bridge } from '@tilez/bridge';
import type { Dashboard } from '@tilez/model';
import type { NewSourceTile } from '../../editing/dashboard_edits.ts';
import type { ChooseTilesProps } from './choose_tiles.tsx';
import type { ReadyDriver } from './driver_probe.ts';

// What the Connections dialog gives a driver's setup flow and its connection page (driver-setup
// spec DS-1, DS-5), the same for every driver.

export interface FlowBase {
    shell: Bridge;
    dashboard: Dashboard;
    resolved: ReadyDriver;
    /** The screen tiles are added to; undefined: no Choose step (DS-7). */
    screenIndex: number | undefined;
    onAddTiles: ((tiles: NewSourceTile[]) => void) | undefined;
    /** The form of C-2, with this configuration filled in (DS-2). */
    onByHand: (config: Record<string, unknown>) => void;
}

/** Adding a connection. */
export interface SetupFlowProps extends FlowBase {
    onKeep: (name: string, config: Record<string, unknown>) => void;
    /** A system that has a connection already: open that one. */
    onOpenConnection: (name: string) => void;
    onBack: () => void;
    onDone: () => void;
}

/** An existing connection's page. */
export interface ConnectionPageProps extends FlowBase {
    name: string;
    config: Record<string, unknown>;
    onKeep: (name: string, config: Record<string, unknown>, previous: string) => void;
    onDelete: () => void;
    onBack: () => void;
}

/** A flow's Choose step for one of the dashboard's connections, opened from Add a tile (editor-usability.md EU-29). */
export type ChooseFlowProps = Omit<ChooseTilesProps, 'load' | 'note'>;
