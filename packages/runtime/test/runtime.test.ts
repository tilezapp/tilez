import { describe, expect, it } from 'vitest';
import { CLOCK_SKEW_LIMIT_MS, createClockCheck } from '../src/clock.ts';
import { createRuntime, type DriverEvents, type RuntimeSource } from '../src/runtime.ts';

// Not part of the ES2023 lib this package is checked against.
declare const setTimeout: (callback: () => void, ms: number) => unknown;

/** A runtime on a fake clock, with drivers that answer as `answer` says; every call is recorded. */
function setup(
    sources: RuntimeSource[],
    answer: (connection: string, ids: readonly string[], events: DriverEvents) => void = () => {},
    command?: (sourceId: string, name: string, arg: unknown) => Promise<boolean>,
) {
    let time = 1_000_000;
    const calls: string[] = [];
    const events = new Map<string, DriverEvents>();
    let release: (() => void) | undefined;
    let hold = false;
    const runtime = createRuntime({
        sources,
        now: () => time,
        random: () => 0.5,
        tickMs: 0,
        connect(connection, driverEvents) {
            events.set(connection, driverEvents);

            return {
                async refresh(ids) {
                    calls.push(`${connection}: ${ids.join(',')}`);
                    if (hold) {
                        await new Promise<void>((resolve) => {
                            release = resolve;
                        });
                    }
                    answer(connection, ids, driverEvents);
                },
                ...(command ? { command } : {}),
                dispose() {},
            };
        },
    });
    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    return {
        runtime,
        calls,
        events,
        advance: async (ms: number) => {
            time += ms;
            runtime.tick();
            await flush();
        },
        hold: (value: boolean) => {
            hold = value;
        },
        release: async () => {
            release?.();
            await flush();
        },
    };
}

const source = (key: string, connection: string, intervalS: number) : RuntimeSource => ({ key, connection, sourceId: key, intervalS });
const ok = (_connection: string, ids: readonly string[], events: DriverEvents) : void => {
    for (const id of ids) {
        events.readings(id, [{ value: 1 }]);
    }
};

describe('scheduling', () => {
    it('refreshes each source on its own interval, due sources of a connection in one call', async () => {
        const test = setup([source('a', 'p1', 5), source('b', 'p1', 15), source('c', 'influx', 5)], ok);
        await test.advance(0);
        expect(test.calls).toEqual(['p1: a,b', 'influx: c']);

        await test.advance(5_000);
        expect(test.calls.slice(2)).toEqual(['p1: a', 'influx: c']);
        await test.advance(10_000);
        expect(test.calls.slice(4)).toEqual(['p1: a,b', 'influx: c']);
    });

    it('does not call a connection again while its previous call runs', async () => {
        const test = setup([source('a', 'p1', 1)], ok);
        test.hold(true);
        await test.advance(0);
        await test.advance(5_000);
        expect(test.calls).toEqual(['p1: a']);
        test.hold(false);
        await test.release();
        await test.advance(1_000);
        expect(test.calls).toEqual(['p1: a', 'p1: a']);
    });
});

describe('status', () => {
    it('goes from waiting to ok, and to stale after three intervals without a refresh', async () => {
        const test = setup([source('a', 'p1', 10)], (_, ids, events) => events.readings(ids[0]!, [{ value: 21 }]));
        expect(test.runtime.state('a').status).toBe('waiting');

        await test.advance(0);
        expect(test.runtime.state('a')).toEqual({ readings: [{ value: 21 }], status: 'ok' });

        // The driver stops answering: the next call never returns.
        test.hold(true);
        await test.advance(30_000);
        expect(test.runtime.state('a').status).toBe('ok');
        await test.advance(1);
        expect(test.runtime.state('a').status).toBe('stale');
    });

    it('is failing with the reason after a failure, backs off, and recovers on success', async () => {
        let fail = true;
        const test = setup([source('a', 'influx', 5)], (_, ids, events) => {
            for (const id of ids) {
                if (fail) {
                    events.failed(id, 'query answered 401');
                } else {
                    events.readings(id, [{ value: 2 }]);
                }
            }
        });
        await test.advance(0);
        expect(test.runtime.state('a')).toEqual({ readings: undefined, status: 'failing', failure: 'query answered 401' });

        // Back-off: 5 s after the first failure, 10 s after the second (jitter is 1.0 here).
        await test.advance(5_000);
        expect(test.calls).toHaveLength(2);
        await test.advance(5_000);
        expect(test.calls).toHaveLength(2);
        await test.advance(5_000);
        expect(test.calls).toHaveLength(3);

        fail = false;
        await test.advance(20_000);
        expect(test.runtime.state('a')).toEqual({ readings: [{ value: 2 }], status: 'ok' });
    });

    it('fails a due source the driver said nothing about', async () => {
        const test = setup([source('a', 'p1', 5), source('b', 'p1', 5)], (_, __, events) => events.readings('a', null));
        await test.advance(0);
        expect(test.runtime.state('a').status).toBe('ok');
        expect(test.runtime.state('b')).toMatchObject({ status: 'failing', failure: 'the driver reported nothing for this source' });
    });

    it('notifies subscribers when the status changes with time alone', async () => {
        const test = setup([source('a', 'p1', 1)], ok);
        await test.advance(0);
        const seen: string[] = [];
        test.runtime.subscribe('a', () => seen.push(test.runtime.state('a').status));
        test.hold(true);
        await test.advance(1_000);
        await test.advance(15_000);
        expect(seen).toEqual(['stale']);
    });
});

