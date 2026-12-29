import { createContext, useContext } from 'react';
import { compile } from '@tilez/layout';
import { STYLE_DEFAULTS, type TileStyle } from '@tilez/model';

// A tile's style (dashboard-editor spec §5.9, TS-1, TS-2; T-2, T-3): its own, else the
// dashboard's, else the defaults. The text color reaches the tile's content through a context; a
// tile type's own colors (a value's color, a switch's on and off) win over it, and those views do
// not ask for it.

/** What stays unset where nothing sets it: each has a default of its own kind (the content's position and size: as before, TL-6). */
type OptionalKey = 'text' | 'iconColor' | 'captionAlign' | 'contentPosition' | 'contentSize';

/**
 * A style with every property but the text color, whose default is each tile type's own, the
 * icon's color, whose default is the title's, the caption's alignment, the number's by default,
 * and the content's position and size.
 */
export type ResolvedTileStyle = { readonly [K in Exclude<keyof TileStyle, OptionalKey>]-?: NonNullable<TileStyle[K]> } & Pick<TileStyle, OptionalKey>;

/**
 * Where neither the tile nor the dashboard sets a property (TS-1, the owner's defaults): the legacy
 * tile, as `@tilez/model`'s `styles/defaults.json` has it (style-templates spec SY-1; why each value
 * is what it is: `styles/README.md` there).
 */
export const DEFAULT_TILE_STYLE: ResolvedTileStyle = STYLE_DEFAULTS.tileStyle;

/** The tile's style: its own over what the dashboard's styles give it (tile-styles.md TY-12), property by property, over the defaults. */
export function tileStyleOf(inherited: TileStyle | undefined, own: TileStyle | undefined) : ResolvedTileStyle {
    const style: Record<string, unknown> = { ...DEFAULT_TILE_STYLE };
    for (const layer of [inherited, own]) {
        for (const [key, value] of Object.entries(layer ?? {})) {
            if (value !== undefined) {
                style[key] = value;
            }
        }
    }

    return style as ResolvedTileStyle;
}

export const TileTextColorContext = createContext<string | undefined>(undefined);

/** The text color of the tile being drawn, or `fallback` (the look of before) where neither it nor the dashboard sets one. */
export function useTileTextColor(fallback: string) : string {
    return useContext(TileTextColorContext) ?? fallback;
}

/** A style rule as the value tile has it (dashboard-editor spec §5.10). */
export interface StyleRule {
    readonly when: string;
    readonly style: TileStyle;
    /** The caption while it holds (SR-8). */
    readonly caption?: string | undefined;
}

/** The rules that hold for `value`, top to bottom: none without a value, nor one whose condition cannot be worked out. */
function rulesThatHold(rules: readonly StyleRule[], value: number | null) : StyleRule[] {
    if (value === null) {
        return [];
    }

    return rules.filter((rule) => {
        try {
            const result = compile(rule.when).evaluate({ value });
            return typeof result === 'number' && result !== 0 && !Number.isNaN(result);
        } catch {
            return false;
        }
    });
}

/**
 * The style of the rules that hold for `value` (SR-2): top to bottom, a later one over an earlier
 * one, property by property. Undefined when no rule holds.
 */
export function styleOfRules(rules: readonly StyleRule[], value: number | null) : TileStyle | undefined {
    let style: Record<string, unknown> | undefined;
    for (const rule of rulesThatHold(rules, value)) {
        style = { ...style, ...Object.fromEntries(Object.entries(rule.style).filter(([, each]) => each !== undefined)) };
    }

    return style as TileStyle | undefined;
}

/** The caption of the last rule that holds for `value` and gives one (SR-8); undefined when none does. */
export function captionOfRules(rules: readonly StyleRule[], value: number | null) : string | undefined {
    return rulesThatHold(rules, value).reduce<string | undefined>((caption, rule) => rule.caption ?? caption, undefined);
}

/**
 * Lets a tile's view change its own style while a rule holds (a value tile's style rules): over the
 * tile's own, under nothing. `TileView` provides it; undefined puts the tile's own style back.
 */
export const TileStyleOverrideContext = createContext<(style: TileStyle | undefined) => void>(() => {});

/**
 * The tile's style as its frame draws it, a rule's over the tile's own (`TileView` provides it), for
 * what a tile's content draws by it: the gauge's style (docs/specs/gauge-styles.md).
 */
export const ResolvedTileStyleContext = createContext<ResolvedTileStyle>(DEFAULT_TILE_STYLE);

export function useResolvedTileStyle() : ResolvedTileStyle {
    return useContext(ResolvedTileStyleContext);
}
