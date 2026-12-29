import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Box, Button, HStack, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { Dashboard, TileOrigin } from '@tilez/model';
import { JsonEditor, type JsonEditorHandle } from '../admin/json_editor.tsx';
import { readCachedDashboardText } from '../data/dashboard.ts';
import { ChromeError } from '../ui/chrome_page.tsx';
import { checkTileText, tileInFile, tileText, type TileCheck, type TileInFile } from './tile_json.ts';

// A tile's JSON, edited in a screen of the tile dialog (tile-json.md TJ-1 to TJ-6): the admin page's
// editor, checking the tile as it is typed, and Apply, which takes it into the working copy. Loaded
// only when it opens: it carries CodeMirror.

/** How long typing must pause before the problems under the editor follow the text. */
const SETTLE_MS = 400;

const lineOf = (text: string, position: number) : number => text.slice(0, position).split('\n').length;

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

export interface TileJsonScreenProps {
    shell: Bridge;
    dashboard: Dashboard;
    origins: ReadonlyMap<string, TileOrigin>;
    tileId: string;
    /** Whether what is typed differs from the tile: leaving then asks first. */
    onDirty: (isDirty: boolean) => void;
    onApply: (json: Readonly<Record<string, unknown>>) => void;
}

export function TileJsonScreen({ shell, dashboard, origins, tileId, onDirty, onApply }: TileJsonScreenProps) : ReactNode {
    const [at, setAt] = useState<TileInFile>();
    const [loadError, setLoadError] = useState<string>();

    // The tile as Save would write it, read once when the screen opens.
    useEffect(() => {
        let isCurrent = true;

        const load = async () : Promise<void> => {
            const stored = await readCachedDashboardText(shell);

            if (stored === undefined) {
                throw new Error('There is no stored dashboard to read the tile from.');
            }

            const found = tileInFile(stored, dashboard, origins, tileId);

            if (!found) {
                throw new Error('The tile is not in the dashboard.');
            }

            if (isCurrent) {
                setAt(found);
            }
        };
        load().catch((error: unknown) => isCurrent && setLoadError(messageOf(error)));

        return () => {
            isCurrent = false;
        };
        // Read once: the screen edits the tile as it was when it opened.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (loadError) {
        return <ChromeError text={`The tile's JSON cannot be shown: ${loadError}`} />;
    }

    if (!at) {
        return (
            <HStack gap="2" color="fg.muted">
                <Spinner size="sm" />
                <Text>Reading the tile…</Text>
            </HStack>
        );
    }

    return <TileJsonEditor at={at} onDirty={onDirty} onApply={onApply} />;
}

function TileJsonEditor({ at, onDirty, onApply }: { at: TileInFile; onDirty: (isDirty: boolean) => void; onApply: (json: Readonly<Record<string, unknown>>) => void }) : ReactNode {
    const initial = useMemo(() => tileText(at), [at]);
    const [text, setText] = useState(initial);
    const [checked, setChecked] = useState<TileCheck>(() => checkTileText(initial, at));
    const editor = useRef<JsonEditorHandle>(null);
    const check = useMemo(() => (typed: string) => {
        const result = checkTileText(typed, at);

        return result.ok ? [] : result.problems;
    }, [at]);

    // The problems under the editor follow the text once typing pauses.
    useEffect(() => {
        const timer = setTimeout(() => setChecked(checkTileText(text, at)), SETTLE_MS);

        return () => clearTimeout(timer);
    }, [text, at]);

    useEffect(() => {
        onDirty(text !== initial);
    }, [text, initial, onDirty]);

    return (
        <Stack gap="3">
            <Text fontSize="sm" color="fg.muted" px="1">
                The tile as it is saved. Apply uses your changes; Save keeps them, like any other change. The tile&apos;s id can&apos;t be changed.
            </Text>
            <Box height="60vh" minH="18rem" borderRadius="md" overflow="hidden" borderWidth="1px" borderColor="border">
                <JsonEditor ref={editor} initialText={initial} onChange={setText} check={check} wraps />
            </Box>
            {!checked.ok && checked.problems.length > 0 ? (
                <Stack gap="1" px="1" role="alert">
                    {checked.problems.map((problem, index) => (
                        <Text key={index} fontSize="sm" cursor="pointer" color="fg.error" _hover={{ textDecoration: 'underline' }} onClick={() => editor.current?.reveal(problem.from)}>
                            Line {lineOf(text, problem.from)}: {problem.message}
                        </Text>
                    ))}
                </Stack>
            ) : null}
            <HStack justify="flex-end">
                <Button
                    colorPalette="tilez"
                    // Checked again on the press: the problems shown may be a moment behind the text.
                    disabled={text === initial || !checked.ok}
                    onClick={() => {
                        const result = checkTileText(text, at);

                        if (result.ok) {
                            onApply(result.json);
                        }
                    }}
                >
                    Apply
                </Button>
            </HStack>
        </Stack>
    );
}
