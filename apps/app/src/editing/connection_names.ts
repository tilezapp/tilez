import { redactCredentials } from '@tilez/bridge';
import type { Dashboard } from '@tilez/model';

// What the connection form and the setup flows share: a connection's name, and text with its
// credentials masked.

/** A connection's name, as the dashboard's schema takes it. */
export const NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Why a name cannot be this connection's, or undefined when it can. */
export function nameProblem(dashboard: Dashboard, typed: string, current: string | undefined) : string | undefined {
    if (!NAME_PATTERN.test(typed)) {
        return 'Use only letters, digits, - and _ (no spaces).';
    }
    if (typed !== current && dashboard.connections[typed] !== undefined) {
        return `There is a connection called "${typed}" already`;
    }

    return undefined;
}

/** What a connection is called at first, for the drivers whose id is not a name a person would choose. */
const READABLE_NAMES: Readonly<Record<string, string>> = {
    homeassistant: 'home-assistant',
    homewizardp1: 'p1-meter',
    'casa-prices': 'energy-prices',
    'casa-weather': 'weather',
    'tilez-hub': 'hub-history',
};

/** `p1-meter`, `p1-meter-2`, … a readable name for the driver, or the next free one. */
export function suggestedName(dashboard: Dashboard, driver: string) : string {
    const base = (READABLE_NAMES[driver] ?? driver).replace(/[^A-Za-z0-9_-]/g, '-');
    let candidate = base;
    for (let n = 2; dashboard.connections[candidate] !== undefined; n++) {
        candidate = `${base}-${n}`;
    }

    return candidate;
}

/** Text shown to the user, with credentials masked: those the bridge recognizes, and this connection's secrets. */
export function masked(text: string, secrets: readonly unknown[]) : string {
    let result = redactCredentials(text);
    for (const secret of secrets) {
        if (typeof secret === 'string' && secret.length >= 3) {
            result = result.split(secret).join('***');
        }
    }

    return result;
}
