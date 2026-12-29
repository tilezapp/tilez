import { describe, expect, it } from 'vitest';
import { GraphSchema } from '@tilez/model';
import { barColor, graphSeries, tapTimeLabel, timeLabel, timeTicks } from '../../../src/tiles/graph/graph_tile.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A time on 24 October 2026 (a Saturday) in the device's time zone. */
const at = (hours: number, minutes = 0, day = 24) : number => new Date(2026, 9, day, hours, minutes).getTime();

describe('graphSeries', () => {
    it('builds series from timed numeric readings, sums cumulative ones and skips sources without readings', () => {
        const graph = GraphSchema.parse({ series: [{ source: 'a', cumulative: true, label: ' Today ', fill: 'fade' }, { source: 'b', color: '#777777' }] });
        const series = graphSeries(graph, [
            [
                { time: 1, value: 1 },
                { time: 2, value: 2 },
                { value: 5 },
            ],
            null,
        ]);

        expect(series).toEqual([{ points: [{ time: 1, value: 1 }, { time: 2, value: 3 }], color: '#ffffff', lineWidth: 1, label: 'Today', fill: 'fade', thresholds: [], shift: 0 }]);
    });

    it('lays a series that ends before the latest starts over it by whole days (GR-12)', () => {
        const graph = GraphSchema.parse({ series: [{ source: 'yesterday' }, { source: 'today' }, { source: 'week' }] });
        const series = graphSeries(graph, [
            [{ time: at(4, 0, 23), value: 1 }, { time: at(19, 0, 23), value: 2 }],
            [{ time: at(6), value: 3 }, { time: at(13, 40), value: 4 }],
            [{ time: at(6, 0, 17), value: 5 }, { time: at(13, 0, 17), value: 6 }],
        ]);

        expect(series.map((each) => each.shift)).toEqual([DAY, 0, 7 * DAY]);
    });

    it('leaves series that overlap in time where they are, and moves one just before the latest by a day', () => {
        const graph = GraphSchema.parse({ series: [{ source: 'a' }, { source: 'b' }, { source: 'c' }] });
        const series = graphSeries(graph, [
            [{ time: at(0), value: 1 }, { time: at(12), value: 2 }],
            [{ time: at(6), value: 3 }, { time: at(13), value: 4 }],
            [{ time: at(4), value: 5 }, { time: at(5), value: 6 }],
        ]);

        expect(series.map((each) => each.shift)).toEqual([0, 0, DAY]);
    });
});

describe('barColor', () => {
    it("gives a bar the color of the highest threshold its value reached, else the series' own", () => {
        // Out of order on purpose: the editor keeps rows as they are typed.
        const thresholds = [{ from: 0.4, color: '#ff7070' }, { from: 0.3, color: '#ffa94d' }];

        expect([0.1, 0.3, 0.35, 0.4, 0.9].map((value) => barColor(value, '#4ade80', thresholds))).toEqual(['#4ade80', '#ffa94d', '#ffa94d', '#ff7070', '#ff7070']);
        expect(barColor(-0.05, '#4ade80', [])).toBe('#4ade80');
    });
});

describe('timeTicks (GR-1)', () => {
    it('takes the first round step that leaves each label room, on the hour', () => {
        const { step, ticks } = timeTicks(at(13, 40, 23), at(13, 40), 600);

        expect(step).toBe(3 * HOUR);
        expect(ticks.map((tick) => timeLabel(tick, step))).toEqual(['15:00', '18:00', '21:00', '00:00', '03:00', '06:00', '09:00', '12:00']);
    });

    it('gives a narrow 24-hour axis ticks of hours, not one day label', () => {
        const { step, ticks } = timeTicks(at(13, 30, 23), at(14), 160);

        expect(step).toBe(12 * HOUR);
        expect(ticks.map((tick) => timeLabel(tick, step))).toEqual(['00:00', '12:00']);
    });

    it('counts days from local midnight and names them', () => {
        const { step, ticks } = timeTicks(at(9, 0, 18), at(9), 450);

        expect(step).toBe(DAY);
        expect(ticks.map((tick) => timeLabel(tick, step))).toEqual(['Mon 19', 'Tue 20', 'Wed 21', 'Thu 22', 'Fri 23', 'Sat 24']);
    });

    it('steps by five minutes over a short span', () => {
        const { step, ticks } = timeTicks(at(14, 2), at(14, 31), 400);

        expect(step).toBe(5 * MINUTE);
        expect(ticks.map((tick) => timeLabel(tick, step))).toEqual(['14:05', '14:10', '14:15', '14:20', '14:25', '14:30']);
    });
});

describe('tapTimeLabel (GR-7)', () => {
    it('says the time, and the day from a graph of a day on', () => {
        expect(tapTimeLabel(at(14, 5), 3 * HOUR)).toBe('14:05');
        expect(tapTimeLabel(at(14, 5), DAY)).toBe('Sat 24 14:05');
    });
});
