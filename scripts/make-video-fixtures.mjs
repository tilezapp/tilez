// Makes the RTSP sessions that @tilez/video's tests and the browser checks replay, from FFmpeg's test
// pattern: no camera, and no picture of a real place. Two sessions, each as a kind of camera sends it
// after PLAY (interleaved RTP, and RTCP sender reports), plus the SDP:
//   c1-h264: H.264 Main 3.1, 1024x576. Parameter sets in a STAP-A before each key picture, key
//            pictures in FU-A fragments; about 3 pictures per second at first, then 25.
//   c2-h265: H.265 Main 5, 1280x720. Every NAL unit whole in a packet of its own, however large.
// Both start with pictures from before the first key picture, which a player has to drop.
//
// Usage: node scripts/make-video-fixtures.mjs
//   Writes packages/video/test/fixtures/<name>.rtsp.bin and <name>.json. Another version of FFmpeg can
//   give other bytes: the sizes and hashes in test/rtsp/depacketizer.test.ts then change with them.
// Needs `ffmpeg` with libx264 and libx265 on the PATH.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIRECTORY = fileURLToPath(new URL('../packages/video/test/fixtures/', import.meta.url));
const RTP_CHANNEL = 0;
const PAYLOAD_TYPE = 97;
const SSRC = 0x54494c45;
/** What a camera puts in one packet at most, before it fragments (H.264). */
const MAX_PAYLOAD = 65_000;
/** A camera's clock is not exact: how far each picture is from 1/25 s, in ticks of 1/90000 s. */
const JITTER = [0, 1, -1, 2, -2, 0, 2, -1, 1, -2];

/**
 * Runs FFmpeg on `pictures` pictures, with a key picture at each of `keys`: a still test pattern with
 * noise, for key pictures as large as a camera's, and a small moving one on it, for small ones between.
 */
function encode({ size, noise, pictures, keys, codec }) {
    const forced = keys.map((key) => `eq(n,${key})`).join('+');
    const scene = `testsrc2=size=${size}:rate=25,trim=end_frame=1,noise=alls=${noise}:all_seed=1,loop=loop=-1:size=1,setpts=N/25/TB[still];`
        + "testsrc=size=160x120:rate=25[moving];[still][moving]overlay=x='mod(n*4,400)':y=200";

    return execFileSync('ffmpeg', [
        '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', scene,
        '-frames:v', String(pictures), '-pix_fmt', 'yuv420p', '-force_key_frames', `expr:${forced}`,
        ...codec, '-',
    ], { maxBuffer: 64 * 1024 * 1024 });
}

/** The NAL units of an Annex B stream, without their start codes. */
function nalUnits(stream) {
    const starts = [];
    for (let at = stream.indexOf('000001', 0, 'hex'); at >= 0; at = stream.indexOf('000001', at + 3, 'hex')) {
        starts.push(at);
    }

    return starts.map((start, index) => {
        let end = starts[index + 1] ?? stream.length;
        // A 4-byte start code's first zero, and trailing zeros, are not part of the unit.
        while (end > start && stream[end - 1] === 0) {
            end--;
        }

        return stream.subarray(start + 3, end);
    });
}

/** Collects interleaved frames: RTP packets in sequence, and sender reports. */
class Session {
    #frames = [];
    #sequence = 44_000;
    #packets = 0;
    #bytes = 0;

