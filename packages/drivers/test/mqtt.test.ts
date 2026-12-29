import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formFor, readForm, type DataSource } from '@tilez/driver-sdk';
import { createTestHost } from '@tilez/driver-sdk/testing';
import { checkDriverConfig } from '../src/config.ts';
import { BUILT_IN_MANIFESTS } from '../src/manifests.ts';
import { BROWSE_MS, IDLE_MS, MqttDriver, WAITING_IDLE_MS } from '../src/mqtt.ts';
import { PACKET } from '../src/mqtt_packets.ts';
import { signatureOf } from '../src/signature.ts';
import { source } from './support/fake_host.ts';
import { FakeMqttBroker, type FakeBrokerOptions } from './support/fake_mqtt_broker.ts';

// The MQTT driver (docs/specs/mqtt-driver.md) against a stand-in broker, on a clock the tests move.
// The topics have the shapes seen on a real mosquitto (2026-12-24) and Zigbee2MQTT's JSON; values made up.

const CONFIG = { host: '10.0.0.30' };
const RETAINED = {
    '$SYS/broker/version': 'mosquitto version 2.1.4',
    'tank/north/level': '82',
    'tank/north/alarm': 'off',
    'tank/north/availability': 'online',
    'zigbee2mqtt/lamp': '{"state":"ON","brightness":120,"color":{"x":0.4},"list":[1]}',
};

const flush = () : Promise<unknown> => vi.advanceTimersByTimeAsync(0);

/** What a promise gives, moving the clock until it does. */
async function settled<T>(promise: Promise<T>) : Promise<T> {
    let isDone = false;
    const watched = promise.finally(() => {
        isDone = true;
    });

    watched.catch(() => undefined);

    while (!isDone) {
        await vi.advanceTimersByTimeAsync(50);
    }

    return watched;
}

async function started(options: FakeBrokerOptions = {}, config: Record<string, unknown> = CONFIG, sources: DataSource[] = []) {
    const broker = new FakeMqttBroker({ retained: RETAINED, ...options });
    let isReachable = true;
    const test = createTestHost({
        manifest: BUILT_IN_MANIFESTS.mqtt,
        config,
        tcp: () => {
            if (!isReachable) {
                throw new Error('connection refused');
            }

            return broker.connect();
        },
    });
    const driver = new MqttDriver();

    await driver.init(config, test.host);

    for (const each of sources) {
        driver.register(each);
    }

    return {
        broker,
        driver,
        test,
        setReachable: (value: boolean) => {
            isReachable = value;
        },
    };
}

beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-24T10:00:00Z') });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('the connection\'s test (MQ-2)', () => {
    it('says what the broker is and how many topics came in', async () => {
        const { driver, broker } = await started();

        expect(await settled(driver.test())).toEqual({ ok: true, detail: 'mosquitto version 2.1.4: 4 topics so far.' });
        expect(broker.openConnections).toBe(0);
    });

    it('logs in, and says when the broker does not accept it', async () => {
        const good = await started({ login: 'me: secret ' }, { ...CONFIG, username: 'me', password: ' secret ' });
        const bad = await started({ login: 'me:secret' }, { ...CONFIG, username: 'me', password: 'wrong' });

        expect(await settled(good.driver.test())).toMatchObject({ ok: true });
        expect(await settled(bad.driver.test())).toEqual({ ok: false, reason: 'The broker does not let Tilez in: check the username and password.' });
    });

    it('says when there is no broker, none that answers, none that is MQTT, or none that lets it read', async () => {
        const unreachable = await started();
        unreachable.setReachable(false);
        const silent = await started({ silentTo: [PACKET.connect] });
        const encrypted = await started({ silentTo: [PACKET.connect] });
        const closed = await started({ refuses: ['#'] });

        expect(await settled(unreachable.driver.test())).toEqual({ ok: false, reason: 'could not reach the broker at 10.0.0.30:1883: connection refused' });
        expect(await settled(silent.driver.test())).toEqual({ ok: false, reason: 'the broker did not answer the login within 8 s' });
        expect(await settled(closed.driver.test())).toEqual({ ok: false, reason: 'The broker does not let Tilez read #.' });

        const answer = encrypted.driver.test();
        await flush();
        // A TLS server's alert to a plain hello.
        encrypted.broker.connections[0]!.write(Uint8Array.of(0x15, 3, 3, 0, 2, 2, 70));
        expect(await settled(answer)).toEqual({ ok: false, reason: expect.stringContaining('is not a plain MQTT broker') });
    });

    it('wants an address without mqtt://, and a username with a password', async () => {
        expect(checkDriverConfig('mqtt', { host: 'mqtt://10.0.0.30' })).toEqual(['Address: Type only the address, without mqtt://']);
        expect(checkDriverConfig('mqtt', { host: 'broker.local', topics: 'a/#' })).toEqual([]);
        await expect(started({}, { ...CONFIG, password: 'x' })).rejects.toThrow('only with a username');
    });
});

