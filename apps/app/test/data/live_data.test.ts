import { describe, expect, it } from 'vitest';
import { HUB_HISTORY_CONNECTION, HUB_SPARKLINE_SOURCE } from '@tilez/model';
import type { SourceRef } from '../../src/data/data_sources.ts';
import { tileStatusOf } from '../../src/data/live_data.ts';

// A tile's status: the worst of its sources', a sparkline from the hub left out (data-logging.md DL-21).

const VALUE: SourceRef = { connection: 'Hubitat', source: { id: 'kitchen/primary', device: '7' } };
const FROM_HUB: SourceRef = { connection: HUB_HISTORY_CONNECTION, source: { id: `kitchen/${HUB_SPARKLINE_SOURCE}`, value: 'abc' }, isAdded: true };
const OTHER: SourceRef = { connection: 'InfluxDB', source: { id: 'kitchen/graph', measurement: 'power' } };

describe("a tile's status", () => {
    it('is the worst of its sources, with why they fail', () => {
        const states = new Map([[VALUE, { status: 'ok' as const }], [OTHER, { status: 'failing' as const, failure: 'refused' }]]);

        expect(tileStatusOf([VALUE, OTHER], (ref) => states.get(ref))).toEqual({ status: 'failing', failures: ['InfluxDB: refused'] });
    });

    it('leaves out a sparkline from the hub: where the hub cannot answer, the value shows as it is', () => {
        const states = new Map([[VALUE, { status: 'ok' as const }], [FROM_HUB, { status: 'failing' as const, failure: 'this device is not paired with a Tilez Hub' }]]);

        expect(tileStatusOf([VALUE, FROM_HUB], (ref) => states.get(ref))).toEqual({ status: 'ok', failures: [] });
    });
});
