import { z } from 'zod';
import { SourceRefSchema, about, essential, longText, sourceOf, suggest } from '../schema_fields.ts';
import { LOOK_DEFAULTS, choiceOf } from '../style_defaults.ts';

// The text tile (docs/specs/text-tile.md, issue #22): one text, the tile's own or a source's value.

export const TEXT_ALIGNMENTS = ['left', 'center', 'right'] as const;
export const TEXT_VERTICAL_ALIGNMENTS = ['top', 'center', 'bottom'] as const;

export const TextOptionsSchema = z.object({
    text: essential(z.string().default('').meta({ ...about('Text', 'shown where the tile has no data source'), ...longText() })),
    // Read where the tile has a data source by this name, else the text above (TX-2).
    source: sourceOf(SourceRefSchema, { gives: ['text', 'number', 'onOff', 'level'], label: 'Data source', whenUnset: 'None: the tile’s own text' }, 'its value instead of the text'),
    /** Text only, after a reading's number (TX-7), as a value tile's (tiles spec TU-1). */
    unit: z.string().default('').meta({ ...about('Unit', 'shown after the number, such as W or °C'), ...suggest('unit') }),
    size: z.number().positive().default(LOOK_DEFAULTS.text.size).meta(about('Text size', 'in pixels')),
    align: z.enum(TEXT_ALIGNMENTS).default(choiceOf(TEXT_ALIGNMENTS, LOOK_DEFAULTS.text.align)).meta({
        ...about('Horizontal alignment'),
        'x-labels': { left: 'Left', center: 'Center', right: 'Right' },
    }),
    valign: z.enum(TEXT_VERTICAL_ALIGNMENTS).default(choiceOf(TEXT_VERTICAL_ALIGNMENTS, LOOK_DEFAULTS.text.valign)).meta({
        ...about('Vertical alignment', 'up and down'),
        'x-labels': { top: 'Top', center: 'Middle', bottom: 'Bottom' },
    }),
    wrap: z.boolean().default(LOOK_DEFAULTS.text.wrap).meta(about('Word wrap', 'off: each line stays one line, cut off at the edge')),
});
