import { useState, type ReactNode } from 'react';
import { Box, Drawer, HStack, Portal, Stack, Text, chakra } from '@chakra-ui/react';
import type { Screen } from '@tilez/model';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { MENU_BACKGROUND, MENU_BUTTON_COLOR, MUTED_COLOR } from '../ui/theme.ts';
import { INTO_BOTTOM_INSET } from './side_menu.tsx';

// The phone's screens as a tab bar at the bottom (phone-navigation.md PN-2 to PN-5), and More's
// sheet with the screens beyond the tabs (PN-4).

/** How many tabs the bar holds (PN-3): every screen up to this many, else one fewer and More. */
export const MAX_TABS = 5;
/** The bar's height above the safe area (PN-2). */
export const TAB_BAR_HEIGHT = 56;

export interface TabBarLayout {
    /** The indexes of the screens with a tab, in order. */
    readonly shown: readonly number[];
    /** The indexes of the screens in More's sheet; none where there is no More. */
    readonly rest: readonly number[];
    /** Whether the current screen is one of the rest, so that More carries the mark. */
    readonly isCurrentInMore: boolean;
}

/** Which screens get a tab: none for a single screen (PN-5), every one up to five, else the first four and More (PN-3). */
export function tabBarLayout(screenCount: number, current: number, max = MAX_TABS) : TabBarLayout {
    if (screenCount <= 1) {
        return { shown: [], rest: [], isCurrentInMore: false };
    }

    const shownCount = screenCount <= max ? screenCount : max - 1;
    const indexes = Array.from({ length: screenCount }, (_, index) => index);

    return {
        shown: indexes.slice(0, shownCount),
        rest: indexes.slice(shownCount),
        isCurrentInMore: current >= shownCount,
    };
}

const PlainButton = chakra('button', {
    base: {
        cursor: 'pointer',
        bg: 'transparent',
        border: 'none',
        color: 'inherit',
        _focusVisible: { outline: '2px solid', outlineColor: 'casa.accent', outlineOffset: '2px' },
    },
});

const nameOf = (screens: readonly Screen[], index: number) : string => screens[index]?.name || `Screen ${index + 1}`;

/** A tab: the icon, in the accent color's pill where it is the current one (LK-1), and its name below. */
function Tab({ icon, name, label, isCurrent, onSelect }: { icon: string; name: string; label: string; isCurrent: boolean; onSelect: () => void }) : ReactNode {
    return (
        <PlainButton
            aria-label={label}
            aria-current={isCurrent ? 'page' : undefined}
            display="flex"
            flexDirection="column"
            alignItems="center"
            justifyContent="center"
            gap="0.5"
            flex="1"
            minW="0"
            height="100%"
            px="1"
            onClick={onSelect}
        >
            <Box display="flex" alignItems="center" justifyContent="center" w="48px" h="28px" borderRadius="full" bg={isCurrent ? 'casa.accent' : undefined}>
                <IconGlyph name={icon} size={20} color={isCurrent ? MENU_BUTTON_COLOR : MUTED_COLOR} />
            </Box>
            <Text aria-hidden w="100%" truncate textAlign="center" fontSize="xs" lineHeight="short" color={isCurrent ? 'white' : 'casa.muted'}>
                {name}
            </Text>
        </PlainButton>
    );
}

export interface PhoneTabBarProps {
    screens: readonly Screen[];
    current: number;
    onSelectScreen: (index: number) => void;
}

/** The tab bar (PN-2): nothing for a single screen; More opens a sheet with the rest (PN-4). */
export function PhoneTabBar({ screens, current, onSelectScreen }: PhoneTabBarProps) : ReactNode {
    const [isMoreOpen, setMoreOpen] = useState(false);
    const layout = tabBarLayout(screens.length, current);

    if (layout.shown.length === 0) {
        return null;
    }

    return (
        <>
            <HStack
                as="nav"
                aria-label="Screens"
                className="chrome"
                flex="none"
                boxSizing="border-box"
                gap="0"
                height={`calc(${TAB_BAR_HEIGHT}px + env(safe-area-inset-bottom))`}
                mb={INTO_BOTTOM_INSET}
                pb="env(safe-area-inset-bottom)"
                bg={MENU_BACKGROUND}
                borderTop="1px solid"
                borderColor="casa.line"
            >
                {layout.shown.map((index) => (
                    <Tab
                        key={index}
                        icon={screens[index]?.icon ?? 'square'}
                        name={nameOf(screens, index)}
                        label={nameOf(screens, index)}
                        isCurrent={index === current}
                        onSelect={() => onSelectScreen(index)}
                    />
                ))}
                {layout.rest.length > 0 && (
                    <Tab icon="ellipsis" name="More" label={`More: ${layout.rest.length} more screens`} isCurrent={layout.isCurrentInMore} onSelect={() => setMoreOpen(true)} />
                )}
            </HStack>
            <Drawer.Root open={isMoreOpen} placement="bottom" onOpenChange={(details) => setMoreOpen(details.open)}>
                <Portal>
                    <Drawer.Backdrop />
                    <Drawer.Positioner className="chrome">
                        <Drawer.Content bg={MENU_BACKGROUND} borderTopRadius="xl" maxH="70vh" pb="env(safe-area-inset-bottom)">
                            <Drawer.Header pb="1">
                                <Drawer.Title fontSize="md">More screens</Drawer.Title>
                            </Drawer.Header>
                            <Drawer.Body px="2" pt="1" pb="3">
                                <Stack as="nav" aria-label="More screens" gap="1">
                                    {layout.rest.map((index) => {
                                        const isCurrent = index === current;

                                        return (
                                            <PlainButton
                                                key={index}
                                                aria-current={isCurrent ? 'page' : undefined}
                                                display="flex"
                                                alignItems="center"
                                                gap="3"
                                                p="1.5"
                                                borderRadius="casa"
                                                textAlign="left"
                                                bg={isCurrent ? 'casa.accent' : undefined}
                                                onClick={() => {
                                                    onSelectScreen(index);
                                                    setMoreOpen(false);
                                                }}
                                            >
                                                <Box display="flex" alignItems="center" justifyContent="center" w="40px" h="40px" flex="none" borderRadius="casa" bg={isCurrent ? undefined : 'casa.raised'}>
                                                    <IconGlyph name={screens[index]?.icon ?? 'square'} size={22} color={isCurrent ? MENU_BUTTON_COLOR : MUTED_COLOR} />
                                                </Box>
                                                <Text truncate fontSize="md" color={isCurrent ? 'white' : 'casa.muted'}>
                                                    {nameOf(screens, index)}
                                                </Text>
                                            </PlainButton>
                                        );
                                    })}
                                </Stack>
                            </Drawer.Body>
                        </Drawer.Content>
                    </Drawer.Positioner>
                </Portal>
            </Drawer.Root>
        </>
    );
}
