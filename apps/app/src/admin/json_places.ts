import { jsonLanguage } from '@codemirror/lang-json';
import type { SyntaxNode } from '@lezer/common';

// Where in a dashboard's JSON text a problem `parseDashboard` reports is (docs/specs/server-admin.md,
// A-8), so the admin page's editor can mark it. `parseDashboard` names the place by a path, in two
// forms: the schema's (`screens.0.tiles.3.layout: …`) and the cross-references'
// (`screens[0].tiles[2] (Kitchen).dataSources.temp: …`). The path is followed through the JSON's
// syntax tree as far as it goes; a key that is not there marks the object that lacks it. Paths are
// those of the dashboard after migration, which for a file in the current version is the file.

export interface IssuePlace {
    from: number;
    to: number;
    message: string;
}

const VALUE_NODES = new Set(['Object', 'Array', 'String', 'Number', 'True', 'False', 'Null']);

/** `screens[0].tiles[2] (Kitchen).dataSources.temp: no connection …` → `['screens', 0, 'tiles', 2, 'dataSources', 'temp']`. */
function pathOf(issue: string) : (string | number)[] {
    const match = /^((?:[\w$-]+|\[\d+\]|\.| \([^)]*\))+): (.*)$/s.exec(issue);
    if (!match?.[1]) {
        return [];
    }

    // The tile's label in parentheses only says which tile it is.
    return match[1]
        .replace(/ \([^)]*\)/g, '')
        .split(/\.|(?=\[)/)
        .filter((part) => part !== '')
        .map((part) => {
            const index = /^\[(\d+)\]$/.exec(part)?.[1] ?? (/^\d+$/.test(part) ? part : undefined);

            return index === undefined ? part : Number(index);
        });
}

const valuesOf = (node: SyntaxNode) : SyntaxNode[] => {
    const values: SyntaxNode[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) {
        if (VALUE_NODES.has(child.name)) {
            values.push(child);
        }
    }

    return values;
};

function propertyOf(node: SyntaxNode, key: string, text: string) : SyntaxNode | undefined {
    for (let property = node.firstChild; property; property = property.nextSibling) {
        const name = property.name === 'Property' ? property.getChild('PropertyName') : null;
        if (!name) {
            continue;
        }

        try {
            if (JSON.parse(text.slice(name.from, name.to)) === key) {
                return valuesOf(property)[0];
            }
        } catch {
            // A name that is not valid JSON yet (while typing): not the one.
        }
    }

    return undefined;
}

/** Where each of `issues` is in `text`. A text that is not JSON gets one place: its first syntax error. */
export function placeIssues(text: string, issues: readonly string[]) : IssuePlace[] {
    const tree = jsonLanguage.parser.parse(text);
    const top = valuesOf(tree.topNode)[0];

    let syntaxError: SyntaxNode | undefined;
    tree.iterate({
        enter(node) {
            if (syntaxError) {
                return false;
            }
            if (node.type.isError) {
                syntaxError = node.node;
            }

            return undefined;
        },
    });

    return issues.map((issue) => {
        if (issue.startsWith('not JSON')) {
            const from = syntaxError?.from ?? text.length;

            return { from, to: Math.max(syntaxError?.to ?? from, from + 1), message: issue };
        }

        const path = pathOf(issue);
        let node = top;
        for (const key of path) {
            if (!node) {
                break;
            }

            const next = typeof key === 'number' && node.name === 'Array' ? valuesOf(node)[key] : node.name === 'Object' ? propertyOf(node, String(key), text) : undefined;
            if (!next) {
                // Not there: the object or the list that lacks it, by its first character.
                return { from: node.from, to: node.from + 1, message: issue };
            }

            node = next;
        }
        if (!node) {
            return { from: 0, to: Math.min(1, text.length), message: issue };
        }

        // A whole object or list would mark many lines: its first character says where it starts.
        const to = node.name === 'Object' || node.name === 'Array' ? node.from + 1 : node.to;

        return { from: node.from, to, message: issue };
    });
}
