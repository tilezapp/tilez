import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Flex, HStack, Stack, Text, useBreakpointValue } from '@chakra-ui/react';
import type { Bridge, HostInfo } from '@tilez/bridge';
import { bridge } from '../bridge/native_bridge.ts';
import { readAppSettings, writeAppSettings } from '../data/app_settings.ts';
import { describeSource, readSource, requestReload } from '../data/dashboard.ts';
import { availableStores } from '../data/stores.ts';
import { isPhone } from '../device/phone.ts';
import { actingSettings } from '../device/screen_sleep.ts';
import { appVersion, isOwnBuild } from '../diagnostics/app_version.ts';
import { DriversView } from '../drivers/drivers_page.tsx';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { useFocusedFieldInView, useUncoveredArea } from '../ui/uncovered_area.ts';
import { AppPart } from './app_part.tsx';
import { DashboardsPart } from './dashboards_part.tsx';
import { DiagnosticsPart } from './diagnostics_part.tsx';
import { LicensesPart } from './licenses_part.tsx';
import { countTap, NO_TAPS, SECRET_TAPS } from './secret_taps.ts';
import { backInSettings, closeSettings, goToSettings, type SettingsPart } from './settings_navigation.ts';
import { SettingsGroup, SettingsRow } from './settings_ui.tsx';
import { StoragePart } from './storage_part.tsx';
import { UpdatesPart } from './updates_part.tsx';

// The settings, as an app's (docs/specs/settings.md §4.1): over the dashboard, which keeps running
// behind them (UI-2); a list of parts, each opening its own page; on a tablet or a computer the list
// on the left and the part on the right. "Done" goes back to the dashboard.

/** The shell's own version beside the app's (app-updates AU-28): they differ once the app is updated from tilez-cloud. */
const shellVersion = (globalThis as { casaHost?: HostInfo }).casaHost?.shellVersion;

const TITLES: Record<SettingsPart, string> = {
    store: 'Dashboard storage',
    dashboards: 'Dashboards',
    app: 'App settings',
    drivers: 'Drivers',
    updates: 'Updates',
    diagnostics: 'Diagnostics',
    licenses: 'Licenses',
};

/** The one-line summaries in the list of parts. */
interface Summaries {
    store?: string | undefined;
    dashboards?: string | undefined;
    /** The dashboard shown, to reload; none without one. */
    reload?: string | undefined;
    app?: string | undefined;
    /** The app's updates; none where the app does not update itself (a browser, someone's own build), and Updates is not listed. */
    updates?: string | undefined;
    /** Diagnostics is listed (DI-4). */
    showsDiagnostics?: boolean;
}

async function summaries(shell: Bridge) : Promise<Summaries> {
    // Dashboard storage (AS-21): where this device's dashboards are, none of them chosen.
    const places = (await availableStores(shell)).map((store) => (store.kind === 'casa' ? 'Tilez Hub' : store.title));
    const source = await readSource(shell);
    const app = actingSettings(await readAppSettings(shell), isPhone());
    const update = isOwnBuild ? undefined : await shell.app.updateStatus().catch(() => undefined);

    return {
        store: places.join(' · '),
        dashboards: source ? `Showing ${describeSource(source)}` : 'None yet',
        reload: source ? describeSource(source) : undefined,
        app: [
            app.keepAwake ? 'Keep awake on' : 'Keep awake off',
            app.keepAwake && app.sleep.enabled ? `asleep ${app.sleep.from}–${app.sleep.to}` : undefined,
            app.keepAwake && app.dim.enabled ? `dims after ${app.dim.minutes} min` : undefined,
        ].filter((part) => part !== undefined).join(' · '),
        updates: update && (update.pending ? `${update.pending.version} is ready` : `${update.active.version} · ${update.channel === 'test' ? 'Test' : 'Stable'}`),
        showsDiagnostics: app.showsDiagnostics,
    };
}

function PartView({ shell, part, onChanged }: { shell: Bridge; part: SettingsPart; onChanged: () => void }) : ReactNode {
    switch (part) {
        case 'store':
            return <StoragePart shell={shell} onChanged={onChanged} />;
        case 'dashboards':
            return <DashboardsPart shell={shell} onChanged={onChanged} />;
        case 'app':
            return <AppPart shell={shell} onChanged={onChanged} />;
        case 'drivers':
            return <DriversView shell={shell} />;
        case 'updates':
            return <UpdatesPart shell={shell} />;
        case 'diagnostics':
            return <DiagnosticsPart shell={shell} />;
        case 'licenses':
            return <LicensesPart />;
    }
}

