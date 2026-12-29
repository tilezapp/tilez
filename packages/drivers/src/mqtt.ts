import {
    describeValue,
    filledMessage,
    isSentValue,
    kindOfValue,
    messageProblem,
    offersOf,
    type Choice,
    type CommandInfo,
    type DataSource,
    type Driver,
    type Host,
    type Reading,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
} from '@tilez/driver-sdk';
import { describeDuration, parseDuration } from '@tilez/util';
import { DEFAULT_PORT, MqttConnection, type ConnectionOptions } from './mqtt_connection.ts';
import type { Message } from './mqtt_packets.ts';
import { commandPayload, jsonValue, partOf, readPayload, switchWord, valueOf, valuesIn, type Payload } from './mqtt_values.ts';

// Values from an MQTT broker (docs/specs/mqtt-driver.md): a source names a topic, and optionally one
// value of its JSON messages.
//
// - While something uses the broker, one connection stays open, subscribed to the topics the sources
//   name and to nothing else, and each message is applied as it comes (MQ-4). There is no polling: a
//   refresh only reports what has arrived.
// - MQTT has no list of topics. The editor's is what has arrived on the connection's `topics` since it
//   was first asked for: it asks again while it is shown, and the list grows (MQ-5).
// - How old a value is, is known from when its message came. A source may say from what age it is stale
//   (MQ-13); without that, the last value stays.
// - Nothing is sent to a topic but a source's own command topic (MQ-9).

/** Nothing used the broker for this long: its connection is closed. */
export const IDLE_MS = 120_000;
/**
 * As `IDLE_MS`, while a source waits for a message: the app then asks less and less often, up to 6
 * minutes apart (the runtime's back-off), and a message that comes in between must not be missed.
 */
