// The icon pickers' groups of likely icons (editor-usability.md EU-31), shown before a name is typed:
// a page to look through, not an empty one. Font Awesome names, each in the app's set or with a
// stand-in there (`icon_sets/stand_ins.ts` in @tilez/tiles; its test checks them).

export interface IconGroup {
    readonly title: string;
    readonly icons: readonly string[];
}

export const ICON_GROUPS: readonly IconGroup[] = [
    { title: 'Rooms', icons: ['house', 'couch', 'bed', 'kitchen-set', 'utensils', 'bath', 'shower', 'toilet', 'door-open', 'stairs', 'garage', 'warehouse', 'baby', 'tree'] },
    { title: 'Lights', icons: ['lightbulb', 'lightbulb-on', 'lamp', 'lamp-desk', 'lamp-floor', 'light-ceiling', 'lamp-street', 'light-switch', 'lights-holiday', 'sparkles'] },
    { title: 'Climate', icons: ['temperature-half', 'temperature-high', 'temperature-low', 'thermometer', 'fire', 'fireplace', 'snowflake', 'fan', 'air-conditioner', 'heat', 'droplet', 'droplet-percent', 'humidity', 'wind'] },
    { title: 'Energy', icons: ['bolt', 'plug', 'solar-panel', 'battery-full', 'battery-half', 'battery-quarter', 'car-battery', 'charging-station', 'plug-circle-bolt', 'meter-bolt', 'gauge', 'gas-pump', 'water'] },
    { title: 'Weather', icons: ['sun', 'cloud-sun', 'cloud', 'cloud-rain', 'cloud-showers-heavy', 'cloud-bolt', 'snowflake', 'wind', 'umbrella', 'rainbow', 'moon', 'cloud-moon', 'smog'] },
    { title: 'Security', icons: ['lock', 'lock-open', 'key', 'shield', 'shield-check', 'house-lock', 'camera-cctv', 'video', 'bell', 'siren-on', 'eye', 'door-closed', 'sensor-on'] },
    { title: 'Devices', icons: ['tv', 'speaker', 'display', 'laptop', 'mobile', 'headphones', 'washing-machine', 'dryer', 'refrigerator', 'microwave', 'blender', 'robot', 'car', 'wifi', 'router', 'print'] },
];