describe('pausing', () => {
    it('refreshes nothing in the background, everything at once on return, and is not stale then', async () => {
        const test = setup([source('a', 'p1', 5)], ok);
        await test.advance(0);
        test.runtime.setForeground(false);
        await test.advance(60_000);
        expect(test.calls).toEqual(['p1: a']);

        test.hold(true);
        test.runtime.setForeground(true);
        await test.advance(0);
        expect(test.calls).toEqual(['p1: a', 'p1: a']);
        expect(test.runtime.state('a').status).toBe('ok');
    });

    it('refreshes only the sources that shown screens use', async () => {
        const test = setup([source('main', 'influx', 5), source('solar', 'influx', 5)], ok);
        test.runtime.setActive(['main']);
        await test.advance(0);
        expect(test.calls).toEqual(['influx: main']);

        test.runtime.setActive(['main', 'solar']);
        await test.advance(0);
        expect(test.calls).toEqual(['influx: main', 'influx: solar']);
    });
});

describe('optimistic values', () => {
    it('shows the value at once and holds refreshes for the lease', async () => {
        const test = setup([source('light', 'hubitat', 1)], ok);
        await test.advance(0);
        test.runtime.optimistic('light', [{ value: 'on' }], 5_000);
        expect(test.runtime.state('light').readings).toEqual([{ value: 'on' }]);

        await test.advance(4_000);
        expect(test.calls).toHaveLength(1);
        await test.advance(1_000);
        expect(test.calls).toHaveLength(2);
    });
});

