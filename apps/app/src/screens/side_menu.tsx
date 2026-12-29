import { useEffect, useRef, type ReactNode } from 'react';
import { Box, Button, HStack, Stack, Text, chakra } from '@chakra-ui/react';
import type { Screen } from '@tilez/model';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { NamedByTouch } from '../ui/named_by_touch.tsx';
import { MENU_BUTTON_COLOR, MUTED_COLOR } from '../ui/theme.ts';
import { useElementSize } from '../ui/use_element_size.ts';

/**
 * Where the menu is: a column beside the screens (tablets in landscape, computers), a bar below
 * them (tablets in portrait, LK-10), or the phone's drawer (LK-6), which holds no screens: a phone
 * has them in its tab bar (phone-navigation.md PN-7, PN-10).
 */
export type MenuLayout = 'column' | 'bar' | 'drawer';

export interface SideMenuProps {
    screens: readonly Screen[];
    /** The screen shown, marked in the menu (look LK-1). */
    current: number;
    onSelectScreen: (index: number) => void;
    layout: MenuLayout;
    isEditing: boolean;
    hasChanges: boolean;
    /** The settings; on a phone the drawer closes first (Mac check of E3b, note 1). */
    /** Home: every dashboard (accounts-and-storage AS-9). */
    onHome: () => void;
    onSettings: () => void;
    onEdit: () => void;
    onCancel: () => void;
    onSave: () => void;
    /** In edit mode, in place of the settings: add a tile, the screens. */
    onAddTile: () => void;
    onScreens: () => void;
    /** In edit mode: the dashboard's connections. */
    onConnections: () => void;
    /** The dashboard's default tile colors (T-2a). */
    onColors: () => void;
}

/** The column's width on every device (owner's testing note, misc.md 3): room for the names (LK-3). */
export const MENU_COLUMN_WIDTH = 92;
/**
 * The space kept clear of a rounded screen corner (an iPad, Mac check of E1): half the bottom inset,
 * on the right and at the bottom. The column is this much wider, so that its contents keep their
 * 92 px and the names their room (Mac check of E3d, note 1).
 */
export const CORNER_CLEARANCE = 'max(0px, calc(env(safe-area-inset-bottom) / 2))';
/**
 * The bottom margin of a bar along the bottom edge: it reaches into the inset that `#root` leaves
 * free (index.css), so that its color goes to the screen's edge. Such a bar is the inset taller, and
 * keeps its contents out of it with padding (Mac check of the phone navigation).
 */
export const INTO_BOTTOM_INSET = 'calc(-1 * env(safe-area-inset-bottom))';
/** The bar's height above the safe area: a square, its name, and the space around them. */
export const MENU_BAR_HEIGHT = 80;
/** A screen's square in the bar, and the width it takes with its name. */
const BAR_SQUARE = 44;
const BAR_ITEM_WIDTH = 72;
/** Below this width the column has no names, and the app's buttons stack (a safe area can narrow it). */
const ROOMY_FROM_WIDTH = 88;
/** The space around the column's contents. */
const COLUMN_PADDING = 8;
/** The app's buttons in the column: each fills its cell this high (48, Android's least touch target), its icon this large. */
const TOOL_HEIGHT = 48;
const TOOL_ICON = 26;
/** Edit mode's tools in the bar: their icon, smaller, so that a name on two lines fits its height. */
const BAR_TOOL_ICON = 20;
/** The phone's menu: a row's height, large enough to hit without looking closely, and its icon. */
const DRAWER_ROW_HEIGHT = 60;
const DRAWER_ICON = 28;
/** More screens than fit scroll; a thin scrollbar where the system draws one (Windows), not a thick one over the names. */
const SCROLLING = { scrollbarWidth: 'thin', scrollbarColor: '#505050 transparent', overscrollBehavior: 'none' } as const;

const PlainButton = chakra('button', {
    base: {
        cursor: 'pointer',
        bg: 'transparent',
        border: 'none',
        color: 'inherit',
        _focusVisible: { outline: '2px solid', outlineColor: 'casa.accent', outlineOffset: '2px' },
    },
});

