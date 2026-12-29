import { describe, expect, it } from 'vitest';
import { imageAddressOf } from '../../../src/tiles/image/image_tile.ts';

describe('image tile: the picture\'s address (image-tile.md IM-2)', () => {
    it('takes a web address, a picture as a data URL, and a path in the app\'s files', () => {
        expect(imageAddressOf('https://camera.example/snapshot.jpg?t=1')).toBe('https://camera.example/snapshot.jpg?t=1');
        expect(imageAddressOf('http://192.168.1.20/snap.jpg')).toBe('http://192.168.1.20/snap.jpg');
        expect(imageAddressOf('data:image/jpeg;base64,/9j/4AAQ')).toBe('data:image/jpeg;base64,/9j/4AAQ');
        expect(imageAddressOf('data:image/svg+xml,%3Csvg%3E')).toBe('data:image/svg+xml,%3Csvg%3E');
        expect(imageAddressOf(' demo/garden-camera.jpg ')).toBe('demo/garden-camera.jpg');
    });

    it('refuses other addresses and what is not a text', () => {
        for (const value of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<b>x</b>', '//evil.example/x.jpg', '/demo/garden-camera.jpg', 'demo/garden camera.jpg', '', 42, null, undefined, { url: 'x.jpg' }]) {
            expect(imageAddressOf(value), String(value)).toBeUndefined();
        }
    });
});
