import { describe, expect, it } from 'vitest';
import { concatBytes, utf8Decode, utf8Encode } from '../src/bytes.ts';
import { ZipError, readZip } from '../src/zip.ts';

// The platform's compression, declared as this package declares what it uses (no DOM types here).
interface ByteStream {
    pipeThrough(transform: unknown) : ByteStream;
    getReader() : { read() : Promise<{ done: boolean; value?: Uint8Array }> };
}
declare const ReadableStream: new (source: { start(controller: { enqueue(chunk: Uint8Array) : void; close() : void }) : void }) => ByteStream;
declare const CompressionStream: new (format: 'deflate-raw') => unknown;

async function deflateRaw(data: Uint8Array) : Promise<Uint8Array> {
    const reader = new ReadableStream({ start(controller) { controller.enqueue(data); controller.close(); } }).pipeThrough(new CompressionStream('deflate-raw')).getReader();
    const chunks: Uint8Array[] = [];
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        if (chunk.value) {
            chunks.push(chunk.value);
        }
    }

    return concatBytes(chunks);
}

/** A zip archive of these files, each stored or deflated, as a zip tool writes it. */
async function zip(files: { name: string; text: string; deflate?: boolean }[]) : Promise<Uint8Array> {
    const locals: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const file of files) {
        const name = utf8Encode(file.name);
        const raw = utf8Encode(file.text);
        const data = file.deflate ? await deflateRaw(raw) : raw;
        const local = new Uint8Array(30 + name.length + data.length);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(8, file.deflate ? 8 : 0, true);
        lv.setUint32(18, data.length, true);
        lv.setUint32(22, raw.length, true);
        lv.setUint16(26, name.length, true);
        local.set(name, 30);
        local.set(data, 30 + name.length);

        const entry = new Uint8Array(46 + name.length);
        const ev = new DataView(entry.buffer);
        ev.setUint32(0, 0x02014b50, true);
        ev.setUint16(10, file.deflate ? 8 : 0, true);
        ev.setUint32(20, data.length, true);
        ev.setUint32(24, raw.length, true);
        ev.setUint16(28, name.length, true);
        ev.setUint32(42, offset, true);
        entry.set(name, 46);

        locals.push(local);
        central.push(entry);
        offset += local.length;
    }

    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, files.length, true);
    endView.setUint16(10, files.length, true);
    endView.setUint32(12, centralSize, true);
    endView.setUint32(16, offset, true);

    return concatBytes([...locals, ...central, end]);
}

const text = utf8Decode;

describe('reading a zip file', () => {
    it('gives each file, stored or deflated, folders left out', async () => {
        const entries = await readZip(await zip([
            { name: 'driver/', text: '' },
            { name: 'driver/driver.json', text: '{"id":"x"}' },
            { name: 'driver/driver.js', text: 'export default () => ({});'.repeat(20), deflate: true },
        ]), 1024 * 1024);

        expect(entries.map((entry) => entry.name)).toEqual(['driver/driver.json', 'driver/driver.js']);
        expect(text(entries[0]!.bytes)).toBe('{"id":"x"}');
        expect(text(entries[1]!.bytes)).toBe('export default () => ({});'.repeat(20));
    });

    it('refuses what is not a zip file, and one that unpacks to too much', async () => {
        await expect(readZip(utf8Encode('just some text, not an archive at all'), 1024)).rejects.toThrow(ZipError);
        await expect(readZip(await zip([{ name: 'big.js', text: 'x'.repeat(5000), deflate: true }]), 1000)).rejects.toThrow('unpacks to more than');
    });
});
