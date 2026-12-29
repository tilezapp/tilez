import { Fragment, type ReactNode } from 'react';
import { Box, HStack, Menu, Portal, chakra } from '@chakra-ui/react';
import { IconGlyph } from '../ui/icon_glyph.tsx';
import { NamedByTouch } from '../ui/named_by_touch.tsx';
import {
    FLOATING_BACKGROUND,
    FLOATING_DANGER_COLOR,
    FLOATING_HOVER,
    FLOATING_ICON_COLOR,
    FLOATING_LINE,
    FLOATING_PRESSED,
    FLOATING_SHADOW,
} from '../ui/theme.ts';
import { TILE_ACTIONS_HEIGHT } from './tile_actions_place.ts';

// What can be done with the selected tile in edit mode (dashboard-editor L-11): a toolbar of icons
// next to it, light so that it stands out on the tiles, which are often black too (the owner,
// 2026-12-01). Each button says what it does to a screen reader
// and, with the pointer on it, in a tooltip. What needs words to be understood (moving, copying, the
// order on a fixed grid) is in a menu behind ⋯, as named rows (editor-usability.md EU-26). Delete
// comes last, apart and in red.

export interface TileAction {
    readonly label: string;
    /** By Font Awesome name. */
    readonly icon: string;
    readonly onClick: () => void;
    readonly danger?: boolean;
    /** A named row in the menu behind ⋯, not an icon. */
    readonly inMenu?: boolean;
}

const ActionButton = chakra('button', {
    base: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '40px',
        height: '40px',
        borderRadius: 'md',
        cursor: 'pointer',
        _hover: { bg: FLOATING_HOVER },
        _active: { bg: FLOATING_PRESSED },
        _focusVisible: { outline: '2px solid', outlineColor: 'casa.accent', outlineOffset: '1px' },
    },
});

function ActionIcon({ action }: { action: TileAction }) : ReactNode {
    return (
        <NamedByTouch name={action.label}>
            <ActionButton type="button" aria-label={action.label} title={action.label} onClick={action.onClick}>
                <IconGlyph name={action.icon} size={20} color={action.danger ? FLOATING_DANGER_COLOR : FLOATING_ICON_COLOR} />
            </ActionButton>
        </NamedByTouch>
    );
}

/** ⋯, opening the actions that need words as a menu of named rows. */
function MoreMenu({ actions }: { actions: readonly TileAction[] }) : ReactNode {
    return (
        <Menu.Root positioning={{ placement: 'bottom-start' }} onSelect={(details) => actions.find((action) => action.label === details.value)?.onClick()}>
            <NamedByTouch name="More">
                <Menu.Trigger asChild>
                    <ActionButton type="button" aria-label="More" title="More">
                        <IconGlyph name="ellipsis" size={20} color={FLOATING_ICON_COLOR} />
                    </ActionButton>
                </Menu.Trigger>
            </NamedByTouch>
            <Portal>
                <Menu.Positioner className="chrome">
                    <Menu.Content minW="14rem">
                        {actions.map((action) => (
                            <Menu.Item key={action.label} value={action.label}>
                                <IconGlyph name={action.icon} size={16} color="#d4d4d8" />
                                {action.label}
                            </Menu.Item>
                        ))}
                    </Menu.Content>
                </Menu.Positioner>
            </Portal>
        </Menu.Root>
    );
}

export function TileActions({ actions }: { actions: readonly TileAction[] }) : ReactNode {
    const icons = actions.filter((action) => !action.inMenu && !action.danger);
    const rows = actions.filter((action) => action.inMenu);
    const dangers = actions.filter((action) => !action.inMenu && action.danger);

    return (
        <HStack
            role="toolbar"
            aria-label="The selected tile"
            gap="0.5"
            p="1"
            height={`${TILE_ACTIONS_HEIGHT}px`}
            boxSizing="border-box"
            bg={FLOATING_BACKGROUND}
            borderRadius="lg"
            boxShadow={FLOATING_SHADOW}
        >
            {icons.map((action) => (
                <ActionIcon key={action.label} action={action} />
            ))}
            {rows.length > 0 ? <MoreMenu actions={rows} /> : null}
            {dangers.map((action) => (
                <Fragment key={action.label}>
                    <Box aria-hidden width="1px" alignSelf="stretch" my="1" mx="1" bg={FLOATING_LINE} />
                    <ActionIcon action={action} />
                </Fragment>
            ))}
        </HStack>
    );
}
