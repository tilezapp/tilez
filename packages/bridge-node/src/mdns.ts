import dgram from 'node:dgram';
import os from 'node:os';
import packet, { type Answer, type Packet } from 'dns-packet';
import type { BrowsedService } from '@tilez/bridge';

// mDNS (DNS-SD) on Node: `net.browse` (the Electron shell, the Tilez Hub) and the Tilez Hub's
// announcement, on every LAN adapter, over plain UDP sockets with dns-packet for the messages.
//
// Why not a library's browser: a UniFi gateway relaying mDNS between VLANs answers the ordinary
// multicast question (QM) with address records only, and the full service records only to a
// question that asks for a unicast answer (QU, sent from port 5353) or to a one-off ("legacy")
// question from another port (Mac check of E4a, 2026-10-16). So a browse asks all three ways and
// puts the services together from whatever answers. The same holds for the Android and iOS shells.
//
// Sockets: one per adapter on port 5353, bound to every address (on Linux a socket bound to an
// adapter's own address never receives what is sent to the group), joining the group and sending
// on its adapter; one more per adapter on a free port, for the legacy question.

export const MDNS_GROUP = '224.0.0.251';
export const MDNS_PORT = 5353;
/** The unicast-response bit of a question's class (RFC 6762 §5.4), which dns-packet cannot encode. */
const QU_BIT = 0x8000;
const CLASS_IN = 1;

/** The IPv4 addresses of the adapters mDNS can work on: not loopback, not link-local (169.254/16). */
export function lanAddresses(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()) : string[] {
    const addresses: string[] = [];
    for (const entries of Object.values(interfaces)) {
        for (const entry of entries ?? []) {
            if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) {
                addresses.push(entry.address);
            }
        }
    }

    return addresses;
}

/** A question for `name`, as a whole message; with `unicastResponse` the QU bit is set. */
export function encodeQuestion(name: string, type: 'PTR' | 'SRV' | 'TXT' | 'A', unicastResponse: boolean, id = 0) : Buffer {
    const encoded = packet.encode({ type: 'query', id, questions: [{ type, name }] });
    // The class is the last two bytes of the only question.
    encoded.writeUInt16BE(unicastResponse ? QU_BIT | CLASS_IN : CLASS_IN, encoded.length - 2);

    return encoded;
}

/** Whether a decoded question asks for a unicast answer: dns-packet leaves the QU bit in the class's name. */
export function wantsUnicastAnswer(question: { class?: string | undefined }) : boolean {
    const match = /^UNKNOWN_(\d+)$/.exec(question.class ?? '');

    return match !== null && (Number(match[1]) & QU_BIT) !== 0;
}

/** The machine's mDNS host name: its first label under `.local` (`homehub.lan` → `homehub.local`). */
export function mdnsHostName(hostname: string = os.hostname()) : string {
    const label = hostname.split('.')[0]?.toLowerCase().replace(/[^a-z0-9-]/g, '-') || 'casa';

    return `${label}.local`;
}

const sameName = (a: string, b: string) : boolean => a.toLowerCase() === b.toLowerCase();

function txtOf(data: unknown) : Record<string, string> {
    const strings = (Array.isArray(data) ? data : [data]).map((item) => (Buffer.isBuffer(item) ? item.toString('utf8') : typeof item === 'string' ? item : ''));
    const txt: Record<string, string> = {};
    for (const entry of strings) {
        const equals = entry.indexOf('=');
        if (entry !== '' && equals !== 0) {
            txt[equals < 0 ? entry : entry.slice(0, equals)] = equals < 0 ? '' : entry.slice(equals + 1);
        }
    }

    return txt;
}

/**
 * Gathers the DNS-SD records of one service type from every answer, wherever they came from (a
 * service itself, a relay), and puts the services together: an instance needs its SRV record; its
 * TXT record and addresses come with it or in other answers.
 */
export function createServiceCollector(type: string) {
    const typeName = `${type}.local`;
    const suffix = `.${typeName}`.toLowerCase();
    const instances = new Set<string>();
    /** An instance's name as announced (`Hubitat Elevation`), by its lower-cased full name. */
    const names = new Map<string, string>();
    const targets = new Map<string, { host: string; port: number }>();
    const texts = new Map<string, Record<string, string>>();
    const addresses = new Map<string, Set<string>>();

    const add = (record: Answer) : void => {
        const name = record.name.toLowerCase();
        switch (record.type) {
            case 'PTR':
                if (sameName(record.name, typeName)) {
                    const full = String(record.data);
                    instances.add(full.toLowerCase());
                    names.set(full.toLowerCase(), full.toLowerCase().endsWith(suffix) ? full.slice(0, -suffix.length) : full);
                }
                break;
            case 'SRV':
                targets.set(name, { host: record.data.target, port: record.data.port });
                break;
            case 'TXT':
                texts.set(name, txtOf(record.data));
                break;
            case 'A':
            case 'AAAA': {
                const known = addresses.get(name) ?? new Set<string>();
                known.add(String(record.data).split('%')[0] ?? '');
                addresses.set(name, known);
                break;
            }
        }
    };

    return {
        add(message: Packet) : void {
            for (const record of [...(message.answers ?? []), ...(message.additionals ?? [])]) {
                add(record);
            }
        },
        /** Instances seen without their SRV record yet: to be asked about. */
        unresolved() : string[] {
            return [...instances].filter((instance) => !targets.has(instance));
        },
        services() : BrowsedService[] {
            const services: BrowsedService[] = [];
            for (const instance of instances) {
                const target = targets.get(instance);
                if (!target) {
                    continue;
                }

                const name = names.get(instance) ?? instance;
                const found = [...(addresses.get(target.host.toLowerCase()) ?? [])].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));
                services.push({ name, host: target.host, port: target.port, addresses: found, txt: texts.get(instance) ?? {} });
            }

            return services;
        },
    };
}

