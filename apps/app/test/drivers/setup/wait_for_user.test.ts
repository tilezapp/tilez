import { describe, expect, it } from 'vitest';
import type { TestResult } from '@tilez/driver-sdk';
import { waitForUser } from '../../../src/drivers/setup/wait_for_user.ts';

const WAITING: TestResult = { ok: false, reason: 'Press the link button', waiting: true };

/** A clock that moves only when the wait sleeps. */
function fakeTime() : { now: () => number; sleep: (ms: number) => Promise<void> } {
    let time = 0;

    return {
        now: () => time,
        sleep: async (ms: number) => {
            time += ms;
        },
    };
}

describe('waiting for the user (driver-setup DS-3, DS-4)', () => {
    it('asks again while the answer is waiting, and gives the answer that is not', async () => {
        const answers: TestResult[] = [WAITING, WAITING, { ok: true, detail: 'Paired', config: { key: 'k' } }];
        const ticks: number[] = [];
        const outcome = await waitForUser(async () => answers.shift()!, { intervalMs: 2_000, limitMs: 90_000, signal: new AbortController().signal, onTick: (left) => ticks.push(left), ...fakeTime() });

        expect(outcome).toEqual({ kind: 'done', result: { ok: true, detail: 'Paired', config: { key: 'k' } } });
        expect(ticks).toEqual([90, 88]);
    });

    it('stops at another failure, without asking again', async () => {
        let asked = 0;
        const outcome = await waitForUser(
            async () => {
                asked++;

                return { ok: false, reason: 'The bridge did not answer' };
            },
            { intervalMs: 2_000, limitMs: 90_000, signal: new AbortController().signal, ...fakeTime() },
        );

        expect(outcome).toEqual({ kind: 'done', result: { ok: false, reason: 'The bridge did not answer' } });
        expect(asked).toBe(1);
    });

    it('takes a test that throws as a failure', async () => {
        const outcome = await waitForUser(async () => Promise.reject(new Error('worker gone')), { intervalMs: 2_000, limitMs: 90_000, signal: new AbortController().signal, ...fakeTime() });

        expect(outcome).toEqual({ kind: 'done', result: { ok: false, reason: 'worker gone' } });
    });

    it('gives up when the time is up', async () => {
        let asked = 0;
        const outcome = await waitForUser(
            async () => {
                asked++;

                return WAITING;
            },
            { intervalMs: 2_000, limitMs: 10_000, signal: new AbortController().signal, ...fakeTime() },
        );

        expect(outcome).toEqual({ kind: 'timeout' });
        expect(asked).toBe(6);
    });

    it('stops when the user leaves', async () => {
        const leaving = new AbortController();
        const outcome = await waitForUser(
            async () => {
                leaving.abort();

                return WAITING;
            },
            { intervalMs: 2_000, limitMs: 90_000, signal: leaving.signal, ...fakeTime() },
        );

        expect(outcome).toEqual({ kind: 'canceled' });
    });
});
