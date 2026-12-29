import { concatBytes } from '@tilez/util';
import { NalType } from '../codec/h264.ts';
import { H265NalType, h265NalType } from '../codec/h265.ts';
import { codecRules, type AccessUnit, type CodecRules, type VideoCodec } from '../codec/video_codec.ts';
import type { RtpPacket } from './rtp.ts';

export interface DepacketizerStats {
    packets: number;
    /** Packets missing according to the sequence numbers. */
    lostPackets: number;
    /**
     * Packets with a payload structure that is not handled: in H.264 anything but single NAL units,
     * STAP-A and FU-A; in H.265, PACI and the undefined types.
     */
    unsupportedPackets: number;
    accessUnits: number;
    keyFrames: number;
    /** Pictures not handed on: damaged by loss, or waiting for the next key picture. */
    droppedAccessUnits: number;
}

export interface DepacketizerOptions {
    codec: VideoCodec;
    /** Parameter sets from the SDP, used until the stream sends its own. */
    parameterSets?: readonly Uint8Array[] | undefined;
    onAccessUnit(unit: AccessUnit) : void;
}

interface Building {
    rtpTimestamp: number;
    timestamp: number;
    key: boolean;
    damaged: boolean;
    nalus: Uint8Array[];
    receivedAt: number | undefined;
}

/**
 * Turns RTP packets with an H.264 payload (RFC 6184: single NAL unit, STAP-A, FU-A) or an H.265 one
 * (RFC 7798: single NAL unit, aggregation packets, fragmentation units; not the interleaved mode,
 * which cameras do not use) into access units. A picture ends at the marker bit or when the
 * timestamp changes. After packet loss the damaged picture and everything up to the next key
 * picture is dropped, because those pictures would be decoded against references that are missing.
 */
export class Depacketizer {
    readonly stats: DepacketizerStats = {
        packets: 0,
        lostPackets: 0,
        unsupportedPackets: 0,
        accessUnits: 0,
        keyFrames: 0,
        droppedAccessUnits: 0,
    };

    readonly #codec: VideoCodec;
    readonly #rules: CodecRules;
    /** The latest parameter set of each type. */
    readonly #parameterSets = new Map<number, Uint8Array>();
    readonly #onAccessUnit: (unit: AccessUnit) => void;
    #current: Building | undefined;
    #fragments: Uint8Array[] | undefined;
    #lastSequence: number | undefined;
    #lastRtpTimestamp: number | undefined;
    #timestamp = 0;
    #needKey = true;
    #damageNext = false;

    constructor(options: DepacketizerOptions) {
        this.#codec = options.codec;
        this.#rules = codecRules(options.codec);
        this.#onAccessUnit = options.onAccessUnit;
        for (const nal of options.parameterSets ?? []) {
            const type = this.#rules.nalType(nal);
            if (this.#rules.parameterSetTypes.includes(type)) {
                this.#parameterSets.set(type, nal);
            }
        }
    }

    /** `receivedAt` is when the packet arrived (`wallNow()`); it is passed on with the picture. */
    push(packet: RtpPacket, receivedAt?: number) : void {
        this.stats.packets++;
        if (this.#lastSequence !== undefined) {
            const gap = (packet.sequenceNumber - this.#lastSequence - 1) & 0xffff;
            // A "gap" of more than half the number space is a late or repeated packet.
            if (gap >= 0x8000) {
                return;
            }
            if (gap > 0) {
                this.stats.lostPackets += gap;
                // The missing packets may be the end of this picture and the start of the next one.
                if (this.#current) {
                    this.#current.damaged = true;
                }
                this.#fragments = undefined;
                this.#damageNext = true;
            }
        }
        this.#lastSequence = packet.sequenceNumber;

        if (this.#current && this.#current.rtpTimestamp !== packet.timestamp) {
            this.flush();
        }
        if (!this.#current) {
            if (this.#lastRtpTimestamp !== undefined) {
                // `| 0` reads the 32-bit difference as signed, which unwraps the RTP timestamp.
                this.#timestamp += (packet.timestamp - this.#lastRtpTimestamp) | 0;
            }
            this.#lastRtpTimestamp = packet.timestamp;
            this.#current = {
                rtpTimestamp: packet.timestamp,
                timestamp: this.#timestamp,
                key: false,
                damaged: this.#damageNext,
                nalus: [],
                receivedAt,
            };
            this.#damageNext = false;
        }

        this.#current.receivedAt = receivedAt;
        if (packet.payload.length > 0) {
            if (this.#codec === 'h265') {
                this.#addH265Payload(this.#current, packet.payload);
            } else {
                this.#addH264Payload(this.#current, packet.payload);
            }
        }
        if (packet.marker) {
            this.flush();
        }
    }