/** A UDP socket on the mDNS port of one adapter: bound to every address, joining the group there. */
async function groupSocket(address: string, onMessage: (message: Buffer, from: dgram.RemoteInfo) => void, log: (message: string) => void) : Promise<dgram.Socket> {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('message', onMessage);
    socket.on('error', (error) => log(`mdns: ${address}: ${error.message}`));
    await new Promise<void>((resolve, reject) => {
        socket.once('error', reject);
        socket.bind(MDNS_PORT, '0.0.0.0', () => {
            socket.off('error', reject);
            resolve();
        });
    });
    socket.addMembership(MDNS_GROUP, address);
    socket.setMulticastInterface(address);
    socket.setMulticastTTL(255);

    return socket;
}

async function legacySocket(address: string, onMessage: (message: Buffer) => void, log: (message: string) => void) : Promise<dgram.Socket> {
    const socket = dgram.createSocket('udp4');
    socket.on('message', onMessage);
    socket.on('error', (error) => log(`mdns: ${address}: ${error.message}`));
    await new Promise<void>((resolve) => socket.bind(0, address, resolve));
    socket.setMulticastInterface(address);

    return socket;
}

const sleep = (ms: number) : Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * When a browse of `timeoutMs` asks again, in ms from its start: after a second (or half the time),
 * then with the gap doubling (1, 3, 7 s), as RFC 6762 §5.2 asks of a continuous query. A device on
 * Wi-Fi in power save misses some questions: a real ESPHome sensor answered 2 browses of 3 s in
 * 5, and 4 of 8 s in 5, when asked only at the start and after a second (2026-11-21).
 */
export function askAgainAt(timeoutMs: number) : number[] {
    const times: number[] = [];
    let gap = Math.min(1_000, timeoutMs / 2);
    let at = gap;

    while (at < timeoutMs) {
        times.push(at);
        gap *= 2;
        at += gap;
    }

    return times;
}

/**
 * Looks for `type` (`_casa._tcp`) for `timeoutMs` on every LAN adapter, asking with a unicast
 * answer (QU), as a legacy question and then, again and again (`askAgainAt`), as an ordinary one
 * (QM), and asking again about instances seen without their SRV record. An adapter that cannot
 * take part is skipped and logged.
 */
