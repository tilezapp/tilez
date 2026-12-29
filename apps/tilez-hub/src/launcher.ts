import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { DEVELOPMENT_PUBLIC_KEY, RELEASE_PUBLIC_KEYS } from '@tilez/bridge-node';
import { checkHubReleaseDir } from '@tilez/server-core';
import { EARLY_END_MS, EARLY_ENDS_TO_GIVE_UP, afterEnd, type EarlyEnds } from './updates/early_end.ts';
import { createHubUpdatesStore, type UpdatesState } from './updates/hub_updates_store.ts';
import { BUILT_IMAGE_LEVEL } from './updates/image_level.ts';

// The Tilez Hub image's launcher (docs/specs/hub-updates.md HU-6, HU-8, HU-11): the image starts this,
// not the server. It runs the hub's active release, a downloaded one or the image's own, as a child
// process with the same settings; a downloaded one only after its signature and every file's hash
// are checked, at each start and at each switch. The server asks it to switch (`{ type: 'switch' }`,
// after writing the state), and says when it is ready (`{ type: 'ready' }`). A release on trial that
// is not ready within a minute, or that ends in its first minute, is given up: the one before it runs
// again, and it is never taken again. A release that was kept is given up only when it ends in its
// first minute three times in a row (early_end.ts). It stays the same until a new image: the image
// level counts it.

const IMAGE_LEVEL = BUILT_IMAGE_LEVEL;
/** How long a new release has to say it is ready. */
const READY_WITHIN_MS = 60_000;
/** How long a server has to stop before it is killed. */
const STOP_WITHIN_MS = 10_000;

const log = (message: string) : void => console.log(`${new Date().toISOString()} launcher: ${message}`);

const dataDir = path.resolve(process.env.CASA_DATA ?? 'data');
// dist/launcher.cjs beside dist/main.cjs; the image's app as the server would take it (main.ts).
const imageDir = __dirname;
const imageWebRoot = path.resolve(process.env.CASA_WEB_ROOT ?? path.resolve(imageDir, '..', '..', 'app', 'dist'));
const keys = [...RELEASE_PUBLIC_KEYS, ...(process.env.CASA_UPDATES_DEVELOPMENT_KEY === 'on' ? [DEVELOPMENT_PUBLIC_KEY] : [])];
const store = createHubUpdatesStore(dataDir, imageDir, imageWebRoot, 'the image');

interface Target {
    /** Undefined: the image's own. */
    build: number | undefined;
    entry: string;
    webRoot: string;
}

interface Running {
    child: ChildProcess;
    build: number | undefined;
    /** Its first start after an update (HU-8). */
    isTrial: boolean;
    startedAt: number;
    readyTimer: ReturnType<typeof setTimeout> | undefined;
    /** Ends the count of early ends once it has run a minute. */
    steadyTimer: ReturnType<typeof setTimeout> | undefined;
}

let running: Running | undefined;
/** The launcher is stopping: the server's end ends it. */
let isStopping = false;
/** The server was stopped to start another (a switch, or a release given up). */
let startAfterExit = false;

/** The state with these early ends counted, or none. */
function withEarlyEnds(state: UpdatesState, earlyEnds: EarlyEnds | undefined) : UpdatesState {
    const { earlyEnds: _counted, ...rest } = state;

    return earlyEnds === undefined ? rest : { ...rest, earlyEnds };
}

/** Gives up `build`: back to the release before it, or the image's own, and never that one again. */
function goBack(build: number, why: string) : void {
    const version = store.manifestOf(build)?.version ?? `build ${build}`;

    store.update((state) => {
        const next = { ...state, bad: [...new Set([...state.bad, build])], wentBack: { build, version, at: new Date().toISOString(), why } };
        const back = state.previous !== undefined && state.previous !== build && !state.bad.includes(state.previous) ? state.previous : undefined;

        if (back === undefined) {
            delete next.active;
        } else {
            next.active = back;
        }

        delete next.previous;
        delete next.trial;
        delete next.earlyEnds;

        if (next.ready === build) {
            delete next.ready;
        }

        return next;
    });
    log(`gave up ${version}: ${why}; back to ${store.state().active === undefined ? "the image's own" : `build ${store.state().active}`}`);
}