describe('reading topics (MQ-4, MQ-6 to MQ-8)', () => {
    it('subscribes to the sources\' topics only, and gives the kept values at the first refresh', async () => {
        const sources = [source('level', { topic: 'tank/north/level' }), source('alarm', { topic: 'tank/north/alarm' }), source('state', { topic: 'zigbee2mqtt/lamp', value: 'state' }), source('x', { topic: 'zigbee2mqtt/lamp', value: 'color.x' })];
        const { driver, broker, test } = await started({ isSlow: true }, CONFIG, sources);

        await settled(driver.refresh(sources));

        expect(broker.subscribed).toEqual(['tank/north/level', 'tank/north/alarm', 'zigbee2mqtt/lamp']);
        expect(test.failures).toEqual([]);
        expect(new Set(test.notified)).toEqual(new Set(['level', 'alarm', 'state', 'x']));
        expect(await Promise.all(sources.map((each) => driver.read(each)))).toEqual([[{ value: 82 }], [{ value: 'off' }], [{ value: 'on' }], [{ value: 0.4 }]]);
    });

    it('applies each message as it comes, and acknowledges one that asks for it', async () => {
        const level = source('level', { topic: 'tank/north/level' });
        const { driver, broker, test } = await started({}, CONFIG, [level]);

        await settled(driver.refresh([level]));
        test.notified.length = 0;
        broker.send('tank/north/level', '83.5', 300);
        await flush();

        expect(test.notified).toEqual(['level']);
        expect(await driver.read(level)).toEqual([{ value: 83.5 }]);
        expect(broker.connections[0]!.received.filter((packet) => packet.type === PACKET.puback).map((packet) => [...packet.body])).toEqual([[1, 44]]);
    });

    it('says why a source has no value, and shows it once it comes', async () => {
        const sources = [
            source('late', { topic: 'power' }),
            source('path', { topic: 'zigbee2mqtt/lamp', value: 'battery' }),
            source('many', { topic: 'tank/#' }),
            source('none'),
            source('picture', { topic: 'camera' }),
            source('secret', { topic: 'secret' }),
        ];
        const { driver, broker, test } = await started({ refuses: ['secret'] }, CONFIG, sources);

        await settled(driver.refresh(sources));
        broker.send('camera', Uint8Array.of(0xff, 0xd8, 0xff));
        await flush();

        const reasons = Object.fromEntries(test.failures.map((failure) => [failure.sourceId, failure.reason]));
        expect(reasons).toEqual({
            late: expect.stringMatching(/^nothing received from power yet/),
            path: 'the last message of zigbee2mqtt/lamp has no battery',
            many: 'tank/# is not one topic: a source reads one, without + or #',
            none: 'the source names no "topic"',
            picture: 'camera: its message is not text',
            secret: 'the broker does not let Tilez read secret',
        });

        broker.send('power', '535');
        await flush();
        expect(test.notified).toContain('late');
    });

    it('gives calls at the same time the same subscription, each waiting for its first value', async () => {
        const level = source('level', { topic: 'tank/north/level' });
        const { driver, broker, test } = await started({}, CONFIG, [level]);

        await settled(Promise.all([driver.refresh([level]), driver.describeSource({ topic: 'tank/north/level' })]));

        expect(broker.subscribed).toEqual(['tank/north/level']);
        expect(test.failures).toEqual([]);
    });
});

