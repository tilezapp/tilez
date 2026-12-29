import { describe, expect, it } from 'vitest';
import { formatDate, renderDateTemplate } from '../src/date_template.ts';

describe('date template (legacy Handlebars dates)', () => {
    const now = new Date(2026, 9, 4, 7, 5, 9);

    it('formats .NET custom date formats', () => {
        expect(formatDate(now, 'yyyy-MM-dd')).toBe('2026-10-04');
        expect(formatDate(now, "d/M/yy HH:mm:ss 'h'")).toBe('4/10/26 07:05:09 h');
    });

    it('renders now, today and yesterday in local time', () => {
        expect(renderDateTemplate("time>='{{yesterday`yyyy-MM-dd}} 06:00:00' and time<'{{now`yyyy-MM-dd}}'", { now })).toBe(
            "time>='2026-10-03 06:00:00' and time<'2026-10-04'",
        );
        expect(() => renderDateTemplate('{{later`yyyy}}', { now })).toThrow('unknown template value');
    });
});
