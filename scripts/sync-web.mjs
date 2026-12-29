// Copies the built web app (apps/app/dist) into the native shells that bundle it.
// Usage: node scripts/sync-web.mjs [android|ios|all]   (default: all)
// Electron reads apps/app/dist directly in development and is packaged separately.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'apps', 'app', 'dist');

const targets = {
  android: join(root, 'apps', 'android', 'app', 'src', 'main', 'assets', 'www'),
  ios: join(root, 'apps', 'ios', 'Casa', 'www'),
};

const requested = process.argv[2] ?? 'all';
const names = requested === 'all' ? Object.keys(targets) : [requested];

if (!existsSync(join(source, 'index.html'))) {
  console.error(`No web build at ${source}. Run "pnpm build:web" first.`);
  process.exit(1);
}

for (const name of names) {
  const dest = targets[name];
  if (!dest) {
    console.error(`Unknown target "${name}". Use android, ios or all.`);
    process.exit(1);
  }
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  cpSync(source, dest, { recursive: true });
  console.log(`synced web app -> ${dest}`);
}
