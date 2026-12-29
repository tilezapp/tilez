import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isWeatherForecast, type WeatherForecast } from '@tilez/driver-sdk';
import { drawText } from '../../elements/flex_label.ts';
import type { IconDefinition } from '../../elements/icon.ts';
import { lastValue } from '../../values/readings.ts';
import { CanvasView } from '../../view/canvas_view.tsx';
import { findLegacyIcon } from '../../view/icons.ts';
import { TILE_FONT, TILE_FONT_FAMILY } from '../../view/theme.ts';
import { useTileTextColor } from '../../view/tile_style.ts';
import { useTileEnvironment } from '../../view/tile_environment.ts';
import { creditTextFor, DIM_COLOR, drawForecast, forecastContent, forecastLayout, iconNamesOf, type ForecastTile } from './forecast_tile.ts';

const MINUTE = 60_000;
/** The line under the forecast that names whose it is and links there, where its license asks for that (WT-11). The apps' windows open no other sites; a browser does. */
const CREDIT_HEIGHT = 12;
const CREDIT_FONT_SIZE = 9;

/** The time, moved on each minute: "now" for which hours and slots are past. */
function useMinute() : number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), MINUTE);
        return () => clearInterval(timer);
    }, []);

    return now;
}

/** The icons by name, loaded as they are asked for; the version changes when one arrives. */
function useIcons(names: readonly string[]) : { lookup: (name: string) => IconDefinition | undefined; version: number } {
    const loaded = useRef(new Map<string, IconDefinition | undefined>());
    const [version, setVersion] = useState(0);
    const key = names.join(',');

    useEffect(() => {
        let isCurrent = true;
        const missing = key.split(',').filter((name) => name !== '' && !loaded.current.has(name));

        void Promise.all(missing.map(async (name) => [name, await findLegacyIcon(name)] as const)).then((found) => {
            if (!isCurrent || found.length === 0) {
                return;
            }
            for (const [name, icon] of found) {
                loaded.current.set(name, icon);
            }
            setVersion((count) => count + 1);
        });
        return () => {
            isCurrent = false;
        };
    }, [key]);

    return { lookup: (name) => loaded.current.get(name), version };
}

/** Whose forecast it is, in the bottom right corner; shorter in a narrow tile. */
function CreditLine({ credit, color }: { credit: NonNullable<WeatherForecast['credit']>; color: string }) : ReactNode {
    const line = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(0);

    useLayoutEffect(() => {
        const element = line.current;

        if (!element) {
            return;
        }

        const observer = new ResizeObserver(() => setWidth(element.clientWidth));

        setWidth(element.clientWidth);
        observer.observe(element);

        return () => observer.disconnect();
    }, []);

    return (
        <div
            ref={line}
            style={{ position: 'absolute', left: 4, right: 4, bottom: 0, height: CREDIT_HEIGHT, lineHeight: `${CREDIT_HEIGHT}px`, fontSize: CREDIT_FONT_SIZE, fontFamily: TILE_FONT_FAMILY, color, opacity: 0.6, textAlign: 'right', whiteSpace: 'nowrap' }}
            data-forecast-credit
        >
            <a href={credit.url} target="_blank" rel="noreferrer" style={{ color: 'inherit', textDecoration: 'none' }} onClick={(event) => event.stopPropagation()}>
                {creditTextFor(credit, width, CREDIT_FONT_SIZE)}
            </a>
        </div>
    );
}

/** The content area of a `forecast` tile (docs/specs/weather.md §4). */
export function ForecastTileView({ tile }: { tile: ForecastTile }) : ReactNode {
    const environment = useTileEnvironment();
    const value = lastValue(environment.useReadings(tile, tile.options.source));
    const forecast = isWeatherForecast(value) ? value : undefined;
    // Of a web site only: a driver of the user's own may give any address.
    const credit = forecast?.credit?.url.startsWith('https://') ? forecast.credit : undefined;
    const now = useMinute();
    const content = forecast ? forecastContent(tile, forecast, now, environment.locale) : undefined;
    const icons = useIcons(content ? iconNamesOf(content) : []);
    const color = useTileTextColor('#ffffff');

    return (
        <div style={{ position: 'absolute', inset: 0 }}>
            <div style={{ position: 'absolute', inset: 0, bottom: credit === undefined ? 0 : CREDIT_HEIGHT }}>
                <CanvasView
                    deps={[JSON.stringify(content ?? null), icons.version, color]}
                    draw={(ctx, width, height) => {
                        if (!content) {
                            drawText(ctx, 'No forecast yet', { left: width * 0.1, top: height * 0.42, width: width * 0.8, height: Math.min(20, height * 0.16) }, DIM_COLOR, { ...TILE_FONT, align: 'center', valign: 'center' });
                            return;
                        }
                        drawForecast(ctx, content, forecastLayout(content, width, height), icons.lookup, TILE_FONT, color);
                    }}
                />
            </div>
            {credit === undefined ? null : <CreditLine credit={credit} color={color} />}
        </div>
    );
}
