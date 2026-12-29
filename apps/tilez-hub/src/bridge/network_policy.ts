import { isInIpRange, parseIpAddress, parseIpRange, type IpRange } from '@tilez/util';

// Which addresses the bridge may connect to for a browser. The server is a way into the LAN, so it
// never reaches itself or what only the machine it runs on should reach, unless the owner says so:
// loopback (other services on the same machine), link-local (cloud metadata at 169.254.169.254,
// unconfigured devices), the unspecified address, multicast and broadcast. Everything else, the
// LAN and the internet (a dashboard source, a cloud API), is allowed.
//
// The owner adds ranges with CASA_NET_ALLOW (they win over every denial: a hub on the same
// machine, 127.0.0.1) and CASA_NET_DENY (say, 0.0.0.0/0 and ::/0 to allow only what is listed).

export const DENIED_BY_DEFAULT = [
    '127.0.0.0/8',
    '::1/128',
    '0.0.0.0/8',
    '::/128',
    '169.254.0.0/16',
    'fe80::/10',
    '224.0.0.0/4',
    'ff00::/8',
    '255.255.255.255/32',
] as const;

export interface NetworkPolicy {
    allow: readonly IpRange[];
    deny: readonly IpRange[];
}

/** The ranges in a CASA_NET_* list; throws on one that is not a range. */
export function parseRanges(entries: readonly string[], name: string) : IpRange[] {
    return entries.map((entry) => {
        const range = parseIpRange(entry);
        if (!range) {
            throw new Error(`${name}: ${JSON.stringify(entry)} is not an address or a range such as 10.0.0.0/8`);
        }

        return range;
    });
}

/** Whether the bridge may connect to `address`; an address it cannot read is refused. */
export function isAllowedAddress(policy: NetworkPolicy, address: string) : boolean {
    const bytes = parseIpAddress(address);
    if (!bytes) {
        return false;
    }
    if (policy.allow.some((range) => isInIpRange(bytes, range))) {
        return true;
    }

    return !policy.deny.some((range) => isInIpRange(bytes, range));
}

/** The policy from the owner's lists, with the default denials. */
export function createNetworkPolicy(allow: readonly string[], deny: readonly string[]) : NetworkPolicy {
    return {
        allow: parseRanges(allow, 'CASA_NET_ALLOW'),
        deny: [...parseRanges(DENIED_BY_DEFAULT, 'default'), ...parseRanges(deny, 'CASA_NET_DENY')],
    };
}
