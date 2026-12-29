import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge, Box, Button, Heading, HStack, Link, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { parseDashboard, type Dashboard } from '@tilez/model';
import { readServerDashboard, writeServerDashboard, type ServerLink, type WriteCondition } from '../data/casa_server.ts';
import { toaster } from '../ui/chakra.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { DashboardPreview } from './dashboard_preview.tsx';
import { JsonEditor, type JsonEditorHandle } from './json_editor.tsx';
import { placeIssues, type IssuePlace } from './json_places.ts';
import { followRoute, navigate, routeHref } from '../ui/route.ts';

// A stored dashboard's JSON, edited on the admin page (docs/specs/server-admin.md, A-7 to A-11):
// CodeMirror on one side, the preview on the other (below it on a narrow screen), the problems
// under the editor. Saved with the version it was read at, so a change made meanwhile on another
// device is not lost unseen (S-5).

/** How long typing must pause before the problems and the preview follow the text. */
const SETTLE_MS = 400;

interface Loaded {
    text: string;
    version: string;
}

interface Check {
    /** The last text that was a valid dashboard; the preview shows it. */
    lastValid: Dashboard | undefined;
    problems: IssuePlace[];
}

function check(text: string, lastValid: Dashboard | undefined) : Check {
    const parsed = parseDashboard(text);

    return parsed.ok ? { lastValid: parsed.dashboard, problems: [] } : { lastValid, problems: placeIssues(text, parsed.issues) };
}

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

const lineOf = (text: string, position: number) : number => text.slice(0, position).split('\n').length;