export function SettingsApp({ route }: { route: SettingsPart | '' }) : ReactNode {
    const isWide = useBreakpointValue({ base: false, md: true }, { ssr: false }) ?? false;
    const layer = useRef<HTMLDivElement>(null);
    const uncovered = useUncoveredArea();
    useFocusedFieldInView(uncovered, layer);
    const [info, setInfo] = useState<Summaries>({});
    const [revision, setRevision] = useState(0);

    useEffect(() => {
        if (bridge) {
            void summaries(bridge).then(setInfo);
        }
    }, [revision, route]);

    // On a wide screen a part is always shown beside the list: the dashboards, to begin with.
    const part: SettingsPart | '' = route === '' && isWide ? 'dashboards' : route;
    // The drivers are a part of the app settings.
    const listed: SettingsPart | '' = part === 'drivers' ? 'app' : part;
    const onChanged = () : void => setRevision((value) => value + 1);
    const versionTaps = useRef(NO_TAPS);

    // Diagnostics is hidden from the list until the version is tapped 9 times; 9 more hide it again (DI-4).
    const tapVersion = async () : Promise<void> => {
        versionTaps.current = countTap(versionTaps.current, Date.now());

        if (!bridge || versionTaps.current.count < SECRET_TAPS) {
            return;
        }

        const app = await readAppSettings(bridge);

        await writeAppSettings(bridge, { ...app, showsDiagnostics: !app.showsDiagnostics });
        onChanged();
    };

    const list = (
        <Stack gap="6">
            {/* An action, not a setting: a button above the parts; the settings close and the dashboard is read again (DB-8, issue #26). */}
            {info.reload ? (
                <Button
                    variant="outline"
                    colorPalette="tilez"
                    width="full"
                    onClick={() => {
                        requestReload();
                        closeSettings();
                    }}
                    data-testid="reload-dashboard"
                >
                    <IconGlyph name="arrows-rotate" size={16} color="#7bcb55" />
                    <Text truncate>Reload dashboard · {info.reload}</Text>
                </Button>
            ) : null}
            <SettingsGroup>
                <SettingsRow icon="location-dot" title={TITLES.store} detail={info.store} isSelected={isWide && listed === 'store'} onClick={() => goToSettings('store')} data-testid="part-store" />
                <SettingsRow
                    icon="table-cells-large"
                    title={TITLES.dashboards}
                    detail={info.dashboards}
                    isSelected={isWide && listed === 'dashboards'}
                    onClick={() => goToSettings('dashboards')}
                    data-testid="part-dashboards"
                />
            </SettingsGroup>
            <SettingsGroup>
                <SettingsRow icon="sliders" title={TITLES.app} detail={info.app} isSelected={isWide && listed === 'app'} onClick={() => goToSettings('app')} data-testid="part-app" />
                {info.updates ? (
                    <SettingsRow icon="cloud-arrow-down" title={TITLES.updates} detail={info.updates} isSelected={isWide && listed === 'updates'} onClick={() => goToSettings('updates')} data-testid="part-updates" />
                ) : null}
                {info.showsDiagnostics ? (
                    <SettingsRow icon="stethoscope" title={TITLES.diagnostics} isSelected={isWide && listed === 'diagnostics'} onClick={() => goToSettings('diagnostics')} data-testid="part-diagnostics" />
                ) : null}
            </SettingsGroup>
            {/* For a tester's report (DI-3): selectable, to copy. Also the hidden switch for Diagnostics (DI-4). */}
            <Text fontSize="sm" color="fg.muted" textAlign="center" userSelect="text" onClick={() => void tapVersion()} data-testid="app-version">
                Tilez {appVersion}
                {shellVersion ? ` (installed ${shellVersion})` : ''}
            </Text>
            <Button variant="plain" size="sm" color="fg.muted" alignSelf="center" mt="-5" onClick={() => goToSettings('licenses')} data-testid="part-licenses">
                Licenses
            </Button>
        </Stack>
    );

    const content =
        part === '' || !bridge ? null : (
            <Stack gap="4">
                <Text fontSize="2xl" fontWeight="bold">
                    {TITLES[part]}
                </Text>
                <PartView key={part} shell={bridge} part={part} onChanged={onChanged} />
            </Stack>
        );

    const showsBack = !isWide && part !== '';

    return (
        <Flex
            ref={layer}
            className="chrome"
            position="fixed"
            inset="0"
            // While the keyboard is up, in what it leaves (as the dialogs): the header with Done stays
            // on screen and the focused field above the keyboard (the Mac's check of 2026-11-10,
            // keyboard-in-landscape notes 1 and 2).
            style={uncovered ? { top: uncovered.top, height: uncovered.height, bottom: 'auto' } : undefined}
            zIndex="900"
            direction="column"
            bg="bg"
            color="fg"
            // Below the status bar, and below the window's buttons in the Electron shell on Windows (index.css, issue #28).
            pt="var(--casa-top-inset)"
            pb="env(safe-area-inset-bottom)"
            ps="env(safe-area-inset-left)"
            pe="env(safe-area-inset-right)"
            data-testid="settings"
        >
            <HStack px={{ base: '3', md: '5' }} py="2" borderBottomWidth="1px" borderColor="border.muted" minH="14">
                {showsBack ? (
                    <Button variant="ghost" size="sm" px="1" color="tilez.fg" onClick={backInSettings} aria-label="Back to the settings">
                        <Box transform="rotate(180deg)">
                            <IconGlyph name="chevron-right" size={14} color="#7bcb55" />
                        </Box>
                        Settings
                    </Button>
                ) : (
                    <Text fontSize="lg" fontWeight="semibold">
                        Settings
                    </Text>
                )}
                <Box flex="1" />
                <Button variant="ghost" size="sm" color="tilez.fg" fontWeight="semibold" onClick={closeSettings} data-testid="settings-done">
                    Done
                </Button>
            </HStack>
            {isWide ? (
                <Flex flex="1" minH="0">
                    <Box width="80" flex="none" overflowY="auto" overscrollBehavior="none" p="4" borderEndWidth="1px" borderColor="border.muted">
                        {list}
                    </Box>
                    <Box flex="1" minW="0" overflowY="auto" overscrollBehavior="none" p="6">
                        <Box maxW="3xl">{content}</Box>
                    </Box>
                </Flex>
            ) : (
                <Box flex="1" minH="0" overflowY="auto" overscrollBehavior="none" p="4">
                    {part === '' ? list : content}
                </Box>
            )}
        </Flex>
    );
}
