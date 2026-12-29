import type { TestResult } from '@tilez/driver-sdk';

// The Wait step of a setup flow (driver-setup spec DS-3, DS-4): the driver's test is asked again
// and again while it answers `waiting` (the user has still to press the link button, say), until it
// passes, fails otherwise, the time is up or the user leaves.

export interface WaitOptions {
    /** Between two tests: 2 s (HU-24). */
    readonly intervalMs: number;
    /** How long to keep asking: 90 s for Hue's link button (HU-24). */
    readonly limitMs: number;
    readonly signal: AbortSignal;
    /** The seconds left, after each test. */
    readonly onTick?: (secondsLeft: number) => void;
    readonly now?: () => number;
    readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export type WaitOutcome = { readonly kind: 'done'; readonly result: TestResult } | { readonly kind: 'timeout' } | { readonly kind: 'canceled' };

function sleepFor(ms: number, signal: AbortSignal) : Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener(
            'abort',
            () => {
                clearTimeout(timer);
                resolve();
            },
            { once: true },
        );
    });
}

/** Tests until the answer is not `waiting`; a test that throws ends it as a failure. */
export async function waitForUser(test: () => Promise<TestResult>, options: WaitOptions) : Promise<WaitOutcome> {
    const { intervalMs, limitMs, signal, onTick, now = Date.now, sleep = sleepFor } = options;
    const end = now() + limitMs;

    while (!signal.aborted) {
        let result: TestResult;
        try {
            result = await test();
        } catch (error) {
            result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
        }
        if (signal.aborted) {
            break;
        }
        if (result.ok || !result.waiting) {
            return { kind: 'done', result };
        }

        const left = end - now();
        onTick?.(Math.max(0, Math.ceil(left / 1000)));
        if (left <= 0) {
            return { kind: 'timeout' };
        }

        await sleep(Math.min(intervalMs, left), signal);
    }

    return { kind: 'canceled' };
}
