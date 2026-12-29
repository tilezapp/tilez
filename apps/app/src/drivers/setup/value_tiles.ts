import type { Form, ValueInfo } from '@tilez/driver-sdk';
import type { OfferedTile } from './choose_tiles.tsx';

// A value tile reads its number as the driver gives it (driver-setup spec DS-9): with its unit, and
// as many decimals as the system shows; from a Choose step, and when its source is picked in its dialog.
// And a new tile is named after what its source reads (DS-10).

/** The most decimals a number format is made with. */
const MAX_DECIMALS = 6;

/**
 * A value tile's options from what the driver gives for its source (DS-9): its unit, and a number
 * format with as many decimals as the system shows (`0.00`); none of either where it gives none.
 */
export function valueTileOptions(gives: ValueInfo | undefined) : Record<string, unknown> | undefined {
    const decimals = gives?.decimals;
    const hasDecimals = decimals !== undefined && Number.isInteger(decimals) && decimals >= 0 && decimals <= MAX_DECIMALS;
    const options = {
        ...(gives?.unit ? { unit: gives.unit } : {}),
        ...(hasDecimals ? { numberFormat: decimals === 0 ? '0' : `0.${'0'.repeat(decimals)}` } : {}),
    };

    return Object.keys(options).length > 0 ? options : undefined;
}

/** A value tile's offer for a source: its params, and its options from what the driver gives (DS-9). */
export function valueTile(params: Readonly<Record<string, unknown>>, gives: ValueInfo | undefined) : OfferedTile['tile'] {
    const options = valueTileOptions(gives);

    return { type: 'value', params, ...(options ? { options } : {}) };
}

/** The options a source fills beside its slot: its unit and number format (driver-setup DS-9). */
const FILLED_OPTIONS = ['unit', 'numberFormat'] as const;

/**
 * What a source's driver gives fills the unit and the number format beside its slot (driver-setup
 * DS-9, QS-3), each where the form has it and it is still at its default, or still what an earlier
 * source filled (`filledBefore`): never what was set by hand.
 */
export function filledBySource(form: Form, scope: Readonly<Record<string, unknown>>, gives: ValueInfo | undefined, filledBefore: Readonly<Record<string, unknown>> = {}) : Record<string, unknown> | undefined {
    const options = valueTileOptions(gives) ?? {};
    const filled: Record<string, unknown> = {};

    for (const name of FILLED_OPTIONS) {
        const field = form.fields.find((each) => each.name === name);
        const current = scope[name];
        const isDefault = current === undefined || current === '' || current === field?.defaultValue || (filledBefore[name] !== undefined && current === filledBefore[name]);

        if (!field || !isDefault) {
            continue;
        }

        // A new source that gives none takes back what an earlier one filled.
        const wanted = options[name] ?? (filledBefore[name] !== undefined && current === filledBefore[name] ? field.defaultValue : undefined);

        if (wanted !== undefined && wanted !== current) {
            filled[name] = wanted;
        }
    }

    return Object.keys(filled).length > 0 ? filled : undefined;
}

/**
 * A new tile's title from what its source reads (driver-setup DS-10): while the title is still its
 * type's (`defaultTitle`, "Value") or what an earlier source named it, the driver's name for the
 * reading ("Sensor Voltage"); undefined to leave it.
 */
export function titleFromSource(current: string | undefined, defaultTitle: string, namedBefore: string | undefined, label: string | undefined) : string | undefined {
    const isUntouched = current === undefined || current === '' || current === defaultTitle || (namedBefore !== undefined && current === namedBefore);
    const name = label?.trim();

    return isUntouched && name && name !== current ? name : undefined;
}