export function DashboardJsonPage({ shell, link, name }: { shell: Bridge; link: ServerLink; name: string }) : ReactNode {
    const [loaded, setLoaded] = useState<Loaded | undefined>();
    const [loadError, setLoadError] = useState<string | undefined>();
    const [text, setText] = useState('');
    const [checked, setChecked] = useState<Check>({ lastValid: undefined, problems: [] });
    const [busy, setBusy] = useState(false);
    const [conflict, setConflict] = useState<'changed' | 'deleted' | undefined>();
    const [askingToLeave, setAskingToLeave] = useState(false);
    const editor = useRef<JsonEditorHandle>(null);

    const hasChanges = loaded !== undefined && text !== loaded.text;

    const load = async (replaceText: boolean) : Promise<void> => {
        try {
            const read = await readServerDashboard(shell, link, name);
            setLoaded(read);
            setText(read.text);
            setChecked(check(read.text, undefined));
            setLoadError(undefined);
            if (replaceText) {
                editor.current?.setText(read.text);
            }
        } catch (error) {
            setLoadError(messageOf(error));
        }
    };

    useEffect(() => {
        void load(false);
        // Loaded once per dashboard; the page is keyed by its name.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The problems and the preview follow the text once typing pauses.
    useEffect(() => {
        if (!loaded) {
            return;
        }

        const timer = setTimeout(() => setChecked((previous) => check(text, previous.lastValid)), SETTLE_MS);

        return () => clearTimeout(timer);
    }, [text, loaded]);

    // Closing the tab or reloading with unsaved changes asks first.
    useEffect(() => {
        if (!hasChanges) {
            return;
        }

        const warn = (event: BeforeUnloadEvent) : void => event.preventDefault();
        window.addEventListener('beforeunload', warn);

        return () => window.removeEventListener('beforeunload', warn);
    }, [hasChanges]);

    const save = async (condition: WriteCondition) : Promise<void> => {
        const parsed = parseDashboard(text);
        if (!parsed.ok) {
            setChecked((previous) => check(text, previous.lastValid));
            toaster.create({ description: 'Not saved: the dashboard has problems (listed under the editor).', type: 'error' });

            return;
        }

        setBusy(true);
        try {
            const result = await writeServerDashboard(shell, link, name, text, condition);
            if (!result.ok) {
                setConflict(result.current === undefined ? 'deleted' : 'changed');

                return;
            }

            setLoaded({ text, version: result.version });
            setConflict(undefined);
            toaster.create({ description: `Saved "${name}" on the hub. Browsers and apps that show it get it when they reload it.`, type: 'success' });
        } catch (error) {
            toaster.create({ description: messageOf(error), type: 'error' });
        } finally {
            setBusy(false);
        }
    };

    if (loadError && !loaded) {
        return (
            <Stack className="chrome" gap="4" p={{ base: '4', md: '6' }} height="100%" boxSizing="border-box" bg="bg" color="fg">
                <Link href={routeHref('/admin/dashboards')} onClick={(event) => followRoute(event, '/admin/dashboards')} colorPalette="tilez" alignSelf="flex-start">
                    ← Dashboards
                </Link>
                <ChromeError text={loadError} />
            </Stack>
        );
    }
    if (!loaded) {
        return (
            <Box className="chrome" height="100%" bg="bg" p="6">
                <Spinner />
            </Box>
        );
    }

    return (
        <Stack className="chrome" gap="3" p={{ base: '3', md: '4' }} height="100%" boxSizing="border-box" bg="bg" color="fg" overflowY={{ base: 'auto', lg: 'hidden' }}>
            <HStack gap="3" flexWrap="wrap">
                <Button variant="ghost" size="sm" onClick={() => (hasChanges ? setAskingToLeave(true) : navigate('/admin/dashboards'))}>
                    ← Dashboards
                </Button>
                <Heading size="lg" flex="1" minW="0" truncate>
                    {name}
                </Heading>
                {hasChanges ? <Badge colorPalette="orange">Not saved</Badge> : null}
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void load(true)}>
                    Reload
                </Button>
                <Button size="sm" colorPalette="tilez" disabled={!hasChanges || checked.problems.length > 0} loading={busy} onClick={() => void save({ version: loaded.version })}>
                    Save
                </Button>
            </HStack>
            <ChromeNote status="warning" text="This holds the dashboard's passwords, keys and camera addresses. Don't share it." />
            <Stack direction={{ base: 'column', lg: 'row' }} gap="3" flex="1" minH="0">
                <Stack gap="2" flex="1" minW="0" minH={{ base: '60vh', lg: '0' }}>
                    <Box flex="1" minH="0" borderWidth="1px" borderRadius="md" overflow="hidden">
                        <JsonEditor ref={editor} initialText={loaded.text} onChange={setText} />
                    </Box>
                    {checked.problems.length > 0 ? (
                        <Box maxH="30%" overflowY="auto" fontSize="sm" borderWidth="1px" borderColor="border.error" borderRadius="md" p="2">
                            {checked.problems.map((problem, index) => (
                                <Text key={index} cursor="pointer" color="fg.error" _hover={{ textDecoration: 'underline' }} onClick={() => editor.current?.reveal(problem.from)}>
                                    Line {lineOf(text, problem.from)}: {problem.message}
                                </Text>
                            ))}
                        </Box>
                    ) : (
                        <Text fontSize="sm" color="fg.muted">
                            No problems.
                        </Text>
                    )}
                </Stack>
                <Stack gap="2" flex="1" minW="0" minH={{ base: '60vh', lg: '0' }}>
                    <Text fontSize="sm" color="fg.muted">
                        Preview, without live values{checked.problems.length > 0 && checked.lastValid ? ': the last version without problems' : ''}
                    </Text>
                    {checked.lastValid ? <DashboardPreview dashboard={checked.lastValid} /> : <Text color="fg.muted">Nothing to show until the dashboard has no problems.</Text>}
                </Stack>
            </Stack>
            {conflict ? (
                <ChromeDialog
                    title={conflict === 'deleted' ? 'Deleted on the hub' : 'Changed on the hub'}
                    onClose={() => setConflict(undefined)}
                    isQuestion
                    footer={
                        <>
                            <Button variant="outline" onClick={() => setConflict(undefined)}>
                                Keep editing
                            </Button>
                            <Button variant="outline" disabled={conflict === 'deleted'} onClick={() => void load(true).then(() => setConflict(undefined))}>
                                Reload, lose my edits
                            </Button>
                            <Button colorPalette="red" onClick={() => void save('overwrite')}>
                                {conflict === 'deleted' ? 'Save it again' : 'Overwrite'}
                            </Button>
                        </>
                    }
                >
                    <Text>
                        {conflict === 'deleted'
                            ? `"${name}" was deleted on the hub since you opened it.`
                            : `"${name}" was changed on the hub (in another browser or app, or in another tab) since you opened it.`}
                    </Text>
                </ChromeDialog>
            ) : null}
            {askingToLeave ? (
                <ConfirmDialog
                    title="Not saved"
                    message="Leave without saving? Your changes to the JSON are lost."
                    confirm="Leave"
                    cancel="Stay"
                    onConfirm={() => {
                        setAskingToLeave(false);
                        navigate('/admin/dashboards');
                    }}
                    onCancel={() => setAskingToLeave(false)}
                />
            ) : null}
        </Stack>
    );
}
