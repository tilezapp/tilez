import type { HostInfo } from '@tilez/bridge';

// The page and the menu background, taken from the legacy MAUI app: Resources/Styles/Colors.xaml and
// the XAML of MainPage and SideMenu; the chrome's own colors after them (specs/look.md). Chakra's
// `casa.*` tokens are made from these (ui/chakra.tsx); canvases take them as they are. The look of
// the tiles is in `@tilez/tiles`.

export const PAGE_BACKGROUND = '#000000';
export const MENU_BACKGROUND = '#202020';
export const MENU_BUTTON_COLOR = '#ffffff';
/** The save button while there are changes that are not saved (edit mode; not in the legacy app). */
export const UNSAVED_COLOR = '#ffa500';
/**
 * The app icon's two greens (public/app-icon.svg), the brand's colors (the owner, 2026-11-06): the
 * first screen, Load, Home and Tilez Cloud's screens, as Chakra's `tilez` palette (ui/chakra.tsx).
 */
export const BRAND_GREEN = '#339C0B';
export const BRAND_DARK_GREEN = '#134500';
/** The green as text and icons on black: the icon's green is too dark for small text there. */
export const BRAND_GREEN_TEXT = '#7BCB55';

/** The current screen's mark, edit mode, the main button (look LK-1, LK-4): the brand's green since 2026-11-06 (blue before). */
export const ACCENT_COLOR = BRAND_GREEN;
/** Edit mode's group in the menu: the accent, faint. */
export const ACCENT_TINT = 'rgba(51, 156, 11, 0.20)';

/** A screen's square in the menu, and rows in the chrome. */
export const RAISED_BACKGROUND = '#2e2e2e';
/** Lines between groups. */
export const LINE_COLOR = '#3a3a3a';
/** Text and icons that are there but not chosen. */
export const MUTED_COLOR = '#a0a0a0';
/**
 * What floats over the tiles (the selected tile's toolbar, dashboard-editor L-11): light, as most tiles
 * and the page are dark, so that it stands out on them; its dark ring keeps it apart from a light tile.
 */
export const FLOATING_BACKGROUND = '#f4f4f5';
export const FLOATING_ICON_COLOR = '#18181b';
export const FLOATING_DANGER_COLOR = '#c81e1e';
export const FLOATING_HOVER = '#d9d9de';
export const FLOATING_PRESSED = '#c4c4cc';
export const FLOATING_LINE = '#b4b4bd';
export const FLOATING_SHADOW = '0 0 0 2px rgba(0, 0, 0, 0.7), 0 6px 20px rgba(0, 0, 0, 0.7)';

/**
 * A settings group's title, border, and the lines between its rows (look LK-13, the owner,
 * 2026-10-27): Chakra's defaults (`fg.muted`, `border.muted`) made the groups hard to see on black.
 */
export const GROUP_TITLE_COLOR = BRAND_GREEN_TEXT;
export const GROUP_BORDER_COLOR = '#3f3f46';
export const GROUP_DIVIDER_COLOR = '#27272a';

/**
 * Locale for numbers: the operating system's regional format, as the legacy app used (.NET current
 * culture). The shell passes it in `casaHost.locale`; without it the engine's default is used,
 * which follows the language setting instead.
 */
export const NUMBER_LOCALE: string | undefined = (globalThis as { casaHost?: HostInfo }).casaHost?.locale;
