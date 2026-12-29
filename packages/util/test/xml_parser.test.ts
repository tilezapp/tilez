import { describe, expect, it } from 'vitest';
import { parseXml, toArray } from '../src/xml_parser.ts';

describe('xml parser', () => {
    it('turns elements into objects and repeated tags into arrays', () => {
        const parsed = parseXml("<?xml version='1.0'?><a><b>1</b><b>2</b><c x='>'><d>&amp;</d></c><e/></a>");
        expect(parsed).toEqual({ a: { b: ['1', '2'], c: { d: '&' }, e: '' } });
        expect(toArray(undefined)).toEqual([]);
    });
});
