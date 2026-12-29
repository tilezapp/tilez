import { EXPRESSION_FUNCTIONS } from '@tilez/layout';
import {
    BUILT_IN_DASHBOARD_TEMPLATES,
    BUILT_IN_STYLES,
    BuiltInStyleFileSchema,
    ColorSchema,
    NameSchema,
    STYLE_DEFAULTS,
    TemplateFileSchema,
    TileStyleSchema,
    boundOptions,
    dashboardJsonSchema,
    inputJsonSchema,
    stylesFor,
    tileOptionsJsonSchema,
    type TileType,
} from '@tilez/model';
import type { BuiltInDriverName } from '@tilez/drivers/config';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { GRADIENT_NAMES } from '@tilez/tiles';
import { TILE_CATALOG } from '../editing/tile_catalog.ts';
import { CONNECTION_EXAMPLES, DEMO_CONNECTION, DEMO_CONNECTION_NAME, TILE_EXAMPLES, connectionDashboard, type DashboardDriverName } from './reference_examples.ts';

// The reference of what a dashboard file can hold, for people who write or read one: Markdown pages
// made from the schemas (their titles and descriptions, defaults and allowed values) and the tile
// catalog's names, so that they cannot drift from the code. Written to docs/reference/dashboards/ by
// its test, which fails when they are out of date; casa-site copies them. Never part of the app's
// bundle: nothing in the app imports it.

/** A page: its path under docs/reference/dashboards/, and its Markdown. */
export interface ReferencePage {
    readonly file: string;
    readonly markdown: string;
}

type Json = Record<string, unknown>;

/** A row of a field table. */
interface FieldRow {
    readonly field: string;
    readonly type: string;
    readonly fallback: string;
    readonly text: string;
}

/** How to walk a schema into rows: where to stop and point to another page, defaults from elsewhere, fields to leave out. */
interface WalkOptions {
    /** Paths not expanded, with a link to where their fields are. */
    readonly linked?: Readonly<Record<string, string>>;
    /** Defaults that the schema does not hold, by path (the tile style's come from styles/defaults.json). */
    readonly defaults?: Readonly<Record<string, string>>;
    /** Paths left out. */
    readonly skipped?: readonly string[];
    /** The link to the tile style's page from this one; `tile-style.md` when left out. */
    readonly styleLink?: string;
    /** Paths of options a style may not set, marked as such (a tile type's: TY-2). */
    readonly bound?: ReadonlySet<string>;
}

const GENERATED = '<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->';

const isObject = (value: unknown) : value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const COLOR_PATTERN = inputJsonSchema(ColorSchema).pattern;
const NAME_PATTERN = inputJsonSchema(NameSchema).pattern;

const code = (value: unknown) : string => `\`${typeof value === 'string' && value !== '' ? value : JSON.stringify(value)}\``;
const escape = (text: string) : string => text.replaceAll('|', '\\|').replaceAll('\n', ' ');
const sentence = (text: string) : string => {
    const trimmed = text.trim();

    return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}${/[.!?]$/.test(trimmed) ? '' : '.'}`;
};

const variantsOf = (schema: Json) : Json[] => [...(Array.isArray(schema.anyOf) ? schema.anyOf : []), ...(Array.isArray(schema.oneOf) ? schema.oneOf : [])].filter(isObject);
const isObjectSchema = (schema: Json) : boolean => isObject(schema.properties);

/** What a slot's source must give, in words. */
const GIVES: Readonly<Record<string, string>> = {
    number: 'a number',
    onOff: 'on or off',
    level: 'a level',
    text: 'a text',
    history: 'readings over time',
    record: 'a record',
    forecast: 'a forecast',
    image: 'an image',
    video: 'a video',
    light: 'a light',
    thermostat: 'a thermostat',
};

const orList = (items: readonly string[]) : string => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`);

/** A range in words: `25 to 400`, `at least 0`, `above 0`. */
function rangeOf(schema: Json) : string {
    const { minimum, exclusiveMinimum } = schema;
    // A whole number's own limit is no limit to a reader.
    const maximum = typeof schema.maximum === 'number' && schema.maximum < Number.MAX_SAFE_INTEGER ? schema.maximum : undefined;

    if (typeof minimum === 'number' && typeof maximum === 'number') {
        return `, ${minimum} to ${maximum}`;
    }

    if (typeof minimum === 'number') {
        return `, at least ${minimum}`;
    }

    if (typeof exclusiveMinimum === 'number') {
        return `, above ${exclusiveMinimum}`;
    }

    return typeof maximum === 'number' ? `, at most ${maximum}` : '';
}

