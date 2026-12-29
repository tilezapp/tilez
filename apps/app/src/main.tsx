import { lazy, StrictMode, Suspense, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { keepStill } from '@tilez/tiles';
import { DiagnosticsPage } from './diagnostics/diagnostics_page.tsx';
import { CloudPages } from './cloud/cloud_pages.tsx';
import { useCloudServer } from './cloud/cloud_server.ts';
import { DashboardApp } from './screens/dashboard_app.tsx';
import { HomePage } from './screens/home_page.tsx';
import { HomeScreen } from './screens/home_screen.tsx';
import { SettingsApp } from './settings/settings_app.tsx';
import { settingsRoute } from './settings/settings_navigation.ts';
import './index.css';
// Registers window.__casaSpike for the report scripts, whichever page is shown.
import './diagnostics/spike.ts';
// Registers window.__casaConformance for scripts/conformance-report.mjs.
import './bridge/conformance_hook.ts';
import { bridge } from './bridge/native_bridge.ts';
import { applyAppSettings, readAppSettings } from './data/app_settings.ts';
import { isIPadAsMac, isServerPage, tellHubIsIPad } from './data/casa_server.ts';
import { readSource } from './data/dashboard.ts';
import { openDashboard } from './data/places.ts';
import { launchAction, readStartDashboard, startOf } from './data/start_dashboard.ts';
import { ScreenSleep } from './device/screen_sleep_view.tsx';
import { startDiagnostics } from './diagnostics/diagnostics_setup.ts';
import { ChromeProvider } from './ui/chakra.tsx';
import { currentRoute, isBrowserPage, isDisplayPage, navigate, routeState, useRoute } from './ui/route.ts';
import { hideSplash } from './ui/splash.ts';

// The Tilez Hub's admin page, with CodeMirror, is loaded only when it is opened.
const AdminPage = lazy(async () => ({ default: (await import('./admin/admin_page.tsx')).AdminPage }));

// The console into the log, and the remote log sink if the user turned it on. Either may find no
// bridge to read its settings from (a page of Tilez Cloud has none): then there is nothing to apply.
startDiagnostics(bridge).catch((error: unknown) => console.warn(`diagnostics: the log sink's settings were not read: ${error instanceof Error ? error.message : String(error)}`));

// An iPad's Safari presents itself as a Mac: the hub that served the page, which named it as it
// joined, is told (the Mac's results, 2026-12-16-hub-presence).
if (bridge && isServerPage() && isIPadAsMac()) {
    tellHubIsIPad(bridge).catch((error: unknown) => console.warn(`pairing: ${error instanceof Error ? error.message : String(error)}`));
}

// A display's page (docs/specs/displays.md DY-22) has no motion at all, from the start: the tiles' own
// moves stop, and index.css takes CSS transitions and animations away.
if (isDisplayPage()) {
    keepStill();
    document.documentElement.dataset.display = '';
}

// This device's settings (keep awake) apply from the start.
if (bridge) {
    const shell = bridge;
    readAppSettings(shell)
        .then((settings) => applyAppSettings(shell, settings))
        .then(
            (problem) => problem && console.warn(`settings: the screen is not kept on: ${problem}`),
            (error: unknown) => console.warn(`settings: not read: ${error instanceof Error ? error.message : String(error)}`),
        );
}

/**
 * The page by its route (ui/route.ts): in a browser a path, in a shell after the #. The dashboard at
 * /dash, a server's dashboard in this tab only at /dash/<name>; the settings (/settings,
 * /settings/<part>) lie over the dashboard, so it keeps running; the engine and network tests at
 * /diagnostics, the Tilez Hub's admin page at /admin (and /admin/<dashboard>). In a browser, / lists the server's
 * dashboards. A browser on Tilez Cloud gets that server's own pages (cloud/).
 */
/** The launch, decided once: whether to wait for it. */
let isLaunched = false;

/**
 * At launch in a shell (accounts-and-storage AS-8, AS-23): Home, unless a dashboard opens at start;
 * that one, opened from its place when it is not the one shown last. A device with no dashboard yet
 * stays on the first start. Only for the app opened at its start (`/dash` in a shell), not at another page.
 */
function useLaunch() : boolean {
    const [isReady, setReady] = useState(isLaunched || isBrowserPage() || !bridge);

    useEffect(() => {
        if (isReady || !bridge) {
            return;
        }

        const shell = bridge;

        void (async () => {
            try {
                const route = currentRoute();

                if (route === '/dash') {
                    const [start, source] = await Promise.all([readStartDashboard(shell), readSource(shell)]);
                    const action = launchAction(route, start, source ? startOf(source) : undefined);

                    if (action.kind === 'home') {
                        navigate('/home', { replace: true });
                    } else if (action.kind === 'open') {
                        const { kind, name } = action.dashboard;

                        // Not reached (a hub away): the dashboard shown last, as before.
                        await openDashboard(shell, kind, name).catch((error: unknown) => console.warn(`launch: "${name}" was not opened: ${error instanceof Error ? error.message : String(error)}`));
                    }
                }
            } catch (error) {
                console.warn(`launch: ${error instanceof Error ? error.message : String(error)}`);
            } finally {
                isLaunched = true;
                setReady(true);
            }
        })();
    }, [isReady]);

    return isReady;
}

function App() : ReactNode {
    const route = useRoute();
    const isReady = useLaunch();
    const { isCloud, hasAccounts } = useCloudServer(bridge);
    const isAdmin = route === '/admin' || route.startsWith('/admin/');
    const isHome = route === '/' && isBrowserPage();
    const isAppHome = route === '/home' && !isBrowserPage();

    const isOwnPage = isAdmin || route === '/diagnostics' || isHome || isAppHome || isCloud === true;
    useEffect(() => {
        if (isOwnPage) {
            hideSplash();
        }
    }, [isOwnPage]);

    if (route === '/diagnostics') {
        return <DiagnosticsPage />;
    }

    // Nothing shows while the server is asked. A browser on Tilez Cloud gets no dashboard (secrets QSE-8).
    if (isCloud !== false) {
        return isCloud && bridge ? <CloudPages shell={bridge} route={route} hasAccounts={hasAccounts} /> : null;
    }

    if (isAdmin) {
        return (
            <Suspense fallback={null}>
                <AdminPage route={route} />
            </Suspense>
        );
    }

    if (isHome && bridge) {
        return <HomePage shell={bridge} />;
    }

    if (!isReady) {
        return null;
    }

    if (isAppHome && bridge) {
        return (
            <>
                <HomeScreen shell={bridge} />
            </>
        );
    }

    const settings = settingsRoute(route);

    // Opened from Home, the settings lie over it, and close back to it (AS-7).
    if (settings !== null && routeState().overAppHome === true && !isBrowserPage() && bridge) {
        return (
            <>
                <HomeScreen shell={bridge} />
                <SettingsApp route={settings} />
            </>
        );
    }

    // Opened from the start page, the settings lie over it, and close back to it.
    if (settings !== null && routeState().overHome === true && isBrowserPage() && bridge) {
        return (
            <>
                <HomePage shell={bridge} />
                <SettingsApp route={settings} />
            </>
        );
    }

    // The dashboard keeps its place in the tree whether the settings are open or not, so that it is not
    // started again when they close. The screen's sleep lies over both; a display's page is always on
    // (displays.md DY-7).
    return (
        <>
            <DashboardApp />
            {settings === null ? null : <SettingsApp route={settings} />}
            {bridge && !isDisplayPage() ? <ScreenSleep bridge={bridge} /> : null}
            {/* Another device that wants to join this one's home on Tilez Cloud (cloud-joining JN-4). */}
        </>
    );
}

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <ChromeProvider>
            <App />
        </ChromeProvider>
    </StrictMode>,
);
