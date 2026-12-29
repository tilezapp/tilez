import type { Reading } from '@tilez/driver-sdk';
import { LIGHT_COLOR, contentAnchor, type ContentPosition, type TileOf, type TileStyle } from '@tilez/model';
import { hexToRgb, hsvToHex, kelvinToHex } from '@tilez/util';
import { anchoredBox } from '../../elements/content_place.ts';
import type { IconDefinition } from '../../elements/icon.ts';
import { iconElement, type LayoutElement } from '../../elements/layout_elements.ts';

/**
 * The `light` tile (docs/specs/light-tile.md, issue #36; the legacy `LightTile`): its icon in the
 * light's color while it is on, gray while it is off or not known. Where it can do more than switch,
 * a chip under the icon says its level (or on or off) in a tint of its color. A tap switches it; a
 * tap on the chip, or a hold, opens a card for its level, white tone and color, where it has them.
 * Every change shows at once and goes to its source's driver.
 *
 * The legacy tile sent a toggle, which the driver turned into on or off from what it last knew;
 * this one sends the state the tile shows, so that two quick taps cannot cancel each other.
 */

export type LightTile = TileOf<'light'>;

/** `Yellow` and `Gray`, as the legacy view had them: a light without colors is yellow when on. */
export const LIGHT_ON_COLOR = '#ffff00';
export const LIGHT_OFF_COLOR = '#808080';

/** White tones offered where the driver says none (LT-11), in kelvin. */
export const WHITE_RANGE = { min: 2200, max: 6500 } as const;

/** What a light is and can do, from its source's last reading (LT-1, LT-2). */
export interface LightState {
    on: boolean | null;
    /** 0–100, where it dims. */
    level: number | undefined;
    /** `#rrggbb`, where it has colors. */
    color: string | undefined;
    /** Kelvin, where it has white tones. */
    colorTemperature: number | undefined;
    /** Which of the two it shows, where it says. */
    mode: 'CT' | 'RGB' | undefined;
    canDim: boolean;
    canWhite: boolean;
    canColor: boolean;
}

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const numberOf = (value: unknown) : number | undefined => {
    const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;

    return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
};

function onOf(value: unknown) : boolean | null {
    if (typeof value === 'boolean') {
        return value;
    }
    if (value === 'on' || value === 'off') {
        return value === 'on';
    }

    return null;
}

/**
 * The color of a record: its `color` where that is `#rrggbb`; else from `hue` and `saturation`,
 * each 0–100, as Hubitat reports them (LT-1).
 */
function colorOf(record: Record<string, unknown>) : string | undefined {
    if (typeof record.color === 'string' && hexToRgb(record.color)) {
        return record.color.toLowerCase();
    }
    const hue = numberOf(record.hue);
    const saturation = numberOf(record.saturation);

    return hue !== undefined && saturation !== undefined ? hsvToHex({ h: hue * 3.6, s: saturation / 100, v: 1 }) : undefined;
}

export function lightState(readings: Reading[] | null | undefined) : LightState {
    const value = readings?.at(-1)?.value;
    if (isRecord(value)) {
        const level = numberOf(value.level);
        const colorTemperature = numberOf(value.colorTemperature);
        const color = colorOf(value);
        const mode = typeof value.colorMode === 'string' ? value.colorMode.toUpperCase() : undefined;

        return {
            on: onOf(value.switch),
            level,
            color,
            colorTemperature,
            mode: mode === 'CT' || mode === 'RGB' ? mode : undefined,
            canDim: level !== undefined,
            canWhite: colorTemperature !== undefined,
            canColor: color !== undefined,
        };
    }
    // A source of a level alone (Hue's `brightness`): on above 0.
    const level = typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    if (level !== undefined) {
        return { on: level > 0, level, color: undefined, colorTemperature: undefined, mode: undefined, canDim: true, canWhite: false, canColor: false };
    }

    return { on: onOf(value), level: undefined, color: undefined, colorTemperature: undefined, mode: undefined, canDim: false, canWhite: false, canColor: false };
}

/** Whether the light can do more than switch: then a hold and its chip open its card (LT-9, LT-10). */
export const hasControls = (state: LightState) : boolean => state.canDim || state.canWhite || state.canColor;

/** The icon's color while on (LT-6): its color, or the white of its tone, or yellow. */
export function lightColor(state: LightState) : string {
    const white = state.colorTemperature !== undefined ? kelvinToHex(state.colorTemperature) : undefined;
    if (state.mode === 'RGB' && state.color) {
        return state.color;
    }
    if (state.mode === 'CT' && white) {
        return white;
    }

    return state.color ?? white ?? LIGHT_ON_COLOR;
}

/** The chip under the icon (LT-6, LT-10): what it says, and the light's color to tint it with while on. */
export interface LevelChip {
    readonly text: string;
    readonly tint: string | undefined;
}

/**
 * The chip, for a light that can do more than switch and whose state is known: its level while on
 * ("On" where it does not dim), "Off" while off; a tap on it opens the card.
 */
export function levelChipOf(state: LightState) : LevelChip | undefined {
    if (!hasControls(state) || state.on === null) {
        return undefined;
    }
    if (!state.on) {
        return { text: 'Off', tint: undefined };
    }

    return { text: state.canDim && state.level !== undefined ? `${Math.round(state.level)}%` : 'On', tint: lightColor(state) };
}

/** Where the chip goes, in parts of the content area: under the icon, centered (the view places it). */
export const CHIP_BOX = { top: 0.72, height: 0.18 } as const;

/**
 * The chip's size (LT-10): its text a part of the content's height or width, never less than
 * `minFont` pixels; its height the text's, 0.35 of it above and below, and a pixel of border each
 * side, never less than a finger's `minHeight`. The view's style is made from these.
 */
