import { describe, expect, it } from 'vitest';
import type { Bridge } from '@tilez/bridge';
import { filesFromUrl, filesFromZip, packageFiles } from '../../src/drivers/driver_sources.ts';

// Where an installed driver comes from (dashboard-editor spec C-7): a folder, a zip file, a web address.

const encode = (text: string) : Uint8Array => new TextEncoder().encode(text);

/** A zip file of these files, stored (not compressed). */
function storedZip(files: Record<string, string>) : Uint8Array {
    const parts: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const [path, text] of Object.entries(files)) {
        const name = encode(path);
        const data = encode(text);
        const local = new Uint8Array(30 + name.length + data.length);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint32(18, data.length, true);
        lv.setUint32(22, data.length, true);
        lv.setUint16(26, name.length, true);
        local.set(name, 30);
        local.set(data, 30 + name.length);
        const entry = new Uint8Array(46 + name.length);
        const ev = new DataView(entry.buffer);
        ev.setUint32(0, 0x02014b50, true);
        ev.setUint32(20, data.length, true);
        ev.setUint32(24, data.length, true);
        ev.setUint16(28, name.length, true);
        ev.setUint32(42, offset, true);
        entry.set(name, 46);
        parts.push(local);
        central.push(entry);
        offset += local.length;
    }
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, central.length, true);
    endView.setUint16(10, central.length, true);
    endView.setUint32(12, central.reduce((sum, part) => sum + part.length, 0), true);
    endView.setUint32(16, offset, true);
    const all = [...parts, ...central, end];
    const result = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of all) {
        result.set(part, at);
        at += part.length;
    }

    return result;
}

/** A bridge that answers these addresses (and 404 for others), recording what was asked. */
function bridgeServing(answers: Record<string, Uint8Array>, asked: string[] = []) : Bridge {
    return {
        net: {
            http: {
                async request({ url }: { url: string }) {
                    asked.push(url);
                    const body = answers[url];

                    return {
                        status: body ? 200 : 404,
                        headers: {},
                        body: (async function* () {
                            if (body) {
                                yield body;
                            }
                        })(),
                    };
                },
            },
        },
    } as unknown as Bridge;
}

const names = (files: readonly { name: string }[]) : string[] => files.map((file) => file.name);

describe('a driver package\'s files', () => {
    it('are at the top, or in the one folder everything is in, as zip tools pack a folder', () => {
        const file = (name: string) => ({ name, bytes: new Uint8Array() });

        expect(names(packageFiles([file('driver.json'), file('driver.js'), file('README.md'), file('src/other.js')]))).toEqual(['driver.json', 'driver.js']);
        expect(names(packageFiles([file('my-driver/driver.json'), file('my-driver/driver.mjs'), file('my-driver/test/x.js')]))).toEqual(['driver.json', 'driver.mjs']);
    });

    it('come out of a zip file', async () => {
        expect(names(await filesFromZip(storedZip({ 'pkg/driver.json': '{}', 'pkg/driver.js': 'x' })))).toEqual(['driver.json', 'driver.js']);
    });
});

describe('a driver from a web address', () => {
    it('is a zip file', async () => {
        const files = await filesFromUrl(bridgeServing({ 'https://example.com/d.zip': storedZip({ 'driver.json': '{}', 'driver.js': 'code' }) }), 'https://example.com/d.zip');

        expect(names(files)).toEqual(['driver.json', 'driver.js']);
    });

    it('is a driver.json, with its module fetched from beside it', async () => {
        const asked: string[] = [];
        const manifest = encode(JSON.stringify({ id: 'x', entry: 'main.js' }));
        const files = await filesFromUrl(bridgeServing({ 'https://example.com/x/driver.json': manifest, 'https://example.com/x/main.js': encode('code') }, asked), 'https://example.com/x/driver.json');

        expect(names(files)).toEqual(['driver.json', 'main.js']);
        expect(asked).toEqual(['https://example.com/x/driver.json', 'https://example.com/x/main.js']);
    });

    it('says what went wrong: not found, not a driver, not on the web, a module elsewhere', async () => {
        await expect(filesFromUrl(bridgeServing({}), 'https://example.com/none.zip')).rejects.toThrow('error 404');
        await expect(filesFromUrl(bridgeServing({ 'https://example.com/a': encode('<html>') }), 'https://example.com/a')).rejects.toThrow('neither a zip file nor a driver.json');
        await expect(filesFromUrl(bridgeServing({}), 'ftp://example.com/x')).rejects.toThrow('http:// or https://');
        await expect(filesFromUrl(bridgeServing({ 'https://example.com/driver.json': encode(JSON.stringify({ entry: 'https://evil.example/x.js' })) }), 'https://example.com/driver.json')).rejects.toThrow('must be on the same site as its driver.json');
    });
});
