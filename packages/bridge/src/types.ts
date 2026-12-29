/**
 * Native bridge v1: the only platform-specific contract (decision §5, proposal §6.4).
 * No DOM types here: this package must stay usable from Workers, QuickJS and tests.
 */

import type { BrowsedService } from './protocol.ts';

export type Unsubscribe = () => void;

/** Injected by each shell as `window.casaHost` before app code runs. */
export interface HostInfo {
    shell: 'electron' | 'android' | 'ios';
    /** The shell's own version, as its store or installer has it (`0.27.0`); `0.0.0` before bridge level 1. */
    shellVersion: string;
    /** The shell's bridge level (`BRIDGE_LEVEL`, app-updates AU-5). Absent: a shell from before level 1. */
    bridgeLevel?: number;
    platform: string;
    /** How frames cross the message channel. Absent means binary. */
    bridgeEncoding?: 'binary' | 'base64';
    /**
     * The operating system's regional format as a BCP 47 tag (for example `nl-BE`), for numbers and
     * dates. It can differ from the language the engine reports. Absent: use the engine's default.
     */
    locale?: string;
}

export interface HttpRequest {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: Uint8Array;
    timeoutMs?: number;
    /** `manual`: a redirect is the response, with its `location` header. Default: `follow`. */
    redirect?: 'follow' | 'manual';
    /** `https:` only: whom to trust instead of the system's authorities, for a LAN device's own certificate. */
    tls?: HttpTls;
}

/**
 * Trust for one `https:` request (hue-driver HU-9): the chain is checked against `ca` only, and the
 * certificate's name (a DNS name in its subject alternative names, or its CN when it has none, in
 * any case) against `serverName`, or the URL's host when absent.
 */
export interface HttpTls {
    /** PEM certificates of the authorities to trust; at least one. */
    ca: string[];
    /** The name the certificate must carry, for a device reached by its address but named by its id. */
    serverName?: string;
    /** Any name, as long as one of `ca` signed the certificate; for learning a device's name once. */
    anyName?: boolean;
}

export interface HttpResponse {
    status: number;
    headers: Record<string, string>;
    body: AsyncIterable<Uint8Array>;
}

/** Byte channel used by raw TCP. */
export interface TcpChannel {
    send(data: Uint8Array) : Promise<void>;
    close() : Promise<void>;
    onData(listener: (data: Uint8Array) => void) : Unsubscribe;
    onClose(listener: (reason?: string) => void) : Unsubscribe;
}

export type WsMessage = string | Uint8Array;

export interface WsChannel {
    /** The subprotocol the server chose; '' when none. */
    readonly protocol: string;
    send(message: WsMessage) : Promise<void>;
    close() : Promise<void>;
    onMessage(listener: (message: WsMessage) => void) : Unsubscribe;
    onClose(listener: (reason?: string) => void) : Unsubscribe;
}

export interface DeviceInfo {
    platform: string;
    osVersion: string;
    model: string;
    /** Whether `device.setBrightness` works here. Absent: it does not. */
    brightness?: boolean;
    /** The sensors `device.watchSensor` can read here. Absent: none. */
    sensors?: DeviceSensor[];
}

/** A sensor that tells the app someone is near (docs/specs/settings.md AP-2). */
export type DeviceSensor = 'proximity' | 'light';

/** A sensor's reading: a proximity sensor's near or far, a light sensor's illuminance in lux. */
export type SensorReading = { sensor: 'proximity'; near: boolean } | { sensor: 'light'; lux: number };

export interface NetBridge {
    /**
     * Looks for a service type on the LAN by mDNS for `timeoutMs` (default 3 s, at most 10 s), and
     * answers what answered. Rejects where the host cannot browse (a browser served by the Tilez
     * Hub browses the server's LAN instead).
     */
    browse(type: string, options?: { timeoutMs?: number }) : Promise<BrowsedService[]>;
    http: { request(req: HttpRequest) : Promise<HttpResponse> };
    ws: { open(url: string, opts?: { headers?: Record<string, string>; protocols?: string[] }) : Promise<WsChannel> };
    tcp: { open(host: string, port: number) : Promise<TcpChannel> };
}

export interface VaultBridge {
    /** Stores a secret together with the hosts it may be sent to. There is deliberately no read. */
    set(id: string, value: string, opts: { allowedHosts: string[] }) : Promise<void>;
    has(id: string) : Promise<boolean>;
    delete(id: string) : Promise<void>;
}

export interface StorageBridge {
    read(path: string) : Promise<Uint8Array | null>;
    write(path: string, data: Uint8Array) : Promise<void>;
    list(prefix: string) : Promise<string[]>;
    remove(path: string) : Promise<void>;
}

export interface DeviceBridge {
    /** Keeps the screen on while the app is shown (on), or lets the system turn it off (off). */
    keepAwake(enabled: boolean) : Promise<void>;
    /**
     * Sets the screen's brightness while the app is shown, 0..1, or gives it back to the system
     * (`null`). Rejects where the host cannot (`DeviceInfo.brightness`).
     */
    setBrightness(level: number | null) : Promise<void>;
    fullscreen(enabled: boolean) : Promise<void>;
    info() : Promise<DeviceInfo>;
    /**
     * Starts reading a sensor and passes its readings to `listener` until the returned function is
     * called; the sensor stops when no one listens. Rejects where the host has no such sensor.
     */
    watchSensor(sensor: DeviceSensor, listener: (reading: SensorReading) => void) : Promise<Unsubscribe>;
}

/** The channel a shell takes the app's releases from (app-updates AU-20). */
export type UpdateChannel = 'test' | 'stable';

/** What a shell's updater knows (app-updates AU-27). */
export interface AppUpdateStatus {
    /** Whether this shell updates itself: not a debug build unless told (AU-30). */
    enabled: boolean;
    /** The bundle the page runs: the shell's own, or one it downloaded. */
    active: { build: number; version: string; source: 'built-in' | 'downloaded' };
    /** A release downloaded and checked, which takes over at the next load of the page (AU-25). */
    pending?: { build: number; version: string };
    channel: UpdateChannel;
    /** When tilez-cloud last answered a check (ISO). */
    lastCheck?: string;
    /** Why the last check or download failed. */
    error?: string;
    /** A newer release needs a newer shell, from the store (AU-9). */
    storeUpdate?: boolean;
}

/** The shell's updates of the app (app-updates AU-21 to AU-27). Hosts without them reject every call. */
export interface AppBridge {
    updateStatus() : Promise<AppUpdateStatus>;
    /** Asks tilez-cloud now, and downloads what it has; answers the status after. */
    checkForUpdates() : Promise<AppUpdateStatus>;
    /** Loads the pending release now: the page is replaced. */
    applyUpdate() : Promise<void>;
    /** Says the page started: a release that does not say so within a minute is gone back from (AU-26). */
    ready() : Promise<void>;
    setChannel(channel: UpdateChannel) : Promise<AppUpdateStatus>;
}

export interface LifecycleBridge {
    onForeground(listener: () => void) : Unsubscribe;
    onBackground(listener: () => void) : Unsubscribe;
}

export interface Bridge {
    net: NetBridge;
    vault: VaultBridge;
    storage: StorageBridge;
    device: DeviceBridge;
    lifecycle: LifecycleBridge;
    app: AppBridge;
}
