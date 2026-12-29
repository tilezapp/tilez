import { useEffect, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { isRadarFrames } from '@tilez/driver-sdk';
import { lastValue } from '../../values/readings.ts';
import { isKeptStill } from '../../view/motion.ts';
import { useAppForeground, useScreenActive } from '../../view/screen_activity.ts';
import { TILE_FONT_FAMILY } from '../../view/theme.ts';
import { useTileEnvironment } from '../../view/tile_environment.ts';
import { frameMs, frameTime, mapPieces, shownFrame, type RadarTile } from './radar_tile.ts';

/** The place's mark: a dot with a dark ring, seen on the map and on the rain alike. */
const DOT = { radius: 7, color: '#ffffff', ring: 'rgba(0, 0, 0, 0.6)' } as const;

const LABEL: CSSProperties = {
    position: 'absolute',
    padding: '1px 5px',
    borderRadius: 4,
    background: 'rgba(0, 0, 0, 0.45)',
    color: '#e8e8e8',
    fontFamily: TILE_FONT_FAMILY,
    lineHeight: 1.3,
    pointerEvents: 'none',
    whiteSpace: 'nowrap',
};

/**
 * The content area of a `radar` tile (docs/specs/radar-tile.md): the dark map around the place, the
 * rain over it, the frames of the past two hours in turn (RD-3), the place marked (RD-4), the time
 * of the frame at the top left and the credits at the bottom right (RD-5). The square around the place covers the area,
 * cut at its edges where the area is not square (RD-6). Every frame's picture is in the drawing from
 * the start, only the one shown visible, so that each is loaded once and the loop does not flash.
 * Off screen or in the background, the loop stops.
 */
export function RadarTileView({ tile }: { tile: RadarTile }) : ReactNode {
    const environment = useTileEnvironment();
    const value = lastValue(environment.useReadings(tile, tile.dataSources[tile.options.source] ? tile.options.source : undefined));
    const radar = isRadarFrames(value) ? value : undefined;
    const { loop, showTime, rainOpacity } = tile.options;
    const screenShown = useScreenActive();
    const foreground = useAppForeground();
    const active = screenShown && foreground;
    const frames = radar?.frames ?? [];
    const pieces = useMemo(() => (radar ? mapPieces(radar) : []), [radar?.lat, radar?.lon, radar?.zoom, radar?.size, radar?.map.url, radar?.map.size]);
    const [index, setIndex] = useState(0);
    // A filter's id is the page's: each tile its own.
    const darkenId = `radar-darken-${useId().replace(/:/g, '')}`;
    const newest = frames.length - 1;
    // On a display's page only the latest frame shows (displays.md DY-22).
    const isLooping = loop && active && !isKeptStill();
    const shown = shownFrame(index, newest, isLooping);

    useEffect(() => {
        if (!isLooping || frames.length < 2) {
            return undefined;
        }

        const timer = setTimeout(() => setIndex((current) => (current >= newest ? 0 : current + 1)), frameMs(Math.min(index, newest), frames.length));

        return () => clearTimeout(timer);
    }, [isLooping, index, newest, frames.length]);

    if (!radar) {
        return null;
    }

    const size = radar.size;
    const frame = frames[shown];

    return (
        <div style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
            <svg viewBox={`0 0 ${size} ${size}`} preserveAspectRatio="xMidYMid slice" width="100%" height="100%" style={{ display: 'block' }} aria-label="Weather radar">
                {radar.map.darken ? (
                    // A light map shown dark (RD-4): colors inverted, hues turned back, most color taken out, a little
                    // dimmer. In sRGB, as CSS filters work: SVG's linear light would turn the hues green.
                    <filter id={darkenId} colorInterpolationFilters="sRGB">
                        <feComponentTransfer>
                            <feFuncR type="table" tableValues="1 0" />
                            <feFuncG type="table" tableValues="1 0" />
                            <feFuncB type="table" tableValues="1 0" />
                        </feComponentTransfer>
                        <feColorMatrix type="hueRotate" values="180" />
                        <feColorMatrix type="saturate" values="0.3" />
                        <feComponentTransfer>
                            <feFuncR type="linear" slope="0.75" />
                            <feFuncG type="linear" slope="0.78" />
                            <feFuncB type="linear" slope="0.85" />
                        </feComponentTransfer>
                    </filter>
                ) : null}
                <g filter={radar.map.darken ? `url(#${darkenId})` : undefined}>
                    {pieces.map((piece) => (
                        <image key={piece.url} href={piece.url} x={piece.left} y={piece.top} width={piece.size} height={piece.size} />
                    ))}
                </g>
                {frames.map((each, at) => (
                    <image key={each.image} href={each.image} x={0} y={0} width={size} height={size} opacity={at === shown ? rainOpacity / 100 : 0} />
                ))}
                <circle cx={size / 2} cy={size / 2} r={DOT.radius} fill={DOT.color} stroke={DOT.ring} strokeWidth={3} />
            </svg>
            {frames.length === 0 ? <div style={{ ...LABEL, left: 4, top: 4, fontSize: 13 }}>No radar here</div> : null}
            {showTime && frame ? (
                // At the top left, apart from the credits at the bottom: on a small tile they do not meet.
                <div style={{ ...LABEL, left: 4, top: 4, fontSize: 13 }} data-radar-time>
                    {frameTime(frame.time, environment.locale)}
                </div>
            ) : null}
            {/* On a narrow tile over several lines: the licenses ask for the whole of it (RD-19). */}
            <div style={{ ...LABEL, right: 4, bottom: 4, maxWidth: 'calc(100% - 8px)', boxSizing: 'border-box', fontSize: 9, opacity: 0.8, whiteSpace: 'normal', textAlign: 'right' }} data-radar-credits>
                {[radar.map.credit, radar.credit].filter((credit) => credit !== '').join(', ')}
            </div>
        </div>
    );
}
