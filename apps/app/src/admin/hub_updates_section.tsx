import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Box, Button, HStack, NativeSelect, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { checkHubUpdates, installHubUpdate, readHubUpdates, readServerInfo, setHubUpdateChannel, useHubImageVersion, type HubReleaseNote, type HubUpdates, type ServerLink } from '../data/casa_server.ts';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { MenuSection, SectionButton, Since } from '../ui/menu_page.tsx';
import { notesSince, plainVersion } from './hub_update_notes.ts';

// A Tilez Hub's updates, on its admin page (docs/specs/hub-updates.md HU-9): the version that runs and
// where it came from, the one ready to install with what changed, and Update; Check now, the channel,
// and going back to the image's own version. The hub downloads by itself (HU-7); it installs on the
// admin's click (HU-2), and this page then waits for it to come back, and loads again (HU-10).

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

/** How long the page waits for the hub to come back after a switch, and how often it asks. */
const SWITCH_WAIT_MS = 120_000;
const ASK_EVERY_MS = 2_000;

/** An item's text, with its **bold** lead. */
function NoteItem({ text }: { text: string }) : ReactNode {
    const parts = text.split(/\*\*(.+?)\*\*/g);

    return (
        <Text as="li" fontSize="sm" ms="5">
            {parts.map((part, index) => (index % 2 === 1 ? <strong key={index}>{part}</strong> : part))}
        </Text>
    );
}

function Notes({ title, notes }: { title: string; notes: readonly HubReleaseNote[] }) : ReactNode {
    if (notes.length === 0) {
        return null;
    }

    return (
        <Stack gap="1">
            <Text fontWeight="medium">{title}</Text>
            {notes.map((note) => (
                <Box as="ul" key={note.version} listStyleType="disc">
                    {note.items.map((item) => (
                        <NoteItem key={item} text={item} />
                    ))}
                </Box>
            ))}
        </Stack>
    );
}

/** Waits for the hub to answer with another version than `before`, then loads the page again (HU-10). */
async function reloadWhenSwitched(shell: Bridge, link: ServerLink, before: string) : Promise<void> {
    const end = Date.now() + SWITCH_WAIT_MS;

    while (Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));

        const info = await readServerInfo(shell, link).catch(() => undefined);

        if (info && info.version !== before) {
            break;
        }
    }

    location.reload();
}

