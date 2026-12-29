import { useEffect, useState, type ReactNode } from 'react';
import { Button, HStack, Input, Spinner, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { addHomeLogin, askLoginCode, casaCloudUrl, deleteCloudSpace, deviceName, leaveCloudHome, makeDeviceCode, readHomeDevices, removeHomeDevice, signInWithEmailCode, type HomeDevices, type ServerLink } from '../data/casa_server.ts';
import { settleNewDashboardPlace } from '../data/stores.ts';
import { toaster } from '../ui/chakra.tsx';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { SettingsGroup, SettingsRow } from './settings_ui.tsx';

// Settings → "Tilez Cloud" where Tilez Cloud keeps the dashboards' passwords (docs/specs/
// accounts-and-storage.md AS-16, AS-18 to AS-21): the home's devices, each but this one with Remove;
// Add a device, a code that works once for 10 minutes; the home's login, or Add a login (an address and
// its mailed code); Leave this home; Delete this home. No keys, no codes to keep (AS-19).

function messageOf(error: unknown) : string {
    return error instanceof Error ? error.message : String(error);
}

const linkButton = { variant: 'plain', size: 'sm', color: 'tilez.fg', px: '0' } as const;

type Asking = { kind: 'remove'; id: string; name: string } | { kind: 'leave' } | { kind: 'delete' };

type LoginStep = { step: 'email' } | { step: 'code' } | { step: 'taken' };

/** This device out of Tilez Cloud: new dashboards go where the others are now (AS-10), and it is said, as Dashboard storage stops showing the home. */
async function forgetCloud(shell: Bridge, said: string) : Promise<void> {
    await settleNewDashboardPlace(shell);
    toaster.create({ description: said, type: 'success' });
}

/** `onChanged`: the list of parts shows the state anew. */
export function CloudHomePart({ shell, link, onChanged }: { shell: Bridge; link: ServerLink; onChanged: () => void }) : ReactNode {
    const [home, setHome] = useState<HomeDevices>();
    const [revision, setRevision] = useState(0);
    const [loadError, setLoadError] = useState<string>();
    const [error, setError] = useState<string>();
    const [busy, setBusy] = useState<string>();
    const [deviceCode, setDeviceCode] = useState<{ code: string; expires: string }>();
    const [asking, setAsking] = useState<Asking>();
    const [login, setLogin] = useState<LoginStep>();
    const [email, setEmail] = useState('');
    const [code, setCode] = useState('');
    const [isGone, setIsGone] = useState<'left' | 'deleted' | 'moved'>();

    useEffect(() => {
        let isCurrent = true;

        readHomeDevices(shell, link).then(
            (read) => {
                if (isCurrent) {
                    setHome(read);
                    setLoadError(undefined);
                }
            },
            (caught: unknown) => isCurrent && setLoadError(messageOf(caught)),
        );

        return () => {
            isCurrent = false;
        };
    }, [shell, link, revision]);

    const refresh = () : void => {
        setRevision((value) => value + 1);
        onChanged();
    };

    const run = async (what: string, action: () => Promise<void>) : Promise<void> => {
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

    if (isGone) {
        const said = isGone === 'moved' ? 'This device is in the home of that login now.' : isGone === 'left' ? 'This device left your home on Tilez Cloud.' : 'Your home on Tilez Cloud is deleted.';

        return <ChromeNote status="success" text={said} />;
    }

    if (loadError) {
        return <ChromeError text={loadError} />;
    }

    if (!home) {
        return <Spinner m="4" />;
    }

    const others = home.devices.filter((device) => device.id !== home.self);
    const isOnlyWay = others.length === 0 && !home.hasLogin;

    const sendLoginCode = () : Promise<void> => run('login-email', async () => {
        await askLoginCode(shell, link, email);
        setCode('');
        setLogin({ step: 'code' });
    });

    const addLogin = () : Promise<void> => run('login-code', async () => {
        const answer = await addHomeLogin(shell, link, email, code);

        if ('taken' in answer) {
            setLogin({ step: 'taken' });

            return;
        }

        setLogin(undefined);
        refresh();
    });

    // QAS-3: the address's own home instead; this home stays, with its other devices.
    const signInInstead = () : Promise<void> => run('switch', async () => {
        const self = home.self;
        const answer = await signInWithEmailCode(shell, email, code, deviceName(await shell.device.info()));

        if ('secondStep' in answer) {
            throw new Error(`${answer.secondStep} Sign in on ${casaCloudUrl()} in a browser.`);
        }

        // Its new pairing is kept; the one of this home goes.
        if (self !== undefined) {
            await removeHomeDevice(shell, link, self).catch(() => undefined);
        }

        setIsGone('moved');
        onChanged();
    });

    const loginGroup = home.hasLogin ? (
        <SettingsGroup title="Login" note="Sign in with it to add a device, or to see your home in a browser.">
            <SettingsRow icon="envelope" title={home.login ?? 'Your home has a login'} detail="Your home's login" />
        </SettingsGroup>
    ) : (
        <SettingsGroup title="Add a login" note="So that you can always get back to your home, even when you lose your devices. A login is an e-mail address: no password.">
            {login === undefined ? (
                <SettingsRow icon="envelope" title="Add a login" onClick={() => setLogin({ step: 'email' })} data-testid="add-login" />
            ) : login.step === 'email' ? (
                <Stack gap="3" p="4">
                    <Input type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={email} aria-label="E-mail address" onChange={(event) => setEmail(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && email.trim() !== '' && void sendLoginCode()} />
                    <HStack>
                        <Button disabled={email.trim() === ''} loading={busy === 'login-email'} onClick={() => void sendLoginCode()}>
                            Send me a code
                        </Button>
                        <Button variant="ghost" onClick={() => setLogin(undefined)}>
                            Cancel
                        </Button>
                    </HStack>
                </Stack>
            ) : login.step === 'code' ? (
                <Stack gap="3" p="4">
                    <Text>We mailed a code to <Text as="span" fontWeight="semibold">{email.trim()}</Text>. Type it here:</Text>
                    <HStack align="flex-start">
                        <Input inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} fontFamily="mono" fontSize="lg" maxLength={6} aria-label="Code from the mail" onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} onKeyDown={(event) => event.key === 'Enter' && code.length === 6 && void addLogin()} />
                        <Button disabled={code.length !== 6} loading={busy === 'login-code'} onClick={() => void addLogin()}>
                            Add
                        </Button>
                    </HStack>
                    <HStack gap="4">
                        <Button {...linkButton} loading={busy === 'login-email'} onClick={() => void sendLoginCode()}>
                            Send a new code
                        </Button>
                        <Button {...linkButton} onClick={() => setLogin({ step: 'email' })}>
                            Another address
                        </Button>
                    </HStack>
                </Stack>
            ) : (
                <Stack gap="3" p="4" data-testid="login-taken">
                    <Text>
                        <Text as="span" fontWeight="semibold">{email.trim()}</Text> is the login of another home already. Sign in with it instead? This device then leaves this home and joins that one.
                        {isOnlyWay ? ' This is the only device of this home: nobody can get back into it then.' : ''}
                    </Text>
                    <HStack>
                        <Button loading={busy === 'switch'} onClick={() => void signInInstead()}>
                            Sign in instead
                        </Button>
                        <Button variant="ghost" onClick={() => setLogin({ step: 'email' })}>
                            Another address
                        </Button>
                    </HStack>
                </Stack>
            )}
        </SettingsGroup>
    );

    return (
        <Stack gap="6" colorPalette="tilez" data-testid="cloud-home-part">
            <SettingsGroup title="Devices in your home">
                {home.devices.map((device) => (
                    <SettingsRow
                        key={device.id}
                        icon="mobile-screen"
                        title={device.name}
                        detail={device.id === home.self ? 'This device' : `Last used ${new Date(device.lastSeen).toLocaleDateString()}`}
                        opens={false}
                        end={device.id === home.self ? undefined : (
                            <Button size="xs" variant="outline" onClick={() => setAsking({ kind: 'remove', id: device.id, name: device.name })}>
                                Remove
                            </Button>
                        )}
                    />
                ))}
            </SettingsGroup>
            <SettingsGroup
                title="Add a device"
                note={deviceCode ? 'On the other device: Load a dashboard → From the cloud, or Settings → Dashboard storage → Tilez Cloud. Type this code there.' : 'Shows a code to type on the new device. It works once, for 10 minutes.'}
            >
                {deviceCode ? (
                    <SettingsRow title={<Text as="span" fontFamily="mono" fontSize="3xl" fontWeight="semibold" letterSpacing="widest" color="tilez.fg" data-testid="device-code">{deviceCode.code}</Text>} detail={`Works once, until ${new Date(deviceCode.expires).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`} />
                ) : null}
                <SettingsRow
                    icon="plus"
                    title={deviceCode ? 'Show a new code' : 'Add a device'}
                    opens={false}
                    end={busy === 'code' ? <Spinner size="sm" /> : undefined}
                    onClick={() => void run('code', async () => setDeviceCode(await makeDeviceCode(shell, link)))}
                    data-testid="add-device"
                />
            </SettingsGroup>
            {loginGroup}
            <SettingsGroup>
                <SettingsRow icon="right-from-bracket" title="Leave this home" opens={false} onClick={() => setAsking({ kind: 'leave' })} />
                <SettingsRow icon="trash" title="Delete this home" opens={false} color="#f87171" onClick={() => setAsking({ kind: 'delete' })} />
            </SettingsGroup>
            {error ? <ChromeError text={error} /> : null}
            {asking?.kind === 'remove' ? (
                <ConfirmDialog
                    title={`Remove "${asking.name}"?`}
                    message="It can no longer open your home's dashboards. To use it again, add it with a code."
                    confirm="Remove"
                    cancel="Keep it"
                    onConfirm={() => {
                        const { id } = asking;

                        setAsking(undefined);
                        void run('remove', async () => {
                            await removeHomeDevice(shell, link, id);
                            refresh();
                        });
                    }}
                    onCancel={() => setAsking(undefined)}
                />
            ) : null}
            {asking?.kind === 'leave' ? (
                <ConfirmDialog
                    title="Leave this home?"
                    message={isOnlyWay
                        ? 'This is the only device of your home, and it has no login: nobody can get back into it then. To keep its dashboards, add a login first.'
                        : 'This device can no longer open your home\'s dashboards. Your other devices keep them.'}
                    confirm="Leave"
                    cancel="Stay"
                    onConfirm={() => {
                        setAsking(undefined);
                        void run('leave', async () => {
                            if (home.self === undefined) {
                                throw new Error('Tilez Cloud did not say which device this is.');
                            }

                            await leaveCloudHome(shell, link, home.self);
                            await forgetCloud(shell, 'This device left your home on Tilez Cloud.');
                            setIsGone('left');
                            onChanged();
                        });
                    }}
                    onCancel={() => setAsking(undefined)}
                />
            ) : null}
            {asking?.kind === 'delete' ? (
                <ConfirmDialog
                    title="Delete this home?"
                    message="Every dashboard of your home on Tilez Cloud is deleted, with the passwords it uses, and every device of the home is signed out. Dashboards kept elsewhere stay. There is no undo."
                    confirm="Delete"
                    cancel="Keep it"
                    onConfirm={() => {
                        setAsking(undefined);
                        void run('delete', async () => {
                            await deleteCloudSpace(shell, link);
                            await forgetCloud(shell, 'Your home on Tilez Cloud is deleted.');
                            setIsGone('deleted');
                            onChanged();
                        });
                    }}
                    onCancel={() => setAsking(undefined)}
                />
            ) : null}
        </Stack>
    );
}
