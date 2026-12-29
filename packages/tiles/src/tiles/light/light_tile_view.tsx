import { useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { contentAnchor, type Alignment } from '@tilez/model';
import { hexToRgb } from '@tilez/util';
import { drawElements } from '../../elements/layout_elements.ts';
import { CanvasView } from '../../view/canvas_view.tsx';
import { ContentRoom } from '../../view/content_room.tsx';
import { useLegacyIcon } from '../../view/icons.ts';
import { stopEvent } from '../../view/picker_card.tsx';
import { useTapCommand } from '../../view/tap_command.ts';
import { TILE_FONT_FAMILY } from '../../view/theme.ts';
import { useTileEnvironment } from '../../view/tile_environment.ts';
import { useTilePress } from '../../view/tile_press.ts';
import { TileStyleOverrideContext, useResolvedTileStyle } from '../../view/tile_style.ts';
import { LightCard } from './light_card.tsx';
import { CHIP_BOX, CHIP_SIZE, changedReadings, chipFits, hasControls, levelChipOf, lightCommand, lightState, lightTileElements, lightTileStyle, type LevelChip, type LightChange, type LightTile } from './light_tile.ts';

/** How long a press is held to open the card (LT-9). */
const HOLD_MS = 500;
/** A press that moves further is a scroll, not a hold. */
const HOLD_SLOP = 10;

/** The chip's tint: the light's color, faint behind the text and stronger around it. */
function tintOf(color: string, alpha: number) : string {
    const rgb = hexToRgb(color);

    return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})` : `rgba(255, 255, 255, ${alpha})`;
}

/** Where the chip goes across, as the icon above it (tile-layout.md QL-1): from the content's left, its middle or its right. */
const CHIP_ACROSS: Readonly<Record<Alignment, CSSProperties>> = {
    left: { left: 0 },
    center: { left: '50%', transform: 'translateX(-50%)' },
    right: { right: 0 },
};

/** The chip's text size, from the content's (`CHIP_SIZE`, which `chipFits` works with too). */
const CHIP_FONT = `max(${CHIP_SIZE.minFont}px, min(${CHIP_SIZE.fontOfHeight * 100}cqh, ${CHIP_SIZE.fontOfWidth * 100}cqw))`;

/**
 * The level chip (LT-10): in the DOM over the canvas, under the icon and lined up with it, its size
 * from the tile's (container units) but never less than a finger needs (the owner, 2026-11-10: it was
 * too small on most tiles; tile-layout.md QL-1). A tap opens the card; it
 * neither starts a hold nor switches the light.
 */
function LevelChipButton({ chip, align, onPress }: { chip: LevelChip; align: Alignment; onPress() : void }) : ReactNode {
    return (
        <button
            type="button"
            aria-label={`Brightness and color: ${chip.text}`}
            title="Brightness and color"
            onPointerDown={stopEvent}
            onContextMenu={(event) => event.preventDefault()}
            onClick={(event) => {
                stopEvent(event);
                onPress();
            }}
            style={{
                // Sized by its text, lined up with the icon, so that it keeps its shape on a narrow tile.
                position: 'absolute',
                ...CHIP_ACROSS[align],
                // From just under the icon (its box ends at two thirds), growing down; shown only where it fits (`chipFits`).
                top: `${CHIP_BOX.top * 100}%`,
                maxWidth: '100%',
                boxSizing: 'border-box',
                minHeight: CHIP_SIZE.minHeight,
                display: 'flex',
                alignItems: 'center',
                gap: '0.3em',
                padding: '0.35em 0.9em',
                border: `1px solid ${chip.tint ? tintOf(chip.tint, 0.55) : 'rgba(255, 255, 255, 0.14)'}`,
                borderRadius: 999,
                background: chip.tint ? tintOf(chip.tint, 0.22) : 'rgba(255, 255, 255, 0.06)',
                color: chip.tint ? '#f2f2f2' : '#a0a0a0',
                fontFamily: TILE_FONT_FAMILY,
                fontSize: CHIP_FONT,
                fontWeight: 600,
                lineHeight: 1,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
                touchAction: 'manipulation',
            }}
        >
            {chip.text}
            <span aria-hidden="true" style={{ opacity: 0.7 }}>›</span>
        </button>
    );
}

/** The size of the content's room, in pixels, as it changes; undefined until measured. */
function useRoomSize(area: RefObject<HTMLDivElement | null>) : { width: number; height: number } | undefined {
    const [size, setSize] = useState<{ width: number; height: number }>();

    useEffect(() => {
        const element = area.current;
        if (!element) {
            return undefined;
        }

        const observer = new ResizeObserver(() => {
            const width = element.clientWidth;
            const height = element.clientHeight;
            // The same size again keeps the same object, so that nothing draws again for it.
            setSize((previous) => (previous !== undefined && previous.width === width && previous.height === height ? previous : { width, height }));
        });
        observer.observe(element);

        return () => observer.disconnect();
    }, [area]);

    return size;
}

/**
 * The content area of a `light` tile (docs/specs/light-tile.md): its icon in the light's color and
 * its level chip; a tap switches the light, a hold or a tap on the chip opens its card.
 */
export function LightTileView({ tile }: { tile: LightTile }) : ReactNode {
    const { source } = tile.options;
    const environment = useTileEnvironment();
    const readings = environment.useReadings(tile, source);
    const tap = useTapCommand(tile, source);
    const send = environment.useCommand(tile, source);
    const icon = useLegacyIcon(tile.options.icon);
    const state = lightState(readings);
    const { contentPosition, contentSize } = useResolvedTileStyle();
    const canOpen = hasControls(state);

    // The style when on or off over the tile's own (tile-layout.md TL-5), as a switch's.
    const setOverride = useContext(TileStyleOverrideContext);
    const styleKey = JSON.stringify(lightTileStyle(tile, state) ?? null);
    useEffect(() => {
        setOverride(styleKey === 'null' ? undefined : (JSON.parse(styleKey) as ReturnType<typeof lightTileStyle>));
    }, [styleKey, setOverride]);
    useEffect(() => () => setOverride(undefined), [setOverride]);
    const area = useRef<HTMLDivElement>(null);
    const roomSize = useRoomSize(area);
    // A chip only where it fits whole; on a smaller tile a hold opens the card (issue #47).
    const chip = roomSize && chipFits(roomSize.width, roomSize.height) ? levelChipOf(state) : undefined;
    const [anchor, setAnchor] = useState<DOMRect | null>(null);

    // A hold: a timer from the press, canceled by letting go or moving; when it fires, the click
    // that ends the press does not switch the light.
    const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | undefined>(undefined);
    const held = useRef(false);
    const cancelHold = () : void => {
        if (hold.current) {
            clearTimeout(hold.current.timer);
            hold.current = undefined;
        }
    };
    useEffect(() => cancelHold, []);

    const open = () : void => setAnchor(area.current?.closest('[data-tile]')?.getBoundingClientRect() ?? area.current?.getBoundingClientRect() ?? null);
    const change = (next: LightChange) : void => {
        const { command, argument } = lightCommand(next);
        send(command, argument, changedReadings(readings, next)).catch((error: unknown) => {
            // The tile shows the failure with its warning mark; this is for the console.
            console.warn(`${tile.label ?? tile.type}: ${command}: ${error instanceof Error ? error.message : String(error)}`);
        });
    };
    const toggle = () : void => {
        if (held.current) {
            held.current = false;
            return;
        }
        const next = state.on !== true;
        void tap(next ? 'on' : 'off', undefined, changedReadings(readings, { on: next }));
    };

    // A tap anywhere on the tile switches it, a hold anywhere opens its card (the owner, 2026-11-10: the whole tile).
    useTilePress({
        onPointerDown: (event) => {
            held.current = false;
            cancelHold();
            if (canOpen) {
                hold.current = {
                    x: event.clientX,
                    y: event.clientY,
                    timer: setTimeout(() => {
                        hold.current = undefined;
                        held.current = true;
                        open();
                    }, HOLD_MS),
                };
            }
        },
        onPointerMove: (event) => {
            if (hold.current && Math.hypot(event.clientX - hold.current.x, event.clientY - hold.current.y) > HOLD_SLOP) {
                cancelHold();
            }
        },
        onPointerUp: cancelHold,
        onPointerCancel: cancelHold,
        onPointerLeave: cancelHold,
        onContextMenu: (event) => event.preventDefault(),
        onClick: toggle,
    });

    return (
        // The icon and its chip in the content's room (tile-layout.md TL-4).
        <ContentRoom size={contentSize} position={contentPosition}>
            <div
                ref={area}
                // A size container: the chip's text follows the tile's size.
                style={{ position: 'absolute', inset: 0, containerType: 'size' } as CSSProperties}
            >
                <CanvasView deps={[JSON.stringify(state), icon, contentPosition, chip !== undefined]} draw={(ctx, width, height) => drawElements(ctx, { left: 0, top: 0, width, height }, lightTileElements(state, icon, contentPosition, chip !== undefined))} />
                {chip ? <LevelChipButton chip={chip} align={contentPosition ? contentAnchor(contentPosition).horizontal : 'center'} onPress={open} /> : null}
                {anchor && <LightCard anchor={anchor} title={tile.label ?? 'Light'} state={state} onChange={change} onClose={() => setAnchor(null)} />}
            </div>
        </ContentRoom>
    );
}
