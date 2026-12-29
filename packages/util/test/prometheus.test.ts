import { describe, expect, it } from 'vitest';
import { parsePrometheus, parsePrometheusLine } from '../src/prometheus.ts';

describe('parsePrometheusLine', () => {
    it('reads a sample with labels', () => {
        expect(parsePrometheusLine('esphome_sensor_value{id="loop_current",name="Loop Current",unit="mA"} 8.16')).toEqual({
            name: 'esphome_sensor_value',
            labels: { id: 'loop_current', name: 'Loop Current', unit: 'mA' },
            value: 8.16,
            text: '8.16',
        });
    });

    it('reads a sample without labels, and with a timestamp', () => {
        expect(parsePrometheusLine('up 1')).toEqual({ name: 'up', labels: {}, value: 1, text: '1' });
        expect(parsePrometheusLine('a 0.980')?.text).toBe('0.980');
        expect(parsePrometheusLine('http_requests_total{method="post"} 1027 1395066363000')?.value).toBe(1027);
    });

    it('reads NaN and the infinities', () => {
        expect(parsePrometheusLine('a NaN')?.value).toBeNaN();
        expect(parsePrometheusLine('a +Inf')?.value).toBe(Number.POSITIVE_INFINITY);
        expect(parsePrometheusLine('a -Inf')?.value).toBe(Number.NEGATIVE_INFINITY);
    });

    it('unescapes label values, and keeps commas, braces and spaces in them', () => {
        expect(parsePrometheusLine(String.raw`a{path="C:\\x",say="a \"b\"",lines="1\n2",odd="x, y} z"} 2`)?.labels).toEqual({
            path: 'C:\\x',
            say: 'a "b"',
            lines: '1\n2',
            odd: 'x, y} z',
        });
    });

    it('takes a trailing comma and spaces between labels', () => {
        expect(parsePrometheusLine('a{x="1", y = "2",} 3')?.labels).toEqual({ x: '1', y: '2' });
    });

    it('leaves out comments, blank lines and broken lines', () => {
        for (const line of ['# HELP a b', '#TYPE esphome_sensor_value gauge', '', '  ', 'a{x="1"', 'a{x=1} 2', 'a', 'a abc', '1a 2']) {
            expect(parsePrometheusLine(line)).toBeUndefined();
        }
    });
});

describe('parsePrometheus', () => {
    it('reads every sample of a page, in its order, over a broken line', () => {
        const page = ['#TYPE a gauge', 'a{x="1"} 1', 'broken{', 'b 2', ''].join('\r\n');

        expect(parsePrometheus(page).map((sample) => sample.name)).toEqual(['a', 'b']);
    });
});
