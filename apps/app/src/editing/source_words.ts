import { useContext, useEffect, useSyncExternalStore } from 'react';
import type { DriverCatalog } from '@tilez/driver-host';
import { fieldsInPlay, readForm, summarize, withFixedValues, type Form } from '@tilez/driver-sdk';
import type { Connection, DataSource } from '@tilez/model';
import { LiveDataContext, type LiveData } from '../data/live_data.ts';

// A data source in words (editor-usability.md EU-30): what its driver calls it (driver-setup DS-10),
// else the labels of the choices made, as its screen shows them ("Weather station · Temperature").
// The dashboard's own connections are asked, through the live data's links to them, once per
// source; until they answer, or where they cannot, the editor shows the source as the file has it.

/** What a source's driver is asked through: the live data's `describe` and `ask`. */
export type SourceAsker = Pick<LiveData, 'describe' | 'ask'>;

/** The words found so far, by source; null where its driver gives none. */
const known = new Map<string, string | null>();
/** By source, the asker it is being asked through now: a new live data's questions go ahead of an old one's. */
const asking = new Map<string, SourceAsker>();
const listeners = new Set<() => void>();
let version = 0;
const forms = new WeakMap<object, Form>();

const keyOf = (source: DataSource) : string => JSON.stringify([source.connection, source.params]);

function subscribe(listener: () => void) : () => void {
    listeners.add(listener);

    return () => {
        listeners.delete(listener);
    };
}

const versionNow = () : number => version;

/** A driver's form for its sources, read once. */
function formOf(sourceSchema: Readonly<Record<string, unknown>> | undefined) : Form {
    if (!sourceSchema) {
        return readForm(sourceSchema);
    }

    let form = forms.get(sourceSchema);

    if (!form) {
        form = readForm(sourceSchema);
        forms.set(sourceSchema, form);
    }

    return form;
}

/** A source's words where its driver gave them; undefined while they are not known, or where it gives none. */
export function knownSourceWords(source: DataSource) : string | undefined {
    return known.get(keyOf(source)) ?? undefined;
}

/**
 * A source's words from its driver: its own name for the source, else the labels of the source's
 * listed choices and what is in its lists (InfluxDB's filters), in the form's order; null where it
 * gives neither.
 */
export async function sourceWordsOf(source: DataSource, asker: SourceAsker, form: Form) : Promise<string | null> {
    const description = await asker.describe({ connection: source.connection, source: { id: `words ${keyOf(source)}`, ...source.params } });

    if (description.label) {
        return description.label;
    }

    const labels: string[] = [];

    for (const field of fieldsInPlay(form, source.params)) {
        const value = source.params[field.name];

        if (field.kind === 'list' && Array.isArray(value)) {
            labels.push(...value.map((item) => summarize(field.item, item)).filter((words) => words !== ''));
            continue;
        }

        if (field.kind !== 'choice' || !field.isListed || value === undefined) {
            continue;
        }

        const choices = await asker.ask(source.connection, { kind: 'choices', parameter: field.name, chosen: withFixedValues(form, source.params), path: [field.name] });
        const label = choices.find((choice) => choice.value === String(value))?.label;

        if (label) {
            labels.push(label);
        }
    }

    return labels.length > 0 ? labels.join(' · ') : null;
}

/**
 * Asks once for a source's words. A new source in edit mode starts a new live data, and the old one
 * stops while its questions are under way: asked through the new one, a source is asked again, and
 * where its driver does not answer, it is asked again the next time it is drawn.
 */
export function askSourceWords(source: DataSource, asker: SourceAsker, form: Form) : void {
    const key = keyOf(source);

    if (known.has(key) || asking.get(key) === asker) {
        return;
    }

    asking.set(key, asker);
    void sourceWordsOf(source, asker, form)
        .then(
            (words) => {
                known.set(key, words);
                version++;

                for (const listener of listeners) {
                    listener();
                }
            },
            // Not answered: the file's words stay until it is asked again.
            () => {},
        )
        .finally(() => {
            if (asking.get(key) === asker) {
                asking.delete(key);
            }
        });
}

/**
 * Asks for the words of these sources where they are not known yet; the component is drawn again
 * when words come, to show them (`knownSourceWords`).
 */
export function useSourceWords(sources: readonly (DataSource | undefined)[], catalog: DriverCatalog | undefined, connections: Readonly<Record<string, Connection>>) : void {
    const live = useContext(LiveDataContext);
    const key = JSON.stringify(sources.map((source) => (source ? keyOf(source) : null)));

    useSyncExternalStore(subscribe, versionNow);

    useEffect(() => {
        if (!live || !catalog) {
            return;
        }

        for (const source of sources) {
            const resolved = source ? catalog.resolve(connections[source.connection]?.driver ?? '') : undefined;

            if (source && resolved?.ok) {
                askSourceWords(source, live, formOf(resolved.manifest.sourceSchema));
            }
        }
        // Asked again for other sources (their key), a new live data or catalog; not for each new array.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, live, catalog]);
}
