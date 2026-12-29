import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { solve, type Box, type Constraints } from '../src/constraint_layout.ts';
import { ExpressionError, compile } from '../src/expression.ts';

describe('expressions', () => {
    const scope = {
        parent: { top: 0, width: 200, height: 100, center: { x: 100, y: 50 } },
        gauge: { top: 10, height: 80, width: 120 },
    };
    const evaluate = (source: string) => compile(source).evaluate(scope);

    it('evaluates the forms the legacy templates use', () => {
        expect(evaluate('parent.width*0.07')).toBeCloseTo(14);
        expect(evaluate('parent.top + parent.height/30')).toBeCloseTo(3.3333);
        expect(evaluate('gauge.top+gauge.height * 0.27')).toBeCloseTo(31.6);
        expect(evaluate('min(gauge.width/1.5,gauge.height/1.5)')).toBeCloseTo(53.333);
        expect(evaluate('min(parent.width,parent.height)*0.045')).toBeCloseTo(4.5);
        expect(evaluate('parent.center.X-5')).toBe(95);
    });

    it('matches names and members without regard to case, and knows Math.Min', () => {
        expect(evaluate('Parent.Center.y')).toBe(50);
        expect(evaluate('Math.Max(parent.WIDTH, 300)')).toBe(300);
    });

    it('follows the usual precedence', () => {
        expect(compile('2+3*4-10/5').evaluate({})).toBe(12);
        expect(compile('-(2+3)*2').evaluate({})).toBe(-10);
        expect(compile('7 % 4').evaluate({})).toBe(3);
    });

    it('compares and combines for conditions, below the arithmetic, giving 1 or 0 (dashboard-editor SR-4)', () => {
        const holds = (source: string, value: number) : unknown => compile(source).evaluate({ value });

        expect([4, 5, 6].map((value) => holds('value > 5', value))).toEqual([0, 0, 1]);
        expect([4, 5, 6].map((value) => holds('value >= 5', value))).toEqual([0, 1, 1]);
        expect([4, 5, 6].map((value) => holds('value < 5', value))).toEqual([1, 0, 0]);
        expect([4, 5, 6].map((value) => holds('value <= 5', value))).toEqual([1, 1, 0]);
        expect([4, 5].map((value) => [holds('value == 5', value), holds('value = 5', value), holds('value != 5', value)])).toEqual([[0, 0, 1], [1, 1, 0]]);
        expect(holds('value + 1 > 10 / 2', 5)).toBe(1);
        expect([3, 7, 12].map((value) => holds('value >= 5 and value < 10', value))).toEqual([0, 1, 0]);
        expect([3, 7, 12].map((value) => holds('value < 5 OR value > 10', value))).toEqual([1, 0, 1]);
        expect([3, 7].map((value) => holds('not (value > 5)', value))).toEqual([1, 0]);
        expect([3, 7, 12].map((value) => holds('value > 5 && !(value > 10) || value == 3', value))).toEqual([1, 1, 0]);
        expect(holds('abs(value) > 1000', -2000)).toBe(1);
        // A name that is not there: neither true nor false.
        expect(compile('other > 1').evaluate({ value: 1 })).toBeUndefined();
        expect(() => compile('value >')).toThrow(ExpressionError);
        expect(() => compile('value > 5 and')).toThrow(ExpressionError);
        expect(() => compile('value => 5')).toThrow(ExpressionError);
    });

    it('gives undefined for unknown names and a point used as a number', () => {
        expect(evaluate('missing.left+1')).toBeUndefined();
        expect(evaluate('parent.center+1')).toBeUndefined();
    });

    it('rejects bad syntax and unknown functions', () => {
        expect(() => compile('parent.width *')).toThrow(ExpressionError);
        expect(() => compile('2 $ 3')).toThrow(ExpressionError);
        expect(() => compile('eval(1)')).toThrow(/unknown function/);
        expect(() => compile('window.alert(1)')).toThrow(/unknown function/);
        expect(() => compile('(1 + 2')).toThrow(/expected "\)"/);
        expect(() => compile('parent.')).toThrow(/expected a member name/);
        expect(() => compile('1 2')).toThrow(/unexpected "2"/);
        expect(() => compile(')')).toThrow(/unexpected "\)"/);
    });

    it('takes a unary plus and trailing spaces', () => {
        expect(compile('+3 * 2   ').evaluate({})).toBe(6);
    });

    it('gives undefined for a function of an unknown name or a point', () => {
        expect(evaluate('min(missing.width, 1)')).toBeUndefined();
        expect(evaluate('-parent.center')).toBeUndefined();
    });
});

interface Vector {
    name: string;
    parent: { width: number; height: number };
    children: { constraints: Constraints; renderBounds?: Box }[];
    expected: (Box | null)[];
}

const vectors = (
    JSON.parse(readFileSync(new URL('./fixtures/constraint-layout.json', import.meta.url), 'utf8')) as { cases: Vector[] }
).cases;

describe('solve, golden vectors', () => {
    it.each(vectors.map((vector) => [vector.name, vector] as const))('%s', (_, vector) => {
        const boxes = solve(
            vector.parent,
            vector.children.map((child) => child.constraints),
            (index) => vector.children[index]!.renderBounds,
        );
        expect(boxes).toHaveLength(vector.expected.length);
        for (const [index, box] of boxes.entries()) {
            const expected = vector.expected[index]!;
            if (expected === null) {
                expect(box).toBeNull();
                continue;
            }

            for (const key of ['left', 'top', 'width', 'height'] as const) {
                expect(box?.[key]).toBeCloseTo(expected[key], 6);
            }
        }
    });
});