/**
 * The menu (look LK-1 to LK-6, LK-10): the screens as rounded squares, the current one in the
 * accent color; the app's buttons in a group of their own, as bare icons, so that a screen's icon
 * is never taken for one of them. In edit mode the app's group takes the accent color, with + and
 * the screens, and Cancel and Save labeled.
 */
export function SideMenu(props: SideMenuProps) : ReactNode {
    const { screens, current, onSelectScreen, layout } = props;
    const [rootRef, { width }] = useElementSize<HTMLDivElement>();

    if (layout === 'drawer') {
        return <DrawerMenu {...props} />;
    }

    const buttons = screens.map((screen, index) => ({
        key: index,
        screen,
        index,
        isCurrent: index === current,
        onSelect: () => onSelectScreen(index),
    }));

    if (layout === 'bar') {
        return (
            <HStack className="chrome" boxSizing="border-box" bg="casa.panel" height="100%" gap="0" borderTop="1px solid" borderColor="casa.line" pb="env(safe-area-inset-bottom)" px="2">
                <HStack as="nav" aria-label="Screens" gap="1" flex="1" minW="0" height="100%" overflowX="auto" css={SCROLLING}>
                    {buttons.map((button) => (
                        <ScreenButton {...button} key={button.key} square={BAR_SQUARE} itemWidth={BAR_ITEM_WIDTH} showsName />
                    ))}
                </HStack>
                <AppButtons {...props} />
            </HStack>
        );
    }

    const square = Math.max(0, width - 2 * COLUMN_PADDING);
    const isRoomy = width >= ROOMY_FROM_WIDTH;

    return (
        <Stack
            ref={rootRef}
            className="chrome"
            // The reset (border-box) applies inside `.chrome`, not to it; the padding is in the height.
            boxSizing="border-box"
            bg="casa.panel"
            height="100%"
            minW="0"
            overflowX="hidden"
            gap="0"
            justifyContent="space-between"
            pr={CORNER_CLEARANCE}
            pb={CORNER_CLEARANCE}
        >
            <Stack as="nav" aria-label="Screens" gap="3" p={`${COLUMN_PADDING}px`} overflowY="auto" minH="0" css={SCROLLING}>
                {buttons.map((button) => (
                    <ScreenButton {...button} key={button.key} square={square} showsName={isRoomy} />
                ))}
            </Stack>
            <AppButtons {...props} isRoomy={isRoomy} />
        </Stack>
    );
}

interface ScreenButtonProps {
    screen: Screen;
    index: number;
    isCurrent: boolean;
    /** The square's side. */
    square: number;
    /** The width the square and its name take; the square's otherwise. */
    itemWidth?: number;
    showsName: boolean;
    onSelect: () => void;
}

