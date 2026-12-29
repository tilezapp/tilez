import { describe, expect, it } from 'vitest';
import { base64ToBytes } from '@tilez/util';
import { findVideoTrack, parseSdp, sdpAttribute, videoCodecs } from '../../src/rtsp/sdp.ts';

// As sent by camera C1 (two audio tracks before the video track).
const SDP = [
    'v=0',
    'o=- 1312 0 IN IP4 10.0.0.1',
    's=camera',
    'c=IN IP4 10.0.0.1',
    't=0 0',
    'a=recvonly',
    'a=control:*',
    'a=range:npt=now-',
    'm=audio 0 RTP/AVP 96',
    'a=rtpmap:96 mpeg4-generic/48000/1',
    'a=control:trackID=0',
    'm=audio 0 RTP/AVP 96',
    'a=rtpmap:96 opus/48000/2',
    'a=control:trackID=1',
    'm=video 0 RTP/AVP 97',
    'a=recvonly',
    'a=control:trackID=2',
    'a=rtpmap:97 H264/90000',
    'a=fmtp:97 profile-level-id=4d401f; packetization-mode=1; sprop-parameter-sets=Z01AH5pkAgAk/4C3AQEBQAAA+gAAMNQnaCIRqA==,aO48gA==',
    '',
].join('\r\n');

describe('parseSdp', () => {
    it('separates session and media attributes', () => {
        const sdp = parseSdp(SDP);
        expect(sdpAttribute(sdp.attributes, 'control')).toBe('*');
        expect(sdp.attributes).toContainEqual(['recvonly', '']);
        expect(sdp.media.map((media) => media.type)).toEqual(['audio', 'audio', 'video']);
        expect(sdp.media[2]).toMatchObject({ protocol: 'RTP/AVP', payloadTypes: [97] });
    });

    it('accepts bare line feeds', () => {
        expect(parseSdp(SDP.replaceAll('\r\n', '\n')).media).toHaveLength(3);
    });
});

// The video track of camera C2's description (an H.265 stream of a UniFi Protect console).
const C2_VIDEO = [
    'm=video 0 RTP/AVP 97',
    'a=recvonly',
    'a=control:trackID=2',
    'a=rtpmap:97 H265/90000',
    'a=fmtp:97 sprop-vps=QAEMAf//AWAAAAMAAAMAAAMAAAMAlqwJ; sprop-sps=QgEBAWAAAAMAAAMAAAMAAAMAlqACgIAtFja5JMmuWcAgAAB9IAAOqcE=; sprop-pps=RAHgdrAmQA==',
    '',
].join('\r\n');

describe('findVideoTrack', () => {
    it('finds the H.264 track and its parameter sets', () => {
        const track = findVideoTrack(parseSdp(SDP));
        expect(track).toMatchObject({
            codec: 'h264',
            control: 'trackID=2',
            payloadType: 97,
            clockRate: 90000,
            packetizationMode: 1,
            profileLevelId: '4d401f',
        });
        expect(track?.parameterSets.map((nal) => nal.length)).toEqual([28, 4]);
        expect(track?.parameterSets[0]?.[0]).toBe(0x67);
        expect([...(track?.parameterSets[1] ?? [])]).toEqual([0x68, 0xee, 0x3c, 0x80]);
    });

    it('works without fmtp parameters', () => {
        const track = findVideoTrack(parseSdp('m=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\n'));
        expect(track).toMatchObject({ codec: 'h264', payloadType: 96, packetizationMode: 0, control: undefined, parameterSets: [] });
    });

    it('finds an H.265 track with its VPS, SPS and PPS', () => {
        const track = findVideoTrack(parseSdp(C2_VIDEO));
        expect(track).toMatchObject({ codec: 'h265', control: 'trackID=2', payloadType: 97, clockRate: 90000, packetizationMode: 0, profileLevelId: undefined });
        expect(track?.parameterSets).toEqual([
            base64ToBytes('QAEMAf//AWAAAAMAAAMAAAMAAAMAlqwJ'),
            base64ToBytes('QgEBAWAAAAMAAAMAAAMAAAMAlqACgIAtFja5JMmuWcAgAAB9IAAOqcE='),
            base64ToBytes('RAHgdrAmQA=='),
        ]);
        expect(findVideoTrack(parseSdp(C2_VIDEO.replace('H265/', 'HEVC/')))?.codec).toBe('h265');
    });

    it('takes the codecs in the order asked, and only those', () => {
        const both = parseSdp(`${C2_VIDEO}m=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=control:trackID=3\r\n`);
        expect(findVideoTrack(both)?.control).toBe('trackID=3');
        expect(findVideoTrack(both, ['h265', 'h264'])?.control).toBe('trackID=2');
        expect(findVideoTrack(parseSdp(C2_VIDEO), ['h264'])).toBeNull();
    });

    it('keeps the first parameter set of each type, and leaves out what is not one', () => {
        const track = findVideoTrack(parseSdp('m=video 0 RTP/AVP 96\r\na=rtpmap:96 H265/90000\r\na=fmtp:96 sprop-sps=QgEB,QgEC; sprop-pps=RAHg; sprop-vps=!!,Z00=\r\n'));
        expect(track?.parameterSets.map((nal) => [...nal])).toEqual([[0x42, 0x01, 0x01], [0x44, 0x01, 0xe0]]);
    });

    it('returns null for another codec and names it', () => {
        const sdp = parseSdp('m=video 0 RTP/AVP 26\r\na=rtpmap:26 JPEG/90000\r\n');
        expect(findVideoTrack(sdp)).toBeNull();
        expect(videoCodecs(sdp)).toEqual(['JPEG']);
    });
});
