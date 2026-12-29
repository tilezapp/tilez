import type { HubUpdates } from '../data/casa_server.ts';

// The hub's overview's line of state (hub-usability.md HB-11): what is worth a look, in words.

/** What needs a look, in the order the overview's rows show it; none: all is well. */
export function concernsOf(hasPassword: boolean | undefined, updates: Pick<HubUpdates, 'ready'> | undefined, failing: number) : string[] {
    const concerns: string[] = [];

    if (updates?.ready) {
        concerns.push('an update is ready');
    }
    if (hasPassword === false) {
        concerns.push('no admin password yet');
    }
    if (failing > 0) {
        concerns.push(`${failing} value${failing === 1 ? '' : 's'} fail${failing === 1 ? 's' : ''} to log`);
    }

    return concerns;
}

/** The line of state: "All is well.", or what needs a look as one sentence. */
export function stateText(concerns: readonly string[]) : string {
    const last = concerns.at(-1);

    if (last === undefined) {
        return 'All is well.';
    }

    const sentence = concerns.length === 1 ? last : `${concerns.slice(0, -1).join(', ')} and ${last}`;

    return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}
