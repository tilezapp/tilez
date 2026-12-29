// IP addresses and address ranges (CIDR), for rules such as "these networks may be reached".
// IPv4-mapped IPv6 addresses (`::ffff:10.0.0.1`) are the IPv4 address they map, so a rule for
// 10.0.0.0/8 cannot be passed by writing the address the other way.

/** An address as its bytes: 4 for IPv4, 16 for IPv6. */
export type IpBytes = Uint8Array;

function parseIpv4(text: string) : IpBytes | null {
    const parts = text.split('.');
    if (parts.length !== 4) {
        return null;
    }

    const bytes = new Uint8Array(4);
    for (const [index, part] of parts.entries()) {
        if (!/^(0|[1-9][0-9]{0,2})$/.test(part) || Number(part) > 255) {
            return null;
        }
        bytes[index] = Number(part);
    }

    return bytes;
}

function parseIpv6(text: string) : IpBytes | null {
    const halves = text.split('::');
    if (halves.length > 2) {
        return null;
    }

    const groupsOf = (half: string) : number[] | null => {
        if (half === '') {
            return [];
        }

        const groups: number[] = [];
        const parts = half.split(':');
        for (const [index, part] of parts.entries()) {
            // An IPv4 tail, as in ::ffff:10.0.0.1.
            if (index === parts.length - 1 && part.includes('.')) {
                const ipv4 = parseIpv4(part);
                if (!ipv4) {
                    return null;
                }
                groups.push((ipv4[0]! << 8) | ipv4[1]!, (ipv4[2]! << 8) | ipv4[3]!);
            } else if (/^[0-9a-f]{1,4}$/i.test(part)) {
                groups.push(parseInt(part, 16));
            } else {
                return null;
            }
        }

        return groups;
    };

    const head = groupsOf(halves[0]!);
    const tail = halves.length === 2 ? groupsOf(halves[1]!) : [];
    if (!head || !tail) {
        return null;
    }

    const missing = 8 - head.length - tail.length;
    if (halves.length === 2 ? missing < 1 : missing !== 0) {
        return null;
    }

    const groups = [...head, ...new Array<number>(halves.length === 2 ? missing : 0).fill(0), ...tail];
    const bytes = new Uint8Array(16);
    for (const [index, group] of groups.entries()) {
        bytes[index * 2] = group >> 8;
        bytes[index * 2 + 1] = group & 0xff;
    }

    return bytes;
}

/**
 * The bytes of an IPv4 or IPv6 address; null when `text` is not one. Brackets and a zone
 * (`fe80::1%eth0`) are accepted; an IPv4-mapped IPv6 address gives its 4 IPv4 bytes.
 */
export function parseIpAddress(text: string) : IpBytes | null {
    const address = text.replace(/^\[(.*)\]$/, '$1').replace(/%.*$/, '');
    if (!address.includes(':')) {
        return parseIpv4(address);
    }

    const bytes = parseIpv6(address);
    const mapped = bytes && bytes.subarray(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;

    return mapped ? bytes.slice(12) : bytes;
}

/** An address range: an address and how many of its leading bits must match. */
export interface IpRange {
    bytes: IpBytes;
    prefixLength: number;
}

/** `10.0.0.0/8`, `fd00::/8`, or a single address (`10.0.1.181`); null when it is neither. */
export function parseIpRange(text: string) : IpRange | null {
    const [address, prefix, extra] = text.trim().split('/');
    if (extra !== undefined || address === undefined) {
        return null;
    }

    const bytes = parseIpAddress(address);
    if (!bytes) {
        return null;
    }

    const bits = bytes.length * 8;
    if (prefix === undefined) {
        return { bytes, prefixLength: bits };
    }
    if (!/^[0-9]{1,3}$/.test(prefix) || Number(prefix) > bits) {
        return null;
    }

    return { bytes, prefixLength: Number(prefix) };
}

/** Whether the address is in the range; an IPv4 address is never in an IPv6 range, nor the other way. */
export function isInIpRange(address: IpBytes, range: IpRange) : boolean {
    if (address.length !== range.bytes.length) {
        return false;
    }

    for (let bit = 0; bit < range.prefixLength; bit += 8) {
        const mask = range.prefixLength - bit >= 8 ? 0xff : (0xff << (8 - (range.prefixLength - bit))) & 0xff;
        const index = bit / 8;
        if ((address[index]! & mask) !== (range.bytes[index]! & mask)) {
            return false;
        }
    }

    return true;
}

/**
 * The addresses of a home network: the private ranges (RFC 1918), the machine itself, link-local, and
 * IPv6's unique local addresses. A device there is "at home" for a hub that is open on the home
 * network (tilez-hub's CASA_PAIRING=home).
 */
const HOME_RANGES: readonly IpRange[] = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '::1/128', 'fc00::/7', 'fe80::/10']
    .map((text) => parseIpRange(text)!);

/** Whether `text` is an address of a home network (above); false for anything that is not an address. */
export function isHomeNetworkAddress(text: string) : boolean {
    const address = parseIpAddress(text);

    return address !== null && HOME_RANGES.some((range) => isInIpRange(address, range));
}
