import { useEffect, useState } from 'react';
import { inOrder, readTemplateFile, readTileStyleFile, type BuiltInStyle, type DashboardTemplate } from '@tilez/model';
import { call, casaCloudUrl } from './casa_server.ts';

// The style library on Tilez Cloud (style-templates spec SY-10, SY-11): its tile styles and dashboard
// templates, read without an account through the bridge (CLAUDE.md, "Targets"), or on Tilez Cloud's
// own page, which has no bridge, from the page's server. Kept a few minutes, so that each grid that
// opens does not ask again. A file the app cannot read is left out, not shown broken.

export interface StyleLibrary {
    tileStyles: BuiltInStyle[];
    dashboardTemplates: DashboardTemplate[];
}

export type StyleLibraryState = { status: 'loading' } | { status: 'failed'; reason: string } | { status: 'ready'; library: StyleLibrary };

const PATH = '/api/styles';
/** How long a read of the library is kept. */
const KEEP_MS = 5 * 60_000;

const isObject = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const entriesOf = (value: unknown) : { id: string; file: Record<string, unknown> }[] =>
    (Array.isArray(value) ? value : []).filter(isObject).flatMap(({ id, publishedAt: _publishedAt, ...file }) => (typeof id === 'string' ? [{ id, file }] : []));

/** The library from Tilez Cloud's answer: each file read as the app reads its own, those it cannot read left out. */
export function libraryFrom(answer: unknown) : StyleLibrary {
    const body = isObject(answer) ? answer : {};
    const tileStyles = entriesOf(body.tileStyles).flatMap((entry) => {
        try {
            return [readTileStyleFile(entry, 'library/tiles')];
        } catch {
            return [];
        }
    });
    const templates = entriesOf(body.dashboardTemplates).flatMap((entry) => {
        try {
            return [readTemplateFile(entry, 'library/dashboards')];
        } catch {
            return [];
        }
    });

    return { tileStyles: tileStyles.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)), dashboardTemplates: inOrder(templates) };
}

async function load() : Promise<StyleLibrary> {
    // Loaded when first read, not with this module: the bridge starts with the page, which tests have not.
    const { bridge } = await import('../bridge/native_bridge.ts');
    const answer = bridge
        ? await call(bridge, { kind: 'app', url: casaCloudUrl(), token: '' }, 'GET', PATH)
        : await fetch(PATH, { credentials: 'same-origin' }).then(async (response) => ({ status: response.status, text: await response.text() }));

    if (answer.status !== 200) {
        throw new Error(`Tilez Cloud answered ${answer.status}.`);
    }

    return libraryFrom(JSON.parse(answer.text) as unknown);
}

let kept: { at: number; library: Promise<StyleLibrary> } | undefined;

/** The library, read once in a few minutes. */
export function readStyleLibrary(now = Date.now()) : Promise<StyleLibrary> {
    if (kept && now - kept.at < KEEP_MS) {
        return kept.library;
    }

    const library = load();
    const reading = { at: now, library };
    kept = reading;
    // A failed read is not kept: the next grid asks again.
    library.catch(() => {
        if (kept === reading) {
            kept = undefined;
        }
    });

    return library;
}

/** The library for a grid, read when it opens (SY-11). */
export function useStyleLibrary() : StyleLibraryState {
    const [state, setState] = useState<StyleLibraryState>({ status: 'loading' });

    useEffect(() => {
        let isCurrent = true;

        readStyleLibrary().then(
            (library) => isCurrent && setState({ status: 'ready', library }),
            (error: unknown) => isCurrent && setState({ status: 'failed', reason: error instanceof Error ? error.message : String(error) }),
        );

        return () => {
            isCurrent = false;
        };
    }, []);

    return state;
}
