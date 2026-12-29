import type { ReactNode } from 'react';
import { ALIGNMENT_LABELS, ALIGNMENTS, ICON_POSITION_LABELS, ICON_POSITIONS, NONE, TITLE_POSITION_LABELS, TITLE_POSITIONS, type Alignment, type ContentPosition, type IconPosition, type TileStyle, type TitlePosition } from '@tilez/model';
import type { ResolvedTileStyle } from '@tilez/tiles';
import { ColorField } from '../forms/color_fields.tsx';
import { ChoiceField, SetMark, TextFieldRow, ToggleRow } from '../forms/form_rows.tsx';
import { SettingsGroup } from '../settings/settings_ui.tsx';
import { ContentPositionRow } from './content_position_picker.tsx';
import { GaugeStyleRow } from './gauge_style_picker.tsx';

// A tile's or the dashboard's style (dashboard-editor spec §5.9, TS-1, TS-4; the shadow §5.11, DS-5):
// each property left empty takes the one below it, shown as its default (the dashboard's, else the
// defaults). A property set here has a bar at its left (tile-editor.md TE-1); one left empty says
// where its value comes from (TE-2); one set to what it would get anyway is not kept (TE-4).

/** The legacy text color, where neither the tile nor the dashboard sets one (T-2). */
const LEGACY_TEXT = '#ffffff';

/** A color as a default to show: "none" is shown as the absence of one. */
const shownColor = (color: string | undefined) : string | undefined => (color === NONE ? undefined : color);

type SizeKey = 'padding' | 'radius' | 'borderWidth' | 'titleHeight' | 'iconSize' | 'iconRadius' | 'iconMargin' | 'shadowBlur';

const SIZES: readonly { key: SizeKey; label: string }[] = [
    { key: 'padding', label: 'Padding' },
    { key: 'radius', label: 'Corner radius' },
    { key: 'borderWidth', label: 'Border width' },
    { key: 'titleHeight', label: 'Title height' },
];

/** The properties of the tile style a screen shows (TE-5): all but the gauge's style where it is edited with the gauge (issue #24). */
export function shownStyleKeys(style: TileStyle, hasGauge: boolean) : (keyof TileStyle)[] {
    return (Object.keys(style) as (keyof TileStyle)[]).filter((key) => style[key] !== undefined && (hasGauge || key !== 'gaugeStyle'));
}

export interface TileStyleFieldsProps {
    /** What is set here; a property left out takes `fallback`'s. */
    style: TileStyle;
    /** What a property left out comes to. */
    fallback: ResolvedTileStyle;
    /** Where a property left out comes from (TE-2): "Dashboard style", a style's name; "Default" where this gives nothing. */
    sourceOf?: ((key: keyof TileStyle) => string | undefined) | undefined;
    /** The colors the dashboard already uses. */
    known: readonly string[];
    /** Whether to offer the text color: not for a group, which has no text. */
    hasText: boolean;
    /** Whether to offer the gauge's style (docs/specs/gauge-styles.md): the dashboard's, the default for every gauge; a tile's is in its gauge's options (issue #24). */
    hasGauge?: boolean;
    /** Whether to offer the value's alignment (TS-15): a value tile's, and the dashboard's for every value tile. */
    hasValue?: boolean;
    /** Whether to offer the content's position and size (tile-layout.md TL-2, TL-4): a value, a light or a switch tile's, and the dashboard's. */
    hasContent?: boolean;
    onChange: (style: TileStyle) => void;
}

