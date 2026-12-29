import { useState, type ReactNode } from 'react';
import { Alert, Button, Field, Input, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { setAdminPassword, type AdminState, type ServerLink } from '../data/casa_server.ts';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError } from '../ui/chrome_page.tsx';
import { MenuSection, SectionButton } from '../ui/menu_page.tsx';

// A Tilez Hub's one admin password, on its admin page (docs/specs/hub-pairing.md HP-1 to HP-5): set
// it, change it or remove it, and the warning every section shows until it is set (HP-4).

const MIN_LENGTH = 8;

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

export type PasswordChange = 'set' | 'change' | 'remove';

const TITLES: Readonly<Record<PasswordChange, string>> = {
    set: 'Set an admin password',
    change: 'Change the admin password',
    remove: 'Remove the admin password',
};

/** The current password where there is one, and a new one typed twice, but to remove it. */
export function AdminPasswordDialog({ shell, link, change, onDone, onClose }: { shell: Bridge; link: ServerLink; change: PasswordChange; onDone: () => void; onClose: () => void }) : ReactNode {
    const [current, setCurrent] = useState('');
    const [password, setPassword] = useState('');
    const [again, setAgain] = useState('');
    const [problem, setProblem] = useState<string | undefined>();
    const [isBusy, setBusy] = useState(false);
    const needsCurrent = change !== 'set';
    const isRemoving = change === 'remove';
    const isReady = (!needsCurrent || current !== '') && (isRemoving || password.length >= MIN_LENGTH);

    const submit = async () : Promise<void> => {
        if (!isRemoving && password !== again) {
            return setProblem("The passwords don't match.");
        }

        setBusy(true);

        try {
            await setAdminPassword(shell, link, needsCurrent ? current : undefined, isRemoving ? null : password);
            onDone();
        } catch (caught) {
            setProblem(messageOf(caught));
        } finally {
            setBusy(false);
        }
    };

    return (
        <ChromeDialog
            title={TITLES[change]}
            onClose={onClose}
            size="sm"
            footer={
                <>
                    <Button variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button colorPalette={isRemoving ? 'red' : 'tilez'} loading={isBusy} disabled={!isReady} onClick={() => void submit()}>
                        {isRemoving ? 'Remove' : change === 'set' ? 'Set password' : 'Change'}
                    </Button>
                </>
            }
        >
            <Stack gap="3">
                {isRemoving ? <Text>Without it, every browser that joined can open this page again.</Text> : null}
                {needsCurrent ? (
                    <Field.Root>
                        <Field.Label>Current password</Field.Label>
                        <Input type="password" autoComplete="current-password" value={current} aria-label="Current password" autoFocus onChange={(event) => setCurrent(event.target.value)} />
                    </Field.Root>
                ) : null}
                {isRemoving ? null : (
                    <>
                        <Field.Root>
                            <Field.Label>New password</Field.Label>
                            <Input type="password" autoComplete="new-password" value={password} aria-label="New password" autoFocus={!needsCurrent} onChange={(event) => setPassword(event.target.value)} />
                        </Field.Root>
                        <Field.Root>
                            <Field.Label>New password again</Field.Label>
                            <Input type="password" autoComplete="new-password" value={again} aria-label="New password again" onChange={(event) => setAgain(event.target.value)} />
                            <Field.HelperText>
                                At least {MIN_LENGTH} characters.{change === 'change' ? ' Other browsers signed in with the old one must sign in again.' : ''}
                            </Field.HelperText>
                        </Field.Root>
                    </>
                )}
                {problem ? <ChromeError text={problem} /> : null}
            </Stack>
        </ChromeDialog>
    );
}

/** On every section until the hub has an admin password (HP-4). */
export function AdminPasswordWarning({ onSet }: { onSet: () => void }) : ReactNode {
    return (
        // Above the section's title, as far from it as the section's parts are from each other (MenuSection).
        <Alert.Root status="warning" size="sm" alignItems="center" mb="6" data-admin-warning>
            <Alert.Indicator />
            <Alert.Description flex="1">
                This hub has no admin password. Anyone who uses it can open this page and change its settings.
            </Alert.Description>
            <Button size="xs" colorPalette="orange" flex="none" onClick={onSet}>
                Set a password
            </Button>
        </Alert.Root>
    );
}

/** The section: what the password does, and the buttons to set, change or remove it. */
export function AdminPasswordSection({ admin, onChange }: { admin: AdminState; onChange: (change: PasswordChange) => void }) : ReactNode {
    return (
        <MenuSection
            title="Admin password"
            description="Only those who know it can open this page and change the hub's settings. Dashboards can be shown and edited without it."
            actions={admin.hasPassword ? null : <SectionButton icon="lock" onClick={() => onChange('set')}>Set a password</SectionButton>}
        >
            {admin.hasPassword ? (
                <Stack gap="3" alignItems="flex-start">
                    <Text>
                        Set. A browser that signs in with it stays signed in for 30 days. Forgot it? It can be reset on the computer the hub runs on: the guide says how.
                    </Text>
                    <Stack direction="row" gap="2">
                        <Button size="sm" variant="outline" onClick={() => onChange('change')}>
                            Change
                        </Button>
                        <Button size="sm" variant="outline" colorPalette="red" onClick={() => onChange('remove')}>
                            Remove
                        </Button>
                    </Stack>
                </Stack>
            ) : (
                <Text color="fg.muted">None yet: every browser that joined can open this page.</Text>
            )}
        </MenuSection>
    );
}
