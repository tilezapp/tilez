import { describe, expect, it } from 'vitest';
import { collectDiagnostics } from '../../src/diagnostics/diagnostics.ts';

describe('collectDiagnostics', () => {
    it('reports a capable engine', () => {
        const diagnostics = collectDiagnostics({
            casaHost: { shell: 'electron', shellVersion: '44.0.0', platform: 'win32' },
            isSecureContext: true,
            VideoDecoder: function VideoDecoder() {},
            OffscreenCanvas: function OffscreenCanvas() {},
            Worker: function Worker() {},
            WebSocket: function WebSocket() {},
            navigator: { userAgent: 'test' },
        });
        expect(diagnostics).toMatchObject({
            host: { shell: 'electron' },
            secureContext: true,
            videoDecoder: true,
            offscreenCanvas: true,
            worker: true,
            webSocket: true,
            userAgent: 'test',
        });
    });

    it('reports missing capabilities as false', () => {
        const diagnostics = collectDiagnostics({});
        expect(diagnostics.host).toBeNull();
        expect(diagnostics.secureContext).toBe(false);
        expect(diagnostics.videoDecoder).toBe(false);
        expect(diagnostics.userAgent).toBe('unknown');
    });
});
