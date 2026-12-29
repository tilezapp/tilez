import type { ReactNode } from 'react';
import { Box, Button, Checkbox, HStack, Spinner, Stack, Text } from '@chakra-ui/react';
import { SettingsGroup } from '../../settings/settings_ui.tsx';

// The steps setup flows are made of (driver-setup spec DS-3), as screens without a driver of their
// own: what is shown, not what is asked. Each flow puts them together and does the asking.

/** A line with a spinner: "Looking on this network…". */
export function Working({ text }: { text: string }) : ReactNode {
    return (
        <HStack gap="2" px="4" py="3" color="fg.muted">
            <Spinner size="sm" />
            <Text>{text}</Text>
        </HStack>
    );
}

export interface WaitStepProps {
    /** A drawing of what to press. */
    picture: ReactNode;
    instruction: string;
    /** Seconds left; undefined before the first answer. */
    secondsLeft: number | undefined;
    /** The time ran out: say so, and offer to start again. */
    timedOut?: { text: string; onRetry: () => void } | undefined;
}

/** Wait for the user (DS-3): an instruction with a picture, and the time left. */
export function WaitStep({ picture, instruction, secondsLeft, timedOut }: WaitStepProps) : ReactNode {
    return (
        <Stack gap="4" align="center" textAlign="center" py="2">
            <Box aria-hidden>{picture}</Box>
            <Text fontSize="lg" fontWeight="medium">
                {instruction}
            </Text>
            {timedOut ? (
                <Stack gap="3" align="center">
                    <Text color="fg.muted">{timedOut.text}</Text>
                    <Button colorPalette="tilez" onClick={timedOut.onRetry}>
                        Try again
                    </Button>
                </Stack>
            ) : (
                <HStack gap="2" color="fg.muted">
                    <Spinner size="sm" />
                    <Text>{secondsLeft === undefined ? 'Waiting…' : `Waiting… ${secondsLeft} s`}</Text>
                </HStack>
            )}
        </Stack>
    );
}

export interface ChooseItem {
    readonly key: string;
    readonly label: string;
    readonly detail?: string | undefined;
    /** It has a tile on this screen already (DS-6). */
    readonly isPresent: boolean;
}

export interface ChooseGroup {
    readonly title: string;
    readonly items: readonly ChooseItem[];
}

/** Choose what to show (DS-3, DS-6): things in groups, with check boxes. */
export function ChooseStep({ groups, ticked, onToggle }: { groups: readonly ChooseGroup[]; ticked: ReadonlySet<string>; onToggle: (key: string, isTicked: boolean) => void }) : ReactNode {
    return (
        <Stack gap="4">
            {groups
                .filter((group) => group.items.length > 0)
                .map((group) => (
                    <SettingsGroup key={group.title} title={group.title}>
                        <Stack gap="0" px="4" py="2">
                            {group.items.map((item) => (
                                <Checkbox.Root key={item.key} py="2" checked={ticked.has(item.key)} onCheckedChange={(change) => onToggle(item.key, change.checked === true)}>
                                    <Checkbox.HiddenInput />
                                    <Checkbox.Control />
                                    <Checkbox.Label>
                                        <Text as="span">{item.label}</Text>
                                        {item.detail || item.isPresent ? (
                                            <Text as="span" color="fg.muted" fontSize="sm">
                                                {' · '}
                                                {[item.isPresent ? 'has a tile here already' : undefined, item.detail].filter(Boolean).join(' · ')}
                                            </Text>
                                        ) : null}
                                    </Checkbox.Label>
                                </Checkbox.Root>
                            ))}
                        </Stack>
                    </SettingsGroup>
                ))}
        </Stack>
    );
}
