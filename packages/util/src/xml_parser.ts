// Minimal XML parser, ported from the legacy `xml-parser.js`; sufficient for the documents the
// Plugwise (Anna) API returns.
//
// An element that contains child elements becomes an object keyed by child tag name; an element
// without children becomes its trimmed text content. Repeated tags are collected into an array, so
// use `toArray()` when a tag may occur any number of times. Attributes are ignored.

export type XmlValue = string | XmlObject | XmlValue[];
export interface XmlObject {
    [name: string]: XmlValue;
}

interface Node {
    name: string | null;
    children: XmlObject | null;
    text: string;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
};

const ENTITY_PATTERN = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;

function decodeEntities(text: string) : string {
    if (!text.includes('&')) {
        return text;
    }

    return text.replace(ENTITY_PATTERN, (match, entity: string) => {
        if (entity[0] !== '#') {
            return NAMED_ENTITIES[entity] ?? match;
        }

        const codePoint = entity[1] === 'x' || entity[1] === 'X'
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10);
        if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
            return match;
        }

        return String.fromCodePoint(codePoint);
    });
}

function isNameEnd(char: string | undefined) : boolean {
    return char === '>' || char === '/' || char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

function readName(xml: string, start: number) : string {
    let end = start;
    while (end < xml.length && !isNameEnd(xml[end])) {
        end++;
    }

    return xml.slice(start, end);
}

/** The '>' that closes a tag, ignoring any inside quoted attribute values; -1 if never closed. */
function findTagEnd(xml: string, start: number) : number {
    let quote: string | null = null;
    for (let i = start; i < xml.length; i++) {
        const char = xml[i];
        if (quote) {
            if (char === quote) {
                quote = null;
            }
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (char === '>') {
            return i;
        }
    }

    return -1;
}

/** Skips <!DOCTYPE ...> and friends, including an internal subset in brackets. */
function findDeclarationEnd(xml: string, start: number) : number {
    let depth = 0;
    let quote: string | null = null;
    for (let i = start; i < xml.length; i++) {
        const char = xml[i];
        if (quote) {
            if (char === quote) {
                quote = null;
            }
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (char === '[') {
            depth++;
        } else if (char === ']') {
            depth--;
        } else if (char === '>' && depth <= 0) {
            return i;
        }
    }

    return -1;
}

function addChild(parent: Node, name: string, value: XmlValue) : void {
    // A null prototype keeps tag names such as "constructor" from colliding with inherited properties.
    parent.children ??= Object.create(null) as XmlObject;

    const existing = parent.children[name];
    if (existing === undefined) {
        parent.children[name] = value;
    } else if (Array.isArray(existing)) {
        existing.push(value);
    } else {
        parent.children[name] = [existing, value];
    }
}

/** An element holding child elements discards its (whitespace) text content. */
function finalize(node: Node) : XmlValue {
    return node.children === null ? node.text.trim() : node.children;
}

function closeNode(stack: Node[]) : void {
    const node = stack.pop();
    const parent = stack.at(-1);
    if (node && parent && node.name !== null) {
        addChild(parent, node.name, finalize(node));
    }
}

export function parseXml(xml: string) : XmlObject {
    const root: Node = { name: null, children: null, text: '' };
    const stack: Node[] = [root];
    // Skip a byte order mark, which is not part of the markup.
    let position = xml.charCodeAt(0) === 0xfeff ? 1 : 0;

    while (position < xml.length) {
        const tagStart = xml.indexOf('<', position);
        const current = stack.at(-1) ?? root;

        if (tagStart === -1) {
            current.text += decodeEntities(xml.slice(position));
            break;
        }
        if (tagStart > position) {
            current.text += decodeEntities(xml.slice(position, tagStart));
        }

        if (xml.startsWith('<!--', tagStart)) {
            const end = xml.indexOf('-->', tagStart + 4);
            position = end === -1 ? xml.length : end + 3;
            continue;
        }
        if (xml.startsWith('<![CDATA[', tagStart)) {
            const end = xml.indexOf(']]>', tagStart + 9);
            // CDATA content is literal, so it is not entity decoded.
            current.text += xml.slice(tagStart + 9, end === -1 ? xml.length : end);
            position = end === -1 ? xml.length : end + 3;
            continue;
        }
        if (xml.startsWith('<?', tagStart)) {
            const end = xml.indexOf('?>', tagStart + 2);
            position = end === -1 ? xml.length : end + 2;
            continue;
        }
        if (xml.startsWith('<!', tagStart)) {
            const end = findDeclarationEnd(xml, tagStart + 2);
            position = end === -1 ? xml.length : end + 1;
            continue;
        }
        if (xml.startsWith('</', tagStart)) {
            const name = readName(xml, tagStart + 2);
            const end = findTagEnd(xml, tagStart + 2);
            position = end === -1 ? xml.length : end + 1;
            // Close the innermost matching element, tolerating stray or unclosed tags rather than
            // rejecting the whole document.
            const depth = stack.findLastIndex((node) => node.name === name);
            if (depth > 0) {
                while (stack.length > depth) {
                    closeNode(stack);
                }
            }
            continue;
        }

        const name = readName(xml, tagStart + 1);
        const end = findTagEnd(xml, tagStart + 1);
        if (end === -1) {
            break;
        }

        position = end + 1;
        if (name === '') {
            continue;
        }

        const selfClosing = xml.slice(tagStart + 1 + name.length, end).trimEnd().endsWith('/');
        if (selfClosing) {
            addChild(current, name, '');
        } else {
            stack.push({ name, children: null, text: '' });
        }
    }

    // Close anything the document left open.
    while (stack.length > 1) {
        closeNode(stack);
    }

    // Text outside any element is not markup, so the result is always an object.
    return root.children ?? (Object.create(null) as XmlObject);
}

/** A tag that occurs once yields a single value and one that repeats an array; this gives a list. */
export function toArray<T>(value: T | T[] | null | undefined) : T[] {
    if (value === null || value === undefined) {
        return [];
    }

    return Array.isArray(value) ? value : [value];
}