export const CHIP_SIZE = { minFont: 13, fontOfHeight: 0.15, fontOfWidth: 0.16, minHeight: 32, widestInFonts: 4.4 } as const;

/**
 * Whether the chip fits whole under the icon in a content area of this size (in pixels): its height
 * under the icon, and its width at its widest text, "100% ›" (`widestInFonts` of its text size, with
 * its padding; measured in Chrome), so that it does not come and go as the level changes. Where it
 * does not fit, the tile shows no chip, and a hold opens the card (the owner, 2026-11-13, issue #47).
 */
export function chipFits(width: number, height: number) : boolean {
    const font = Math.max(CHIP_SIZE.minFont, Math.min(height * CHIP_SIZE.fontOfHeight, width * CHIP_SIZE.fontOfWidth));
    const chipHeight = Math.max(CHIP_SIZE.minHeight, font * 1.7 + 2);
    const chipWidth = font * CHIP_SIZE.widestInFonts + 2;

    return chipHeight <= height * (1 - CHIP_BOX.top) && chipWidth <= width;
}

/**
 * The icon: the whole area, or above the chip where there is one (LT-7); at the tile style's content
 * position (tile-layout.md TL-2), across only above a chip, which stays under it in the middle.
 * `showsChip`: whether the view shows the chip; it does not where the chip does not fit (`chipFits`).
 */
export function lightTileElements(state: LightState, icon: IconDefinition | undefined, position?: ContentPosition, showsChip = levelChipOf(state) !== undefined) : LayoutElement[] {
    const color = state.on === true ? lightColor(state) : LIGHT_OFF_COLOR;
    if (!showsChip || !levelChipOf(state)) {
        const { constraints, align, valign } = anchoredBox(position, 'parent.width*0.8', 'parent.height*0.8');

        return [iconElement(constraints, icon, color, { fill: true, align, valign })];
    }

    const align = position === undefined ? 'center' : contentAnchor(position).horizontal;
    const across = align === 'left' ? { left: 'parent.left' } : align === 'right' ? { right: 'parent.right' } : { centerX: 'parent.center.X' };

    return [iconElement({ ...across, top: 'parent.top + parent.height*0.04', w: 'parent.width*0.8', h: 'parent.height*0.62' }, icon, color, { fill: true, align })];
}

/**
 * The tile's style while the light is on or off, over its own (tile-layout.md TL-5), as a switch's:
 * `onStyle` while it is on, its background `light` being the color the light shows; `offStyle`
 * while it is off or not yet known.
 */
export function lightTileStyle(tile: LightTile, state: LightState) : TileStyle | undefined {
    if (state.on !== true) {
        return tile.options.offStyle;
    }

    const style = tile.options.onStyle;

    return style?.background === LIGHT_COLOR ? { ...style, background: lightColor(state) } : (style as TileStyle | undefined);
}

/** A change the card makes (LT-11). */
export type LightChange = { on: boolean } | { level: number } | { colorTemperature: number } | { color: string };

/** The command for a change, the same for every driver (LT-4). */
export function lightCommand(change: LightChange) : { command: string; argument?: unknown } {
    if ('on' in change) {
        return { command: change.on ? 'on' : 'off' };
    }
    if ('level' in change) {
        return { command: 'setLevel', argument: Math.round(change.level) };
    }
    if ('colorTemperature' in change) {
        return { command: 'setColorTemperature', argument: Math.round(change.colorTemperature) };
    }

    return { command: 'setColor', argument: change.color };
}

/**
 * The readings to show at once after a change, in the reading's own form: a record changed (a level
 * or a color switches the light on, LT-12), or a level or on/off of their own.
 */
export function changedReadings(readings: Reading[] | null | undefined, change: LightChange) : Reading[] {
    const last = readings?.at(-1);
    const value = last?.value;
    let changed: unknown;
    if (isRecord(value)) {
        changed = 'on' in change
            ? { ...value, switch: change.on ? 'on' : 'off' }
            : 'level' in change
              ? { ...value, level: Math.round(change.level), switch: change.level > 0 ? 'on' : 'off' }
              : 'colorTemperature' in change
                ? { ...value, colorTemperature: Math.round(change.colorTemperature), colorMode: 'CT', switch: 'on' }
                : { ...value, color: change.color, colorMode: 'RGB', switch: 'on' };
    } else if (typeof value === 'number') {
        changed = 'on' in change ? (change.on ? (value > 0 ? value : 100) : 0) : 'level' in change ? Math.round(change.level) : value;
    } else if (typeof value === 'boolean') {
        changed = 'on' in change ? change.on : value;
    } else {
        changed = 'on' in change ? (change.on ? 'on' : 'off') : value;
    }

    return [{ ...last, value: changed }];
}

/** The card's ready colors (LT-11): two whites (as tones where the light has them), then six colors. */
export const SWATCHES: readonly { label: string; color: string; kelvin?: number }[] = [
    { label: 'Warm white', color: kelvinToHex(2700), kelvin: 2700 },
    { label: 'Cool white', color: kelvinToHex(5500), kelvin: 5500 },
    { label: 'Red', color: '#ff3b30' },
    { label: 'Orange', color: '#ff9500' },
    { label: 'Yellow', color: '#ffd60a' },
    { label: 'Green', color: '#34c759' },
    { label: 'Blue', color: '#0a84ff' },
    { label: 'Purple', color: '#bf5af2' },
];

/** The change a swatch makes: a white tone where the light has them, else its color. */
export const swatchChange = (swatch: (typeof SWATCHES)[number], state: LightState) : LightChange =>
    swatch.kelvin !== undefined && state.canWhite ? { colorTemperature: swatch.kelvin } : { color: swatch.color };
