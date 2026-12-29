import { describe, expect, it } from 'vitest';
import { concatBytes, utf8Decode, utf8Encode } from '@tilez/util';
import { decodePublish, encodeConnect, encodePacket, encodePublish, encodeSubscribe, encodeUnsubscribe, MqttFormatError, PACKET, PacketReader } from '../src/mqtt_packets.ts';

// The packets against bytes written out by hand from the standard (MQTT 3.1.1, sections 2.2.3 and 3).

const bytes = (...parts: (string | number)[]) : number[] => parts.flatMap((part) => (typeof part === 'number' ? [part] : [...utf8Encode(part)]));

describe('MQTT packets (mqtt-driver.md MQ-3)', () => {
    it('writes a login: the protocol, a clean session, the keep-alive, and the texts there are', () => {
        expect([...encodeConnect({ clientId: 'ab', keepAliveS: 60 })]).toEqual(bytes(0x10, 14, 0, 4, 'MQTT', 4, 0x02, 0, 60, 0, 2, 'ab'));
        expect([...encodeConnect({ clientId: 'ab', keepAliveS: 60, username: 'me', password: 'pw!' })])
            .toEqual(bytes(0x10, 23, 0, 4, 'MQTT', 4, 0xc2, 0, 60, 0, 2, 'ab', 0, 2, 'me', 0, 3, 'pw!'));
    });

    it('writes subscriptions, their ends, and a message at QoS 1 that is not retained', () => {
        expect([...encodeSubscribe(10, ['a/b', 'c/#'])]).toEqual(bytes(0x82, 14, 0, 10, 0, 3, 'a/b', 0, 0, 3, 'c/#', 0));
        expect([...encodeUnsubscribe(258, ['a/b'])]).toEqual(bytes(0xa2, 7, 1, 2, 0, 3, 'a/b'));
        expect([...encodePublish(10, 'a/b', utf8Encode('on'))]).toEqual(bytes(0x32, 9, 0, 3, 'a/b', 0, 10, 'on'));
    });

    it.each([[0, [0]], [127, [127]], [128, [0x80, 1]], [16_383, [0xff, 0x7f]], [16_384, [0x80, 0x80, 1]], [2_097_152, [0x80, 0x80, 0x80, 1]]])('writes and reads a length of %i', (length, expected) => {
        const packet = encodePacket(PACKET.publish, 0, [new Uint8Array(length)]);

        expect([...packet.subarray(1, packet.length - length)]).toEqual(expected);
        expect(new PacketReader().receive(packet).map((each) => each.body.length)).toEqual([length]);
    });

    it('reads packets cut anywhere, and several at once', () => {
        const messages = ['21.5', 'x'.repeat(200), ''].map((payload) => encodePublish(7, 'büro/temp', utf8Encode(payload)));
        const stream = concatBytes(messages);

        for (const size of [1, 2, 3, 50, stream.length]) {
            const reader = new PacketReader();
            const packets = [];

            for (let start = 0; start < stream.length; start += size) {
                packets.push(...reader.receive(stream.slice(start, start + size)));
            }

            expect(packets.map(decodePublish).map(({ topic, payload, packetId }) => [topic, utf8Decode(payload), packetId])).toEqual([['büro/temp', '21.5', 7], ['büro/temp', 'x'.repeat(200), 7], ['büro/temp', '', 7]]);
        }
    });

    it('refuses what cannot be MQTT', () => {
        expect(() => new PacketReader().receive(Uint8Array.of(0x30, 0xff, 0xff, 0xff, 0xff, 1))).toThrow(MqttFormatError);
        expect(() => decodePublish({ type: PACKET.publish, flags: 0, body: Uint8Array.of(0, 9, 65) })).toThrow(MqttFormatError);
    });
});
