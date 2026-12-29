import { useEffect, useImperativeHandle, useRef, type ReactNode, type Ref } from 'react';
import { json } from '@codemirror/lang-json';
import { lintGutter, linter, type Diagnostic } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import { basicSetup } from 'codemirror';
import { parseDashboard } from '@tilez/model';
import { placeIssues, type IssuePlace } from './json_places.ts';

// A dashboard's JSON in CodeMirror (docs/specs/server-admin.md, A-7, QA-2), checked as it is typed
// with the same rules the app and the server use (A-8): each problem is marked where it is.

export interface JsonEditorHandle {
    /** Replaces the whole text (after a reload from the server). */
    setText(text: string) : void;
    /** Puts the cursor at `position` and scrolls it into view. */
    reveal(position: number) : void;
}

export interface JsonEditorProps {
    initialText: string;
    onChange: (text: string) => void;
    ref?: Ref<JsonEditorHandle>;
    /** The problems of a text, where they are; a whole dashboard's when left out (A-8). A tile's JSON has its own (tile-json.md TJ-3). */
    check?: (text: string) => readonly IssuePlace[];
    /** Long lines wrap rather than scroll sideways (a tile's JSON on a phone, TJ-6). */
    wraps?: boolean;
}

/** A whole dashboard's problems, by the rules the app and the server use (A-8). */
function dashboardProblems(text: string) : readonly IssuePlace[] {
    const parsed = parseDashboard(text);

    return parsed.ok ? [] : placeIssues(text, parsed.issues);
}

/** The problems `check` finds, marked in the text as it is typed. */
const problemsLinter = (check: (text: string) => readonly IssuePlace[]) => linter(
    (view) : Diagnostic[] => {
        const text = view.state.doc.toString();

        return check(text).map((place) => ({ from: Math.min(place.from, text.length), to: Math.min(place.to, text.length), severity: 'error', message: place.message }));
    },
    { delay: 400 },
);

const FILL = EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { fontFamily: 'ui-monospace, Menlo, Consolas, monospace' } });

export function JsonEditor({ initialText, onChange, ref, check = dashboardProblems, wraps = false }: JsonEditorProps) : ReactNode {
    const host = useRef<HTMLDivElement>(null);
    const view = useRef<EditorView | null>(null);
    const changed = useRef(onChange);
    changed.current = onChange;

    useEffect(() => {
        if (!host.current) {
            return;
        }

        const editor = new EditorView({
            doc: initialText,
            parent: host.current,
            extensions: [
                basicSetup,
                json(),
                oneDark,
                FILL,
                lintGutter(),
                problemsLinter(check),
                ...(wraps ? [EditorView.lineWrapping] : []),
                EditorView.updateListener.of((update) => {
                    if (update.docChanged) {
                        changed.current(update.state.doc.toString());
                    }
                }),
            ],
        });
        view.current = editor;

        return () => {
            editor.destroy();
            view.current = null;
        };
        // The editor keeps its own text after the first; setText replaces it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useImperativeHandle(ref, () => ({
        setText(text) {
            const editor = view.current;
            editor?.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
        },
        reveal(position) {
            const editor = view.current;
            if (!editor) {
                return;
            }

            const at = Math.min(position, editor.state.doc.length);
            editor.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) });
            editor.focus();
        },
    }));

    return <div ref={host} style={{ height: '100%', overflow: 'hidden' }} />;
}
