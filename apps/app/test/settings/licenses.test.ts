import { describe, expect, it } from 'vitest';
import licenses from '../../src/settings/licenses.json';

describe('the licenses the app shows', () => {
    it('have a text and a name of their own each', () => {
        expect(new Set(licenses.map(({ name }) => name)).size).toBe(licenses.length);
        expect(licenses.filter(({ text }) => text.length < 300)).toEqual([]);
    });

    it('hold the copyright line that the MIT license asks for', () => {
        expect(licenses.filter(({ license, text }) => license === 'MIT' && !/copyright/i.test(text.replace(/The above copyright notice|COPYRIGHT HOLDERS/g, '')))).toEqual([]);
    });

    it('name what the app is made with, the packages of its own packages included', () => {
        const packages = licenses.flatMap((entry) => entry.packages.map((item) => item.split(' ')[0]));

        expect(packages).toEqual(expect.arrayContaining(['react', 'chart.js', 'zod', 'fastify', 'undici']));
    });
});
