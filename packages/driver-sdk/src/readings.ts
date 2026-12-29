import type { DataSource, Reading } from './driver.ts';

function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The readings a source asks for, as the legacy `DataProvider.getData` chose them: `tag` with
 * `tagValue` keeps the readings with that tag; `attribute` replaces each reading's value by that
 * field of it. A source with neither gets every reading.
 */
export function selectReadings(readings: readonly Reading[], source: DataSource) : Reading[] {
    const attribute = typeof source.attribute === 'string' && source.attribute !== '' ? source.attribute : undefined;
    const tag = typeof source.tag === 'string' && source.tag !== '' ? source.tag : undefined;
    const tagValue = source.tagValue === undefined || source.tagValue === null || source.tagValue === '' ? undefined : String(source.tagValue);
    const byTag = tag !== undefined && tagValue !== undefined;

    if (!byTag && attribute === undefined) {
        return [...readings];
    }

    const selected: Reading[] = [];
    for (const reading of readings) {
        if (byTag && reading.tags?.[tag] !== tagValue) {
            continue;
        }
        if (attribute === undefined) {
            selected.push(reading);
            continue;
        }
        if (isRecord(reading.value)) {
            selected.push({ ...reading, value: reading.value[attribute] });
        }
    }

    return selected;
}