describe('commands', () => {
    it('shows the optimistic value, and ignores what the driver sends during the lease', async () => {
        const sent: string[] = [];
        const test = setup([source('light', 'hubitat', 1)], ok, async (sourceId, name) => {
            sent.push(`${sourceId}: ${name}`);

            return true;
        });
        await test.advance(0);

        await test.runtime.command('light', 'on', undefined, [{ value: { switch: 'on' } }]);
        expect(sent).toEqual(['light: on']);
        expect(test.runtime.state('light')).toMatchObject({ readings: [{ value: { switch: 'on' } }], status: 'ok' });

        // A late answer from before the command, pushed by the driver: held back.
        test.events.get('hubitat')!.readings('light', [{ value: { switch: 'off' } }]);
        expect(test.runtime.state('light').readings).toEqual([{ value: { switch: 'on' } }]);

        await test.advance(4_000);
        expect(test.calls).toHaveLength(1);
        await test.advance(1_000);
        expect(test.calls).toHaveLength(2);
        expect(test.runtime.state('light').readings).toEqual([{ value: 1 }]);
    });

    it('ends the lease, puts back the readings from before, marks the source failing and refreshes it when a command fails', async () => {
        const test = setup([source('light', 'hubitat', 30)], ok, async () => {
            throw new Error('hub unreachable');
        });
        await test.advance(0);
        // The refresh that follows the failure waits, so that the failing state can be seen.
        test.hold(true);

        await expect(test.runtime.command('light', 'off', undefined, [{ value: 'off' }])).rejects.toThrow('command off failed: hub unreachable');
        // Not the value that failed ("off"), even while the refresh after it waits (Mac check, setpoint-picker note 2).
        expect(test.runtime.state('light')).toMatchObject({ status: 'failing', failure: 'command off failed: hub unreachable', readings: [{ value: 1 }] });
        expect(test.calls).toHaveLength(2);

        await test.release();
        expect(test.runtime.state('light')).toMatchObject({ status: 'ok', readings: [{ value: 1 }] });
    });

    it('shows a value sent through another source on the one that reads it, and puts it back when that fails', async () => {
        let fails = false;
        const sent: string[] = [];
        const test = setup([source('level', 'influx', 30), source('set', 'mqtt', 30)], (_connection, ids, events) => ids.forEach((id) => events.readings(id, id === 'set' ? [] : [{ value: 1 }])), async (sourceId, name) => {
            sent.push(`${sourceId}: ${name}`);

            if (fails) {
                throw new Error('refused');
            }

            return true;
        });
        await test.advance(0);

        await test.runtime.command('set', 'send', 21, [{ value: 21 }], 'level');
        expect(sent).toEqual(['set: send']);
        expect(test.runtime.state('level').readings).toEqual([{ value: 21 }]);
        expect(test.runtime.state('set').readings).toEqual([]);

        fails = true;
        test.hold(true);
        await expect(test.runtime.command('set', 'send', 22, [{ value: 22 }], 'level')).rejects.toThrow('refused');
        expect(test.runtime.state('level')).toMatchObject({ status: 'ok', readings: [{ value: 1 }] });
        expect(test.runtime.state('set')).toMatchObject({ status: 'failing', failure: 'command send failed: refused' });
    });

    it('keeps a failed command shown for a minute where there is nothing to read, or until one succeeds', async () => {
        let fails = true;
        const test = setup(
            [source('flow', 'homey', 15)],
            (_connection, ids, events) => ids.forEach((id) => events.readings(id, [])),
            async () => {
                if (fails) {
                    throw new Error('not started');
                }

                return true;
            },
        );
        const start = () : Promise<void> => test.runtime.command('flow', 'start');
        await test.advance(0);
        expect(test.runtime.state('flow').status).toBe('ok');

        await expect(start()).rejects.toThrow('not started');
        await test.advance(0);
        // Refreshed after the failure, and again later: still shown, with its own reason.
        await test.advance(20_000);
        await test.advance(20_000);
        expect(test.runtime.state('flow')).toMatchObject({ status: 'failing', failure: 'command start failed: not started' });

        await test.advance(30_000);
        expect(test.runtime.state('flow').status).toBe('ok');

        await expect(start()).rejects.toThrow('not started');
        fails = false;
        await start();
        expect(test.runtime.state('flow').status).toBe('ok');
    });

    it('puts back the readings from before the first of two quick commands when the second fails', async () => {
        let calls = 0;
        const test = setup([source('setpoint', 'anna', 30)], ok, async () => {
            calls += 1;
            if (calls === 2) {
                throw new Error('timed out');
            }
            return true;
        });
        await test.advance(0);
        test.hold(true);

        await test.runtime.command('setpoint', 'set', 21, [{ value: 21 }]);
        await expect(test.runtime.command('setpoint', 'set', 24, [{ value: 24 }])).rejects.toThrow('timed out');
        expect(test.runtime.state('setpoint').readings).toEqual([{ value: 1 }]);
    });

    it('refuses a command the driver does not know, and a driver without commands', async () => {
        const knows = setup([source('light', 'hubitat', 30)], ok, async () => false);
        await expect(knows.runtime.command('light', 'blink')).rejects.toThrow('the driver does not know the command "blink"');

        const none = setup([source('meter', 'p1', 30)], ok);
        await expect(none.runtime.command('meter', 'on')).rejects.toThrow('this driver takes no commands');
    });
});

describe('clock check', () => {
    it('reports a device clock that is off, by the median of recent server dates', () => {
        const check = createClockCheck();
        const now = Date.parse('2026-10-14T15:00:00Z');
        expect(check.isOff()).toBe(false);

        check.observe('Wed, 14 Oct 2026 15:00:01 GMT', now);
        expect(check.isOff()).toBe(false);
        expect(check.skewMs()).toBe(1_000);

        // A device at 1970: every response says it is decades behind.
        const device1970 = Date.parse('1970-01-01T01:24:00Z');
        let changes = 0;
        check.subscribe(() => changes++);
        for (let i = 0; i < 3; i++) {
            check.observe('Wed, 14 Oct 2026 15:00:01 GMT', device1970);
        }
        expect(check.isOff()).toBe(true);
        expect(check.skewMs()!).toBeGreaterThan(CLOCK_SKEW_LIMIT_MS);
        expect(changes).toBe(1);

        check.observe('not a date', now);
        expect(check.skewMs()!).toBeGreaterThan(CLOCK_SKEW_LIMIT_MS);
    });
});
