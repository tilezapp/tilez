import { Children, useState, type MouseEvent, type ReactNode } from 'react';
import { Badge, Box, Button, chakra, Drawer, EmptyState, HStack, IconButton, Image, Menu, Portal, Spinner, Stack, Text } from '@chakra-ui/react';
import { IconGlyph } from './icon_glyph.tsx';
import { followRoute, routeHref } from './route.ts';
import { sinceText } from './since_text.ts';

// A page with a side menu (the Tilez Hub's admin page, docs/specs/server-admin.md §3.5): the menu on the left, folded into a bar with a drawer
// on a phone; a section's header with its main button; its items as rows in a panel, each with a
// menu of what can be done to it.

/** An entry of the side menu: where it goes, its name and its icon (Font Awesome). */
export interface MenuLink {
    key: string;
    route: string;
    label: string;
    icon: string;
    /** In place of going to `route` in the page: another page, or a question first. */
    onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
    /** A short mark at the link's end, such as "1" or "New": something there waits for the admin. */
    mark?: string;
}

/** What the menu's top says: the app icon, a title, and a line under it. */
export interface MenuBrand {
    title: string;
    subtitle: string;
}

const SIDE_MENU_WIDTH = '15rem';

const NavButton = chakra('a');

/** A time as `sinceText` ("5 minutes ago"), with the exact time on hover. */
export function Since({ iso }: { iso: string }) : ReactNode {
    return (
        <chakra.time dateTime={iso} title={new Date(iso).toLocaleString()}>
            {sinceText(iso)}
        </chakra.time>
    );
}

function SideMenu({ brand, links, current, footer, onChosen }: { brand: MenuBrand; links: MenuLink[]; current: string; footer: ReactNode; onChosen?: () => void }) : ReactNode {
    return (
        <Stack gap="0" height="100%" bg="bg.panel">
            <HStack gap="3" px="4" py="5">
                <Image src="/app-icon.svg" alt="" boxSize="9" borderRadius="lg" flex="none" />
                <Box minW="0">
                    <Text fontWeight="semibold" lineHeight="short" truncate>
                        {brand.title}
                    </Text>
                    <Text fontSize="xs" color="fg.muted" truncate>
                        {brand.subtitle}
                    </Text>
                </Box>
            </HStack>
            <Stack as="nav" gap="1" px="3" flex="1" overflowY="auto" aria-label="Sections">
                {links.map((link) => {
                    const isCurrent = link.key === current;

                    return (
                        <NavButton
                            key={link.key}
                            href={routeHref(link.route)}
                            onClick={(event) => {
                                if (link.onClick) {
                                    link.onClick(event);
                                } else {
                                    followRoute(event, link.route);
                                }
                                onChosen?.();
                            }}
                            aria-current={isCurrent ? 'page' : undefined}
                            display="flex"
                            alignItems="center"
                            gap="3"
                            px="3"
                            py="2"
                            borderRadius="md"
                            fontSize="sm"
                            fontWeight="medium"
                            color={isCurrent ? 'tilez.fg' : 'fg.muted'}
                            bg={isCurrent ? 'casa.accentTint' : undefined}
                            _hover={{ bg: isCurrent ? 'casa.accentTint' : 'bg.muted', color: isCurrent ? 'tilez.fg' : 'fg' }}
                            data-menu-link={link.key}
                        >
                            <IconGlyph name={link.icon} size={16} color={isCurrent ? '#bfdbfe' : '#a1a1aa'} />
                            {link.label}
                            {link.mark ? (
                                <Badge ms="auto" size="sm" colorPalette="tilez" variant="solid" data-menu-mark>
                                    {link.mark}
                                </Badge>
                            ) : null}
                        </NavButton>
                    );
                })}
            </Stack>
            <Box borderTopWidth="1px" borderColor="casa.groupBorder" px="4" py="3">
                {footer}
            </Box>
        </Stack>
    );
}

