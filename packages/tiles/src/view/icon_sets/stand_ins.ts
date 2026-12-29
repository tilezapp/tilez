/**
 * What is drawn for an icon that the set in use does not have. The app and its demo name some icons of
 * Font Awesome Pro, which the official builds draw; the free set has these in their place. Used only
 * for a name the set lacks, so they change nothing where it has the icon itself.
 */
export const STAND_INS: Readonly<Record<string, string>> = {
    // The app's own buttons and pages.
    'brackets-curly': 'code',
    'bring-front': 'angles-up',
    'browser': 'window-maximize',
    'grid-2': 'table-cells-large',
    'laptop-mobile': 'laptop',
    'rectangle-history': 'layer-group',
    'rocket-launch': 'rocket',
    'send-back': 'angles-down',

    // Rooms and lights.
    'garage': 'warehouse',
    'lamp': 'lightbulb',
    'lamp-desk': 'lightbulb',
    'lamp-floor': 'lightbulb',
    'lamp-street': 'lightbulb',
    'light-ceiling': 'lightbulb',
    'light-switch': 'toggle-on',
    'lightbulb-on': 'lightbulb',
    'lights-holiday': 'lightbulb',
    'sparkles': 'wand-magic-sparkles',

    // Climate and energy.
    'air-conditioner': 'fan',
    'bolt-slash': 'plug-circle-xmark',
    'car-bolt': 'charging-station',
    'droplet-percent': 'droplet',
    'fireplace': 'fire',
    'heat': 'fire',
    'humidity': 'droplet',
    'meter-bolt': 'gauge-high',
    'utility-pole': 'bolt',

    // Weather.
    'cloud-drizzle': 'cloud-rain',
    'cloud-fog': 'smog',
    'cloud-hail-mixed': 'cloud-meatball',
    'cloud-sleet': 'cloud-meatball',
    'cloud-snow': 'snowflake',
    'clouds': 'cloud',
    'clouds-moon': 'cloud-moon',
    'clouds-sun': 'cloud-sun',
    'radar': 'satellite-dish',
    'sun-bright': 'sun',
    'sun-haze': 'smog',

    // Security and devices.
    'camera-cctv': 'video',
    'dryer': 'shirt',
    'microwave': 'kitchen-set',
    'refrigerator': 'temperature-low',
    'router': 'network-wired',
    'sensor-on': 'tower-broadcast',
    'shield-check': 'shield-halved',
    'siren-on': 'bell',
    'speaker': 'volume-high',
    'toggle-large-off': 'toggle-off',
    'toggle-large-on': 'toggle-on',
    'washing-machine': 'shirt',
};
