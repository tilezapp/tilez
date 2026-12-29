import type { Connection, ScreenTile } from '@tilez/model';

// A tile keeps the unit its value had when it was chosen (driver-setup DS-9), as text. A Tilez
// weather connection changed from metric to imperial, or back, gives its values in other units, so
// the units its tiles have are changed with it (docs/specs/weather.md WD-2).

const WEATHER_DRIVER = 'casa-weather';
/** The units of its values that differ, metric first. */
const UNIT_PAIRS = [['°C', '°F'], ['km/h', 'mph'], ['mm', 'in']] as const;

/** The unit in place of each, from one connection's system to the other's; none where they give the same. */
export function changedUnits(before: Connection | undefined, after: Connection) : ReadonlyMap<string, string> {
    const isImperial = (connection: Connection) : boolean => connection.config.units === 'imperial';

    if (before?.driver !== WEATHER_DRIVER || after.driver !== WEATHER_DRIVER || isImperial(before) === isImperial(after)) {
        return new Map();
    }

    return new Map(UNIT_PAIRS.map(([metric, imperial]) => (isImperial(after) ? [metric, imperial] : [imperial, metric])));
}

const isRecord = (value: unknown) : value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `options`, with the unit beside each source of `sources` changed; a part without one stays the same object. */
function withUnits(options: unknown, sources: ReadonlySet<string>, units: ReadonlyMap<string, string>) : unknown {
    if (Array.isArray(options)) {
        const changed = options.map((each) => withUnits(each, sources, units));

        return changed.some((each, index) => each !== options[index]) ? changed : options;
    }

    if (!isRecord(options)) {
        return options;
    }

    const readsFromIt = typeof options.source === 'string' && sources.has(options.source);
    const entries = Object.entries(options).map(([name, value]) : [string, unknown] =>
        name === 'unit' && typeof value === 'string' && readsFromIt ? [name, units.get(value) ?? value] : [name, withUnits(value, sources, units)]);

    return entries.some(([name, value]) => value !== options[name]) ? Object.fromEntries(entries) : options;
}

/** A tile with the units of what it reads from `connection` changed; the same tile where it has none of them. */
export function withChangedUnits(tile: ScreenTile, connection: string, units: ReadonlyMap<string, string>) : ScreenTile {
    if (tile.type === 'group') {
        return tile;
    }

    const sources = new Set(Object.entries(tile.dataSources).filter(([, source]) => source.connection === connection).map(([name]) => name));
    const options = sources.size === 0 ? tile.options : withUnits(tile.options, sources, units);

    return options === tile.options ? tile : ({ ...tile, options } as ScreenTile);
}
