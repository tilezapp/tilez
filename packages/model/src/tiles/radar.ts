import { z } from 'zod';
import { SourceRefSchema, about, sourceOf } from '../schema_fields.ts';

// The radar tile (docs/specs/radar-tile.md RD-3 to RD-6): a dark map around a place, with the rain
// of the past two hours over it, as a loop, from a source that gives a radar (Tilez Cloud's).

export const RadarOptionsSchema = z.object({
    source: sourceOf(SourceRefSchema, { gives: ['radar'], label: 'Radar' }),
    loop: z.boolean().default(true).meta(about('Loop', 'Plays the past two hours as an animation. Off: only the latest.')),
    showTime: z.boolean().default(true).meta(about('Show the time', 'the time of the frame shown, in a corner')),
    rainOpacity: z.number().min(10).max(100).default(80).meta(about('Rain opacity', 'In percent: how solid the rain is drawn; lower shows more of the map.')),
});
