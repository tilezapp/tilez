import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dashboardJsonSchema } from '../src/parse.ts';
import { SCHEMA_VERSION } from '../src/dashboard.ts';

// `packages/model/dashboard.schema.json` is the dashboard format for editors and hand-written files.
// It is generated from the zod schemas; this test fails when it is out of date.
// To regenerate: CASA_WRITE_SCHEMA=1 pnpm vitest run packages/model/test/json_schema.test.ts

const file = new URL('../dashboard.schema.json', import.meta.url);
const generated = `${JSON.stringify({ $id: `https://casa.app/schemas/dashboard-${SCHEMA_VERSION}.json`, title: 'Tilez dashboard', ...dashboardJsonSchema() }, null, 2)}\n`;

describe('dashboard.schema.json', () => {
    it('matches the zod schemas', () => {
        if (process.env.CASA_WRITE_SCHEMA === '1') {
            writeFileSync(file, generated);
        }

        expect(readFileSync(file, 'utf8')).toBe(generated);
    });
});