    #addH264Payload(unit: Building, payload: Uint8Array) : void {
        const indicator = payload[0]!;
        const type = indicator & 0x1f;

        if (type === NalType.FuA) {
            if (payload.length < 2) {
                return;
            }

            const fuHeader = payload[1]!;
            // At the start the NAL header is rebuilt from the indicator (NRI) and the FU header (type).
            this.#addFragment(unit, fuHeader, () => Uint8Array.of((indicator & 0xe0) | (fuHeader & 0x1f)), payload.subarray(2));

            return;
        }

        this.#dropUnfinishedFragment(unit);
        if (type >= 1 && type <= 23) {
            this.#addNal(unit, payload);
        } else if (type === NalType.StapA) {
            this.#addAggregated(unit, payload, 1);
        } else {
            this.stats.unsupportedPackets++;
        }
    }

    #addH265Payload(unit: Building, payload: Uint8Array) : void {
        if (payload.length < 2) {
            this.stats.unsupportedPackets++;

            return;
        }

        const type = h265NalType(payload);

        if (type === H265NalType.FragmentationUnit) {
            if (payload.length < 3) {
                return;
            }

            const fuHeader = payload[2]!;
            // At the start the NAL header is the payload header with the type of the FU header.
            this.#addFragment(unit, fuHeader, () => Uint8Array.of((payload[0]! & 0x81) | ((fuHeader & 0x3f) << 1), payload[1]!), payload.subarray(3));

            return;
        }

        this.#dropUnfinishedFragment(unit);
        if (type < H265NalType.AggregationPacket) {
            this.#addNal(unit, payload);
        } else if (type === H265NalType.AggregationPacket) {
            this.#addAggregated(unit, payload, 2);
        } else {
            this.stats.unsupportedPackets++;
        }
    }

    /** A piece of a fragmented NAL unit (FU-A, FU): S and E are the top bits of the FU header in both codecs. */
    #addFragment(unit: Building, fuHeader: number, header: () => Uint8Array, piece: Uint8Array) : void {
        if (fuHeader & 0x80) {
            this.#fragments = [header(), piece];
        } else if (this.#fragments) {
            this.#fragments.push(piece);
        } else {
            unit.damaged = true; // middle of a NAL unit whose start was never seen

            return;
        }
        if (fuHeader & 0x40) {
            this.#addNal(unit, concatBytes(this.#fragments));
            this.#fragments = undefined;
        }
    }

    /** A packet that is not a fragment came while a fragmented NAL unit had not ended. */
    #dropUnfinishedFragment(unit: Building) : void {
        if (this.#fragments) {
            this.#fragments = undefined;
            unit.damaged = true;
        }
    }

    /** STAP-A or an aggregation packet: after the payload header, each NAL unit after its 16-bit size. */
    #addAggregated(unit: Building, payload: Uint8Array, headerSize: number) : void {
        const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        let offset = headerSize;
        while (offset + 2 <= payload.length) {
            const size = view.getUint16(offset);
            offset += 2;
            if (offset + size > payload.length) {
                unit.damaged = true;
                break;
            }
            this.#addNal(unit, payload.subarray(offset, offset + size));
            offset += size;
        }
    }

    #addNal(unit: Building, nal: Uint8Array) : void {
        if (nal.length === 0) {
            return;
        }

        const type = this.#rules.nalType(nal);
        if (this.#rules.parameterSetTypes.includes(type)) {
            this.#parameterSets.set(type, nal.slice());

            return;
        }
        if (type === this.#rules.delimiterType) {
            return;
        }
        if (this.#rules.isKeyType(type)) {
            unit.key = true;
        }
        unit.nalus.push(nal);
    }

    /** Ends the picture being assembled. Call it when the stream stops, to get the last picture. */
    flush() : void {
        const unit = this.#current;
        this.#current = undefined;
        this.#fragments = undefined;
        if (!unit) {
            return;
        }
        if (unit.damaged) {
            this.#needKey = true;
            this.stats.droppedAccessUnits++;

            return;
        }
        // Packets that carried only parameter sets do not make a picture.
        if (unit.nalus.length === 0) {
            return;
        }

        const parameterSets = this.#rules.parameterSetTypes.map((type) => this.#parameterSets.get(type));
        const ready = unit.key ? parameterSets.every((nal) => nal !== undefined) : !this.#needKey;
        if (!ready) {
            this.stats.droppedAccessUnits++;

            return;
        }
        this.stats.accessUnits++;
        const result: AccessUnit = { timestamp: unit.timestamp, key: unit.key, nalus: unit.nalus };
        if (unit.receivedAt !== undefined) {
            result.receivedAt = unit.receivedAt;
        }
        if (unit.key) {
            this.#needKey = false;
            this.stats.keyFrames++;
            result.parameterSets = parameterSets as Uint8Array[];
        }
        this.#onAccessUnit(result);
    }
}
