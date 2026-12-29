import { useEffect, useState, type ReactNode } from 'react';
import { Button, Checkbox, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { ServerStore } from '../data/casa_server.ts';
import { announceDashboard } from '../data/dashboard.ts';
import { listDeviceDashboards } from '../data/device_store.ts';
import { moveFromDevice } from '../data/move_dashboards.ts';
import { toaster } from '../ui/chakra.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError } from '../ui/chrome_page.tsx';

// "Move the dashboards on this device to …?" (docs/specs/accounts-and-storage.md AS-12, AS-15), once
// the device is linked to its hub or to its home on Tilez Cloud: every dashboard on this device,
// ticked; Move or Not now. Nothing is asked of a device with none.

const WHERE: Record<ServerStore, { to: string; why: string }> = {
    casa: { to: 'your Tilez Hub', why: 'Then every device in your home can show them.' },
    cloud: { to: 'your home on Tilez Cloud', why: 'Then they are kept safe, and your other devices can show them too.' },
};

/** `onDone`: moved, or not now; also at once when this device has no dashboards. */
export function MoveDashboardsDialog({ shell, to, onDone }: { shell: Bridge; to: ServerStore; onDone: () => void }) : ReactNode {
    const [names, setNames] = useState<string[]>();
    const [ticked, setTicked] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();

    useEffect(() => {
        let isCurrent = true;

        void listDeviceDashboards(shell).then((found) => {
            if (!isCurrent) {
                return;
            }

            if (found.length === 0) {
                onDone();
                return;
            }

            setNames(found);
            setTicked(new Set(found));
        });

        return () => {
            isCurrent = false;
        };
        // Asked once, when the device was linked.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shell]);

    if (!names) {
        return null;
    }

    const move = async () : Promise<void> => {
        setBusy(true);
        setError(undefined);

        try {
            const result = await moveFromDevice(shell, names.filter((name) => ticked.has(name)), to);

            if (result.shown) {
                announceDashboard(result.shown);
            }

            const kept = result.kept.length > 0 ? ` ${result.kept.map((name) => `"${name}"`).join(', ')} stayed on this device: ${WHERE[to].to} has a dashboard by that name already.` : '';

            toaster.create({ description: `${result.moved.length === 1 ? 'One dashboard is' : `${result.moved.length} dashboards are`} in ${WHERE[to].to} now.${kept}`, type: result.kept.length > 0 ? 'warning' : 'success' });
            onDone();
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : String(caught));
        } finally {
            setBusy(false);
        }
    };

    const toggle = (name: string, isTicked: boolean) : void => {
        const next = new Set(ticked);

        if (isTicked) {
            next.add(name);
        } else {
            next.delete(name);
        }

        setTicked(next);
    };

    return (
        <ChromeDialog
            title={`Move your dashboards to ${WHERE[to].to}?`}
            onClose={onDone}
            focusesField={false}
            // Its list can be long: the whole screen on a phone, as Home's "Add a dashboard" (the Mac, 2026-11-06).
            fillsPhone
            footer={
                <>
                    <Button variant="outline" onClick={onDone}>
                        Not now
                    </Button>
                    <Button colorPalette="tilez" disabled={ticked.size === 0} loading={busy} onClick={() => void move()} data-testid="move-dashboards">
                        Move
                    </Button>
                </>
            }
        >
            <Stack gap="4" colorPalette="tilez" data-testid="move-dialog">
                <Text color="fg.muted">These are on this device only. {WHERE[to].why} Once moved, they are no longer on this device.</Text>
                <Stack gap="3">
                    {names.map((name) => (
                        <Checkbox.Root key={name} checked={ticked.has(name)} onCheckedChange={(change) => toggle(name, change.checked === true)}>
                            <Checkbox.HiddenInput />
                            <Checkbox.Control />
                            <Checkbox.Label>{name}</Checkbox.Label>
                        </Checkbox.Root>
                    ))}
                </Stack>
                {error ? <ChromeError text={error} /> : null}
            </Stack>
        </ChromeDialog>
    );
}
