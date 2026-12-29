import type { FormField } from '@tilez/driver-sdk';
import { deepEqual } from '@tilez/util';

// A part of a tile (tile-styles.md TY-2): a component it may have or not, a value tile's gauge or
// its trend. The options here are the tile's as it is drawn, its styles' under its own: a part a
// style gives is among them, and one left out is taken away from the style's (the file then says `null`).

type Options = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown) : value is Options => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The options with a part turned on, as the style gives it or else starting as its schema says, or turned off. */
export function withPart(options: Options, name: string, isOn: boolean, start: Options, given: unknown) : Record<string, unknown> {
    const { [name]: own, ...others } = options;

    if ((own !== undefined) === isOn) {
        return { ...options };
    }

    return isOn ? { ...others, [name]: { ...(isRecord(given) ? given : start) } } : others;
}

/**
 * Whether turning a part off loses settings of the tile's own, which is asked first: not what it
 * started with, nor what a style or a default gives (`isSet` tells). A data source always counts.
 */
export function losesSettings(fields: readonly FormField[], own: unknown, start: Options, isSet: (name: string) => boolean) : boolean {
    return isRecord(own) && fields.some((field) => {
        const value = own[field.name];

        if (value === undefined || deepEqual(value, start[field.name])) {
            return false;
        }

        return field.schema.slot !== undefined || isSet(field.name);
    });
}

/** Whether every option of a part that is there is its default, as a trend just turned on. */
export function isStandard(fields: readonly FormField[], own: Options) : boolean {
    return fields.every((field) => own[field.name] === undefined || deepEqual(own[field.name], field.schema.default));
}