export async function browseMdns(type: string, timeoutMs: number, log: (message: string) => void, addresses: readonly string[] = lanAddresses()) : Promise<BrowsedService[]> {
    if (!/^_[A-Za-z0-9-]{1,63}\._(?:tcp|udp)$/.test(type)) {
        throw new Error(`not a service type: ${type}`);
    }

    const typeName = `${type}.local`;
    const collector = createServiceCollector(type);
    const absorb = (message: Buffer) : void => {
        try {
            const decoded = packet.decode(message);
            if (decoded.type === 'response') {
                collector.add(decoded);
            }
        } catch {
            // Not a DNS message we can read: ignored, as every mDNS receiver does.
        }
    };

    const groups: dgram.Socket[] = [];
    const legacies: dgram.Socket[] = [];
    for (const address of addresses) {
        try {
            groups.push(await groupSocket(address, absorb, log));
            legacies.push(await legacySocket(address, absorb, log));
        } catch (error) {
            log(`mdns: ${address}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    const send = (socket: dgram.Socket, message: Buffer) : void => socket.send(message, MDNS_PORT, MDNS_GROUP, (error) => error && log(`mdns: ${error.message}`));
    try {
        for (const socket of groups) {
            send(socket, encodeQuestion(typeName, 'PTR', true));
        }
        for (const socket of legacies) {
            send(socket, encodeQuestion(typeName, 'PTR', false, Math.floor(Math.random() * 65_535)));
        }

        let elapsed = 0;

        for (const at of askAgainAt(timeoutMs)) {
            await sleep(at - elapsed);
            elapsed = at;

            for (const socket of groups) {
                send(socket, encodeQuestion(typeName, 'PTR', false));
                for (const instance of collector.unresolved()) {
                    send(socket, encodeQuestion(instance, 'SRV', true));
                    send(socket, encodeQuestion(instance, 'TXT', true));
                }
            }
        }

        await sleep(timeoutMs - elapsed);
    } finally {
        for (const socket of [...groups, ...legacies]) {
            socket.close();
        }
    }

    return collector.services();
}

export interface Announcement {
    /** Stops announcing, and says goodbye so that browsers forget the service at once. */
    stop() : Promise<void>;
}

/** The records a service announces on one adapter: its own address only, under the mDNS host name. */
export function serviceRecords(type: string, instance: string, host: string, port: number, txt: Record<string, string>, address: string, ttl?: number) : Answer[] {
    const typeName = `${type}.local`;
    const fqdn = `${instance}.${typeName}`;

    return [
        { name: typeName, type: 'PTR', ttl: ttl ?? 4500, data: fqdn },
        { name: fqdn, type: 'SRV', ttl: ttl ?? 120, flush: true, data: { port, target: host } },
        { name: fqdn, type: 'TXT', ttl: ttl ?? 4500, flush: true, data: Object.entries(txt).map(([key, value]) => Buffer.from(`${key}=${value}`)) },
        { name: host, type: 'A', ttl: ttl ?? 120, flush: true, data: address },
        { name: '_services._dns-sd._udp.local', type: 'PTR', ttl: ttl ?? 4500, data: typeName },
    ];
}

/** The records that answer a question: a PTR question for the type brings the SRV, TXT and address along. */
export function answersFor(question: { name: string; type: string }, records: readonly Answer[]) : { answers: Answer[]; additionals: Answer[] } {
    const answers = records.filter((record) => sameName(record.name, question.name) && (question.type === 'ANY' || question.type === record.type));
    const additionals = answers.some((record) => record.type === 'PTR' && !record.name.startsWith('_services.'))
        ? records.filter((record) => record.type === 'SRV' || record.type === 'TXT' || record.type === 'A')
        : answers.some((record) => record.type === 'SRV')
          ? records.filter((record) => record.type === 'A')
          : [];

    return { answers, additionals: additionals.filter((record) => !answers.includes(record)) };
}

/**
 * Announces a service (`_casa._tcp`) on every LAN adapter until stopped: three times at the start,
 * then answering questions, by unicast where a question asks for it (QU) or comes from another port
 * (legacy), by multicast otherwise. Each adapter announces its own address under the machine's mDNS
 * host name (`homehub.local`), so that Docker's bridges and other adapters stay out of the answer.
 */
export function announceMdns(type: string, name: string, port: number, txt: Record<string, string>, log: (message: string) => void, addresses: readonly string[] = lanAddresses(), host: string = mdnsHostName()) : Announcement {
    const instance = name.replace(/\./g, '-');
    const sockets: { socket: dgram.Socket; records: Answer[] }[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];

    const respond = (socket: dgram.Socket, records: Answer[], message: Buffer, from: dgram.RemoteInfo) : void => {
        let query: Packet;
        try {
            query = packet.decode(message);
        } catch {
            return;
        }
        if (query.type !== 'query') {
            return;
        }

        const legacy = from.port !== MDNS_PORT;
        for (const question of query.questions ?? []) {
            const { answers, additionals } = answersFor(question, records);
            if (answers.length === 0) {
                continue;
            }

            // A legacy answer echoes the question and its id, without cache-flush bits and with short times (RFC 6762 §6.7).
            const plain = (record: Answer) : Answer => (legacy ? ({ ...record, flush: false, ttl: Math.min('ttl' in record ? (record.ttl ?? 10) : 10, 10) } as Answer) : record);
            const reply = packet.encode({
                type: 'response',
                id: legacy ? (query.id ?? 0) : 0,
                flags: packet.AUTHORITATIVE_ANSWER,
                questions: legacy ? [{ name: question.name, type: question.type }] : [],
                answers: answers.map(plain),
                additionals: additionals.map(plain),
            });
            const unicast = legacy || wantsUnicastAnswer(question);
            socket.send(reply, unicast ? from.port : MDNS_PORT, unicast ? from.address : MDNS_GROUP, (error) => error && log(`mdns: ${error.message}`));
        }
    };

    const announce = (ttl?: number) : void => {
        for (const { socket, records } of sockets) {
            const all = ttl === undefined ? records : records.map((record) => ({ ...record, ttl }) as Answer);
            socket.send(packet.encode({ type: 'response', flags: packet.AUTHORITATIVE_ANSWER, answers: all }), MDNS_PORT, MDNS_GROUP, () => {});
        }
    };

    void (async () => {
        for (const address of addresses) {
            try {
                const records = serviceRecords(type, instance, host, port, txt, address);
                const entry = { socket: undefined as unknown as dgram.Socket, records };
                entry.socket = await groupSocket(address, (message, from) => respond(entry.socket, records, message, from), log);
                sockets.push(entry);
            } catch (error) {
                log(`mdns: ${address}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }

        announce();
        timers.push(setTimeout(() => announce(), 1_000), setTimeout(() => announce(), 3_000));
    })();

    return {
        async stop() {
            for (const timer of timers) {
                clearTimeout(timer);
            }
            announce(0);
            await sleep(100);
            for (const { socket } of sockets) {
                socket.close();
            }
        },
    };
}
