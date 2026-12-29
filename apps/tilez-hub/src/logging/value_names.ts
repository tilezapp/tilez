import { growingNote, readForm, typedExample, type Choice } from '@tilez/driver-sdk';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import type { LoggedValue } from './logging_store.ts';

// A logged value's name where its tile has no title (data-logging.md DL-3): never the tile's id,
// which is made up and means nothing (the owner, 2026-11-14), but what its driver calls what it reads:
// the labels of the source's listed options, as the editor's pickers show them ("Kitchen sensor –
// Temperature"). Until the driver has answered, its options themselves ("7 – temperature").

/** An option in words: a list of objects (InfluxDB's filters) as what is in them, "room kitchen, floor 1". */
function wordsOf(option: unknown) : string {
    if (Array.isArray(option)) {
        return option.map((each: unknown) => (typeof each === 'object' && each !== null ? Object.values(each).join(' ') : String(each))).join(', ');
    }

    return typeof option === 'object' ? JSON.stringify(option) : String(option);
}

/** A name from a source's options, for a value whose driver has not named it yet. */
export function fallbackName(options: Readonly<Record<string, unknown>>) : string {
    const parts = Object.entries(options)
        .filter(([key, option]) => key !== 'id' && key !== 'refreshInterval' && option !== undefined && option !== null && option !== '')
        .map(([, option]) => wordsOf(option));

    return parts.length > 0 ? parts.join(' – ') : 'value';
}

/** Whether a value from a dashboard is named after its tile's id: as values were before 2026-11-14. */
export function isNamedAfterTileId(value: LoggedValue) : boolean {
    return value.from !== undefined && (value.name === value.from.tile || value.name === `${value.from.tile} – ${value.from.source}`);
}

/**
 * The name the driver gives a source: the labels of its listed options, in its form's order;
 * undefined when it knows none of them. `choices` asks the driver.
 */
export async function nameFromDriver(driver: string, options: Readonly<Record<string, unknown>>, choices: (parameter: string) => Promise<readonly Choice[]>) : Promise<string | undefined> {
    const manifest = Object.hasOwn(BUILT_IN_MANIFESTS, driver) ? BUILT_IN_MANIFESTS[driver as keyof typeof BUILT_IN_MANIFESTS] : undefined;

    if (!manifest) {
        return undefined;
    }

    const listed = readForm(manifest.sourceSchema).fields.filter((field) => field.kind === 'choice' && field.isListed && options[field.name] !== undefined && options[field.name] !== '');
    // A driver that listens for what there is (MQTT) may have heard nothing yet: what was typed names itself.
    const isListening = listed.some((field) => growingNote(field) !== undefined);
    const labels: string[] = [];

    for (const field of listed) {
        const chosen = String(options[field.name]);
        // One that may be typed names itself where the driver does not list it (a path in an answer).
        const typed = typedExample(field) !== undefined ? chosen : undefined;
        const label = isListening && typed !== undefined ? typed : ((await choices(field.name)).find((choice) => String(choice.value) === chosen)?.label ?? typed);

        if (label === undefined) {
            return undefined;
        }

        labels.push(label);
    }

    return labels.length > 0 ? labels.join(' – ') : undefined;
}
