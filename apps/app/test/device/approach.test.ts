import { describe, expect, it } from 'vitest';
import { approachDetector } from '../../src/device/approach.ts';

// Someone near, from a sensor's readings (docs/specs/settings.md AP-2).

/** Feeds `[seconds, lux]` light readings and gives the seconds at which someone was seen. */
function lightSeries(series: [number, number][]) : number[] {
    const seen: number[] = [];
    let now = 0;
    const detector = approachDetector(() => seen.push(now / 1_000));
    for (const [seconds, lux] of series) {
        now = seconds * 1_000;
        detector.reading({ sensor: 'light', lux }, now);
    }

    return seen;
}

describe('someone near: the proximity sensor', () => {
    it('sees someone when it goes from far to near, not on its first reading', () => {
        let count = 0;
        const detector = approachDetector(() => count++);
        detector.reading({ sensor: 'proximity', near: true }, 0);
        expect(count).toBe(0);
        detector.reading({ sensor: 'proximity', near: false }, 1_000);
        detector.reading({ sensor: 'proximity', near: true }, 2_000);
        detector.reading({ sensor: 'proximity', near: true }, 3_000);
        expect(count).toBe(1);
    });
});

describe('someone near: the light sensor', () => {
    it('sees a hand over it: the light down by a fifth or more within a second', () => {
        // A room at 200 lux, reported on change only; a hand at 6 s.
        expect(lightSeries([[0, 200], [2, 205], [6, 160], [6.5, 150], [9, 200]])).toEqual([6]);
    });

    it("sees the hands passed over a real tablet, and not the room's own changes", () => {
        // Recorded on the Galaxy Tab A9+ (lux every 0.1 s, rounded here to the readings that changed):
        // the room between 72 and 78, then three passes, the second covering it for a moment.
        const room: [number, number][] = [[0, 76], [3, 74], [5, 77], [7, 73], [9, 76], [10, 78], [11, 74]];
        const passes: [number, number][] = [
            [12, 73], [12.1, 68], [12.2, 64], [12.3, 61], [12.4, 60], [12.5, 63], [12.6, 66], [13, 72],
            [15, 73], [15.1, 70], [15.2, 68], [15.3, 66], [15.4, 63], [15.5, 61], [15.6, 59], [15.7, 56], [15.8, 54], [16, 52], [16.5, 63], [17, 72],
        ];
        expect(lightSeries(room)).toEqual([]);
        expect(lightSeries([...room, ...passes])).toEqual([12.2, 15.4]);
    });

    it('does not see a cloud: the light falling slowly', () => {
        expect(lightSeries([[0, 200], [2, 196], [4, 190], [6, 184], [8, 178], [10, 172], [12, 166], [14, 160]])).toEqual([]);
    });

    it('lets the light settle when the sensor starts, while the screen dims itself', () => {
        expect(lightSeries([[0, 200], [1, 150], [1.5, 120], [4, 120]])).toEqual([]);
    });

    it('does not see anything in the dark, where the light has nowhere to fall', () => {
        expect(lightSeries([[0, 6], [3, 1], [6, 0]])).toEqual([]);
    });

    it('needs a few readings first, and lets the light settle after someone was seen', () => {
        // Its first reading has nothing before it.
        expect(lightSeries([[0, 30]])).toEqual([]);
        // A hand that stays, and one that comes again later.
        expect(lightSeries([[0, 200], [3, 150], [3.5, 140], [4, 130], [8, 200], [12, 150]])).toEqual([3, 12]);
    });

    it('sees a lamp switched off too, as the spec says', () => {
        expect(lightSeries([[0, 150], [4, 20]])).toEqual([4]);
    });
});
