import { useState, type ReactNode } from 'react';
import { Button, HStack, Input, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { askEmailCode, createCloudHome, deviceName, joinCloudHome, signInWithEmailCode } from '../data/casa_server.ts';
import { ChromeError } from '../ui/chrome_page.tsx';
import { DeviceSignInDialog } from './device_sign_in_dialog.tsx';

// Tilez Cloud, where it keeps the dashboards' passwords itself (docs/specs/accounts-and-storage.md
// AS-14 to AS-17): Create your home, with nothing to type; or Join your home, with the code a device of
// the home shows (Add a device), or by signing in with the home's login (a mailed code). No keys, and no
// device waiting to be let in: a device in the home has its dashboards and their passwords at once.
// An account with a second step signs in from a browser, as before ("Sign in with your phone").

type Step = 'choose' | 'join' | 'email' | 'code';

function messageOf(error: unknown) : string {
    return error instanceof Error ? error.message : String(error);
}

const linkButton = { variant: 'plain', size: 'sm', color: 'tilez.fg', px: '0' } as const;

/**
 * `onIn`: this device is in its home on Tilez Cloud now. `purpose`: come to load the home's dashboards,
 * only into a home there is (the owner, 2026-11-06: creating one loads nothing): the code of a device
 * of the home at once, or the home's login; or to keep this device's there: Create or Join. `intro`:
 * the line that says what Tilez Cloud is, left out where the page says it already (Home's card).
 */
export function CloudHomeForm({ shell, onIn, purpose = 'keep', intro = true }: { shell: Bridge; onIn: () => void; purpose?: 'load' | 'keep'; intro?: boolean }) : ReactNode {
    const [step, setStep] = useState<Step>(purpose === 'load' ? 'join' : 'choose');
    const [homeCode, setHomeCode] = useState('');
    const [email, setEmail] = useState('');
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState<'create' | 'join' | 'email' | 'code'>();
    const [error, setError] = useState<string>();
    const [needsPhone, setNeedsPhone] = useState(false);
    const [isSigningIn, setIsSigningIn] = useState(false);

    const run = async (what: 'create' | 'join' | 'email' | 'code', action: () => Promise<void>) : Promise<void> => {
        setBusy(what);
        setError(undefined);

        try {
            await action();
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(undefined);
        }
    };

    const name = async () : Promise<string> => deviceName(await shell.device.info());

    const go = (next: Step) : void => {
        setError(undefined);
        setNeedsPhone(false);
        setStep(next);
    };

    const sendCode = () : Promise<void> => run('email', async () => {
        await askEmailCode(shell, email);
        setCode('');
        setStep('code');
    });

    const signIn = () : Promise<void> => run('code', async () => {
        const answer = await signInWithEmailCode(shell, email, code, await name());

        if ('secondStep' in answer) {
            setNeedsPhone(true);
            throw new Error(answer.secondStep);
        }

        onIn();
    });

    const create = () : Promise<void> => run('create', async () => {
        await createCloudHome(shell, await name());
        onIn();
    });

    const join = () : Promise<void> => run('join', async () => {
        await joinCloudHome(shell, homeCode, await name());
        onIn();
    });

    return (
        <Stack gap="4" colorPalette="tilez" data-testid="cloud-home-form">
            {step === 'choose' ? (
                <Stack gap="3">
                    {intro ? <Text>Tilez Cloud keeps your dashboards safe, and shows them on all your devices.</Text> : null}
                    <Button loading={busy === 'create'} onClick={() => void create()}>
                        Create your home
                    </Button>
                    <Button variant="outline" onClick={() => go('join')}>
                        Join your home
                    </Button>
                    <Text fontSize="sm" color="fg.muted">Join it when another device of yours uses Tilez Cloud already.</Text>
                </Stack>
            ) : step === 'join' ? (
                <Stack gap="3" data-testid="cloud-join">
                    <Text>On a device of your home: Settings → Dashboard storage → Tilez Cloud → Add a device. Type the code it shows:</Text>
                    <HStack align="flex-start">
                        <Input size="lg" placeholder="XXXX-XXXX" value={homeCode} fontFamily="mono" fontSize="xl" letterSpacing="widest" textAlign="center" bg="blackAlpha.500" aria-label="Code" autoCapitalize="characters" autoComplete="off" onChange={(event) => setHomeCode(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && homeCode.trim() !== '' && void join()} />
                        <Button size="lg" disabled={homeCode.trim() === ''} loading={busy === 'join'} onClick={() => void join()}>
                            Join
                        </Button>
                    </HStack>
                    <Text fontSize="sm" color="fg.muted">
                        Or{' '}
                        <Button {...linkButton} onClick={() => go('email')}>
                            sign in with your e-mail
                        </Button>
                    </Text>
                    {purpose === 'keep' ? (
                        <Button {...linkButton} alignSelf="flex-start" onClick={() => go('choose')}>
                            Back
                        </Button>
                    ) : null}
                </Stack>
            ) : step === 'email' ? (
                <Stack gap="3" data-testid="cloud-email">
                    <Text>Your home's login is an e-mail address. We mail you a code.</Text>
                    <Input size="lg" bg="blackAlpha.500" type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={email} aria-label="E-mail address" onChange={(event) => setEmail(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && email.trim() !== '' && void sendCode()} />
                    <Button size="lg" disabled={email.trim() === ''} loading={busy === 'email'} onClick={() => void sendCode()}>
                        Send me a code
                    </Button>
                    <Button {...linkButton} alignSelf="flex-start" onClick={() => go('join')}>
                        Back
                    </Button>
                </Stack>
            ) : (
                <Stack gap="3" data-testid="cloud-code">
                    <Text>We mailed a code to <Text as="span" fontWeight="semibold">{email.trim()}</Text>. Type it here:</Text>
                    <HStack align="flex-start">
                        <Input size="lg" bg="blackAlpha.500" inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} fontFamily="mono" fontSize="xl" letterSpacing="widest" textAlign="center" maxLength={6} aria-label="Code from the mail" onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} onKeyDown={(event) => event.key === 'Enter' && code.length === 6 && void signIn()} />
                        <Button size="lg" disabled={code.length !== 6} loading={busy === 'code'} onClick={() => void signIn()}>
                            Sign in
                        </Button>
                    </HStack>
                    <HStack gap="4">
                        <Button {...linkButton} loading={busy === 'email'} onClick={() => void sendCode()}>
                            Send a new code
                        </Button>
                        <Button {...linkButton} onClick={() => go('email')}>
                            Another address
                        </Button>
                    </HStack>
                </Stack>
            )}
            {error ? <ChromeError text={error} /> : null}
            {needsPhone ? (
                <Button variant="outline" alignSelf="flex-start" onClick={() => setIsSigningIn(true)}>
                    Sign in with your phone
                </Button>
            ) : null}
            {isSigningIn ? (
                <DeviceSignInDialog
                    shell={shell}
                    onClose={() => setIsSigningIn(false)}
                    onSignedIn={() => {
                        setIsSigningIn(false);
                        onIn();
                    }}
                />
            ) : null}
        </Stack>
    );
}
