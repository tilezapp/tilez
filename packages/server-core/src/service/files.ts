import { renameSync } from 'node:fs';

/*
 * The stores replace a file whole: written beside it, then renamed over it, so that a reader never
 * sees half a file. On Windows the rename fails now and then with EPERM, EACCES or EBUSY while
 * something holds the file open for a moment (a virus scanner or the search indexer, reading the
 * file just written); it is tried again for a short while, as graceful-fs does. On Linux, where
 * the servers run, it does not happen.
 */

/** The errors a rename can give on Windows while another process has a file open, which pass. */
const PASSING = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** How long to keep trying, in all, and the first wait; each wait doubles, up to the last. */
const RETRY_FOR_MS = 2000;
const FIRST_WAIT_MS = 5;
const LAST_WAIT_MS = 200;

const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** Waits without returning to the event loop: the stores are synchronous. */
function sleepSync(ms: number) : void {
    Atomics.wait(sleeper, 0, 0, ms);
}

const codeOf = (error: unknown) : string | undefined => (error instanceof Error && 'code' in error ? String(error.code) : undefined);

/**
 * `renameSync`, tried again for up to two seconds where Windows refuses it for a moment (above).
 * Any other error, or one that lasts, is thrown as it came.
 */
export function renameFileSync(from: string, to: string, rename: (from: string, to: string) => void = renameSync) : void {
    const until = Date.now() + RETRY_FOR_MS;

    for (let wait = FIRST_WAIT_MS; ; wait = Math.min(wait * 2, LAST_WAIT_MS)) {
        try {
            rename(from, to);

            return;
        } catch (error) {
            if (!PASSING.has(codeOf(error) ?? '') || Date.now() + wait > until) {
                throw error;
            }
        }

        sleepSync(wait);
    }
}
