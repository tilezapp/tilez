import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseDashboard } from '@tilez/model';
import { referencePages } from '../../src/reference/reference_pages.ts';

// docs/reference/dashboards/ is the reference of the dashboard file for people, made from the
// schemas; this test fails when it is out of date. To write it again:
// CASA_WRITE_REFERENCE=1 pnpm vitest run apps/app/test/reference/reference_pages.test.ts

const ROOT = fileURLToPath(new URL('../../../../docs/reference/dashboards/', import.meta.url));

function filesIn(folder: string) : string[] {
    return readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
        .sort();
}

describe('the dashboard reference (docs/reference/dashboards/)', () => {
    const pages = referencePages();

    it('matches the schemas', () => {
        if (process.env.CASA_WRITE_REFERENCE === '1') {
            rmSync(ROOT, { recursive: true, force: true });

            for (const page of pages) {
                mkdirSync(dirname(join(ROOT, page.file)), { recursive: true });
                writeFileSync(join(ROOT, page.file), page.markdown);
            }
        }

        expect(filesIn(ROOT)).toEqual(pages.map((page) => page.file).sort());

        for (const page of pages) {
            expect(readFileSync(join(ROOT, page.file), 'utf8'), page.file).toBe(page.markdown);
        }
    });

    it('gives an example that is a dashboard', () => {
        const dashboardPage = pages.find((page) => page.file === 'dashboard-file.md');
        const example = /```json\n([\s\S]*?)\n```/.exec(dashboardPage?.markdown ?? '')?.[1];

        expect(parseDashboard(example ?? '').ok).toBe(true);
    });

    it('links only to its own pages', () => {
        const files = new Set(pages.map((page) => page.file));

        for (const page of pages) {
            for (const [, target] of page.markdown.matchAll(/\]\(([^)#]+\.md)(?:#[^)]*)?\)/g)) {
                expect(files.has(join(dirname(page.file), target ?? '').replaceAll('\\', '/')), `${page.file} → ${target}`).toBe(true);
            }
        }
    });
});