export function TileStyleFields({ style, fallback, sourceOf, known, hasText, hasGauge = false, hasValue = false, hasContent = false, onChange }: TileStyleFieldsProps) : ReactNode {
    const set = <K extends keyof TileStyle>(key: K, value: TileStyle[K] | undefined) : void => {
        const { [key]: _old, ...rest } = style;
        // Set to what it would get anyway: not kept, so that it follows what is below it (TE-4).
        const isAsBelow = value === (fallback as Record<string, unknown>)[key];

        onChange(value === undefined || isAsBelow ? rest : { ...rest, [key]: value });
    };
    const from = (key: keyof TileStyle) : string => sourceOf?.(key) ?? 'Standard';
    const asPosition = (align: Alignment | undefined) : ContentPosition | undefined => (align === undefined || !hasValue ? undefined : `middle-${align}`);
    const ownPosition = style.contentPosition ?? asPosition(style.valueAlign);
    const positionBelow: ContentPosition = fallback.contentPosition ?? asPosition(fallback.valueAlign) ?? 'middle-center';
    const mark = (key: keyof TileStyle, row: ReactNode) : ReactNode => (
        <SetMark key={key} isSet={style[key] !== undefined}>
            {row}
        </SetMark>
    );
    const size = (key: SizeKey, label: string) : ReactNode => mark(
        key,
        <TextFieldRow
            label={label}
            type="number"
            range={{ min: 0 }}
            value={style[key] === undefined ? undefined : String(style[key])}
            placeholder={`${from(key)} (${fallback[key]})`}
            onChange={(typed) => {
                const number = typed === undefined ? undefined : Number(typed);
                if (number === undefined || (Number.isFinite(number) && number >= 0)) {
                    set(key, number);
                }
            }}
        />,
    );
    // The shadow's offset: below 0 is to the left or upwards.
    const offset = (key: 'shadowX' | 'shadowY', label: string) : ReactNode => mark(
        key,
        <TextFieldRow
            label={label}
            type="number"
            value={style[key] === undefined ? undefined : String(style[key])}
            placeholder={`${from(key)} (${fallback[key]})`}
            onChange={(typed) => {
                const number = typed === undefined ? undefined : Number(typed);
                if (number === undefined || Number.isFinite(number)) {
                    set(key, number);
                }
            }}
        />,
    );
    const alignment = (key: 'titleAlign' | 'valueAlign' | 'captionAlign', label: string) : ReactNode => {
        // The caption's has no alignment of its own by default: it follows the value's (SR-9).
        const shown = key === 'captionAlign' ? (fallback.captionAlign === undefined ? 'same as the value' : ALIGNMENT_LABELS[fallback.captionAlign]) : ALIGNMENT_LABELS[fallback[key]];

        return mark(
            key,
            <ChoiceField
                label={label}
                options={ALIGNMENTS.map((align) => ({ value: align, label: ALIGNMENT_LABELS[align] }))}
                value={style[key]}
                onChange={(chosen) => set(key, chosen as Alignment | undefined)}
                isOptional
                noneLabel={`${from(key)} (${shown})`}
                placeholder={`${from(key)} (${shown})`}
            />,
        );
    };
    const color = (key: 'background' | 'border' | 'titleBackground' | 'title' | 'text' | 'iconColor' | 'iconBackground' | 'shadowColor' | 'captionColor', label: string, description?: string) : ReactNode => mark(
        key,
        <ColorField
            label={label}
            description={description}
            value={style[key]}
            fallback={key === 'text' ? (fallback.text ?? LEGACY_TEXT) : key === 'iconColor' ? (fallback.iconColor ?? style.title ?? fallback.title) : shownColor(fallback[key])}
            source={from(key)}
            // "none" where it means something (TS-6): no background, no border, no title background.
            none={key === 'title' || key === 'text' || key === 'iconColor' || key === 'shadowColor' || key === 'captionColor' ? undefined : NONE}
            known={known}
            onChange={(value) => set(key, value)}
        />,
    );
    const toggle = (key: 'showBackground' | 'titleUppercase' | 'shadow', label: string, detail: string) : ReactNode => mark(
        key,
        <ToggleRow
            label={label}
            detail={`${detail}${from(key)}: ${fallback[key] ? 'on' : 'off'}`}
            checked={style[key] ?? fallback[key]}
            onChange={(checked) => set(key, checked)}
        />,
    );

    return (
        <>
            <SettingsGroup title="Colors">
                {toggle('showBackground', 'Background, border and shadow', 'Off hides all three, for a tile placed over others. ')}
                {color('background', 'Background')}
                {color('border', 'Border')}
                {color('title', 'Title', 'The title, and its icon unless that has a color of its own.')}
                {color('titleBackground', 'Title background', 'Fills the title row out to the edges of the tile.')}
                {hasText ? color('text', 'Text', 'For text that has no color of its own.') : null}
            </SettingsGroup>
            {hasGauge ? (
                <SettingsGroup title="Gauge" note="A gauge's colors and thresholds are set in each tile's dialog.">
                    {mark('gaugeStyle', <GaugeStyleRow value={style.gaugeStyle} fallback={fallback.gaugeStyle} onChange={(gaugeStyle) => set('gaugeStyle', gaugeStyle)} />)}
                </SettingsGroup>
            ) : null}
            {hasValue ? (
                <SettingsGroup title="Value" note="The number and unit on a value tile, and the caption below them.">
                    {hasContent ? null : alignment('valueAlign', 'Alignment')}
                    {mark(
                        'captionSize',
                        <TextFieldRow
                            label="Caption size"
                            type="number"
                            range={{ min: 10, max: 400 }}
                            value={style.captionSize === undefined ? undefined : String(style.captionSize)}
                            placeholder={`${from('captionSize')} (${fallback.captionSize})`}
                            detail="In percent of the title height."
                            onChange={(typed) => {
                                const number = typed === undefined ? undefined : Number(typed);
                                if (number === undefined || (Number.isFinite(number) && number >= 10 && number <= 400)) {
                                    set('captionSize', number);
                                }
                            }}
                        />,
                    )}
                    {color('captionColor', 'Caption color')}
                    {alignment('captionAlign', 'Caption alignment')}
                </SettingsGroup>
            ) : null}
            {hasContent ? (
                <SettingsGroup title="Content" note="The number on a value tile, or the icon on a light or a switch. Size is a percentage of the tile; leave it empty to fill the tile.">
                    <SetMark isSet={style.contentPosition !== undefined || (hasValue && style.valueAlign !== undefined)}>
                        <ContentPositionRow
                            value={ownPosition}
                            fallback={positionBelow}
                            source={from(style.contentPosition === undefined && fallback.contentPosition === undefined ? 'valueAlign' : 'contentPosition')}
                            onChange={(position) => {
                                // The position over a value tile's alignment (TL-6): set, it takes its place; one as below it is not kept (TE-4).
                                const { contentPosition: _position, valueAlign: _align, ...rest } = style;
                                onChange(position === undefined || position === positionBelow ? rest : { ...rest, contentPosition: position });
                            }}
                        />
                    </SetMark>
                    {mark(
                        'contentSize',
                        <TextFieldRow
                            label="Size"
                            type="number"
                            range={{ min: 10, max: 100 }}
                            value={style.contentSize === undefined ? undefined : String(style.contentSize)}
                            placeholder={fallback.contentSize === undefined ? 'Fill' : `${from('contentSize')} (${fallback.contentSize})`}
                            detail="In percent, 10 to 100."
                            onChange={(typed) => {
                                const number = typed === undefined ? undefined : Number(typed);
                                if (number === undefined || (Number.isFinite(number) && number >= 10 && number <= 100)) {
                                    set('contentSize', number);
                                }
                            }}
                        />,
                    )}
                </SettingsGroup>
            ) : null}
            <SettingsGroup title="Title">
                {alignment('titleAlign', 'Alignment')}
                {mark(
                    'titlePosition',
                    <ChoiceField
                        label="Position"
                        options={TITLE_POSITIONS.map((position) => ({ value: position, label: TITLE_POSITION_LABELS[position] }))}
                        value={style.titlePosition}
                        onChange={(chosen) => set('titlePosition', chosen as TitlePosition | undefined)}
                        isOptional
                        noneLabel={`${from('titlePosition')} (${TITLE_POSITION_LABELS[fallback.titlePosition].toLowerCase()})`}
                        placeholder={`${from('titlePosition')} (${TITLE_POSITION_LABELS[fallback.titlePosition].toLowerCase()})`}
                    />,
                )}
                {toggle('titleUppercase', 'Title in capitals', '')}
            </SettingsGroup>
            <SettingsGroup title="Icon" note="The icon chosen in the tile's dialog. Sizes in pixels.">
                {mark(
                    'iconPosition',
                    <ChoiceField
                        label="Position"
                        options={ICON_POSITIONS.map((position) => ({ value: position, label: ICON_POSITION_LABELS[position] }))}
                        value={style.iconPosition}
                        onChange={(chosen) => set('iconPosition', chosen as IconPosition | undefined)}
                        isOptional
                        noneLabel={`${from('iconPosition')} (${ICON_POSITION_LABELS[fallback.iconPosition]})`}
                        placeholder={`${from('iconPosition')} (${ICON_POSITION_LABELS[fallback.iconPosition]})`}
                    />,
                )}
                {size('iconSize', 'Size')}
                {color('iconColor', 'Color', 'The title\'s color when left empty.')}
                {color('iconBackground', 'Background', 'With a background, Size sets the background\'s size; the icon fits inside it.')}
                {size('iconRadius', 'Corner radius')}
                {size('iconMargin', 'Margin')}
            </SettingsGroup>
            <SettingsGroup title="Shadow" note="Drawn outside the tile. Sizes in pixels.">
                {toggle('shadow', 'Shadow', '')}
                {(style.shadow ?? fallback.shadow) ? (
                    <>
                        {color('shadowColor', 'Color')}
                        {offset('shadowX', 'Right')}
                        {offset('shadowY', 'Down')}
                        {size('shadowBlur', 'Blur')}
                    </>
                ) : null}
            </SettingsGroup>
            <SettingsGroup title="Sizes" note="In pixels. Leave empty for the standard size.">
                {SIZES.map(({ key, label }) => size(key, label))}
            </SettingsGroup>
        </>
    );
}
