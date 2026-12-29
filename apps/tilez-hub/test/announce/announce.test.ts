import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { announcedUrl, readAnnounceConfig } from '../../src/announce/announce.ts';

describe('the server\'s mDNS announcement (settings ST-9)', () => {
    it('is on by default, named after the machine, and refuses bad settings', () => {
        expect(readAnnounceConfig({})).toEqual({ enabled: true, name: os.hostname(), publicUrl: undefined });
        expect(readAnnounceConfig({ CASA_MDNS: 'off', CASA_NAME: ' Tilez Pi ', CASA_PUBLIC_URL: 'https://casa.example.com' })).toEqual({ enabled: false, name: 'Tilez Pi', publicUrl: 'https://casa.example.com' });
        expect(() => readAnnounceConfig({ CASA_MDNS: 'yes' })).toThrow('CASA_MDNS must be "on" or "off"');
        // A proxy on the LAN without TLS (the owner, 2026-11-06).
        expect(readAnnounceConfig({ CASA_PUBLIC_URL: 'http://hub.lan/' }).publicUrl).toBe('http://hub.lan/');
        expect(() => readAnnounceConfig({ CASA_PUBLIC_URL: 'ftp://hub.lan/' })).toThrow('CASA_PUBLIC_URL must be the server\'s address at the reverse proxy');
        expect(() => readAnnounceConfig({ CASA_PUBLIC_URL: 'https://casa.example.com/casa/' })).toThrow('CASA_PUBLIC_URL');
    });

    it('announces the address the apps use at the reverse proxy, or none', () => {
        const config = readAnnounceConfig({});

        expect(announcedUrl({ ...config, publicUrl: 'https://casa.example.com' })).toBe('https://casa.example.com/');
        expect(announcedUrl({ ...config, publicUrl: 'https://casa.example.com/' })).toBe('https://casa.example.com/');
        expect(announcedUrl(config)).toBeUndefined();
        // Serving the home network directly: its own address there, unless CASA_PUBLIC_URL says another.
        expect(announcedUrl(config, 'http://192.168.1.10:8080/')).toBe('http://192.168.1.10:8080/');
        expect(announcedUrl({ ...config, publicUrl: 'https://casa.example.com' }, 'http://192.168.1.10:8080/')).toBe('https://casa.example.com/');
    });
});
