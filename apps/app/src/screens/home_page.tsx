import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { Badge, Box, Button, HStack, Image, Link, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { listServerDashboards } from '../data/casa_server.ts';
import { isBrowserDefault, readBrowserDefault, setBrowserDefault, type BrowserDefault } from '../data/dashboard.ts';
import { dashboardSlug } from '../data/tab_dashboard.ts';
import { goToSettings } from '../settings/settings_navigation.ts';
import { toaster } from '../ui/chakra.tsx';
import { ChromeError } from '../ui/chrome_page.tsx';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { followToPage } from '../ui/route.ts';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';

// The root page of a Tilez Hub in a browser (docs/specs/settings.md §4.7, the owner 2026-11-04):
// its dashboards, each a link to /dash/<name>, which shows it in that tab only, so that two tabs or
// two browsers can show two dashboards; the settings and the admin page. Plain links: a new tab is the
// browser's own (middle click, long press). One of them is this browser's **default**, the one /dash
// loads, chosen here with "Make default" (the owner, 2026-11-06: before, a row "This browser's
// dashboard" led to it, and nothing said what it was or how to change it).

export function HomePage({ shell }: { shell: Bridge }) : ReactNode {
    const [entries, setEntries] = useState<BrowserDefault[]>();
    const [chosen, setChosen] = useState<BrowserDefault>();
    const [busy, setBusy] = useState<string>();
    const [error, setError] = useState<string>();

    useEffect(() => {
        listServerDashboards(shell, { kind: 'page' }).then(
            (listed) => setEntries(listed.map(({ name, id }) => ({ name, ...(id === undefined ? {} : { id }) }))),
            (caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)),
        );
        void readBrowserDefault(shell).then(setChosen);
    }, [shell]);

    const link = (href: string, row: ReactNode, onClick?: (event: MouseEvent<HTMLAnchorElement>) => void) : ReactNode => (
        <Link href={href} onClick={onClick} display="block" flex="1" minW="0" color="fg" textDecoration="none" _hover={{ textDecoration: 'none' }}>
            {row}
        </Link>
    );

    const makeDefault = async (name: string) : Promise<void> => {
        setBusy(name);
        setError(undefined);

        try {
            await setBrowserDefault(shell, name);
            setChosen(entries?.find((entry) => entry.name === name) ?? { name });
            toaster.create({ description: `"${name}" now opens in this browser at start.`, type: 'success' });
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : String(caught));
        } finally {
            setBusy(undefined);
        }
    };

    return (
        <Box className="chrome" height="100%" overflowY="auto" bg="bg" color="fg" colorPalette="tilez">
            <Stack gap="8" px={{ base: '4', md: '8' }} py={{ base: '10', md: '16' }} maxW="md" mx="auto">
                <Stack gap="3" align="center" textAlign="center">
                    <Image src="/app-icon.svg" alt="" boxSize="16" borderRadius="xl" />
                    <Text fontSize="3xl" fontWeight="bold">
                        Tilez
                    </Text>
                </Stack>

                <SettingsGroup
                    title="Dashboards on this hub"
                    note="Each opens in this tab, so two tabs can show two. Open at start chooses the one this browser opens first."
                >
                    {entries === undefined && !error ? <Spinner m="4" /> : null}
                    {entries?.length === 0 ? <SettingsRow title={<Text as="span" color="fg.muted">None yet</Text>} detail="Make one in Settings → Dashboards" /> : null}
                    {entries?.map((entry) => {
                        const { name } = entry;
                        const isDefault = isBrowserDefault(entry, chosen);

                        return (
                            <HStack key={name} gap="0" pe="3" data-testid={`dashboard-${name}`}>
                                {link(`/dash/${dashboardSlug(name)}`, <SettingsRow icon="table-cells-large" title={name} />)}
                                {isDefault ? (
                                    // A label, not a button: solid, with a star (the owner, 2026-11-06: it looked like "Make default").
                                    <Badge variant="solid" bg="tilez.solid" color="white" px="2" py="1" borderRadius="full" gap="1" data-testid={`default-${name}`}>
                                        <IconGlyph name="star" size={11} color="#ffffff" />
                                        Opens in this browser
                                    </Badge>
                                ) : (
                                    <Button size="xs" variant="outline" colorPalette="gray" color="fg.muted" loading={busy === name} onClick={() => void makeDefault(name)} data-testid={`make-default-${name}`}>
                                        Open at start
                                    </Button>
                                )}
                            </HStack>
                        );
                    })}
                </SettingsGroup>
                {error ? <ChromeError text={error} /> : null}

                {/* Two groups, as they are about two things: this browser, and the hub (the owner, 2026-11-13). */}
                <SettingsGroup title="This browser">
                    {link('/settings', <SettingsRow icon="gear" title="Settings" detail="Dashboards and settings for this browser" />, (event) => {
                        // Over this page, back here on Done; a click for a new tab is the browser's.
                        if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                            event.preventDefault();
                            goToSettings('');
                        }
                    })}
                </SettingsGroup>

                <SettingsGroup title="This hub">
                    {link('/admin', <SettingsRow icon="server" title="Admin page" detail="Its dashboards, browsers and apps, data logging and settings" />, (event) => followToPage(event, '/admin'))}
                </SettingsGroup>
            </Stack>
        </Box>
    );
}
