import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { launchChromium, readChromiumConfig, type ChromiumConfig } from '../../src/displays/chromium.ts';

// Chromium with and without its sandbox (docs/specs/displays.md DY-27), with a stand-in that says what
// Chromium says in a container with Docker's own settings.

describe('what the settings say of the sandbox', () => {
    it('is to use it where there is one, unless told otherwise', () => {
        expect(readChromiumConfig({}).sandbox).toBe('auto');
        expect(readChromiumConfig({ CASA_CHROMIUM_SANDBOX: 'on' }).sandbox).toBe('on');
        expect(readChromiumConfig({ CASA_CHROMIUM_SANDBOX: 'off' }).sandbox).toBe('off');
    });
});

it('says so when the browser does not start at all', async () => {
    const profileDir = path.join(tmpdir(), `casa-chromium-none-${process.pid}`);
    const config: ChromiumConfig = { executable: path.join(profileDir, 'no-such-browser'), sandbox: 'auto' };

    await expect(launchChromium({ config, scale: 1.5, profileDir, log: () => {} })).rejects.toThrow('Chromium stopped as it started');
    rmSync(profileDir, { recursive: true, force: true });
});

// A script as the browser needs a system that runs it by its first line; the hub's image is Linux.
describe.skipIf(process.platform === 'win32')('Chromium without a sandbox to use', () => {
    let dir = '';

    beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), 'casa-chromium-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    /** Launches the stand-in, which never gets as far as DevTools: what the hub logged, and why it gave up. */
    async function launch(sandbox: ChromiumConfig['sandbox']) : Promise<{ logged: string[]; reason: string }> {
        const executable = path.join(dir, 'browser.sh');
        const logged: string[] = [];

        writeFileSync(executable, '#!/bin/sh\ncase "$*" in\n*--no-sandbox*) echo "started without a sandbox" >&2 ;;\n*) echo "FATAL: No usable sandbox!" >&2 ;;\nesac\nexit 1\n');
        chmodSync(executable, 0o755);

        const reason = await launchChromium({ config: { executable, sandbox }, scale: 1.5, profileDir: path.join(dir, 'profile'), log: (message) => logged.push(message) }).then(() => 'started', String);

        return { logged, reason };
    }

    it('is started again without one, and the log says so', async () => {
        const { logged, reason } = await launch('auto');

        expect(logged).toHaveLength(1);
        expect(logged[0]).toContain('runs without one');
        expect(reason).toContain('started without a sandbox');
    });

    it('is not, where the sandbox is asked for', async () => {
        const { logged, reason } = await launch('on');

        expect(logged).toEqual([]);
        expect(reason).toContain('No usable sandbox');
    });
});