/**
 * The side menu, and the section chosen in it (`current`, a link's key). Below Chakra's `md` the
 * menu is a drawer, opened from a bar at the top that names the section.
 */
export function MenuPage({ brand, links, current, footer, children }: { brand: MenuBrand; links: MenuLink[]; current: string; footer: ReactNode; children: ReactNode }) : ReactNode {
    const [isMenuOpen, setMenuOpen] = useState(false);
    const currentLabel = links.find((link) => link.key === current)?.label ?? brand.title;

    return (
        <Box className="chrome" height="100%" display="flex" flexDirection={{ base: 'column', md: 'row' }} bg="bg" color="fg">
            <Box hideBelow="md" width={SIDE_MENU_WIDTH} flex="none" borderRightWidth="1px" borderColor="casa.groupBorder">
                <SideMenu brand={brand} links={links} current={current} footer={footer} />
            </Box>
            <HStack hideFrom="md" gap="2" px="2" height="14" flex="none" borderBottomWidth="1px" borderColor="casa.groupBorder" bg="bg.panel">
                <IconButton variant="ghost" aria-label="Menu" onClick={() => setMenuOpen(true)}>
                    <IconGlyph name="bars" size={18} color="#e4e4e7" />
                </IconButton>
                <Image src="/app-icon.svg" alt="" boxSize="7" borderRadius="md" />
                <Text fontWeight="semibold" truncate>
                    {currentLabel}
                </Text>
            </HStack>
            <Box flex="1" minW="0" minH="0" overflowY="auto" overscrollBehavior="none">
                <Box maxW="5xl" px={{ base: '4', md: '8' }} py={{ base: '5', md: '8' }}>
                    {children}
                </Box>
            </Box>
            <Drawer.Root open={isMenuOpen} placement="start" onOpenChange={(details) => setMenuOpen(details.open)}>
                <Portal>
                    <Drawer.Backdrop />
                    <Drawer.Positioner className="chrome">
                        <Drawer.Content width={SIDE_MENU_WIDTH} maxWidth="85vw">
                            <SideMenu brand={brand} links={links} current={current} footer={footer} onChosen={() => setMenuOpen(false)} />
                        </Drawer.Content>
                    </Drawer.Positioner>
                </Portal>
            </Drawer.Root>
        </Box>
    );
}

/** A section of the page: its title, a line on what it is for, its main buttons, and what it holds. */
export function MenuSection({ title, description, actions, children }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode }) : ReactNode {
    return (
        <Stack gap="6">
            <HStack gap="4" alignItems="flex-start" flexWrap="wrap">
                <Box flex="1" minW="16rem">
                    <Text as="h1" fontSize="2xl" fontWeight="bold" lineHeight="short">
                        {title}
                    </Text>
                    {description ? (
                        <Text color="fg.muted" mt="1" maxW="2xl">
                            {description}
                        </Text>
                    ) : null}
                </Box>
                {actions ? <HStack gap="2">{actions}</HStack> : null}
            </HStack>
            {children}
        </Stack>
    );
}

/** A section's main button: solid, with an icon. */
export function SectionButton({ icon, children, onClick }: { icon: string; children: ReactNode; onClick: () => void }) : ReactNode {
    return (
        <Button colorPalette="tilez" size="sm" onClick={onClick}>
            <IconGlyph name={icon} size={14} color="#ffffff" />
            {children}
        </Button>
    );
}

/** Rows in a panel; a spinner until they are loaded, and `empty` when there are none. */
export function PanelList({ isLoading = false, empty, children, ...rest }: { isLoading?: boolean; empty?: ReactNode; children: ReactNode } & Record<`data-${string}`, string>) : ReactNode {
    if (isLoading) {
        return (
            <HStack justifyContent="center" py="10">
                <Spinner color="fg.muted" />
            </HStack>
        );
    }

    if (Children.toArray(children).length === 0 && empty) {
        return empty;
    }

    return (
        <Box bg="bg.panel" borderRadius="xl" borderWidth="1px" borderColor="casa.groupBorder" overflow="hidden" css={{ '& > * + *': { borderTopWidth: '1px', borderColor: 'casa.groupDivider' } }} {...rest}>
            {children}
        </Box>
    );
}

