import { describe, expect, it } from 'vitest';
import { accessUnitOf, parseFragments, parseInit } from '../../src/hls/fmp4.ts';
import { parseMasterPlaylist, parseMediaPlaylist, resolveUri } from '../../src/hls/m3u8.ts';
import { pieceAt, startPosition } from '../../src/stream/hls_stream.ts';
import { PPS, SPS, fragment, initSection, picture } from '../support/fmp4_builder.ts';

// HLS playlists and fMP4 (docs/specs/video-hls.md VH-3, VH-4). The playlists are Home Assistant's
// for a UniFi Protect camera, as read on 2026-10-30; their addresses hold no token.

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=387933,CODECS="avc1.4d401f,mp4a.40.2"
playlist.m3u8
`;

const MEDIA = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MAP:URI="init.mp4"
#EXT-X-TARGETDURATION:8
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-DISCONTINUITY-SEQUENCE:0
#EXT-X-PART-INF:PART-TARGET=1.000
#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=2.000
#EXT-X-START:TIME-OFFSET=-2.000,PRECISE=YES
#EXT-X-PART:DURATION=0.920,URI="./segment/0.0.m4s",INDEPENDENT=YES
#EXT-X-PART:DURATION=0.920,URI="./segment/0.1.m4s"
#EXT-X-PART:DURATION=0.920,URI="./segment/0.2.m4s"
#EXT-X-PART:DURATION=0.920,URI="./segment/0.3.m4s",INDEPENDENT=YES
#EXT-X-PART:DURATION=1.000,URI="./segment/0.4.m4s"
#EXT-X-PART:DURATION=0.880,URI="./segment/0.5.m4s"
#EXT-X-PART:DURATION=1.000,URI="./segment/0.6.m4s"
#EXT-X-PART:DURATION=0.850,URI="./segment/0.7.m4s"
#EXT-X-PART:DURATION=0.550,URI="./segment/0.8.m4s"
#EXT-X-PROGRAM-DATE-TIME:2026-10-30T19:08:24.465Z
#EXTINF:7.960,
./segment/0.m4s
#EXT-X-PART:DURATION=1.000,URI="./segment/1.0.m4s",INDEPENDENT=YES
#EXT-X-PART:DURATION=1.000,URI="./segment/1.1.m4s"
#EXT-X-PART:DURATION=0.880,URI="./segment/1.2.m4s"
#EXT-X-PART:DURATION=1.000,URI="./segment/1.3.m4s"
#EXT-X-PRELOAD-HINT:TYPE=PART,URI="./segment/1.4.m4s"
`;

describe('m3u8 (VH-3, VH-4)', () => {
    it("reads a master playlist's variants", () => {
        expect(parseMasterPlaylist(MASTER)).toEqual([{ uri: 'playlist.m3u8', codecs: 'avc1.4d401f,mp4a.40.2' }]);
    });

    it("reads a low-latency media playlist's map, control, segments and parts", () => {
        const playlist = parseMediaPlaylist(MEDIA);

        expect(playlist).toMatchObject({ map: 'init.mp4', targetDuration: 8, partTarget: 1, partHoldBack: 2, canBlockReload: true, ended: false });
        expect(playlist.segments).toEqual([{ uri: './segment/0.m4s', duration: 7.96, msn: 0, part: undefined, independent: true }]);
        expect(playlist.parts).toHaveLength(13);
        expect(playlist.parts[3]).toEqual({ uri: './segment/0.3.m4s', duration: 0.92, msn: 0, part: 3, independent: true });
        expect(playlist.parts[9]).toEqual({ uri: './segment/1.0.m4s', duration: 1, msn: 1, part: 0, independent: true });
        expect(resolveUri('./segment/1.0.m4s', 'http://10.0.0.22:8123/api/hls/abc/playlist.m3u8')).toBe('http://10.0.0.22:8123/api/hls/abc/segment/1.0.m4s');
    });

    it('starts at the last independent part at least the hold-back from the end', () => {
        // From the end: 1.3 (1.0 s), 1.2 (0.88 s, 1.88 s in all), 1.1 (2.88 s): 1.1 is the first that far back; 1.0 is independent.
        expect(startPosition(parseMediaPlaylist(MEDIA))).toEqual({ msn: 1, part: 0 });
        expect(startPosition(parseMediaPlaylist('#EXTM3U\n#EXT-X-TARGETDURATION:4\n'))).toBeUndefined();
    });

    it('starts at the first independent part after the hold-back where none is listed before it', () => {
        // As Home Assistant lists them once older parts are dropped: 1.0 to 1.4, only 1.3 independent.
        const trimmed = [
            '#EXTM3U', '#EXT-X-TARGETDURATION:8', '#EXT-X-MEDIA-SEQUENCE:1', '#EXT-X-PART-INF:PART-TARGET=1.000', '#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=2.000',
            ...[0, 1, 2, 3, 4].map((part) => `#EXT-X-PART:DURATION=1.000,URI="./segment/1.${part}.m4s"${part === 3 ? ',INDEPENDENT=YES' : ''}`),
        ].join('\n');

        // 2 s back is 1.3 (1.4 and 1.3, 2 s): independent itself.
        expect(startPosition(parseMediaPlaylist(trimmed))).toEqual({ msn: 1, part: 3 });
        // 3 s back is 1.2; none before it is independent, so 1.3.
        expect(startPosition(parseMediaPlaylist(trimmed.replace('PART-HOLD-BACK=2.000', 'PART-HOLD-BACK=3.000')))).toEqual({ msn: 1, part: 3 });
    });

    it('finds the next part: the next segment\'s first after a finished one, nothing yet, or gone', () => {
        const playlist = parseMediaPlaylist(MEDIA);

        expect(pieceAt(playlist, { msn: 0, part: 9 })).toMatchObject({ msn: 1, part: 0 });
        expect(pieceAt(playlist, { msn: 1, part: 4 })).toBeUndefined();
        const later = parseMediaPlaylist(MEDIA.replace('#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-MEDIA-SEQUENCE:5'));
        expect(pieceAt(later, { msn: 2, part: 0 })).toBe('gone');
    });
});

describe('fMP4 (VH-3)', () => {
    it("finds the video track among the tracks, with its timescale and avcC's parameter sets", () => {
        expect(parseInit(initSection(90_000))).toEqual({ id: 2, timescale: 90_000, lengthSize: 4, sps: SPS, pps: PPS, defaults: { duration: 0, size: 0, flags: 0 } });
    });

    it('takes the video samples of each fragment, without the audio, at their times', () => {
        const track = parseInit(initSection())!;
        const bytes = new Uint8Array([
            ...fragment(1, 900_000, [{ duration: 6000, key: true, nalus: picture(true, 1) }, { duration: 6000, key: false, nalus: picture(false, 2) }]),
            ...fragment(2, 912_000, [{ duration: 6000, key: false, nalus: picture(false, 3) }]),
        ]);
        const samples = parseFragments(bytes, track);

        expect(samples.map((sample) => [sample.decodeTime, sample.key])).toEqual([[900_000, true], [906_000, false], [912_000, false]]);
        const parameters = { sps: track.sps, pps: track.pps };
        const units = samples.map((sample) => accessUnitOf(sample, track, parameters));
        // In-band parameter sets and the delimiter are taken out; the key picture carries the sets.
        expect(units[0]).toEqual({ timestamp: 900_000, key: true, nalus: [new Uint8Array([0x65, 1])], parameterSets: [SPS, PPS] });
        expect(units[2]).toEqual({ timestamp: 912_000, key: false, nalus: [new Uint8Array([0x41, 3])] });
    });
});