/** Allowed values, each with how the editor names it where that says more than the value. */
function choicesOf(values: readonly unknown[], labels: unknown) : string {
    const plain = (text: string) : string => text.toLowerCase().replaceAll(/[^a-z0-9]/g, '');

    return values
        .map((value) => {
            const label = isObject(labels) ? labels[String(value)] : undefined;

            return typeof label === 'string' && plain(label) !== plain(String(value)) ? `${code(value)} (${label})` : code(value);
        })
        .join(', ');
}

/** A field's type, in words. */
function typeOf(schema: Json) : string {
    const hint = schema['x-hint'];

    if (isObject(schema.slot)) {
        return 'data source name';
    }

    if ('const' in schema) {
        return code(schema.const);
    }

    if (Array.isArray(schema.enum)) {
        return `one of ${choicesOf(schema.enum, schema['x-labels'])}`;
    }

    switch (hint) {
        case 'colors':
            return 'gradient';

        case 'icon':
            return 'icon name';

        case 'number-format':
            return 'number format';

        case 'transform':
            return 'expression';

        case 'condition':
            return 'condition';

        case 'command':
        case 'command-name':
            return 'command name';

        default:
            break;
    }

    const variants = variantsOf(schema);

    if (variants.length > 0) {
        return orList([...new Set(variants.map((variant) => (isObjectSchema(variant) ? 'object' : typeOf(variant))))]);
    }

    if (schema.pattern === COLOR_PATTERN) {
        return 'color';
    }

    if (schema.pattern === NAME_PATTERN) {
        return 'name';
    }

    if (Array.isArray(schema.type)) {
        return orList(schema.type.map((type) => typeOf({ ...schema, type })));
    }

    switch (schema.type) {
        case 'string':
            return 'text';

        case 'number':
            return `number${rangeOf(schema)}`;

        case 'integer':
            return `whole number${rangeOf(schema)}`;

        case 'boolean':
            return '`true` or `false`';

        case 'array':
            if (!isObject(schema.items) || isObjectSchema(schema.items) || variantsOf(schema.items).some(isObjectSchema)) {
                return 'list';
            }

            if (Array.isArray(schema.items.enum)) {
                return `list, each ${typeOf(schema.items)}`;
            }

            return schema.items.type === 'array' ? 'list of lists' : `list of ${typeOf(schema.items)}`;

        case 'object':
            return 'object';

        default:
            return 'any';
    }
}

/** A field's default, `required`, or nothing. */
function fallbackOf(schema: Json, isRequired: boolean) : string {
    if ('default' in schema) {
        return code(schema.default);
    }

    if ((schema['x-for'] === 'commands' || schema['x-for'] === 'sending') && schema['x-optional'] !== true) {
        return '**required** to send commands';
    }

    return isRequired ? `**required**${schema['x-for'] === 'reading' ? ' to show a value' : ''}` : '';
}

/** What a field is: the editor's name for it in bold, then what it is for. */
function textOf(schema: Json) : string {
    const parts: string[] = [];

    if (typeof schema.title === 'string') {
        parts.push(`**${schema.title}**.`);
    }

    const slot = schema.slot;

    if (isObject(slot)) {
        const gives = Array.isArray(slot.gives) ? slot.gives.map((kind) => GIVES[String(kind)] ?? String(kind)) : [];
        parts.push(slot.commands === true ? 'One of the tile\'s data sources, by name: a device that takes commands.' : `One of the tile's data sources, by name, that gives ${orList(gives)}.`);
    }

    if (typeof schema.description === 'string') {
        parts.push(sentence(schema.description));
    }

    if (schema.secret === true) {
        parts.push('*A credential.*');
    }

    if (parts.length === 0 && 'const' in schema) {
        parts.push('Which kind it is.');
    }

    if (isObject(schema['x-part'])) {
        parts.push('*A style can add it or take it away.*');
    }

    return parts.join(' ');
}

/** The rows of an object's fields, and of their fields, at any depth. */
function fieldRows(schema: Json, options: WalkOptions = {}, prefix = '') : FieldRow[] {
    const rows: FieldRow[] = [];
    const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);

    for (const [name, property] of Object.entries(isObject(schema.properties) ? schema.properties : {})) {
        const path = `${prefix}${name}`;

        if (!isObject(property) || 'not' in property || options.skipped?.includes(path)) {
            continue;
        }

        rows.push(...propertyRows(property, path, required.has(name), options));
    }

    return rows;
}

