// Builds the driver into dist/: driver.js (one ES module, the SDK bundled in) and driver.json.
// That folder is what the app installs ("Install from a folder…" on its #drivers page).
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

const manifest = JSON.parse(readFileSync('driver.json', 'utf8'));
const entry = manifest.entry ?? 'driver.js';
mkdirSync('dist', { recursive: true });

await build({
  entryPoints: ['src/driver.ts'],
  outfile: `dist/${entry}`,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  legalComments: 'none',
});
copyFileSync('driver.json', 'dist/driver.json');

const code = readFileSync(`dist/${entry}`);
console.log(`dist/: ${manifest.id} ${manifest.version}, ${code.length} bytes, SHA-256 ${createHash('sha256').update(code).digest('hex')}`);
