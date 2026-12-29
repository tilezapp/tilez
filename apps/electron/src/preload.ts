import { contextBridge, ipcRenderer } from 'electron';

// Sandboxed preload: only `electron` may be imported. Mirrors HostInfo in @tilez/bridge.
const argument = (name: string) : string | undefined => process.argv.find((each) => each.startsWith(`--casa-${name}=`))?.slice(`--casa-${name}=`.length);
const locale = argument('locale');

contextBridge.exposeInMainWorld('casaHost', {
    shell: 'electron',
    shellVersion: argument('version') ?? '0.0.0',
    bridgeLevel: Number(argument('bridge-level') ?? 0),
    platform: process.platform,
    ...(locale ? { locale } : {}),
});

// Must match FRAME_CHANNEL in bridge-host.ts.
const FRAME_CHANNEL = 'casa:frame';

// Frame transport for @tilez/bridge: one encoded frame per call, as an ArrayBuffer. The page gets
// these two functions only, never `ipcRenderer` itself.
contextBridge.exposeInMainWorld('casaBridge', {
    post(frame: ArrayBuffer) : void {
        ipcRenderer.send(FRAME_CHANNEL, frame);
    },
    onFrame(listener: (frame: ArrayBuffer) => void) : void {
        ipcRenderer.on(FRAME_CHANNEL, (_event, frame: Uint8Array) => {
            listener(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer);
        });
    },
});