function propertyRows(schema: Json, path: string, isRequired: boolean, options: WalkOptions) : FieldRow[] {
    // A tile style is on a page of its own: linked, not repeated.
    const linked = options.linked?.[path] ?? (schema['x-hint'] === 'tile-style' ? `Its fields: [Tile style](${options.styleLink ?? 'tile-style.md'}).` : undefined);
    const row = (type: string, extra = '') : FieldRow => ({
        field: code(path),
        type,
        fallback: options.defaults?.[path] ?? fallbackOf(schema, isRequired),
        text: [textOf(schema), extra, options.bound?.has(path) ? '*A style can\'t set it.*' : ''].filter(Boolean).join(' '),
    });

    if (linked) {
        return [row(typeOf(schema), linked)];
    }

    if (isObjectSchema(schema)) {
        return [row('object'), ...fieldRows(schema, options, `${path}.`)];
    }

    const variants = variantsOf(schema);
    const objectVariants = variants.filter(isObjectSchema);

    if (objectVariants.length > 0) {
        const named = objectVariants.map((variant) => (typeof variant.title === 'string' ? `“${variant.title}”` : 'an object')).join(', ');
        const rows = [row(typeOf(schema), objectVariants.length > 1 ? `One of: ${named}.` : '')];

        for (const variant of objectVariants) {
            const title = typeof variant.title === 'string' ? variant.title : 'As an object';
            rows.push(...fieldRows(variant, options, `${path}.`).map((each) => ({ ...each, text: `*${title}:* ${each.text}` })));
        }

        return rows;
    }

    if (schema.type === 'array' && isObject(schema.items)) {
        const items = schema.items;

        if (isObjectSchema(items)) {
            return [row(typeOf(schema)), ...fieldRows(items, options, `${path}[].`)];
        }

        // A list of lists (a table's rows of cells), or of a text or an object (a cell): each item a row of its own.
        if (items.type === 'array' || variantsOf(items).some(isObjectSchema)) {
            return [row(typeOf(schema)), ...propertyRows(items, `${path}[]`, false, options)];
        }
    }

    if (schema.type === 'object' && isObject(schema.additionalProperties) && (isObjectSchema(schema.additionalProperties) || variantsOf(schema.additionalProperties).length > 0)) {
        return [row('object by name'), ...fieldRows(schema.additionalProperties, options, `${path}.<name>.`)];
    }

    return [row(typeOf(schema))];
}

function table(rows: readonly FieldRow[]) : string {
    return [
        '| Field | Type | Default | What |',
        '|---|---|---|---|',
        ...rows.map((row) => `| ${row.field} | ${escape(row.type)} | ${escape(row.fallback)} | ${escape(row.text)} |`),
    ].join('\n');
}

function page(file: string, title: string, description: string, order: number, body: readonly string[]) : ReferencePage {
    const frontmatter = ['---', `title: ${JSON.stringify(title)}`, `description: ${JSON.stringify(description)}`, 'sidebar:', `  order: ${order}`, '---'];

    return { file, markdown: `${[...frontmatter, '', GENERATED, '', ...body].join('\n').replaceAll(/\n{3,}/g, '\n\n').trim()}\n` };
}

/** The dashboard's JSON Schema, and the screen's tiles in it: one object per tile type, and the group. */
function dashboardParts() : { dashboard: Json; tileVariants: Json[] } {
    const dashboard = dashboardJsonSchema();
    const screens = (dashboard.properties as Json).screens as Json;
    const tiles = ((screens.items as Json).properties as Json).tiles as Json;

    return { dashboard, tileVariants: variantsOf(tiles.items as Json) };
}

const typeOfVariant = (variant: Json) : unknown => ((variant.properties as Json).type as Json).const;

const TILE_TYPES = TILE_CATALOG.filter((entry) => entry.type !== 'group');

const tileFile = (type: string) : string => `tiles/${type}.md`;

