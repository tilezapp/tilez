import { describeValue, kindOfValue, type Choice } from '@tilez/driver-sdk';

// The part of JSONPath (RFC 9535) that names one value of an answer (docs/specs/http-api-driver.md
// HA-10, HA-11): names, places in a list, and the item with a given field. Written here because it
// is small, and several libraries need `eval`, which a driver's Worker does not have.
//
// `$.rooms[?@.name == 'Kitchen'].temperature`

type Literal = string | number | boolean;

export type PathStep =
    | { readonly kind: 'name'; readonly name: string }
    | { readonly kind: 'index'; readonly index: number }
    /** The first item whose field (a path of names) is the value. */
    | { readonly kind: 'item'; readonly field: readonly string[]; readonly value: Literal };

export type PathResult = { readonly ok: true; readonly steps: readonly PathStep[] } | { readonly ok: false; readonly reason: string };

/** The whole answer. */
export const WHOLE = '$';
/** The most values listed, and the most items of one list (HA-10). */
const MAX_LISTED = 500;
const MAX_ITEMS = 20;
const PLAIN_NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
/** `.name`; a dash is taken too, which the standard wants in quotes. */
const DOT_NAME = /^\.([\p{L}_][\p{L}\p{N}_-]*)/u;
const QUOTED = /^\[\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*\]/;
const INDEX = /^\[\s*(-?\d+)\s*\]/;
/** `[?@.name == 'Kitchen']`, also in the older form with brackets around it. */
const ITEM = /^\[\s*\?\s*\(?\s*@((?:\.[\p{L}_][\p{L}\p{N}_-]*)+)\s*==\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false)\s*\)?\s*\]/u;
/** A number written as text; not a code such as 007. */
const NUMBER_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const unquoted = (text: string) : string => text.slice(1, -1).replace(/\\(.)/g, '$1');

const quoted = (text: string) : string => `'${text.replace(/[\\']/g, '\\$&')}'`;

function literalOf(text: string) : Literal {
    if (text.startsWith("'") || text.startsWith('"')) {
        return unquoted(text);
    }

    return text === 'true' ? true : text === 'false' ? false : Number(text);
}

/** Reads a path; one without its `$` is taken too (`current.temperature`). */
export function parsePath(text: string) : PathResult {
    const typed = text.trim();
    const steps: PathStep[] = [];
    let rest = typed.startsWith('$') ? typed.slice(1) : typed.startsWith('[') || typed.startsWith('.') ? typed : `.${typed}`;

    while (rest !== '') {
        const name = DOT_NAME.exec(rest);
        const quotedName = QUOTED.exec(rest);
        const index = INDEX.exec(rest);
        const item = ITEM.exec(rest);

        if (name) {
            steps.push({ kind: 'name', name: name[1]! });
        } else if (quotedName) {
            steps.push({ kind: 'name', name: unquoted(quotedName[1]!) });
        } else if (index) {
            steps.push({ kind: 'index', index: Number(index[1]) });
        } else if (item) {
            steps.push({ kind: 'item', field: item[1]!.slice(1).split('.'), value: literalOf(item[2]!) });
        } else {
            return { ok: false, reason: `${typed} is not a path Tilez can read, from "${rest}" on. It takes names, places in a list and one item by a field: $.rooms[0].name, $.rooms[?@.name == 'Kitchen'].temperature` };
        }

        rest = rest.slice((name ?? quotedName ?? index ?? item)![0].length);
    }

    return { ok: true, steps };
}

const fieldOf = (value: unknown, names: readonly string[]) : unknown => names.reduce<unknown>((current, name) => (isRecord(current) && Object.hasOwn(current, name) ? current[name] : undefined), value);

/** The value a path names; undefined when it is not there. */
export function valueAtPath(answer: unknown, steps: readonly PathStep[]) : unknown {
    let current = answer;

    for (const step of steps) {
        switch (step.kind) {
            case 'name':
                current = fieldOf(current, [step.name]);
                break;

            case 'index':
                current = Array.isArray(current) ? current.at(step.index) : undefined;
                break;

            case 'item':
                current = Array.isArray(current) ? current.find((item) => fieldOf(item, step.field) === step.value) : undefined;
                break;
        }
    }

    return current;
}

/** A value as tiles read it: a number written as text is a number, a list its text. */
export function shownValue(value: unknown) : unknown {
    if (typeof value === 'string' && NUMBER_TEXT.test(value.trim())) {
        return Number(value);
    }

    return Array.isArray(value) ? JSON.stringify(value) : value;
}

/** The names in a path, for a source's label: `rooms`, `Kitchen`, `temperature`. */
export function namesIn(steps: readonly PathStep[]) : string[] {
    return steps.map((step) => (step.kind === 'name' ? step.name : step.kind === 'index' ? String(step.index) : String(step.value)));
}

/** By which field a list's items are told apart: one that each has, with a value of its own. */
function keyOf(items: readonly unknown[]) : 'id' | 'name' | undefined {
    return (['id', 'name'] as const).find((key) => {
        const values = items.map((item) => fieldOf(item, [key]));

        return values.every((value) => typeof value === 'string' || typeof value === 'number') && new Set(values).size === values.length;
    });
}

const literalText = (value: unknown) : string => (typeof value === 'string' ? quoted(value) : String(value));

/** The values in an answer, each with its path, its place in words and its value now. */
export function pathChoices(answer: unknown) : Choice[] {
    const choices: Choice[] = [];

    const visit = (value: unknown, path: string, words: readonly string[]) : void => {
        if (choices.length >= MAX_LISTED) {
            return;
        }

        if (isRecord(value)) {
            for (const [name, inner] of Object.entries(value)) {
                visit(inner, `${path}${PLAIN_NAME.test(name) ? `.${name}` : `[${quoted(name)}]`}`, [...words, name]);
            }

            return;
        }

        if (Array.isArray(value)) {
            const key = value.length > 0 ? keyOf(value) : undefined;

            for (const [index, item] of value.slice(0, MAX_ITEMS).entries()) {
                const name = fieldOf(item, ['name']) ?? (key ? fieldOf(item, [key]) : undefined);
                const step = key ? `[?@.${key} == ${literalText(fieldOf(item, [key]))}]` : `[${index}]`;

                visit(item, `${path}${step}`, [...words, typeof name === 'string' || typeof name === 'number' ? String(name) : String(index + 1)]);
            }

            return;
        }

        if (words.length > 0) {
            const shown = shownValue(value);
            const gives = kindOfValue(shown);

            choices.push({ value: path, label: words.join(' › '), detail: describeValue(shown), ...(gives ? { gives } : {}) });
        }
    };

    visit(answer, WHOLE, []);

    return choices;
}