export const WAITING_IDLE_MS = 400_000;
/** How long the editor's list of topics listens before its first answer: enough for the values the broker kept. */
export const BROWSE_MS = 1_000;
/** How long a new subscription waits for the values the broker kept. */
const FIRST_VALUES_MS = 1_500;
/** How long the connection's test listens. */
const TEST_MS = 2_000;
const WATCH_MS = 5_000;
const CHECK_MS = 50;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const READY_TIMEOUT_MS = 9_000;
/** The most topics kept for the editor's list. */
const MAX_BROWSED_TOPICS = 2_000;
const EVERY_TOPIC = '#';
/** Where mosquitto and others say what they are. */
const VERSION_TOPIC = '$SYS/broker/version';
const WILDCARD = /[+#]/;

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

const text = (value: unknown) : string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

const topicOf = (source: SourceOptions) : string | undefined => text(source.topic);

const commandTopicOf = (source: SourceOptions) : string | undefined => text(source.setTopic);

/** What a value is sent in, where not in the shape it is read (MQ-14). */
const messageTemplateOf = (source: SourceOptions) : string | undefined => text(source.message);

const pathOf = (source: SourceOptions) : string | undefined => text(source.value);

const staleAfterOf = (source: SourceOptions) : string | undefined => text(source.staleAfter);

/** A topic's last message. */
interface Received {
    readonly payload: Payload;
    /** When it came; for a copy the broker kept, when Tilez first got it. */
    readonly at: number;
}

/** `water-level/garden/water_level` in words: its last two parts, "Garden water level". */
function labelOf(topic: string, path: string | undefined) : string {
    const names = [...topic.split('/').filter((part) => part !== '').slice(-2), ...(path === undefined ? [] : [path.replace(/\./g, ' ')])];
    const words = names.join(' ').replace(/[_-]+/g, ' ').toLowerCase();

    return words.charAt(0).toUpperCase() + words.slice(1);
}

function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What a value says about itself in a list of choices: its value now, and its kind. */
function choiceDetails(raw: unknown) : Pick<Choice, 'detail' | 'gives' | 'offers'> {
    const value = valueOf(raw);

    // A JSON message leads to its values, a step further.
    if (isRecord(value)) {
        return { detail: describeValue(value), offers: offersOf([Object.fromEntries([...valuesIn(value)].map(([path, inner]) => [path, valueOf(inner)]))]) };
    }

    const gives = kindOfValue(value);

    return { detail: describeValue(value), ...(gives ? { gives } : {}) };
}

const SEND: CommandInfo = { name: 'send', label: 'Send to the topic', argument: { kind: 'text', label: 'Message', isOptional: true } };
/** The same for a source whose message has a place for the value (MQ-14). */
const SEND_VALUE: CommandInfo = { ...SEND, argument: { kind: 'text', label: 'Value' } };

/** The commands a source with a command topic takes (MQ-9): on and off where it reads a topic that may say so. */
function commandsFor(source: SourceOptions, value: unknown) : CommandInfo[] {
    const send = messageTemplateOf(source) === undefined ? SEND : SEND_VALUE;

    return topicOf(source) === undefined || isRecord(value) ? [send] : [{ name: 'on' }, { name: 'off' }, send];
}

export class MqttDriver implements Driver {
    #host!: Host;
    #options!: ConnectionOptions;
    /** What the editor's list listens to. */
    #browseFilters: readonly string[] = [EVERY_TOPIC];
    #sourcesByTopic = new Map<string, DataSource[]>();
    /** The last message of each topic. */
    #messages = new Map<string, Received>();
    #connection: MqttConnection | undefined;
    /** The topics subscribed to on the current connection, each with when its first value came, or was not there. */
    #subscribed = new Map<string, Promise<void>>();
    #refused = new Set<string>();
    #browsing: Promise<void> | undefined;
    #browsedAt = 0;
    /** The connection is closed when nothing used it by then. */
    #idleAt = 0;
    #lostAt = 0;
    #lastError: string | undefined;
    #isRunning = false;
    #isDisposed = false;
    #wake = new Set<() => void>();

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        const address = text(config.host);
        const username = text(config.username);
        // As typed: a password may start or end with a space.
        const password = typeof config.password === 'string' && config.password !== '' ? config.password : undefined;

        if (address === undefined) {
            throw new Error('mqtt: "host" is required (the broker, such as 192.168.1.20)');
        }
        if (password !== undefined && username === undefined) {
            throw new Error('MQTT takes a password only with a username: fill in both.');
        }

        const filters = (text(config.topics) ?? '').split(',').map((filter) => filter.trim()).filter((filter) => filter !== '');

        this.#host = host;
        this.#options = {
            address,
            port: typeof config.port === 'number' ? config.port : DEFAULT_PORT,
            ...(username === undefined ? {} : { username }),
            ...(password === undefined ? {} : { password }),
        };
        this.#browseFilters = filters.length > 0 ? [...new Set(filters)] : [EVERY_TOPIC];
    }

    register(source: DataSource) : void {
        const topic = topicOf(source);

        if (topic === undefined) {
            return;
        }

        this.#sourcesByTopic.set(topic, [...(this.#sourcesByTopic.get(topic) ?? []), source]);
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        const topics = due.map(topicOf).filter((topic) => topic !== undefined);

        try {
            await this.#follow(topics);
        } catch (error) {
            for (const source of due) {
                this.#host.fail(source, messageOf(error));
            }

            return;
        }

        for (const source of due) {
            this.#report(source);
        }

        if (due.some((source) => this.#problemOf(source) !== undefined)) {
            this.#stayFor(WAITING_IDLE_MS);
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        // One that only sends has nothing to read, which is not a failure.
        if (topicOf(source) === undefined && commandTopicOf(source) !== undefined) {
            return [];
        }

        const value = valueOf(this.#rawOf(source));

        return value === undefined || value === null ? null : [{ value }];
    }

    async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        const commandTopic = source ? commandTopicOf(source) : undefined;

        if (!source || commandTopic === undefined) {
            throw new Error('the source has no command topic: Tilez only reads it');
        }
        if (WILDCARD.test(commandTopic)) {
            throw new Error(`${commandTopic} is not one topic: a command topic has no + or #`);
        }

        const template = messageTemplateOf(source);
        const problem = template === undefined ? undefined : messageProblem(template);

        if (problem !== undefined) {
            throw new Error(`the source's message: ${problem}`);
        }

        // The topic itself says which words it uses, so its value comes first.
        const topic = topicOf(source);

        await this.#follow(topic === undefined ? [] : [topic]);

        const current = this.#rawOf(source);
        let path = pathOf(source);
        let value: unknown;

        switch (name) {
            case 'on':
            case 'off':
                value = switchWord(name === 'on', current);
                break;

            case 'send':
                // Some topics take no message: what is sent to them is empty (`ebusd/list`).
                value = arg ?? '';

                if (!isSentValue(value)) {
                    throw new Error('a message is a text or a number');
                }
                if (template !== undefined) {
                    if (value === '') {
                        throw new Error('there is no value to send');
                    }

                    break;
                }

                // An empty or a whole message goes as it is; a bare value goes to its place in the JSON.
                if (typeof value === 'string' && (value === '' || value.trim().startsWith('{'))) {
                    path = undefined;
                }

                value = path === undefined ? value : jsonValue(value, current);
                break;

            default:
                return false;
        }

        const connection = await this.#connected();

        await connection.publish(commandTopic, template !== undefined && isSentValue(value) ? commandPayload(filledMessage(template, value), undefined) : commandPayload(value, path));

        return true;
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        if (parameter === 'topic') {
            await this.#browse();

            return this.#topicChoices();
        }

        const topic = topicOf(chosen);

        if (parameter !== 'value' || topic === undefined) {
            return [];
        }

        await this.#follow([topic]);

        const message = this.#messages.get(topic)?.payload;

        if (!message?.ok || !isRecord(message.raw)) {
            return [];
        }

        return [...valuesIn(message.raw)].map(([path, raw]) => ({ value: path, label: path, ...choiceDetails(raw) }));
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const topic = topicOf(options);

        const commandTopic = commandTopicOf(options);

        // Only for commands (an action tile's): there is nothing to read.
        if (topic === undefined) {
            return commandTopic === undefined ? { commands: [] } : { label: commandTopic, commands: commandsFor(options, undefined) };
        }

        await this.#follow([topic]);

        const value = valueOf(this.#rawOf(options));
        const gives = kindOfValue(value);

        return { ...(gives ? { gives } : {}), label: labelOf(topic, pathOf(options)), commands: commandTopic === undefined ? [] : commandsFor(options, value) };
    }

    /** Logs in on a connection of its own, and listens a moment to say what is there (MQ-2). */
    async test() : Promise<TestResult> {
        const topics = new Set<string>();
        let version: string | undefined;
        let connection: MqttConnection | undefined;

        try {
            connection = await MqttConnection.open(this.#host, this.#options, (message) => {
                if (message.topic === VERSION_TOPIC) {
                    const payload = readPayload(message.payload);

                    version = payload.ok ? String(payload.raw) : undefined;
                } else {
                    topics.add(message.topic);
                }
            });

            const refused = await connection.subscribe([...this.#browseFilters, VERSION_TOPIC]);

            if (this.#browseFilters.every((filter) => refused.includes(filter))) {
                return { ok: false, reason: `The broker does not let Tilez read ${this.#browseFilters.join(', ')}.` };
            }

            await this.#host.sleep(TEST_MS);

            const count = topics.size === 0 ? 'nothing received yet' : topics.size === 1 ? 'one topic so far' : `${topics.size} topics so far`;

            return { ok: true, detail: `${version ?? 'Connected to the broker'}: ${count}.` };
        } catch (error) {
            return { ok: false, reason: messageOf(error) };
        } finally {
            await connection?.close();
        }
    }

    async dispose() : Promise<void> {
        this.#isDisposed = true;
        this.#signal();
        await this.#connection?.close();
    }

    // ---- Topics and their messages ----------------------------------------------------------------

    /** The value a source reads, as its sender wrote it; undefined when there is none. */
    #rawOf(source: SourceOptions) : unknown {
        const topic = topicOf(source);
        const message = topic === undefined ? undefined : this.#messages.get(topic)?.payload;

        return message?.ok ? partOf(message.raw, pathOf(source)) : undefined;
    }

    /** Tells the host that a source has a value, or why it has none. */
    #report(source: DataSource) : void {
        const problem = this.#problemOf(source);

        if (problem === undefined) {
            this.#host.notify(source);
        } else {
            this.#host.fail(source, problem);
        }
    }

    /** Why a source has no value, or only a stale one; undefined when it has one. */
    #problemOf(source: DataSource) : string | undefined {
        const topic = topicOf(source);

        if (topic === undefined) {
            return commandTopicOf(source) === undefined ? 'the source names no "topic"' : undefined;
        }
        if (WILDCARD.test(topic)) {
            return `${topic} is not one topic: a source reads one, without + or #`;
        }
        if (this.#refused.has(topic)) {
            return `the broker does not let Tilez read ${topic}`;
        }

        const received = this.#messages.get(topic);

        if (!received) {
            return `nothing received from ${topic} yet: the broker keeps no last value for it, so it shows once one is sent`;
        }

        const message = received.payload;

        if (!message.ok) {
            return `${topic}: ${message.reason}`;
        }

        const path = pathOf(source);
        const raw = partOf(message.raw, path);

        if (raw === undefined || raw === null) {
            return path === undefined ? `${topic} has no value now` : `the last message of ${topic} has no ${path}`;
        }

        return this.#staleness(source, topic, received);
    }

    /** Why a source's value is stale (MQ-13); undefined while it is not, or never is. */
    #staleness(source: DataSource, topic: string, received: Received) : string | undefined {
        const staleAfter = staleAfterOf(source);

        if (staleAfter === undefined) {
            return undefined;
        }

        const limitMs = parseDuration(staleAfter);

        if (limitMs === undefined) {
            return `"Stale after" is a time such as 30s, 10m or 1h, not ${staleAfter}`;
        }

        return Date.now() - received.at > limitMs ? `nothing received from ${topic} for more than ${describeDuration(limitMs)}` : undefined;
    }

    #topicChoices() : Choice[] {
        // Topics named in full are offered before they have sent anything (MQ-5).
        const named = this.#browseFilters.filter((filter) => !WILDCARD.test(filter));
        const topics = [...new Set([...this.#messages.keys(), ...named])].sort((one, other) => one.localeCompare(other));
        const choices: Choice[] = [];

        for (const topic of topics) {
            const message = this.#messages.get(topic)?.payload;

            if (!message) {
                choices.push({ value: topic, label: topic, detail: 'nothing received yet' });
            } else if (message.ok) {
                choices.push({ value: topic, label: topic, ...choiceDetails(message.raw) });
            }
        }

        return choices;
    }

    /** Subscribes to topics not followed yet, and waits a moment for the values the broker kept. */
    async #follow(topics: readonly string[]) : Promise<void> {
        const connection = await this.#connected();

        await this.#subscribe(connection, topics);
    }

    async #subscribe(connection: MqttConnection, topics: readonly string[]) : Promise<void> {
        const wanted = [...new Set(topics)].filter((topic) => !WILDCARD.test(topic));
        const added = wanted.filter((topic) => !this.#subscribed.has(topic));

        if (added.length > 0) {
            const firstValues = this.#firstValues(connection, added);

            for (const topic of added) {
                this.#subscribed.set(topic, firstValues);
            }
        }

        // Also for a topic another call is subscribing to now.
        await Promise.all(wanted.map((topic) => this.#subscribed.get(topic)));
    }

    /** Subscribes, and resolves once each topic has a value, or the broker has none for it. */
    async #firstValues(connection: MqttConnection, added: readonly string[]) : Promise<void> {
        for (const topic of await connection.subscribe(added)) {
            this.#refused.add(topic);
        }

        const deadline = Date.now() + FIRST_VALUES_MS;
        const isWaiting = () : boolean => added.some((topic) => !this.#messages.has(topic) && !this.#refused.has(topic));

        while (isWaiting() && Date.now() < deadline && !connection.isClosed) {
            await this.#host.sleep(CHECK_MS);
        }
    }

    /** Listens for the editor's list of topics; at once when it has been listening already. */
    async #browse() : Promise<void> {
        const connection = await this.#connected();

        this.#browsedAt = Date.now();
        this.#browsing ??= this.#startBrowsing(connection);

        try {
            await this.#browsing;
        } catch (error) {
            this.#browsing = undefined;
            throw error;
        }
    }

    async #startBrowsing(connection: MqttConnection) : Promise<void> {
        const refused = await connection.subscribe(this.#browseFilters);

        if (refused.length === this.#browseFilters.length) {
            throw new Error(`the broker does not let Tilez read ${refused.join(', ')}`);
        }

        await this.#host.sleep(BROWSE_MS);
    }

    /** Ends the list's subscriptions once nobody has asked for it for a while: they may bring the whole broker in. */
    async #endBrowsing(connection: MqttConnection) : Promise<void> {
        if (!this.#browsing || Date.now() - this.#browsedAt < IDLE_MS) {
            return;
        }

        this.#browsing = undefined;
        await connection.unsubscribe(this.#browseFilters.filter((filter) => !this.#subscribed.has(filter)));

        for (const topic of this.#messages.keys()) {
            if (!this.#subscribed.has(topic)) {
                this.#messages.delete(topic);
            }
        }
    }

    /** Drops the messages of topics that no source reads. */
    #forgetUnread() : void {
        for (const topic of this.#messages.keys()) {
            if (!this.#sourcesByTopic.has(topic)) {
                this.#messages.delete(topic);
            }
        }
    }

    #apply(message: Message) : void {
        const { topic, isKept } = message;
        const isBrowsedOnly = !this.#subscribed.has(topic);

        if (isBrowsedOnly && !this.#messages.has(topic) && this.#messages.size >= MAX_BROWSED_TOPICS) {
            return;
        }

        const payload = readPayload(message.payload);
        const earlier = this.#messages.get(topic);
        // The broker sends its kept copy again for each new subscription: the same message is no newer for it.
        const isSame = isKept && earlier !== undefined && JSON.stringify(earlier.payload) === JSON.stringify(payload);

        this.#messages.set(topic, { payload, at: isSame ? earlier.at : Date.now() });

        for (const source of this.#sourcesByTopic.get(topic) ?? []) {
            this.#report(source);
        }
    }

    // ---- The live connection (MQ-4) ---------------------------------------------------------------

    /** Keeps the connection in use, and waits until it is there. */
    async #connected() : Promise<MqttConnection> {
        this.#stayFor(IDLE_MS);
        this.#keepLive();

        // The loop keeps trying in the background; until it is back, every use says why.
        if (!this.#connection && this.#lastError === undefined) {
            const woken = new Promise<void>((resolve) => this.#wake.add(resolve));

            await Promise.race([woken, this.#host.sleep(READY_TIMEOUT_MS)]);
        }
        if (!this.#connection) {
            throw new Error(this.#lastError ?? `the broker at ${this.#options.address} did not answer within ${READY_TIMEOUT_MS / 1000} s`);
        }

        return this.#connection;
    }

    /** Wakes whoever waits for the connection: it is there, or it failed. */
    #signal() : void {
        const waiting = [...this.#wake];

        this.#wake.clear();

        for (const resolve of waiting) {
            resolve();
        }
    }

    #isLive() : boolean {
        return !this.#isDisposed && Date.now() < this.#idleAt;
    }

    /** Keeps the connection for this long from now, or longer where it was to stay longer already. */
    #stayFor(ms: number) : void {
        this.#idleAt = Math.max(this.#idleAt, Date.now() + ms);
    }

    #keepLive() : void {
        if (this.#isRunning || this.#isDisposed) {
            return;
        }

        this.#isRunning = true;
        // What went wrong the last time says nothing about this one.
        this.#lastError = undefined;
        void this.#run();
    }

    async #run() : Promise<void> {
        let retryMs = FIRST_RETRY_MS;

        while (this.#isLive()) {
            try {
                await this.#listen(() => {
                    retryMs = FIRST_RETRY_MS;
                });
            } catch (error) {
                this.#lastError = messageOf(error);
                this.#host.log(`mqtt: ${this.#lastError}; again in ${retryMs / 1000} s`);
                this.#signal();
            }

            if (!this.#isLive()) {
                break;
            }

            await this.#host.sleep(retryMs);
            retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
        }

        this.#isRunning = false;
    }

    /** One connection, from login to close. Rejects when it was lost, and resolves when it was closed for not being used. */
    async #listen(onConnected: () => void) : Promise<void> {
        const connection = await MqttConnection.open(this.#host, this.#options, (message) => this.#apply(message));
        let closeReason: string | undefined;
        let lostReason: string | undefined;
        const closing = new Promise<void>((resolve) => {
            connection.onClose((reason) => {
                closeReason = reason;
                resolve();
            });
        });

        try {
            // A source's last value stays through a cut, its age known (MQ-4, MQ-13); what only the editor asked for does not.
            if (Date.now() - this.#lostAt > IDLE_MS) {
                this.#forgetUnread();
            }

            this.#subscribed.clear();
            this.#refused.clear();
            this.#browsing = undefined;
            this.#connection = connection;
            this.#lastError = undefined;
            onConnected();
            this.#signal();
            await this.#subscribe(connection, [...this.#sourcesByTopic.keys()]);

            while (!connection.isClosed && this.#isLive()) {
                await Promise.race([closing, this.#host.sleep(WATCH_MS)]);
                await connection.keepAlive();

                if (!connection.isClosed) {
                    await this.#endBrowsing(connection);
                }
            }

            // Before it is closed here, which gives a reason too.
            lostReason = closeReason;
        } finally {
            this.#connection = undefined;
            this.#lostAt = Date.now();
            await connection.close();
        }

        if (lostReason !== undefined) {
            throw new Error(lostReason);
        }
    }
}
