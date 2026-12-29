import { useEffect, useState, type ReactNode } from 'react';
import { Box, Button, Field, HStack, Input, RadioGroup, Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import { listPairedClients, setHubPairing, type HubPairing, type ServerLink } from '../data/casa_server.ts';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { MenuSection } from '../ui/menu_page.tsx';

// How a new browser or app gets into a Tilez Hub, as its admin sets it (docs/specs/hub-pairing.md
// HP-6 to HP-9): by itself, with the hub's PIN, or with a one-time code each. One question in plain
// words (hub-usability.md HB-28; the owner, 2026-12-16: the section was still confusing), in
// Settings, apart from the list of browsers and apps (HP-8, QHB-1).

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

type PairingMode = HubPairing['mode'];

const MODES: readonly { value: PairingMode; label: string; detail: string }[] = [
    { value: 'open', label: 'By itself', detail: 'Anyone on your Wi-Fi. Easiest, for a home network you trust.' },
    { value: 'pin', label: 'With this hub\'s PIN', detail: 'One PIN for everyone you let in.' },
    { value: 'code', label: 'With a one-time code each', detail: 'You make one in Browsers and apps → Add; it works once, for ten minutes.' },
];

/** A PIN as it is read out: 042 137. */
export const shownPin = (pin: string) : string => `${pin.slice(0, 3)} ${pin.slice(3)}`;

/** How a new one gets in (HP-8, HB-28): the way, and with a PIN the PIN, shown and changed here. */
function PairingPanel({ shell, link, pairing, onChanged }: { shell: Bridge; link: ServerLink; pairing: HubPairing; onChanged: (pairing: HubPairing) => void }) : ReactNode {
    const [error, setError] = useState<string | undefined>();
    const [typedPin, setTypedPin] = useState<string | undefined>();
    const [isBusy, setBusy] = useState(false);

    const change = async (request: Parameters<typeof setHubPairing>[2]) : Promise<void> => {
        setBusy(true);
        setError(undefined);

        try {
            onChanged(await setHubPairing(shell, link, request));
            setTypedPin(undefined);
        } catch (caught) {
            setError(messageOf(caught));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Box borderWidth="1px" borderColor="casa.groupBorder" borderRadius="lg" p="4" data-pairing-panel>
            <Stack gap="3">
                <RadioGroup.Root value={pairing.mode} onValueChange={(details) => void change({ mode: details.value as PairingMode })} disabled={isBusy}>
                    <Stack gap="3">
                        {MODES.map((mode) => (
                            <RadioGroup.Item key={mode.value} value={mode.value} alignItems="flex-start" data-pairing-mode={mode.value}>
                                <RadioGroup.ItemHiddenInput />
                                <RadioGroup.ItemIndicator mt="0.5" />
                                <Box>
                                    <RadioGroup.ItemText fontWeight="medium">{mode.label}</RadioGroup.ItemText>
                                    <Text fontSize="sm" color="fg.muted">
                                        {mode.detail}
                                    </Text>
                                </Box>
                            </RadioGroup.Item>
                        ))}
                    </Stack>
                </RadioGroup.Root>
                {pairing.mode === 'pin' && pairing.pin ? (
                    typedPin === undefined ? (
                        <HStack gap="3" flexWrap="wrap">
                            <Text fontFamily="mono" fontSize="2xl" fontWeight="bold" letterSpacing="widest" data-hub-pin>
                                {shownPin(pairing.pin)}
                            </Text>
                            <Button size="xs" variant="outline" disabled={isBusy} onClick={() => setTypedPin('')}>
                                Choose a PIN
                            </Button>
                            <Button size="xs" variant="outline" disabled={isBusy} onClick={() => void change({ mode: 'pin', newPin: true })}>
                                Make a new one
                            </Button>
                        </HStack>
                    ) : (
                        <HStack gap="2" alignItems="flex-end" flexWrap="wrap">
                            <Field.Root width="auto">
                                <Field.Label>New PIN</Field.Label>
                                <Input
                                    width="10rem"
                                    inputMode="numeric"
                                    autoComplete="off"
                                    maxLength={6}
                                    fontFamily="mono"
                                    value={typedPin}
                                    aria-label="New PIN"
                                    autoFocus
                                    onChange={(event) => setTypedPin(event.target.value.replace(/\D/g, ''))}
                                />
                            </Field.Root>
                            <Button size="sm" colorPalette="tilez" disabled={typedPin.length !== 6 || isBusy} onClick={() => void change({ mode: 'pin', pin: typedPin })}>
                                Use it
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setTypedPin(undefined)}>
                                Cancel
                            </Button>
                        </HStack>
                    )
                ) : null}
                {pairing.mode === 'pin' ? (
                    <Text fontSize="sm" color="fg.muted">
                        A new PIN does not shut out the phones, tablets and computers that got in with the old one.
                        {pairing.wrongPins > 0 ? ` ${pairing.wrongPins} wrong ${pairing.wrongPins === 1 ? 'PIN was' : 'PINs were'} tried in the last day.` : ''}
                    </Text>
                ) : null}
                {error ? <ChromeError text={error} /> : null}
            </Stack>
        </Box>
    );
}

/** The section: how devices pair, loaded with the hub's devices, which say it (`/api/clients`). */
export function PairingSection({ shell, link }: { shell: Bridge; link: ServerLink }) : ReactNode {
    const [pairing, setPairing] = useState<HubPairing | undefined>();
    const [error, setError] = useState<string | undefined>();

    useEffect(() => {
        listPairedClients(shell, link).then(
            (listed) => (listed.pairing ? setPairing(listed.pairing) : setError('This hub is too old to set this here. Update it first.')),
            (caught: unknown) => setError(messageOf(caught)),
        );
    }, [shell, link]);

    return (
        <MenuSection title="How a new phone, tablet or computer gets in" description="Asked the first time a browser or the Tilez app opens this hub. Changing it doesn't remove those already in: do that in Browsers and apps.">
            {error ? <ChromeError text={error} /> : null}
            {pairing ? <PairingPanel shell={shell} link={link} pairing={pairing} onChanged={setPairing} /> : null}
            {pairing?.mode === 'open' ? <ChromeNote status="warning" text="Anyone who can reach this hub gets in without asking, and can use its dashboards to control your home." /> : null}
        </MenuSection>
    );
}
