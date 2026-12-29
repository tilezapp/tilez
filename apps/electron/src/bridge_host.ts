import { BrowserWindow, ipcMain, powerSaveBlocker, type WebContents } from 'electron';
import { createNodeBridgeHost, type AppUpdates, type NodeBridgeHost } from '@tilez/bridge-node';

// The Electron side of native bridge v1: carries frames between the page and the shared Node host
// (@tilez/bridge-node), one host per page. This file adds only the transport and the origin lock.

/** IPC channel that carries one encoded frame per message, in both directions. */
export const FRAME_CHANNEL = 'casa:frame';

function toBytes(data: unknown) : Uint8Array | null {
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data);
    }
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }

    return null;
}

/** Tells the page when its window is hidden or minimised, and when it is back. */
function forwardLifecycle(contents: WebContents, host: NodeBridgeHost) : void {
    const window = BrowserWindow.fromWebContents(contents);
    if (!window) {
        return;
    }

    const background = () : void => host.lifecycle('background');
    const foreground = () : void => host.lifecycle('foreground');
    window.on('hide', background);
    window.on('minimize', background);
    window.on('show', foreground);
    window.on('restore', foreground);
    contents.once('destroyed', () => {
        if (!window.isDestroyed()) {
            window.off('hide', background);
            window.off('minimize', background);
            window.off('show', foreground);
            window.off('restore', foreground);
        }
    });
}

/** The display stays on while a blocker runs (`device.keepAwake`); one for the whole app. */
let displayBlocker: number | undefined;

function keepAwake(enabled: boolean) : void {
    if (enabled && (displayBlocker === undefined || !powerSaveBlocker.isStarted(displayBlocker))) {
        displayBlocker = powerSaveBlocker.start('prevent-display-sleep');
    } else if (!enabled && displayBlocker !== undefined) {
        powerSaveBlocker.stop(displayBlocker);
        displayBlocker = undefined;
    }
}

/** `updates`: the shell's updates of the app (updates.ts), which every page's host answers from. */
export function installBridgeHost(isAllowedOrigin: (url: string) => boolean, storageRoot: string, updates: AppUpdates) : void {
    const hosts = new WeakMap<WebContents, NodeBridgeHost>();

    function hostOf(contents: WebContents) : NodeBridgeHost {
        const existing = hosts.get(contents);
        if (existing) {
            return existing;
        }

        const host = createNodeBridgeHost(
            (frame) => {
                if (!contents.isDestroyed()) {
                    contents.send(FRAME_CHANNEL, frame);
                }
            },
            { storageRoot, keepAwake, updates },
        );
        hosts.set(contents, host);
        forwardLifecycle(contents, host);
        // A reload or navigation must not leave sockets or requests behind.
        contents.on('did-start-navigation', (details) => {
            if (details.isMainFrame && !details.isSameDocument) {
                host.closeAll();
            }
        });
        contents.once('destroyed', () => host.closeAll());

        return host;
    }

    ipcMain.on(FRAME_CHANNEL, (event, data: unknown) => {
        const frame = event.senderFrame;
        // Origin lock: only the main frame of the app origin may use the bridge.
        if (!frame || frame.parent !== null || !isAllowedOrigin(frame.url)) {
            console.warn(`bridge: denied a frame from ${frame?.url ?? 'a detached frame'}`);

            return;
        }

        const bytes = toBytes(data);
        if (!bytes) {
            return console.warn('bridge: dropped a frame that is not binary');
        }

        hostOf(event.sender).receive(bytes);
        // This handler runs from Chromium's message loop, which does not run Node's loop afterwards:
        // a write or close queued in libuv would wait for the next socket or timer event (seen as a
        // close that did not happen, and as echoed data arriving a second late).
        setImmediate(() => {});
    });
}