describe('the live connection (MQ-4)', () => {
    const level = source('level', { topic: 'tank/north/level' });

    it('pings while it is used, also when messages keep coming in, and closes when nothing uses it', async () => {
        const { driver, broker } = await started({}, CONFIG, [level]);

        for (let second = 0; second < 60; second += 5) {
            await settled(driver.refresh([level]));
            broker.send('tank/north/level', String(second));
            await vi.advanceTimersByTimeAsync(5_000);
        }

        expect(broker.pings).toBeGreaterThanOrEqual(2);
        expect(broker.connections).toHaveLength(1);

        await vi.advanceTimersByTimeAsync(IDLE_MS + 10_000);
        expect(broker.openConnections).toBe(0);
        expect(broker.connections).toHaveLength(1);
        // It said goodbye.
        expect(broker.connections[0]!.received.at(-1)?.type).toBe(PACKET.disconnect);
    });

    it('comes back after the broker was away, under another name, and keeps a value through a short cut', async () => {
        const power = source('power', { topic: 'power' });
        const { driver, broker, test, setReachable } = await started({}, CONFIG, [level, power]);

        await settled(driver.refresh([level]));
        broker.send('power', '500');
        await flush();
        setReachable(false);
        broker.connections[0]!.close();
        await vi.advanceTimersByTimeAsync(2_000);
        await settled(driver.refresh([level]));
        expect(test.failures.at(-1)).toEqual({ sourceId: 'level', reason: expect.stringContaining('could not reach the broker') });

        setReachable(true);
        await vi.advanceTimersByTimeAsync(5_000);
        test.failures.length = 0;
        await settled(driver.refresh([level, power]));

        expect(test.failures).toEqual([]);
        expect(await driver.read(power)).toEqual([{ value: 500 }]);
        expect(new Set(broker.clientIds).size).toBe(2);
        expect(broker.connections[1]!.filters).toEqual(['tank/north/level', 'power']);
    });

    it('goes on listening for a topic that has sent nothing yet, for as long as the next refresh may take', async () => {
        const rare = source('rare', { topic: 'rare' });
        const { driver, broker, test } = await started({}, CONFIG, [rare]);

        // The runtime asks less and less often for a source without a value: up to 6 minutes apart.
        await settled(driver.refresh([rare]));
        await vi.advanceTimersByTimeAsync(355_000);
        broker.send('rare', '5');
        await flush();

        expect(broker.connections).toHaveLength(1);
        expect(test.notified).toEqual(['rare']);

        await vi.advanceTimersByTimeAsync(WAITING_IDLE_MS);
        expect(broker.openConnections).toBe(0);
    });

    it('takes a broker that stopped answering as lost', async () => {
        const { driver, broker, test } = await started({ silentTo: [PACKET.pingreq] }, CONFIG, [level]);

        for (let second = 0; second < 60; second += 5) {
            await settled(driver.refresh([level]));
            await vi.advanceTimersByTimeAsync(5_000);
        }

        expect(test.logs).toEqual([expect.stringContaining('the broker stopped answering')]);
        expect(broker.connections).toHaveLength(2);
    });

    it('stops for good when disposed', async () => {
        const { driver, broker } = await started({}, CONFIG, [level]);

        await settled(driver.refresh([level]));
        await driver.dispose();
        await vi.advanceTimersByTimeAsync(60_000);

        expect(broker.openConnections).toBe(0);
        expect(broker.connections).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('a stale value (MQ-13)', () => {
    const power = source('power', { topic: 'power', staleAfter: '10m' });
    const level = source('level', { topic: 'tank/north/level', staleAfter: '10m' });
    const forever = source('forever', { topic: 'power' });

    it('says so once nothing came for as long as the source says, and not after the next message', async () => {
        const { driver, broker, test } = await started({}, CONFIG, [power, forever]);

        await settled(driver.refresh([power, forever]));
        broker.send('power', '500');
        await flush();
        test.failures.length = 0;
        await vi.advanceTimersByTimeAsync(9 * 60_000);
        await settled(driver.refresh([power, forever]));
        expect(test.failures).toEqual([]);

        await vi.advanceTimersByTimeAsync(61_000);
        await settled(driver.refresh([power, forever]));
        expect(test.failures).toEqual([{ sourceId: 'power', reason: 'nothing received from power for more than 10 minutes' }]);

        // The same value again is news too.
        test.notified.length = 0;
        broker.send('power', '500');
        await flush();
        expect(test.notified).toEqual(['power', 'forever']);
    });

    it('keeps the last value through a long cut, and does not take the broker\'s kept copy for a new message', async () => {
        const { driver, broker, test } = await started({}, CONFIG, [level, forever]);

        await settled(driver.refresh([level, forever]));
        broker.send('power', '500');
        // Longer than the connection stays without use, as on a tablet that slept.
        await vi.advanceTimersByTimeAsync(11 * 60_000);
        expect(broker.openConnections).toBe(0);
        test.failures.length = 0;
        await settled(driver.refresh([level, forever]));

        expect(await driver.read(forever)).toEqual([{ value: 500 }]);
        expect(new Set(test.failures.map((failure) => `${failure.sourceId}: ${failure.reason}`))).toEqual(new Set(['level: nothing received from tank/north/level for more than 10 minutes']));
    });

    it('takes a kept copy that differs as a new message, and says when the time is not one', async () => {
        const wrong = source('wrong', { topic: 'tank/north/level', staleAfter: 'ten' });
        const { driver, broker, test } = await started({}, CONFIG, [level, wrong]);

        await settled(driver.refresh([level]));
        await vi.advanceTimersByTimeAsync(11 * 60_000);
        broker.retained.set('tank/north/level', '90');
        test.failures.length = 0;
        await settled(driver.refresh([level, wrong]));

        expect(new Set(test.failures.map((failure) => `${failure.sourceId}: ${failure.reason}`))).toEqual(new Set(['wrong: "Stale after" is a time such as 30s, 10m or 1h, not ten']));
        expect(await driver.read(level)).toEqual([{ value: 90 }]);
    });
});

describe('the editor\'s choices (MQ-5, MQ-8)', () => {
    it('lists within a second what the broker kept, with values and kinds, and topics named in full; and what came since the next time', async () => {
        const { driver, broker } = await started({}, { ...CONFIG, topics: 'tank/#, zigbee2mqtt/+ ,rare/topic' });
        const start = Date.now();

        expect((await settled(driver.choices('topic', {}))).map((choice) => choice.value)).toEqual(['rare/topic', 'tank/north/alarm', 'tank/north/availability', 'tank/north/level', 'zigbee2mqtt/lamp']);
        expect(Date.now() - start).toBeLessThan(BROWSE_MS + 500);

        broker.send('tank/north/power', '535');
        await flush();

        const again = Date.now();

        expect(await settled(driver.choices('topic', {}))).toEqual([
            { value: 'rare/topic', label: 'rare/topic', detail: 'nothing received yet' },
            { value: 'tank/north/alarm', label: 'tank/north/alarm', detail: 'off', gives: { kind: 'onOff' } },
            { value: 'tank/north/availability', label: 'tank/north/availability', detail: 'online', gives: { kind: 'text' } },
            { value: 'tank/north/level', label: 'tank/north/level', detail: '82', gives: { kind: 'number' } },
            { value: 'tank/north/power', label: 'tank/north/power', detail: '535', gives: { kind: 'number' } },
            { value: 'zigbee2mqtt/lamp', label: 'zigbee2mqtt/lamp', detail: expect.stringContaining('{"state":"ON"'), offers: ['record', 'onOff', 'number'] },
        ]);
        expect(broker.subscribed).toEqual(['tank/#', 'zigbee2mqtt/+', 'rare/topic']);
        expect(Date.now() - again).toBeLessThan(BROWSE_MS);
    });

    it('stops listening to every topic once the list is no longer asked for, and keeps the sources\' values', async () => {
        const level = source('level', { topic: 'tank/north/level' });
        const { driver, broker } = await started({}, CONFIG, [level]);

        await settled(driver.choices('topic', {}));

        for (let second = 0; second < 150; second += 5) {
            await settled(driver.refresh([level]));
            await vi.advanceTimersByTimeAsync(5_000);
        }

        expect(broker.unsubscribed).toEqual(['#']);
        expect(broker.connections[0]!.filters).toEqual(['tank/north/level']);
        expect(await driver.read(level)).toEqual([{ value: 82 }]);
        expect(await driver.read({ id: 'other', topic: 'tank/north/alarm' })).toBeNull();
    });

    it('lists the values in a JSON message, none for another, and describes a source', async () => {
        const { driver } = await started();

        expect(await settled(driver.choices('value', { topic: 'zigbee2mqtt/lamp' }))).toEqual([
            { value: 'state', label: 'state', detail: 'on', gives: { kind: 'onOff' } },
            { value: 'brightness', label: 'brightness', detail: '120', gives: { kind: 'number' } },
            { value: 'color.x', label: 'color.x', detail: '0.4', gives: { kind: 'number' } },
        ]);
        expect(await settled(driver.choices('value', { topic: 'tank/north/level' }))).toEqual([]);
        expect(await driver.choices('value', {})).toEqual([]);
        expect(await settled(driver.describeSource({ topic: 'tank/north/level' }))).toEqual({ gives: { kind: 'number' }, label: 'North level', commands: [] });
        expect(await settled(driver.describeSource({ topic: 'zigbee2mqtt/lamp' }))).toEqual({ gives: { kind: 'record' }, label: 'Zigbee2mqtt lamp', commands: [] });
        expect((await settled(driver.describeSource({ topic: 'zigbee2mqtt/lamp', value: 'state', setTopic: 'zigbee2mqtt/lamp/set' }))).commands.map((command) => command.name)).toEqual(['on', 'off', 'send']);
    });
});

describe('commands (MQ-9, MQ-10)', () => {
    it('sends to the command topic, in the words and the shape of the source\'s own topic', async () => {
        const { driver, broker } = await started();
        const alarm = source('alarm', { topic: 'tank/north/alarm', setTopic: 'tank/north/alarm/set' });
        const lamp = source('lamp', { topic: 'zigbee2mqtt/lamp', value: 'state', setTopic: 'zigbee2mqtt/lamp/set' });
        const dim = source('dim', { topic: 'zigbee2mqtt/lamp', value: 'brightness', setTopic: 'zigbee2mqtt/lamp/set' });

        expect(await settled(driver.command('on', undefined, alarm))).toBe(true);
        expect(await settled(driver.command('off', undefined, lamp))).toBe(true);
        expect(await settled(driver.command('send', '200', dim))).toBe(true);
        expect(await settled(driver.command('send', '{"brightness": 9}', dim))).toBe(true);
        expect(broker.published).toEqual(['tank/north/alarm/set on', 'zigbee2mqtt/lamp/set {"state":"OFF"}', 'zigbee2mqtt/lamp/set {"brightness":200}', 'zigbee2mqtt/lamp/set {"brightness": 9}']);
    });

    it('sends a message as it was typed, from a source that only sends (an action tile\'s)', async () => {
        const action = source('action', { setTopic: 'zigbee2mqtt/lamp/set' });
        const { driver, broker, test } = await started({}, CONFIG, [action]);

        expect(await settled(driver.describeSource({ setTopic: 'zigbee2mqtt/lamp/set' }))).toEqual({
            label: 'zigbee2mqtt/lamp/set',
            commands: [{ name: 'send', label: 'Send to the topic', argument: { kind: 'text', label: 'Message', isOptional: true } }],
        });

        for (const message of ['{"state": "TOGGLE"}', '007', '1.0', ' a b ']) {
            expect(await settled(driver.command('send', message, action))).toBe(true);
        }

        expect(broker.published).toEqual(['{"state": "TOGGLE"}', '007', '1.0', ' a b '].map((message) => `zigbee2mqtt/lamp/set ${message}`));

        // Nothing to read is not a failure, and nothing is subscribed to.
        await settled(driver.refresh([action]));
        expect(test.failures).toEqual([]);
        expect(await driver.read(action)).toEqual([]);
        expect(broker.subscribed).toEqual([]);
    });

    it('asks a tile that shows for the topic and the value, one that sends for the command topic, and a switch for all', () => {
        const form = readForm(BUILT_IN_MANIFESTS.mqtt.sourceSchema);
        const fields = (use: 'reading' | 'commands' | 'setting' | 'both') : string[] => formFor(form, use).fields.map((field) => `${field.name}${field.isRequired ? '*' : ''}${field.dependsOn.length > 0 ? ` after ${field.dependsOn.join()}` : ''}`);

        expect(fields('reading')).toEqual(['topic*', 'value after topic', 'staleAfter after topic']);
        expect(fields('commands')).toEqual(['setTopic*']);
        expect(fields('both')).toEqual(['topic*', 'value after topic', 'staleAfter after topic', 'setTopic after topic', 'message after setTopic']);
        expect(fields('setting')).toEqual(['setTopic*', 'message after setTopic']);
    });

    it('sends a value in the message its source gives, whatever shape it reads (MQ-14)', async () => {
        const { driver, broker } = await started();
        const setTopic = 'tank/north/set';
        const setpoint = source('a', { topic: 'zigbee2mqtt/lamp', value: 'brightness', setTopic, message: '{"zone": 1, "setpoint": {value}}' });
        const mode = source('b', { setTopic, message: '{"mode": "{value}"}' });
        const plain = source('c', { setTopic, message: 'SET {value}' });

        expect(await settled(driver.command('send', 21.5, setpoint))).toBe(true);
        expect(await settled(driver.command('send', 'heat', mode))).toBe(true);
        expect(await settled(driver.command('send', 21, plain))).toBe(true);
        // On and off in the topic's own words, in the message too.
        expect(await settled(driver.command('off', undefined, source('d', { topic: 'tank/north/alarm', setTopic, message: '{"state": {value}}' })))).toBe(true);
        expect(broker.published).toEqual([`${setTopic} {"zone": 1, "setpoint": 21.5}`, `${setTopic} {"mode": "heat"}`, `${setTopic} SET 21`, `${setTopic} {"state": "off"}`]);

        expect((await settled(driver.describeSource({ setTopic, message: 'SET {value}' }))).commands).toEqual([{ name: 'send', label: 'Send to the topic', argument: { kind: 'text', label: 'Value' } }]);
    });

    it('sends no message without a place for the value, nor one without a value', async () => {
        const { driver, broker } = await started();
        const setTopic = 'tank/north/set';

        await expect(driver.command('send', 21, source('a', { setTopic, message: '{"setpoint": 21}' }))).rejects.toThrow('Put {value} where the value goes');
        await expect(driver.command('send', 21, source('b', { setTopic, message: '{"setpoint": {value}' }))).rejects.toThrow('This is not valid JSON');
        await expect(settled(driver.command('send', undefined, source('c', { setTopic, message: '{value}' })))).rejects.toThrow('there is no value to send');
        expect(broker.published).toEqual([]);
    });

    it('sends an empty message where none was typed, also from a source that reads JSON', async () => {
        const { driver, broker } = await started();

        expect(await settled(driver.command('send', undefined, source('list', { setTopic: 'ebusd/list' })))).toBe(true);
        expect(await settled(driver.command('send', '', source('lamp', { topic: 'zigbee2mqtt/lamp', value: 'state', setTopic: 'zigbee2mqtt/lamp/get' })))).toBe(true);
        expect(broker.published).toEqual(['ebusd/list ', 'zigbee2mqtt/lamp/get ']);
    });

    it('sends nothing without a command topic, to more than one topic, or for a command it does not know', async () => {
        const { driver, broker } = await started();
        const setTopic = 'tank/north/level/set';

        await expect(driver.command('on', undefined, source('a', { topic: 'tank/north/level' }))).rejects.toThrow('Tilez only reads it');
        await expect(driver.command('on', undefined, source('b', { topic: 'tank/north/level', setTopic: 'tank/+/set' }))).rejects.toThrow('is not one topic');
        await expect(settled(driver.command('send', ['a'], source('c', { topic: 'tank/north/level', setTopic })))).rejects.toThrow('a message is a text or a number');
        expect(await settled(driver.command('explode', undefined, source('d', { topic: 'tank/north/level', setTopic })))).toBe(false);
        expect(broker.published).toEqual([]);
    });

    it('fails when the broker does not confirm the message', async () => {
        const { driver } = await started({ silentTo: [PACKET.publish] });

        await expect(settled(driver.command('on', undefined, source('a', { topic: 'tank/north/alarm', setTopic: 's' })))).rejects.toThrow('did not confirm the message within 8 s');
    });
});

describe('a value\'s signature on the hub (MQ-11)', () => {
    it('is the same whatever the list offers, wherever commands go and whenever it is stale, and differs by topic and value', () => {
        const base = signatureOf('mqtt', CONFIG, { topic: 'a', value: 'x' });

        expect(signatureOf('mqtt', { ...CONFIG, topics: 'a/#', password: 'p' }, { topic: 'a', value: 'x', setTopic: 'a/set', message: '{value}', staleAfter: '10m' })).toBe(base);
        expect(signatureOf('mqtt', CONFIG, { topic: 'b', value: 'x' })).not.toBe(base);
        expect(signatureOf('mqtt', CONFIG, { topic: 'a' })).not.toBe(base);
    });
});