/** `onReady`: whether an update is ready, each time the section learns it, for the menu's mark (HU-9). */
export function HubUpdatesSection({ shell, link, onReady }: { shell: Bridge; link: ServerLink; onReady?: (isReady: boolean) => void }) : ReactNode {
    const [updates, setUpdates] = useState<HubUpdates | undefined>();
    const [error, setError] = useState<string | undefined>();
    const [isBusy, setBusy] = useState<'check' | 'channel' | undefined>();
    const [switching, setSwitching] = useState<'update' | 'image' | undefined>();
    const [isAskingImage, setAskingImage] = useState(false);

    useEffect(() => {
        readHubUpdates(shell, link).then(setUpdates, (caught: unknown) => setError(messageOf(caught)));
    }, [shell, link]);

    useEffect(() => {
        if (updates) {
            onReady?.(updates.ready !== undefined);
        }
    }, [updates, onReady]);

    const run = async (what: 'check' | 'channel', action: () => Promise<HubUpdates>) : Promise<void> => {
        setBusy(what);
        setError(undefined);

        try {
            setUpdates(await action());
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(undefined);
        }
    };

    const switchTo = async (to: 'update' | 'image') : Promise<void> => {
        if (!updates) {
            return;
        }

        setAskingImage(false);
        setError(undefined);
        setSwitching(to);

        try {
            await (to === 'update' ? installHubUpdate(shell, link) : useHubImageVersion(shell, link));
            await reloadWhenSwitched(shell, link, updates.running.version);
        } catch (caught) {
            setSwitching(undefined);
            setError(messageOf(caught));
        }
    };

    const ready = updates?.ready;
    const running = updates?.running;

    return (
        <MenuSection
            title="Updates"
            description="The hub downloads new versions by itself. Nothing changes until you choose Update."
            actions={updates?.enabled ? <SectionButton icon="arrows-rotate" onClick={() => void run('check', () => checkHubUpdates(shell, link))}>Check now</SectionButton> : null}
        >
            {error ? <ChromeError text={error} /> : null}
            {updates === undefined && !error ? <Spinner /> : null}
            {switching ? (
                <HStack gap="3" data-hub-switching>
                    <Spinner size="sm" />
                    <Text>{switching === 'update' ? `Installing ${ready ? plainVersion(ready.version) : 'the new version'}… The hub restarts, and this page reloads when it's back.` : `Going back to ${plainVersion(updates?.image.version ?? '')}… The hub restarts, and this page reloads when it's back.`}</Text>
                </HStack>
            ) : null}
            {updates && running && !switching ? (
                <Stack gap="5">
                    {updates.wentBack ? (
                        <ChromeNote status="warning" text={`${plainVersion(updates.wentBack.version)} didn't work, so the hub went back to the version it had before.`} />
                    ) : null}
                    {updates.newImage ? <ChromeNote status="warning" text="The next version can't be installed from here. Install it the way you installed the hub." /> : null}
                    {!updates.enabled ? <ChromeNote status="info" text="This hub was set up not to update itself. Install new versions the way you installed the hub." /> : null}

                    <Stack gap="1" data-hub-running>
                        <Text fontWeight="medium">Version {plainVersion(running.version)}</Text>
                        {running.source === 'downloaded' ? (
                            <Text fontSize="sm" color="fg.muted">
                                {`Installed with ${plainVersion(updates.image.version)}, updated since.`}
                            </Text>
                        ) : null}
                        {running.source === 'downloaded' && updates.canSwitch ? (
                            <Button size="xs" variant="outline" alignSelf="flex-start" onClick={() => setAskingImage(true)}>
                                Go back to {plainVersion(updates.image.version)}
                            </Button>
                        ) : null}
                    </Stack>

                    {ready ? (
                        <Stack gap="3" borderWidth="1px" borderColor="casa.groupBorder" borderRadius="lg" p="4" data-hub-ready>
                            <HStack gap="2">
                                <Text fontWeight="medium">{plainVersion(ready.version)} is ready</Text>
                                <Badge colorPalette="tilez">Update</Badge>
                            </HStack>
                            <Notes title="Tilez Hub" notes={notesSince(ready.notes.hub, running.version)} />
                            <Notes title="The Tilez app, in browsers" notes={notesSince(ready.notes.app, running.version)} />
                            {updates.canSwitch ? (
                                <Button colorPalette="tilez" alignSelf="flex-start" onClick={() => void switchTo('update')}>
                                    Update to {plainVersion(ready.version)}
                                </Button>
                            ) : (
                                <Text fontSize="sm" color="fg.muted">This hub can't install updates itself. Install the new version the way you installed the hub.</Text>
                            )}
                        </Stack>
                    ) : updates.enabled ? (
                        <Text color="fg.muted">No update is waiting.</Text>
                    ) : null}

                    {updates.enabled ? (
                        <Stack gap="3">
                            <Text fontSize="sm" color="fg.muted">
                                {updates.lastCheck ? (
                                    <>
                                        {updates.error ? 'The last check, ' : 'Last checked '}<Since iso={updates.lastCheck} />
                                        {updates.error ? ` didn't work: ${updates.error}.` : '.'}
                                    </>
                                ) : (
                                    'Not checked yet. The hub checks every 6 hours.'
                                )}
                                {isBusy === 'check' ? ' Checking…' : ''}
                            </Text>
                            <HStack gap="3">
                                <Text fontSize="sm">Channel</Text>
                                <NativeSelect.Root size="sm" width="auto" disabled={isBusy !== undefined}>
                                    <NativeSelect.Field aria-label="Channel" value={updates.channel} onChange={(event) => void run('channel', () => setHubUpdateChannel(shell, link, event.target.value === 'test' ? 'test' : 'stable'))}>
                                        <option value="stable">Stable</option>
                                        <option value="test">Test: new versions sooner, less tested</option>
                                    </NativeSelect.Field>
                                    <NativeSelect.Indicator />
                                </NativeSelect.Root>
                            </HStack>
                        </Stack>
                    ) : null}
                </Stack>
            ) : null}
            {isAskingImage && updates ? (
                <ConfirmDialog
                    title={`Go back to ${plainVersion(updates.image.version)}?`}
                    message={`The hub restarts with ${plainVersion(updates.image.version)}, the version it was installed with. You can update again later.`}
                    confirm="Go back"
                    cancel="Keep this one"
                    onConfirm={() => void switchTo('image')}
                    onCancel={() => setAskingImage(false)}
                />
            ) : null}
        </MenuSection>
    );
}
