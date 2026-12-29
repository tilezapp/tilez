import { z } from 'zod';
import { datePatternProblem, isTimeZone } from '@tilez/util';
import { about, suggest } from '../schema_fields.ts';
import { LOOK_DEFAULTS, choiceOf } from '../style_defaults.ts';

// The clock tile (docs/specs/clock-tile.md): the time and the date, now, in the device's time zone
// or another; as figures or on a dial. It reads no data source.

export const CLOCK_FACES = ['digital', 'analog'] as const;

/** A Unicode date pattern (`EEEE d MMMM`, `HH:mm`), checked when the file is read (CL-4). */
const DatePatternSchema = z.string().superRefine((pattern, context) => {
    const problem = datePatternProblem(pattern);
    if (problem !== undefined) {
        context.addIssue({ code: 'custom', message: problem });
    }
});

export const ClockOptionsSchema = z.object({
    face: z.enum(CLOCK_FACES).default(choiceOf(CLOCK_FACES, LOOK_DEFAULTS.clock.face)).meta({
        ...about('Clock', 'the time in figures, or on a dial with hands'),
        'x-labels': { digital: 'Digital', analog: 'Analog' },
    }),
    showTime: z.boolean().default(true).meta(about('Show the time')),
    // Empty is this device's standard format, not none (the wording pass's open item, 2026-12-16).
    timeFormat: DatePatternSchema.optional().meta({
        ...about('Time format', 'Digital clock only. Pick a format, or type your own under Other…'),
        ...suggest('time-format'),
        'x-none': 'Standard',
    }),
    secondsHand: z.boolean().default(false).meta(about('Seconds hand', 'analog only')),
    showDate: z.boolean().default(false).meta(about('Show the date')),
    dateFormat: DatePatternSchema.optional().meta({
        ...about('Date format', 'Pick a format, or type your own under Other…'),
        ...suggest('date-format'),
        'x-none': 'Standard',
    }),
    timeZone: z
        .string()
        .refine(isTimeZone, 'not a time zone this device knows, such as Europe/Brussels')
        .optional()
        .meta({ ...about('Time zone', 'Empty: this device\'s time zone.'), ...suggest('time-zone'), 'x-none': 'This device\'s' }),
});
