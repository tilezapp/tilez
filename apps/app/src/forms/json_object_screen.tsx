import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Box, Stack, Text } from '@chakra-ui/react';
import { isPlainObject } from '@tilez/util';
import { JsonEditor } from '../admin/json_editor.tsx';
import { placeIssues, type IssuePlace } from '../admin/json_places.ts';

// The screen of a field that is any object, edited as JSON (graph-tile.md GR-15): the admin page's
// editor, which marks a text that is not JSON, or not an object, as it is typed. Loaded only when it
// opens: it carries CodeMirror.

/** How long typing must pause before the problems under the editor follow the text. */
const SETTLE_MS = 400;

/** What is wrong with a field's JSON text, where it is; none for an object, or for nothing typed. */
export function jsonObjectProblems(text: string) : IssuePlace[] {
    if (text.trim() === '') {
        return [];
    }

    let parsed: unknown;

    try {
        parsed = JSON.parse(text);
    } catch (error) {
        return placeIssues(text, [`not JSON: ${error instanceof Error ? error.message : String(error)}`]);
    }

    if (!isPlainObject(parsed)) {
        const start = text.length - text.trimStart().length;

        return [{ from: start, to: start + 1, message: 'Write it between { and }.' }];
    }

    return [];
}

export function JsonObjectScreen({ detail, initialText, onChange }: { detail: string | undefined; initialText: string; onChange: (text: string) => void }) : ReactNode {
    const [text, setText] = useState(initialText);
    const [problems, setProblems] = useState(() => jsonObjectProblems(initialText));
    const check = useMemo(() => jsonObjectProblems, []);

    useEffect(() => {
        const timer = setTimeout(() => setProblems(jsonObjectProblems(text)), SETTLE_MS);

        return () => clearTimeout(timer);
    }, [text]);

    return (
        <Stack gap="3">
            {detail ? (
                <Text fontSize="sm" color="fg.muted" px="1">
                    {detail}
                </Text>
            ) : null}
            <Box height="50vh" minH="14rem" borderRadius="md" overflow="hidden" borderWidth="1px" borderColor="border">
                <JsonEditor
                    initialText={initialText}
                    onChange={(typed) => {
                        setText(typed);
                        onChange(typed);
                    }}
                    check={check}
                    wraps
                />
            </Box>
            {problems.length > 0 ? (
                <Stack gap="1" px="1" role="alert">
                    {problems.map((problem, index) => (
                        <Text key={index} fontSize="sm" color="fg.error">
                            {problem.message}
                        </Text>
                    ))}
                </Stack>
            ) : null}
        </Stack>
    );
}