/** An item in an `PanelList`: an icon, its name with badges, a line of detail, and its actions on the right. */
export function PanelRow({ icon, title, badges, detail, actions, ...rest }: { icon?: string; title: ReactNode; badges?: ReactNode; detail?: ReactNode; actions?: ReactNode } & Record<`data-${string}`, string | number>) : ReactNode {
    return (
        <HStack gap="4" px={{ base: '3', md: '4' }} py="3" minH="16" {...rest}>
            {icon ? (
                <Box flex="none" display="flex" alignItems="center" justifyContent="center" boxSize="9" borderRadius="lg" bg="bg.muted" hideBelow="sm">
                    <IconGlyph name={icon} size={16} color="#d4d4d8" />
                </Box>
            ) : null}
            <Box flex="1" minW="0">
                <HStack gap="2" flexWrap="wrap" rowGap="1">
                    <Text fontWeight="medium" overflowWrap="anywhere">
                        {title}
                    </Text>
                    {badges}
                </HStack>
                {detail ? (
                    <Text fontSize="sm" color="fg.muted" mt="0.5">
                        {detail}
                    </Text>
                ) : null}
            </Box>
            {actions ? (
                <HStack gap="2" flex="none">
                    {actions}
                </HStack>
            ) : null}
        </HStack>
    );
}

/** What can be done to a row, behind a "⋯" button. */
export interface RowAction {
    label: string;
    icon: string;
    onSelect: () => void;
    isDanger?: boolean;
}

export function RowMenu({ label, actions }: { label: string; actions: RowAction[] }) : ReactNode {
    if (actions.length === 0) {
        return null;
    }

    return (
        <Menu.Root positioning={{ placement: 'bottom-end' }} onSelect={(details) => actions.find((action) => action.label === details.value)?.onSelect()}>
            <Menu.Trigger asChild>
                <IconButton variant="ghost" size="sm" aria-label={label}>
                    <IconGlyph name="ellipsis" size={16} color="#d4d4d8" />
                </IconButton>
            </Menu.Trigger>
            <Portal>
                <Menu.Positioner className="chrome">
                    <Menu.Content minW="12rem">
                        {actions.map((action) => (
                            <Menu.Item key={action.label} value={action.label} color={action.isDanger ? 'fg.error' : undefined} _highlighted={action.isDanger ? { bg: 'bg.error', color: 'fg.error' } : {}}>
                                <IconGlyph name={action.icon} size={14} color={action.isDanger ? '#f87171' : '#d4d4d8'} />
                                {action.label}
                            </Menu.Item>
                        ))}
                    </Menu.Content>
                </Menu.Positioner>
            </Portal>
        </Menu.Root>
    );
}

/** A list with nothing in it: an icon, a line, and what to do about it. */
export function PanelEmpty({ icon, title, text, action }: { icon: string; title: string; text?: ReactNode; action?: ReactNode }) : ReactNode {
    return (
        <EmptyState.Root borderWidth="1px" borderStyle="dashed" borderColor="casa.groupBorder" borderRadius="xl">
            <EmptyState.Content>
                <EmptyState.Indicator>
                    <IconGlyph name={icon} size={32} color="#71717a" />
                </EmptyState.Indicator>
                <Stack gap="1" textAlign="center">
                    <EmptyState.Title>{title}</EmptyState.Title>
                    {text ? <EmptyState.Description>{text}</EmptyState.Description> : null}
                </Stack>
                {action}
            </EmptyState.Content>
        </EmptyState.Root>
    );
}