    packet(payload, timestamp, isLast) {
        const header = Buffer.alloc(12);
        header.writeUInt8(0x80, 0);
        header.writeUInt8((isLast ? 0x80 : 0) | PAYLOAD_TYPE, 1);
        header.writeUInt16BE(this.#sequence++ & 0xffff, 2);
        header.writeUInt32BE(timestamp, 4);
        header.writeUInt32BE(SSRC, 8);
        this.#frame(RTP_CHANNEL, Buffer.concat([header, payload]));
        this.#packets++;
        this.#bytes += payload.length;
    }

    senderReport(timestamp) {
        const report = Buffer.alloc(28);
        report.writeUInt8(0x80, 0);
        report.writeUInt8(200, 1);
        report.writeUInt16BE(6, 2);
        report.writeUInt32BE(SSRC, 4);
        report.writeUInt32BE(Math.floor(timestamp / 90_000), 8);
        report.writeUInt32BE(timestamp, 16);
        report.writeUInt32BE(this.#packets, 20);
        report.writeUInt32BE(this.#bytes, 24);
        this.#frame(RTP_CHANNEL + 1, report);
    }

    bytes() {
        return Buffer.concat(this.#frames);
    }

    #frame(channel, payload) {
        const header = Buffer.alloc(4);
        header.writeUInt8(0x24, 0);
        header.writeUInt8(channel, 1);
        header.writeUInt16BE(payload.length, 2);
        this.#frames.push(header, payload);
    }
}

function write(name, session, codecLines) {
    const sdp = [
        'v=0', 'o=- 0 0 IN IP4 0.0.0.0', 's=fixture', 'c=IN IP4 192.168.1.5', 't=0 0', 'a=recvonly', 'a=control:*', 'a=range:npt=now-',
        'm=audio 0 RTP/AVP 96', 'a=recvonly', 'a=rtpmap:96 mpeg4-generic/48000/1', 'a=control:trackID=0',
        'a=fmtp:96 streamtype=5; profile-level-id=15; mode=AAC-hbr; config=1188; SizeLength=13; IndexLength=3; IndexDeltaLength=3;',
        'm=audio 0 RTP/AVP 96', 'a=recvonly', 'a=rtpmap:96 opus/48000/2', 'a=control:trackID=1',
        `m=video 0 RTP/AVP ${PAYLOAD_TYPE}`, 'a=recvonly', 'a=control:trackID=2', ...codecLines, '',
    ].join('\r\n');
    const meta = {
        note: 'A test pattern, sent as a camera does after PLAY; made by scripts/make-video-fixtures.mjs.',
        sdp,
        rtpChannel: RTP_CHANNEL,
        payloadType: PAYLOAD_TYPE,
    };
    const stream = session.bytes();
    writeFileSync(`${DIRECTORY}${name}.rtsp.bin`, stream);
    writeFileSync(`${DIRECTORY}${name}.json`, `${JSON.stringify(meta, null, 2)}\n`);
    console.log(`${name}: ${stream.length} bytes`);
}

function makeH264() {
    // Picture 0 is there for the encoder only: the session starts in the middle of its group.
    const keys = [0, 3, 8, 81];
    const units = nalUnits(encode({
        size: '1024x576', noise: 7, pictures: 82, keys,
        codec: ['-c:v', 'libx264', '-profile:v', 'main', '-level', '3.1', '-qp', '26', '-bf', '0', '-g', '1000', '-sc_threshold', '0', '-forced-idr', '1', '-threads', '1', '-x264-params', 'slices=1:ref=1:mbtree=0:rc-lookahead=0', '-f', 'h264'],
    }));
    const typeOf = (unit) => unit[0] & 0x1f;
    const sps = units.find((unit) => typeOf(unit) === 7);
    const pps = units.find((unit) => typeOf(unit) === 8);
    const pictures = units.filter((unit) => typeOf(unit) === 1 || typeOf(unit) === 5);

    const sized = (unit) => Buffer.concat([Buffer.from([unit.length >> 8, unit.length & 0xff]), unit]);
    const parameterSets = Buffer.concat([Buffer.from([0x78]), sized(sps), sized(pps)]);
    // The first pictures after a key picture come slowly (the camera starts at about 3 per second).
    const slowGaps = new Map([[4, 32_400], [5, 28_800], [6, 28_800], [7, 32_400], [8, 28_800]]);

    const session = new Session();
    let timestamp = 4_166_573_002;
    for (const [index, picture] of pictures.entries()) {
        if (index === 0) {
            continue;
        }

        timestamp += slowGaps.get(index) ?? 3_600 + JITTER[index % JITTER.length];
        if (typeOf(picture) !== 5) {
            session.packet(picture, timestamp, true);
            if (index === 2 || index === 78) {
                session.senderReport(timestamp);
            }
            continue;
        }

        session.packet(parameterSets, timestamp, false);
        if (picture.length <= MAX_PAYLOAD) {
            throw new Error('A key picture fits in one packet: it has to be fragmented, for the tests. Add noise.');
        }

        for (let at = 1; at < picture.length; at += MAX_PAYLOAD) {
            const isFirst = at === 1;
            const isLast = at + MAX_PAYLOAD >= picture.length;
            const header = Buffer.from([(picture[0] & 0xe0) | 28, (isFirst ? 0x80 : 0) | (isLast ? 0x40 : 0) | 5]);
            session.packet(Buffer.concat([header, picture.subarray(at, at + MAX_PAYLOAD)]), timestamp, isLast);
        }
    }

    write('c1-h264', session, [
        'a=rtpmap:97 H264/90000',
        `a=fmtp:97 profile-level-id=${sps.subarray(1, 4).toString('hex')}; packetization-mode=1; sprop-parameter-sets=${sps.toString('base64')},${pps.toString('base64')}`,
    ]);
}

function makeH265() {
    const keys = [0, 2, 3, 153];
    const units = nalUnits(encode({
        size: '1280x720', noise: 3, pictures: 154, keys,
        codec: ['-c:v', 'libx265', '-profile:v', 'main', '-forced-idr', '1', '-x265-params', 'crf=32:level-idc=5:high-tier=0:bframes=0:ref=1:keyint=1000:min-keyint=1:scenecut=0:open-gop=0:slices=1:info=0:log-level=error', '-f', 'hevc'],
    }));
    const typeOf = (unit) => (unit[0] >> 1) & 0x3f;
    const parameterSets = [32, 33, 34].map((type) => units.find((unit) => typeOf(unit) === type));
    const pictures = units.filter((unit) => typeOf(unit) < 32);
    // x265 writes its key pictures as IDR_N_LP; the cameras seen send IDR_W_RADL. The two differ only in
    // whether leading pictures may follow, and none do.
    for (const picture of pictures) {
        if (typeOf(picture) === 20) {
            picture[0] = 19 << 1;
        }
    }

    const session = new Session();
    let timestamp = 929_136_969;
    for (const [index, picture] of pictures.entries()) {
        if (index === 0) {
            continue;
        }

        timestamp += 3_000 + JITTER[index % JITTER.length];
        if (typeOf(picture) >= 16) {
            for (const parameterSet of parameterSets) {
                session.packet(parameterSet, timestamp, false);
            }
        }
        session.packet(picture, timestamp, true);
        if (index === 1 || index === 150) {
            session.senderReport(timestamp);
        }
    }

    const [vps, sps, pps] = parameterSets.map((unit) => unit.toString('base64'));
    write('c2-h265', session, ['a=rtpmap:97 H265/90000', `a=fmtp:97 sprop-vps=${vps}; sprop-sps=${sps}; sprop-pps=${pps}`]);
}

makeH264();
makeH265();
