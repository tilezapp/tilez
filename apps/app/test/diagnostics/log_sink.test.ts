import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockBridge } from '@tilez/bridge';
import { createLog } from '../../src/diagnostics/log.ts';
import { MAX_BATCH, readLogSinkSettings, startLogSink, writeLogSinkSettings, type LogBatch } from '../../src/diagnostics/log_sink.ts';

function setup(status: () => number, capacity = 1000) {
    const batches: LogBatch[] = [];
    const bridge = createMockBridge({
        http: async (request) => {
            batches.push(JSON.parse(new TextDecoder().decode(request.body)) as LogBatch);

            return { status: status() };
        },
    });
    const log = createLog(capacity);
    const sink = startLogSink({ log, bridge, url: 'https://logs.example/casa', device: { shell: 'electron' }, intervalMs: 1_000 });

    return { bridge, log, sink, batches };
}

describe('the remote log sink', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('sends new entries in batches, each once', async () => {
        const run = setup(() => 204);
        run.log.write('info', 'one');
        run.log.write('warn', 'two');
        await vi.advanceTimersByTimeAsync(1_000);
        run.log.write('error', 'three');
        await vi.advanceTimersByTimeAsync(1_000);
        await vi.advanceTimersByTimeAsync(1_000);
        run.sink.stop();

        expect(run.batches.map((batch) => [batch.device.shell, batch.lost, batch.entries.map((entry) => entry.message)])).toEqual([
            ['electron', 0, ['one', 'two']],
            ['electron', 0, ['three']],
        ]);
    });

    it('keeps entries while the target is down, backs off, and says how many the log dropped meanwhile', async () => {
        let up = false;
        const run = setup(() => (up ? 200 : 503), 3);
        for (const message of ['a', 'b', 'c', 'd', 'e']) {
            run.log.write('info', message);
        }

        await vi.advanceTimersByTimeAsync(1_000);
        await vi.advanceTimersByTimeAsync(1_999);
        expect(run.batches).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(run.batches).toHaveLength(2);

        up = true;
        await vi.advanceTimersByTimeAsync(4_000);
        run.sink.stop();
        expect(run.batches.at(-1)).toMatchObject({ lost: 2, entries: [{ message: 'c' }, { message: 'd' }, { message: 'e' }] });
    });

    it('sends at most a batch at a time, and flushes on request', async () => {
        const run = setup(() => 200, 1000);
        for (let index = 0; index < MAX_BATCH + 5; index++) {
            run.log.write('info', `entry ${index}`);
        }

        await run.sink.flush();
        await run.sink.flush();
        run.sink.stop();
        expect(run.batches.map((batch) => batch.entries.length)).toEqual([MAX_BATCH, 5]);
    });

    it('is off until it is turned on', async () => {
        const bridge = createMockBridge();
        expect(await readLogSinkSettings(bridge)).toEqual({ url: '', enabled: false });

        await writeLogSinkSettings(bridge, { url: 'https://logs.example/casa', enabled: true });
        expect(await readLogSinkSettings(bridge)).toEqual({ url: 'https://logs.example/casa', enabled: true });
    });
});
