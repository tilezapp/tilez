import { z } from 'zod';
import { BOUND, SourceRefSchema, about, longText, sourceOf } from '../schema_fields.ts';

// The video tile: a camera's stream; a tap shows it full screen (tiles spec TB-1). Two ways
// (video-hls.md VH-2): the stream's address typed in, as every tile before; or a source that gives
// a live stream (an HLS playlist, such as a Home Assistant camera's).

/** The first way. Strict, so that a tile with a source is the other. */
export const VideoByUrlSchema = z.strictObject({
    /**
     * RTSP (or another stream URL). Shown and logged as it is, though its path or user part may hold
     * a key (the owner, 2026-11-20: it is not a password); a style never sets it (TY-2).
     * Written on a screen of its own, as code (long-text.md LT-2): one line, no spaces in it.
     */
    url: z.string().regex(/^[a-z][a-z0-9+.-]*:\/\/\S+$/i, 'a URL like rtsp://camera/stream').meta({ ...about('Address', 'The camera\'s video address, such as rtsp://192.168.1.20/stream.'), ...BOUND, ...longText('code') }),
})
.meta(about('An address', 'the camera\'s RTSP address, typed in'));

/** The other way: a source that gives the stream (VH-1). */
export const VideoBySourceSchema = z.strictObject({
    source: sourceOf(SourceRefSchema, { gives: ['video'], label: 'Camera' }),
})
.meta(about('From a connection', 'Live video from a connection, such as Home Assistant.'));

export const VideoOptionsSchema = z.union([VideoByUrlSchema, VideoBySourceSchema]);
