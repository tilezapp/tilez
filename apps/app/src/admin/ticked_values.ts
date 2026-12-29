import { activeAlternative, type Form, type FormField } from '@tilez/driver-sdk';

// Which of a driver's source form is chosen with check marks when values are logged (DL-5): the last
// field whose values the driver lists (a device's attribute), several at once, under the fields that
// lead to it.

/** The last field of a form whose values its driver lists. */
function lastListed(form: Form) : FormField | undefined {
    return form.fields.filter((field) => field.kind === 'choice' && field.isListed).at(-1);
}

const isWaitedFor = (form: Form, last: FormField) : boolean => form.fields.some((field) => field.dependsOn.includes(last.name));

/** A form without the ticked field, what waits for it, and how often it is read, which is the connection's. */
const without = (form: Form, last: FormField | undefined) : Form => ({
    fields: form.fields.filter((field) => field !== last && field.name !== 'refreshInterval' && !field.dependsOn.includes(last?.name ?? '')),
});

export interface TickedValues {
    /** The field ticked; none where values are added one at a time, by the whole form and a name. */
    readonly last: FormField | undefined;
    /** The form up to it, or whole. */
    readonly upstream: Form;
}

/**
 * The field to tick in the form as it is filled in. In a form with ways (a Homey's device or
 * variable), that of the way taken, unless other fields wait for it (InfluxDB's calculation of a
 * field): such a value takes more than a check mark.
 */
export function tickedValues(form: Form, value: Readonly<Record<string, unknown>>) : TickedValues {
    const alternatives = form.alternatives ?? [];

    if (alternatives.length === 0) {
        const last = lastListed(form);

        return { last, upstream: last ? without(form, last) : form };
    }

    const way = activeAlternative(form, value);
    const taken = way === undefined ? undefined : alternatives[way]?.form;
    const last = taken ? lastListed(taken) : undefined;

    if (!taken || !last || isWaitedFor(taken, last)) {
        return { last: undefined, upstream: form };
    }

    return {
        last,
        upstream: {
            ...without(form, undefined),
            alternatives: alternatives.map((alternative, index) => (index === way ? { ...alternative, form: without(taken, last) } : alternative)),
        },
    };
}