function ScreenButton({ screen, index, isCurrent, square, itemWidth, showsName, onSelect }: ScreenButtonProps) : ReactNode {
    const name = screen.name || `Screen ${index + 1}`;
    const iconColor = isCurrent ? MENU_BUTTON_COLOR : MUTED_COLOR;
    const ref = useRef<HTMLButtonElement>(null);

    // The current screen stays in view when there are more than fit, whichever way it was chosen.
    useEffect(() => {
        if (isCurrent) {
            ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
    }, [isCurrent]);

    return (
        <PlainButton
            ref={ref}
            aria-label={name}
            aria-current={isCurrent ? 'page' : undefined}
            title={name}
            display="flex"
            flexDirection="column"
            alignItems="center"
            flex="none"
            w={itemWidth === undefined ? undefined : `${itemWidth}px`}
            gap="1"
            p="0"
            onClick={onSelect}
        >
            <Box
                display="flex"
                alignItems="center"
                justifyContent="center"
                w={`${square}px`}
                h={`${square}px`}
                borderRadius="casa"
                bg={isCurrent ? 'casa.accent' : 'casa.raised'}
            >
                <IconGlyph name={screen.icon ?? 'square'} size={Math.round(square * 0.5)} color={iconColor} />
            </Box>
            {showsName && (
                <Text aria-hidden w="100%" fontSize="xs" lineHeight="short" lineClamp={itemWidth === undefined ? 2 : 1} textAlign="center" wordBreak="break-word" color={isCurrent ? 'white' : 'casa.muted'}>
                    {name}
                </Text>
            )}
        </PlainButton>
    );
}

interface Tool {
    readonly icon: string;
    readonly label: string;
    readonly onClick: () => void;
}

/**
 * One of edit mode's tools in the column or the bar: its icon with its name under it, on two lines
 * at most (editor-usability.md EU-24), as a screen's name is under its square (LK-3).
 */
function NamedTool({ tool, layout, showsName }: { tool: Tool; layout: 'column' | 'bar'; showsName: boolean }) : ReactNode {
    const isBar = layout === 'bar';

    return (
        <NamedByTouch name={tool.label}>
            <PlainButton
                aria-label={tool.label}
                title={tool.label}
                display="flex"
                flexDirection="column"
                alignItems="center"
                justifyContent="center"
                gap="0.5"
                flex="none"
                w={isBar ? `${BAR_ITEM_WIDTH}px` : '100%'}
                minH={isBar ? undefined : `${TOOL_HEIGHT}px`}
                // In the bar, the name gets the item's whole width: in WebKit's font "connections" is
                // 69 pixels wide, more than 72 less this padding (the Mac's editor-tools results, note 1).
                px={isBar ? '0' : '0.5'}
                py="1"
                borderRadius="casa"
                _hover={{ bg: 'casa.raised' }}
                onClick={tool.onClick}
            >
                <IconGlyph name={tool.icon} size={isBar ? BAR_TOOL_ICON : TOOL_ICON} color={MENU_BUTTON_COLOR} />
                {showsName && (
                    <Text aria-hidden w="100%" fontSize="xs" lineHeight="shorter" lineClamp={2} textAlign="center" color="white">
                        {tool.label}
                    </Text>
                )}
            </PlainButton>
        </NamedByTouch>
    );
}

/** The app's buttons, in a group of their own (LK-2), the accent color in edit mode (LK-4). */
function AppButtons({ layout, isRoomy = true, isEditing, hasChanges, onHome, onSettings, onEdit, onCancel, onSave, onAddTile, onScreens, onConnections, onColors }: SideMenuProps & { isRoomy?: boolean }) : ReactNode {
    // Reload is in the settings (DB-8; the owner on #26: too prominent in the menu). Edit
    // mode's tools are named as on a phone, on every size (editor-usability.md EU-25; PN-10, and PN-8 for +).
    const tools: Tool[] = isEditing
        ? [
            { icon: 'plus', label: 'Add a tile', onClick: onAddTile },
            { icon: 'rectangle-history', label: 'Manage screens', onClick: onScreens },
            { icon: 'plug', label: 'Manage connections', onClick: onConnections },
            { icon: 'palette', label: 'Dashboard styling', onClick: onColors },
        ]
        : [
            { icon: 'house', label: 'Home', onClick: onHome },
            { icon: 'gear', label: 'Settings', onClick: onSettings },
            { icon: 'edit', label: 'Edit', onClick: onEdit },
        ];
    const iconButtons = tools.map((tool) => (
        <PlainButton key={tool.icon} aria-label={tool.label} title={tool.label} display="flex" p="1.5" borderRadius="md" onClick={tool.onClick}>
            <IconGlyph name={tool.icon} size={22} color={MENU_BUTTON_COLOR} />
        </PlainButton>
    ));
    // In the column, each fills its cell, a touch target of the column's width and TOOL_HEIGHT
    // (look LK-2): still a bare icon, the background only on hover.
    const cellButtons = tools.map((tool) => (
        <PlainButton
            key={tool.icon}
            aria-label={tool.label}
            title={tool.label}
            display="flex"
            alignItems="center"
            justifyContent="center"
            w="100%"
            h={`${TOOL_HEIGHT}px`}
            borderRadius="casa"
            _hover={{ bg: 'casa.raised' }}
            onClick={tool.onClick}
        >
            <IconGlyph name={tool.icon} size={TOOL_ICON} color={MENU_BUTTON_COLOR} />
        </PlainButton>
    ));
    const cancelAndSave = isEditing
        ? [
            <Button key="cancel" size="xs" variant="outline" color="white" borderColor="casa.line" px={layout === 'bar' ? '3' : '1'} onClick={onCancel}>
                Cancel
            </Button>,
            <Button
                key="save"
                size="xs"
                bg="casa.accent"
                color="white"
                px={layout === 'bar' ? '3' : '1'}
                position="relative"
                aria-label={hasChanges ? 'Save, with unsaved changes' : 'Save'}
                onClick={onSave}
            >
                Save
                {hasChanges && (
                    <Box position="absolute" top="-4px" right="-4px" w="12px" h="12px" borderRadius="full" bg="casa.unsaved" borderWidth="2px" borderColor="casa.panel" />
                )}
            </Button>,
        ]
        : [];
    const groupStyle = isEditing ? { bg: 'casa.accentTint', borderColor: 'casa.accent' } : { borderColor: 'casa.line' };

    if (layout === 'bar') {
        return (
            <HStack
                gap="2"
                flex="none"
                alignSelf="stretch"
                my="2"
                ps="3"
                pe={isEditing ? '2' : '0'}
                {...(isEditing ? { border: '1px solid', borderRadius: 'casa' } : { borderLeft: '1px solid' })}
                {...groupStyle}
            >
                {isEditing ? tools.map((tool) => <NamedTool key={tool.icon} tool={tool} layout="bar" showsName />) : iconButtons}
                {cancelAndSave}
            </HStack>
        );
    }

    return (
        <Stack gap="2" p="2" borderTop="1px solid" {...groupStyle}>
            {/* Home, Settings and Edit one above the other, the column's width each; edit mode's tools each a row of its own, named (EU-24). */}
            <Stack gap="1">{isEditing ? tools.map((tool) => <NamedTool key={tool.icon} tool={tool} layout="column" showsName={isRoomy} />) : cellButtons}</Stack>
            {isEditing && <Stack gap="1.5">{cancelAndSave}</Stack>}
        </Stack>
    );
}

/**
 * The phone's menu (phone-navigation.md PN-7, PN-10): no screens, which are in the tab bar; Home,
 * App settings and Edit dashboard, or in edit mode the editing options the top bar does not hold
 * (+ and Done are there, PN-8).
 */
function DrawerMenu({ isEditing, onHome, onSettings, onEdit, onScreens, onConnections, onColors }: SideMenuProps) : ReactNode {
    const rows: { icon: string; label: string; onClick: () => void }[] = isEditing
        ? [
            { icon: 'rectangle-history', label: 'Manage screens', onClick: onScreens },
            { icon: 'plug', label: 'Manage connections', onClick: onConnections },
            { icon: 'palette', label: 'Dashboard styling', onClick: onColors },
        ]
        : [
            { icon: 'house', label: 'Home', onClick: onHome },
            { icon: 'gear', label: 'App settings', onClick: onSettings },
            { icon: 'edit', label: 'Edit dashboard', onClick: onEdit },
        ];

    return (
        <Stack as="nav" aria-label="Menu" className="chrome" boxSizing="border-box" bg="casa.panel" height="100%" gap="2" p="2" overflowY="auto">
            {rows.map((row) => (
                <PlainButton
                    key={row.icon}
                    display="flex"
                    alignItems="center"
                    gap="4"
                    flex="none"
                    minH={`${DRAWER_ROW_HEIGHT}px`}
                    px="4"
                    borderRadius="casa"
                    textAlign="left"
                    _hover={{ bg: 'casa.raised' }}
                    onClick={row.onClick}
                >
                    <IconGlyph name={row.icon} size={DRAWER_ICON} color={MENU_BUTTON_COLOR} />
                    <Text fontSize="lg">{row.label}</Text>
                </PlainButton>
            ))}
        </Stack>
    );
}
