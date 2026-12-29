import { describe, expect, it } from 'vitest';
import { parseDashboard } from '@tilez/model';
import { placeIssues } from '../../src/admin/json_places.ts';

const TEXT = `{
  "schemaVersion": 1,
  "grid": { "columns": 4 },
  "connections": {},
  "screens": [
    {
      "name": "Main",
      "tiles": [
        { "type": "text", "id": "a", "layout": { "x": 0, "y": 0, "width": "wide", "height": 1 }, "options": { "text": "Hi" } },
        { "type": "text", "id": "b", "label": "Hall: north", "layout": { "x": 1, "y": 0, "width": 1, "height": 1 },
          "dataSources": { "temp": { "connection": "nowhere", "source": "x" } }, "options": { "text": "Hi" } }
      ]
    }
  ]
}`;

const marked = (text: string, issue: string) : string => {
    const [place] = placeIssues(text, [issue]);

    return text.slice(place!.from, place!.to);
};

describe('placeIssues', () => {
    it('follows a schema path to the value', () => {
        expect(marked(TEXT, 'screens.0.tiles.0.layout.width: Invalid input: expected number, received string')).toBe('"wide"');
    });

    it('follows a cross-reference path, with the tile\'s label in it', () => {
        expect(marked(TEXT, 'screens[0].tiles[1] (Hall: north).dataSources.temp: no connection named "nowhere"')).toBe('{');
        expect(placeIssues(TEXT, ['screens[0].tiles[1] (Hall: north).dataSources.temp: no connection named "nowhere"'])[0]!.from).toBe(TEXT.indexOf('{ "connection"'));
    });

    it('marks the object that lacks a key, and the start for a path it cannot follow', () => {
        expect(placeIssues(TEXT, ['screens.0.tiles.0.options.missing: Required'])[0]!.from).toBe(TEXT.indexOf('{ "text": "Hi" }'));
        expect(placeIssues(TEXT, ['schemaVersion 9 is newer than this app knows'])[0]).toMatchObject({ from: 0, to: 1 });
    });

    it('marks the first syntax error of text that is not JSON', () => {
        const text = '{\n  "grid": { "columns": 4 },,\n}';
        const issues = (parseDashboard(text) as { ok: false; issues: string[] }).issues;
        const [place] = placeIssues(text, issues);
        expect(place!.from).toBeGreaterThanOrEqual(text.indexOf(',,'));
        expect(place!.from).toBeLessThanOrEqual(text.indexOf(',,') + 2);
    });

    it('places what parseDashboard really reports', () => {
        const result = parseDashboard(TEXT);
        expect(result.ok).toBe(false);
        const issues = (result as { ok: false; issues: string[] }).issues;
        for (const place of placeIssues(TEXT, issues)) {
            expect(place.from, place.message).toBeGreaterThan(0);
        }
    });
});
