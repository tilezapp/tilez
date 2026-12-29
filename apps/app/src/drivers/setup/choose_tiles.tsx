import { useEffect, useState, type ReactNode } from 'react';
import { Button, Checkbox, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { signatureOf } from '@tilez/drivers/signature';
import type { Dashboard } from '@tilez/model';
import { masked } from '../../editing/connection_names.ts';
import { hasSourceTile, type NewSourceTile } from '../../editing/dashboard_edits.ts';
import { LOGGED_TILE_TYPES, logOnHubNow, useLoggedOnHub } from '../../editing/hub_logging.tsx';
import { SettingsGroup } from '../../settings/settings_ui.tsx';
import type { CatalogType } from '../../editing/tile_catalog.ts';
import { ChromeDialog } from '../../ui/chrome_dialog.tsx';
import { ChromeError } from '../../ui/chrome_page.tsx';
import { openSetupProbe, type ReadyDriver, type SetupProbe } from './driver_probe.ts';
import { ChooseStep, Working, type ChooseGroup } from './steps.tsx';

// Choose what to show (driver-setup spec DS-3, DS-6): what a driver's flow offers, in groups with
// check boxes; each one ticked becomes a tile on the screen being edited. With a Tilez Hub that logs,
// one more check box logs the new tiles' values there (data-logging DL-31, issue #49).

/** A thing a flow offers a tile for. */
export interface OfferedTile {
    /** Unique among the offers. */
    readonly key: string;
    readonly label: string;
    readonly detail?: string | undefined;
    /** Ticked at first, unless it has a tile on the screen already. */
    readonly isTicked: boolean;
    /** `options`: over the type's defaults, such as a value tile's unit (DS-9). */
    readonly tile: { readonly type: CatalogType; readonly params: Readonly<Record<string, unknown>>; readonly options?: Readonly<Record<string, unknown>> };
}

export interface OfferedGroup {
    readonly title: string;
    readonly items: readonly OfferedTile[];
}

export interface ChooseTilesProps {
    shell: Bridge;
    resolved: ReadyDriver;
    dashboard: Dashboard;
    /** The connection the tiles read from. */
    name: string;
    config: Record<string, unknown>;
    screenIndex: number;
    /** What the driver offers, asked once when the step opens. */
    load: (probe: SetupProbe) => Promise<OfferedGroup[]>;
    /** What a ticked thing becomes: "Each one ticked becomes a light tile on this screen." */
    note: string;
    onAdd: (tiles: NewSourceTile[]) => void;
    onSkip: () => void;
}

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

export function ChooseTiles({ shell, resolved, dashboard, name, config, screenIndex, load, note, onAdd, onSkip }: ChooseTilesProps) : ReactNode {
    const [offered, setOffered] = useState<OfferedGroup[] | string>();
    const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
    const screen = dashboard.screens[screenIndex];
    const isPresent = (item: OfferedTile) : boolean => screen !== undefined && hasSourceTile(screen, name, item.tile.params);
    const logged = useLoggedOnHub(shell);
    const [logsThese, setLogsThese] = useState(false);

    useEffect(() => {
        // Asked once, when the step opens.
        const probe = openSetupProbe(shell, resolved, name, config);
        let isCurrent = true;

        const run = async () : Promise<void> => {
            try {
                const groups = await load(probe);
                if (isCurrent) {
                    setOffered(groups);
                    setTicked(new Set(groups.flatMap((group) => group.items.filter((item) => item.isTicked && !isPresent(item)).map((item) => item.key))));
                }
            } catch (error) {
                if (isCurrent) {
                    setOffered(messageOf(error));
                }
            } finally {
                probe.dispose();
            }
        };
        void run();

        return () => {
            isCurrent = false;
            probe.dispose();
        };
    }, []);

    const items = Array.isArray(offered) ? offered.flatMap((group) => group.items) : [];
    const tiles: NewSourceTile[] = items
        .filter((item) => ticked.has(item.key))
        .map((item) => ({ type: item.tile.type, label: item.label, connection: name, params: item.tile.params, ...(item.tile.options ? { options: item.tile.options } : {}) }));
    const groups: ChooseGroup[] = Array.isArray(offered)
        ? offered.map((group) => ({ title: group.title, items: group.items.map((item) => ({ key: item.key, label: item.label, detail: item.detail, isPresent: isPresent(item) })) }))
        : [];
    // Only a value's number and a switch's on and off are logged, and only what the hub does not log yet (QDL-17).
    const toLog = tiles.filter((tile) => {
        const signature = signatureOf(resolved.manifest.id, config, tile.params);

        return LOGGED_TILE_TYPES.has(tile.type) && signature !== undefined && !logged?.has(signature);
    });
    const add = () : void => {
        onAdd(tiles);

        if (logsThese && toLog.length > 0) {
            void logOnHubNow(shell, toLog.map((tile) => ({ connection: name, driver: resolved.manifest.id, config, params: tile.params, name: tile.label })));
        }
    };
    const toggle = (key: string, isTicked: boolean) : void =>
        setTicked((before) => {
            const after = new Set(before);
            if (isTicked) {
                after.add(key);
            } else {
                after.delete(key);
            }

            return after;
        });

    return (
        <ChromeDialog
            title="What to show"
            onClose={onSkip}
            focusesField={false}
            fillsPhone
            footer={
                <>
                    <Button variant="outline" onClick={onSkip}>
                        Not now
                    </Button>
                    <Button colorPalette="tilez" disabled={tiles.length === 0} onClick={add}>
                        {tiles.length === 1 ? 'Add 1 tile' : `Add ${tiles.length} tiles`}
                    </Button>
                </>
            }
        >
            {offered === undefined ? <Working text="Looking at what it has…" /> : null}
            {typeof offered === 'string' ? <ChromeError text={masked(offered, Object.values(config))} /> : null}
            {Array.isArray(offered) ? (
                <Stack gap="3">
                    <Text color="fg.muted">{note}</Text>
                    {items.length === 0 ? <Text color="fg.muted">It has nothing Tilez can show.</Text> : <ChooseStep groups={groups} ticked={ticked} onToggle={toggle} />}
                    {logged !== undefined && toLog.length > 0 ? (
                        <SettingsGroup>
                            <Checkbox.Root px="4" py="3" checked={logsThese} onCheckedChange={(change) => setLogsThese(change.checked === true)}>
                                <Checkbox.HiddenInput />
                                <Checkbox.Control />
                                <Checkbox.Label>
                                    <Stack gap="0">
                                        <Text as="span">Log these on the hub</Text>
                                        <Text as="span" color="fg.muted" fontSize="sm">
                                            The hub keeps their history, for the graphs on your dashboards.
                                        </Text>
                                    </Stack>
                                </Checkbox.Label>
                            </Checkbox.Root>
                        </SettingsGroup>
                    ) : null}
                </Stack>
            ) : null}
        </ChromeDialog>
    );
}
