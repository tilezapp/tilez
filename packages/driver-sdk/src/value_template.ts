// What a data source sends, with `{value}` where the value a tile sets goes (thermostat-tile.md
// TV-14): the body or address of an HTTP request, an MQTT message. The drivers fill it in, and the
// editor checks it.

/** Where the value goes. */
export const VALUE_PLACEHOLDER = '{value}';

export type SentValue = string | number | boolean;

/** A text in quotes, or the placeholder outside one. */
const TEXT_OR_PLACEHOLDER = /"(?:[^"\\]|\\.)*"|\{value\}/gs;
/** A number as JSON writes it. */
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
/** Starts as an object does, which a lone `{value}` does not. */
const STARTS_AS_OBJECT = /^\s*\{(?!value\})/;
/** As long as the placeholder, so that a place in the text named by a check stays the same. */
const CHECKED_WITH = 1_000_000;

export const isSentValue = (value: unknown) : value is SentValue => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

export const takesValue = (template: unknown) : boolean => typeof template === 'string' && template.includes(VALUE_PLACEHOLDER);

/** The template with the value as it is. */
export function filledText(template: string, value: SentValue) : string {
    return template.replaceAll(VALUE_PLACEHOLDER, () => String(value));
}

/**
 * JSON with the value in it: in quotes as text (`"{value}"`), else by what it is (`{value}`: 21,
 * "heat", true); a number that came as text is a number there.
 */
export function filledJson(template: string, value: SentValue) : string {
    const inQuotes = JSON.stringify(String(value)).slice(1, -1);
    const alone = typeof value === 'string' && JSON_NUMBER.test(value.trim()) ? value.trim() : JSON.stringify(value);

    return template.replace(TEXT_OR_PLACEHOLDER, (part) => (part === VALUE_PLACEHOLDER ? alone : part.replaceAll(VALUE_PLACEHOLDER, () => inQuotes)));
}

/** A JSON template as the text to check: with a number for the value. */
export const jsonToCheck = (template: string) : string => filledJson(template, CHECKED_WITH);

function isJson(text: string) : boolean {
    try {
        JSON.parse(text);

        return true;
    } catch {
        return false;
    }
}

/** What is wrong with a message for a value to go in, in words; undefined when nothing is. */
export function messageProblem(template: string) : string | undefined {
    if (!takesValue(template)) {
        return `Put ${VALUE_PLACEHOLDER} where the value goes`;
    }

    return STARTS_AS_OBJECT.test(template) && !isJson(jsonToCheck(template)) ? 'This is not valid JSON' : undefined;
}

/** A message with the value in it: as JSON where the message is JSON, else as text. */
export function filledMessage(template: string, value: SentValue) : string {
    return isJson(jsonToCheck(template)) && template.trim() !== VALUE_PLACEHOLDER ? filledJson(template, value) : filledText(template, value);
}
