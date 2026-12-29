import { describe, expect, it } from 'vitest';
import { solarTileContent } from '../../../src/tiles/solar/solar_tile.ts';

const NO_VALUES = { load: null, pv: null, batteryCharge: null, grid: null, gridVoltage: null, batterySoc: null };

describe('solar tile (legacy SolarTile.cs)', () => {
    it('shows the values and flows of a sunny moment with export', () => {
        const content = solarTileContent({ load: 912, pv: 724.5, batteryCharge: -68, grid: -72, gridVoltage: 232.4, batterySoc: 100 }, 'nl-BE');

        // Every value rounded to the nearest whole number (the owner, 2026-10-22).
        expect(content.pvText).toBe('725 W');
        expect(content.homeLoadText).toBe('912 W');
        expect(content.gridPowerText).toBe('72 W');
        expect(content.gridVoltageText).toBe('232 V');
        expect(content.batteryChargeText).toBe('68 W');
        expect(content.batterySocText).toBe('100%');
        // Exporting: green, flowing towards the grid; charging: green, flowing towards the battery.
        expect(content.grid).toMatchObject({ direction: 1, orientation: -1, color: '#008000', speed: 0.072 });
        expect(content.battery).toMatchObject({ direction: 1, orientation: 1, color: '#008000' });
        expect(content.home).toMatchObject({ speed: 0.912, color: '#ffffff' });
        expect(content.pv.speed).toBeCloseTo(0.7245);
    });

    it('rounds every value to the nearest whole number', () => {
        const content = solarTileContent({ load: 1234.4, pv: 0.4, batteryCharge: 312.7, grid: -1499.5, gridVoltage: 229.6, batterySoc: 87.5 }, 'nl-BE');

        expect([content.homeLoadText, content.pvText, content.batteryChargeText, content.gridPowerText, content.gridVoltageText, content.batterySocText])
            .toEqual(['1234 W', '0 W', '313 W', '1500 W', '230 V', '88%']);
    });

    it('treats 50 W or less in or out of the grid and battery as nothing', () => {
        const content = solarTileContent({ ...NO_VALUES, grid: 50, batteryCharge: -50 });

        expect(content.gridPowerText).toBe('-');
        expect(content.grid.direction).toBe(0);
        expect(content.batteryChargeText).toBe('-');
        expect(content.battery.direction).toBe(0);
    });

    it('shows no data as the legacy tile did', () => {
        const content = solarTileContent(NO_VALUES);

        expect([content.pvText, content.homeLoadText, content.gridVoltageText, content.batterySocText]).toEqual(['-', '-', '?', '']);
        expect(content.homeLoadColor).toBe('#808080');
    });

    it('colors the house load by size', () => {
        expect(solarTileContent({ ...NO_VALUES, load: 7000 }).homeLoadColor).toBe('#ffff00');
        expect(solarTileContent({ ...NO_VALUES, load: 16000 }).homeLoadColor).toBe('#ff0000');
        expect(solarTileContent({ ...NO_VALUES, load: 16000 }).home.speed).toBe(10);
    });
});