/** What runs now: the active release, checked, or the image's own. */
function pick() : Target {
    const { active } = store.state();

    if (active === undefined) {
        return { build: undefined, entry: path.join(imageDir, 'main.cjs'), webRoot: imageWebRoot };
    }

    const dir = store.releaseDir(active);
    const checked = checkHubReleaseDir(dir, keys);

    if (typeof checked === 'string') {
        goBack(active, `it failed its check: ${checked}`);

        return pick();
    }

    if (checked.imageLevel > IMAGE_LEVEL) {
        goBack(active, `it needs image level ${checked.imageLevel}, and this image is level ${IMAGE_LEVEL}`);

        return pick();
    }

    return { build: active, entry: path.join(dir, 'server', 'main.cjs'), webRoot: path.join(dir, 'www') };
}

/** Stops the server, to start the next one when it has ended. */
function stopForNext() : void {
    const current = running;

    if (!current) {
        return;
    }

    startAfterExit = true;
    current.child.kill('SIGTERM');
    setTimeout(() => current.child.exitCode === null && current.child.kill('SIGKILL'), STOP_WITHIN_MS).unref();
}

function start() : void {
    const target = pick();
    const isTrial = target.build !== undefined && store.state().trial === target.build;
    const child = fork(target.entry, process.argv.slice(2), {
        env: {
            ...process.env,
            CASA_WEB_ROOT: target.webRoot,
            // The image, for the server's Updates (HU-9): its own release and its level.
            CASA_IMAGE_DIR: imageDir,
            CASA_IMAGE_WEB_ROOT: imageWebRoot,
            CASA_IMAGE_LEVEL: String(IMAGE_LEVEL),
            CASA_HUB_RELEASE: target.build === undefined ? '' : String(target.build),
        },
        stdio: 'inherit',
    });
    const current: Running = { child, build: target.build, isTrial, startedAt: Date.now(), readyTimer: undefined, steadyTimer: undefined };

    running = current;
    log(`started ${target.build === undefined ? "the image's own server" : `build ${target.build}${isTrial ? ', on trial' : ''}`}`);

    // A minute's run ends the count of a kept release's early ends: they were not in a row.
    current.steadyTimer = setTimeout(() => {
        if (running === current && store.state().earlyEnds !== undefined) {
            store.update((state) => withEarlyEnds(state, undefined));
        }
    }, EARLY_END_MS);

    if (isTrial && target.build !== undefined) {
        const build = target.build;

        current.readyTimer = setTimeout(() => {
            goBack(build, `it did not say it was ready within ${READY_WITHIN_MS / 1000} seconds`);
            stopForNext();
        }, READY_WITHIN_MS);
    }

    child.on('message', (message: unknown) => {
        const type = (message as { type?: unknown } | null)?.type;

        if (type === 'ready' && running === current) {
            clearTimeout(current.readyTimer);

            if (isTrial) {
                store.update((state) => {
                    const next = { ...state };

                    delete next.trial;

                    return next;
                });
                log(`build ${target.build} is ready, and kept`);
            }
        } else if (type === 'switch') {
            log('the server asked to switch');
            stopForNext();
        }
    });

    child.on('exit', (code, signal) => {
        clearTimeout(current.readyTimer);
        clearTimeout(current.steadyTimer);

        if (isStopping) {
            process.exit(code ?? 0);
        }

        if (startAfterExit) {
            startAfterExit = false;
            start();

            return;
        }

        // A downloaded release that ends in its first minute is given up at once on trial, and when kept
        // only at its third such end in a row (HU-8); any other end is the hub's, and Docker's restart
        // policy starts it again.
        const how = signal ?? `code ${code}`;
        const decision = afterEnd({ build: current.build, isTrial: current.isTrial, ranMs: Date.now() - current.startedAt }, store.state().earlyEnds);

        if (decision.giveUp !== undefined && current.build !== undefined) {
            goBack(current.build, `${decision.giveUp} (${how})`);
            start();

            return;
        }

        if (decision.earlyEnds !== undefined || store.state().earlyEnds !== undefined) {
            store.update((state) => withEarlyEnds(state, decision.earlyEnds));
        }

        if (decision.earlyEnds !== undefined) {
            log(`build ${decision.earlyEnds.build} ended in its first minute (${how}): ${decision.earlyEnds.count} of ${EARLY_ENDS_TO_GIVE_UP} in a row before it is given up`);
        }

        log(`the server ended (${how})`);
        process.exit(code ?? 1);
    });
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
        isStopping = true;

        if (!running || running.child.exitCode !== null) {
            process.exit(0);
        }

        running.child.kill(signal);
    });
}

start();
