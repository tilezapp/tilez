import { describe, expect, it } from 'vitest';
import type { DataSource } from '../src/driver.ts';
import { selectReadings } from '../src/readings.ts';

const source = (id: string, options: Record<string, unknown> = {}) : DataSource => ({ id, ...options });

describe('selectReadings (legacy DataProvider.getData)', () => {
    const readings = [
        { tags: { device: 'water' }, value: { water_volume: 12 } },
        { tags: { device: 'power' }, value: { power: 50, active_voltage_l1_v: 233.4 } },
    ];

    it('picks by tag, by attribute, or both', () => {
        expect(selectReadings(readings, source('a', { tag: 'device', tagValue: 'power' }))).toEqual([readings[1]]);
        expect(selectReadings(readings, source('a', { attribute: 'active_voltage_l1_v' })).map((r) => r.value)).toEqual([undefined, 233.4]);
        expect(selectReadings(readings, source('a', { tag: 'device', tagValue: 'water', attribute: 'water_volume' })).map((r) => r.value)).toEqual([12]);
        expect(selectReadings(readings, source('a'))).toEqual(readings);
    });
});