/** JSON as people write it: 4 spaces, and an object or a list that fits on one line written on one. */
function formatJson(value: unknown, indent = '') : string {
    const inner = `${indent}    `;

    if (Array.isArray(value)) {
        const items = value.map((item) => formatJson(item, inner));
        const oneLine = `[${items.join(', ')}]`;

        return items.length === 0 || (!oneLine.includes('\n') && indent.length + oneLine.length <= 80) ? oneLine : `[\n${items.map((item) => `${inner}${item}`).join(',\n')}\n${indent}]`;
    }

    if (typeof value === 'object' && value !== null) {
        const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${formatJson(item, inner)}`);
        const oneLine = `{ ${entries.join(', ')} }`;

        if (entries.length === 0) {
            return '{}';
        }

        return !oneLine.includes('\n') && indent.length + oneLine.length <= 80 ? oneLine : `{\n${entries.map((entry) => `${inner}${entry}`).join(',\n')}\n${indent}}`;
    }

    return JSON.stringify(value);
}

const json = (value: unknown) : string[] => ['```json', formatJson(value), '```'];

/** The tile style's defaults, from styles/defaults.json, and those that follow another property. */
function tileStyleDefaults(prefix: string) : Record<string, string> {
    const defaults: Record<string, string> = {
        [`${prefix}text`]: 'the tile type\'s own',
        [`${prefix}iconColor`]: 'the title\'s',
        [`${prefix}captionAlign`]: 'the value\'s',
    };

    for (const [key, value] of Object.entries(STYLE_DEFAULTS.tileStyle)) {
        defaults[`${prefix}${key}`] = code(value);
    }

    return defaults;
}

const EXAMPLE = {
    schemaVersion: 4,
    connections: {
        home: { driver: 'homeassistant', config: { host: '192.168.1.10', token: 'your long-lived access token' } },
    },
    grid: { columns: 4 },
    background: '#000000',
    tileStyles: [{ style: { radius: 12 } }],
    screens: [
        {
            name: 'Home',
            tiles: [
                {
                    type: 'value',
                    label: 'Outside',
                    layout: { x: 1, y: 1, width: 2, height: 2 },
                    dataSource: { connection: 'home', params: { entity: 'sensor.outdoor_temperature' } },
                    options: { numberFormat: '0.0', unit: '°C', gauge: { min: -10, max: 35 } },
                },
            ],
        },
    ],
};

function dashboardPage() : ReferencePage {
    const { dashboard, tileVariants } = dashboardParts();
    const valueTile = tileVariants.find((variant) => typeOfVariant(variant) === 'value');
    const group = tileVariants.find((variant) => typeOfVariant(variant) === 'group');

    if (!valueTile || !group) {
        throw new Error('The dashboard schema has no value tile or no group.');
    }

    return page('dashboard-file.md', 'The dashboard file', 'Everything a dashboard file holds: its connections, grid, screens and tiles.', 1, [
        'A dashboard is one JSON file. It holds the connections to your devices and services, with their settings and credentials, the grid, and the screens with their tiles. The app writes it when you edit a dashboard; you can also write it or change it by hand, for example on a server\'s admin page.',
        '',
        'A field without a default may be left out. The app leaves out a value that equals its default when it saves.',
        '',
        ...json(EXAMPLE),
        '',
        '## Connections and data sources',
        '',
        'A **connection** is one device or service that the dashboard gets its data from: a Home Assistant, a P1 meter, a Hue Bridge, Tilez Cloud\'s weather. It is in the dashboard\'s `connections`, under a name of your choice (`home` in the example above). It says which `driver` talks to it and, in `config`, how to reach it: its address, a key or a password. It is written once, however many tiles use it.',
        '',
        'A **data source** is one thing a tile shows, from a connection. It is in the tile: the connection\'s name, and in `params` what to show of it, such as an entity, a device and one of its values, a meter reading or a query. Which `params` a connection takes depends on its driver: see the driver\'s page under [Connections](#connections). The tile in the example shows the Home Assistant entity `sensor.outdoor_temperature`, from the connection `home`.',
        '',
        '- **Many tiles, one connection:** every tile that reads the same device names the same connection, each with a data source of its own. To move them all to another address or key, change only the connection.',
        '- **One tile, several data sources:** a tile with one data source gives it as `dataSource`. A tile that reads more, such as a solar tile or a graph with several lines, names each in `dataSources`, and its options say which name is used for what, such as `"load": "use"` in the [solar tile](tiles/solar.md)\'s example. `dataSource` is short for the data source named `primary`, which is also the name an option takes when it is left out.',
        '- **No data source:** a text, or a video with the camera\'s address in its options, needs none.',
        '- **How often:** a data source is read every `refreshInterval` seconds: its own, else its connection\'s, else the driver\'s own pace.',
        '- **Commands:** a tile that changes something, such as a light, a switch or a thermostat, sends its command through its data source\'s connection, to the device that data source reads.',
        '',
        'In the editor you pick a connection and then, from what it lists, what to show: the editor writes the data source.',
        '',
        '## Tile styles',
        '',
        'How tiles look is set in one list, `tileStyles`. Each entry has a [tile style](tile-style.md) (`style`: the background, border, title and the like) and `options` of one tile type, and may have a `name` and a `type`:',
        '',
        '- **neither:** the style of every tile and group;',
        '- **a `type`:** the style of every tile of that type (`group` for groups);',
        '- **a `name`:** a style to pick, for its `type`, or for every type without one (then a tile style only). A tile has it by its `styleName`.',
        '',
        ...json([
            { style: { radius: 12, background: '#1a2131' } },
            { type: 'switch', style: { titleAlign: 'left' }, options: { onIcon: 'mug-hot' } },
            { name: 'Coffee', type: 'switch', style: { background: '#2a1d10' }, options: { offIcon: 'mug-saucer' } },
        ]),
        '',
        'For each tile, the entries that apply to it are applied **top to bottom**: those without a name for every tile or for its type, and the named one its `styleName` names, each over the ones before it, value by value. The tile\'s own `style` and `options` come last, over all of them. Under everything are the app\'s defaults. With the list above, every switch has its title at the left and a mug when on; a switch with `"styleName": "Coffee"` also has a brown background and a saucer when off.',
        '',
        '- **Linked, not copied:** a tile follows the list. Change an entry, and every tile it applies to changes, except where the tile sets that value itself.',
        '- **One rule for every entry:** an entry is written as a tile\'s `style` and `options` are, and what it sets is what the tiles it applies to start from, named or not. It can set any option of its type except the tile\'s data sources, the commands it sends and what they send, and credentials; each type\'s page marks those.',
        '- **`null`** takes away what the entries above set, so that the app\'s default shows: `"unitPosition": null`. In a tile\'s own `options`, it takes away what the list gives that tile.',
        '- **In the editor:** Dashboard style sets the style of every tile; a tile\'s dialog picks a named style, saves one ("Save as style…"), or makes its look that of its type ("Use for every …"). A built-in or library style picked is added to the list, so that the dashboard has it on every device. The order of the entries is for writing the file by hand: the editor keeps the defaults above the named styles.',
        '',
        '### A value tile\'s gauge and sparkline',
        '',
        'They follow the same rule. A tile with `"gauge": { … }` has a gauge, so an entry with `"gauge": { … }` gives one to every tile it applies to, with those settings; `"gauge": null` takes it away. The same for `sparkline`.',
        '',
        ...json([
            { type: 'value', options: { gauge: { colors: 'blue-yellow-red' } } },
            { name: 'Plain', type: 'value', options: { gauge: null, sparkline: null } },
        ]),
        '',
        'With this list, every value tile has a gauge from 0 to 100, blue to red, unless it sets its own range. A tile with `"styleName": "Plain"` has neither a gauge nor a sparkline, and so has a tile with `"gauge": null` in its own `options`.',
        '',
        '## The file',
        '',
        table(fieldRows(dashboard, {
            linked: {
                'connections.<name>.driver': 'Which there are: [Connections](#connections).',
                'connections.<name>.config': 'Which settings a driver has: its page under [Connections](#connections).',
                'tileStyles[].options': 'Which options a type has: its page under [Tiles](#tile-types), where those a style can\'t set are marked.',
                'screens[].tiles': 'Each is a tile, below, or a [group](#groups).',
            },
        })),
        '',
        '## Every tile',
        '',
        'What every tile has, besides its `type` and `options`, which are on the page of its type.',
        '',
        table(fieldRows(valueTile, {
            skipped: ['type', 'options'],
            linked: {
                'dataSource.params': 'What to show, in the driver\'s own terms: its page under [Connections](#connections).',
                'dataSources.<name>.params': 'What to show, in the driver\'s own terms: its page under [Connections](#connections).',
            },
        })),
        '',
        '## Groups',
        '',
        'A group is a box with a title, drawn behind the other tiles of its screen: lay it under tiles that belong together. It holds no tiles itself. A new group gets a frame and no background (`"style": { "background": "none", "border": "#3a3a3a", "borderWidth": 1 }`).',
        '',
        table(fieldRows(group, { skipped: ['tiles'] })),
        '',
        '## Tile types',
        '',
        '| Type | Tile | What |',
        '|---|---|---|',
        ...TILE_TYPES.map((entry) => `| ${code(entry.type)} | [${entry.name}](${tileFile(entry.type)}) | ${escape(entry.description)} |`),
        '',
        '## Connections',
        '',
        'A connection\'s `driver` says what it connects to; its page says which settings go in its `config`, and what a data source of it reads in `params`.',
        '',
        '| Driver | Connects to | What |',
        '|---|---|---|',
        ...DRIVERS.map((manifest) => `| ${code(manifest.id)} | [${escape(manifest.name)}](${connectionFile(manifest.id)}) | ${escape(manifest.description ?? '')} |`),
        '',
        'How to write colors, gradients, number formats, transforms and conditions: [Values](values.md).',
    ]);
}

function tileStylePage() : ReferencePage {
    const schema = inputJsonSchema(TileStyleSchema);

    return page('tile-style.md', 'Tile style', 'How a tile looks: its background, border, title, icon, shadow and the like.', 2, [
        'A tile style says how a tile looks. Every property is optional. Where a tile leaves one out, the dashboard\'s [tile styles](dashboard-file.md#tile-styles) give it; where they leave it out too, the default below.',
        '',
        'A tile style is written in these places:',
        '',
        '- an entry of a dashboard\'s `tileStyles` (`tileStyles[].style`): for every tile, a type\'s tiles, or the tiles given a named style;',
        '- a tile\'s or a group\'s `style`: over what the dashboard\'s tile styles give it;',
        '- a value tile\'s style rules (`styleRules[].style`): over the tile\'s own, while the rule holds;',
        '- a style file ([style files](style-files.md)).',
        '',
        'Sizes are in pixels. A color may be `none` where its type says so: no background, border or icon background at all.',
        '',
        table(fieldRows(schema, { defaults: tileStyleDefaults('') })),
        '',
        'The background, the border and the shadow are not drawn when `showBackground` is `false`, whatever they are set to.',
    ]);
}

/** A tile type's example, as it goes in a screen's `tiles`, and what it reads. */
function tileExample(type: string) : string[] {
    const example = TILE_EXAMPLES[type];

    if (!example) {
        throw new Error(`No example of the tile type ${type}.`);
    }

    const readsDemo = JSON.stringify(example).includes(`"connection":"${DEMO_CONNECTION_NAME}"`);
    const demoConnection = `"${DEMO_CONNECTION_NAME}": { "driver": "${DEMO_CONNECTION.driver}", "config": {} }`;
    const note = readsDemo
        ? `It shows the demo home: in a dashboard with the connection \`${demoConnection}\`, it works as it is. To show a device of your own, its data source names one of your connections, with the \`params\` of that connection's driver ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).`
        : 'It has no data source.';

    return ['## Example', '', 'A tile, as it goes in a screen\'s `tiles`:', '', ...json(example), '', note, ''];
}

function tilePage(entry: (typeof TILE_TYPES)[number], order: number) : ReferencePage {
    const type = entry.type as TileType;
    const schema = tileOptionsJsonSchema(type);
    const ways = variantsOf(schema).filter(isObjectSchema);
    const styles = stylesFor(BUILT_IN_STYLES, type);
    const bound = new Set(boundOptions(type).map((path) => path.join('.')));
    const walk = { styleLink: '../tile-style.md', bound };
    const body: string[] = [
        sentence(entry.description),
        '',
        `In a dashboard file: \`"type": "${type}"\`, with the \`options\` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).`,
        '',
        ...tileExample(type),
        `A [style](../style-files.md#tile-style-files) can set any of its options${bound.size > 0 ? ', except those marked *A style can\'t set it*: the tile\'s data sources, the commands it sends and what they send, and credentials' : ''}. Picking a style sets the options it gives, and leaves the tile's others as they are.`,
        '',
    ];

    if (ways.length > 0) {
        body.push(`It is set up one of ${ways.length === 2 ? 'two' : ways.length} ways, each with its own options.`, '');

        for (const way of ways) {
            body.push(`## ${String(way.title ?? 'One way')}`, '', typeof way.description === 'string' ? sentence(way.description) : '', '', table(fieldRows(way, walk)), '');
        }
    } else {
        const rows = fieldRows(schema, walk);
        body.push('## Options', '', rows.length > 0 ? table(rows) : 'It has no options.', '');
    }

    if (styles.length > 0) {
        body.push(
            '## Built-in styles',
            '',
            'The styles the app offers for it, after "Standard". [Style files](../style-files.md) says what they set.',
            '',
            styles.map((style) => `- ${style.name}${style.shape ? ` (${style.shape})` : ''}`).join('\n'),
        );
    }

    return page(tileFile(type), `${entry.name} tile`, entry.description, order, body);
}

function styleFilesPage() : ReferencePage {
    const tileFileSchema = inputJsonSchema(BuiltInStyleFileSchema);
    const templateSchema = inputJsonSchema(TemplateFileSchema);
    const forTypes = (types: readonly string[] | undefined) : string => (types ? types.map((type) => code(type)).join(', ') : 'every type, and groups');

    return page('style-files.md', 'Style files', 'Tile styles and dashboard templates as files: what they hold, and the ones built in.', 3, [
        'Tile styles and dashboard templates are JSON files. The app has its own built in, and offers those of the style library on Tilez Cloud after them, which a site admin uploads on its admin page. A file\'s name, without `.json`, is its id: lower-case letters, digits and dashes, and not the name of a built-in one.',
        '',
        '## Tile style files',
        '',
        'A style file is a named style to pick for a tile in the editor, as a named entry of a dashboard\'s [tile styles](dashboard-file.md#tile-styles) is: a [tile style](tile-style.md) (its background, border, title and the like) and values for options of one tile type. Picked for a tile, it is added to the dashboard\'s tile styles under its name, and the tile is given it (`styleName`):',
        '',
        '- the tile\'s own tile style goes, and its own options that the style sets, so that the style shows;',
        '- the tile\'s other options stay as they are; `null` in the style puts an option back to its default;',
        '- a part, such as a value tile\'s `gauge` or `sparkline`, given as an object is added where the tile has none, and `null` takes it away.',
        '',
        'A style can set any option of its type except the tile\'s data sources, the commands it sends and what they send, and credentials: each type\'s page marks those. "Standard" takes the tile\'s named style and its own tile style away, so that the dashboard\'s tile styles show.',
        '',
        ...json({ name: 'Coffee', order: 200, types: ['switch'], style: { titleAlign: 'left' }, options: { onIcon: 'mug-hot', offIcon: 'mug-saucer', onColor: null } }),
        '',
        table(fieldRows(tileFileSchema, {
            linked: {
                options: 'A style that sets any must be for one type (`"types": ["value"]`). Which options a type has, and which a style can\'t set: its page under [Tiles](dashboard-file.md#tile-types). A file that sets an option a style can\'t set, or one its type lacks, is refused.',
            },
        })),
        '',
        '### Built in',
        '',
        '| Id | Name | For | Shape |',
        '|---|---|---|---|',
        ...BUILT_IN_STYLES.map((style) => `| ${code(style.id)} | ${escape(style.name)} | ${forTypes(style.types)} | ${style.shape ?? 'any'} |`),
        '',
        '## Dashboard template files',
        '',
        'A dashboard\'s look without its content: applying one replaces the dashboard\'s background, margin and spacing, and its tile styles without a name, with the template\'s, and adds its named styles. What it leaves out is the default.',
        '',
        table(fieldRows(templateSchema)),
        '',
        '### Built in',
        '',
        '| Id | Name | What |',
        '|---|---|---|',
        ...BUILT_IN_DASHBOARD_TEMPLATES.map((template) => `| ${code(template.id)} | ${escape(template.name)} | ${escape(template.description ?? '')} |`),
    ]);
}

function valuesPage() : ReferencePage {
    return page('values.md', 'Values', 'How to write colors, gradients, number formats, transforms, conditions, icons and names.', 4, [
        '## Colors',
        '',
        'A color is `#rgb`, `#rrggbb`, or `#aarrggbb` with its opacity first: `#ffcc00`, `#80000000` (half-transparent black). Where a field allows it, `none` means no color at all, also where a default would give one.',
        '',
        '## Gradients',
        '',
        `A gradient is a list of two or more colors, \`["#2563eb", "#facc15", "#dc2626"]\`, or one of these names: ${GRADIENT_NAMES.map((name) => code(name)).join(', ')}.`,
        '',
        '## Number formats',
        '',
        '`0` (no decimals), `0.0` (one), `0.##` (up to two), `#,##0` (thousands grouped). The app formats numbers in the language of the device.',
        '',
        '## Transforms',
        '',
        `A transform is arithmetic on the value before it is shown, with the name \`value\`: \`value/1000\`, \`round(value*10)/10\`, \`ftoc(value)\`. It has numbers, \`+ - * / %\`, parentheses, and the functions ${EXPRESSION_FUNCTIONS.map((name) => code(name)).join(', ')}. \`ftoc\` and \`ctof\` convert between Fahrenheit and Celsius. A unit is only text: converting is done here.`,
        '',
        '## Conditions',
        '',
        'A condition, for a value tile\'s style rules, is a transform with comparisons (`<`, `<=`, `>`, `>=`, `==`, `!=`) and `and`, `or`, `not`: `value > 10`, `value >= 5 and value < 10`. It holds when it does not give 0.',
        '',
        '## Icons',
        '',
        'An icon by its name in the icon set: a Font Awesome name such as `lightbulb` or `temperature-half`, or a name from the icon set of the app before Tilez. The editor\'s icon picker shows them.',
        '',
        '## Names',
        '',
        'Connections and data sources are named with letters, digits, `_` and `-`, at most 64. A tile\'s options name its data sources: a tile with one data source gives it as `dataSource`, which is short for the data source `primary`, the name an option takes when it is left out.',
    ]);
}

const DRIVERS = Object.values(BUILT_IN_MANIFESTS).sort((a, b) => a.name.localeCompare(b.name));

const connectionFile = (id: string) : string => `connections/${id}.md`;

/** A schema's fields as a table; one section per way where it has ways (InfluxDB's: by field, or a query). */
function waysOrTable(schema: Json, heading: string) : string[] {
    const ways = variantsOf(schema).filter(isObjectSchema);
    const rows = fieldRows(schema);

    if (ways.length === 0) {
        return [rows.length > 0 ? table(rows) : 'Nothing to set.'];
    }

    return [
        ...(rows.length > 0 ? [table(rows), ''] : []),
        `And one of ${ways.length === 2 ? 'two' : ways.length} ways:`,
        '',
        ...ways.flatMap((way) => [`${heading} ${String(way.title ?? 'One way')}`, '', typeof way.description === 'string' ? sentence(way.description) : '', '', table(fieldRows(way)), '']),
    ];
}

function connectionPage(manifest: (typeof DRIVERS)[number], order: number) : ReferencePage {
    const driver = manifest.id as BuiltInDriverName;
    // A driver that receives what a device pushes runs only on a Tilez Hub (data-logging.md DL-13): no dashboard has one.
    const usage = manifest.receives === true
        ? [
            'Only on a Tilez Hub: a connection of it is added on the hub\'s admin page, under Data logging, not in a dashboard. The device pushes its readings to the hub, at `/push/<the name in its address>/<its secret>`, from the home network; each number it sends is logged. A dashboard reads them with the [Tilez Hub history](tilez-hub.md) connection.',
        ]
        : [
            `In a dashboard file: a connection with \`"driver": "${manifest.id}"\`, its settings in \`config\`, and what a data source of it reads in that data source's \`params\` ([Connections and data sources](../dashboard-file.md#connections-and-data-sources)).`,
            '',
            '## Example',
            '',
            `A dashboard with a connection of this driver, named \`${CONNECTION_EXAMPLES[driver as DashboardDriverName].name}\`, and a tile that reads it. Any number of tiles can read the same connection. In the editor, the values of \`params\` are picked from what the connection lists; ids in the example are made up.`,
            '',
            ...json(connectionDashboard(driver as DashboardDriverName)),
        ];

    return page(connectionFile(manifest.id), manifest.name, manifest.description ?? manifest.name, order, [
        sentence(manifest.description ?? manifest.name),
        '',
        ...usage,
        '',
        '## Settings (`config`)',
        '',
        ...waysOrTable(manifest.configSchema ?? {}, '###'),
        '',
        '## What a data source reads (`params`)',
        '',
        ...waysOrTable(manifest.sourceSchema ?? {}, '###'),
    ]);
}

/** Every page of the reference. */
export function referencePages() : ReferencePage[] {
    return [
        dashboardPage(),
        tileStylePage(),
        styleFilesPage(),
        valuesPage(),
        ...TILE_TYPES.map((entry, index) => tilePage(entry, index + 1)),
        ...DRIVERS.map((manifest, index) => connectionPage(manifest, index + 1)),
    ];
}
