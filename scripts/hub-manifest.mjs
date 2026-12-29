// Writes the release manifest of a Tilez Hub build (docs/specs/hub-updates.md HU-3, HU-5, HU-9): the
// hub's server and the app, built from one commit, with the image level (apps/tilez-hub/image-level.json)
// and the release notes of the release's versions. Run it after `pnpm build:web` and tilez-hub's build;
// the image carries what it writes, apps/tilez-hub/dist/hub-manifest.json, unsigned.
//
// Usage: node scripts/hub-manifest.mjs
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dist = path.resolve('apps/app/dist');
const hubDist = path.resolve('apps/tilez-hub/dist');
const manifestFile = path.join(hubDist, 'hub-manifest.json');

/**
 * A release notes file's sections for the versions of `release` (x.y.z), newest first, and its items
 * under Unreleased as `Unreleased` (changes since the last version number, which a hub running that
 * number has not); without issue numbers, which point into a private repository (the owner, 2026-11-13).
 * None where the file is not there: the public code comes without the notes.
 */
function notesOf(file, release) {
  if (!existsSync(file)) {
    return [];
  }

  const text = readFileSync(file, 'utf8');
  const sections = text.split(/\n(?=## )/).slice(1);
  const notes = [];

  for (const section of sections) {
    const [heading, ...lines] = section.split('\n');
    const name = heading.replace(/^## /, '').split(' – ')[0].trim();
    const items = lines
      .filter((line) => line.startsWith('- '))
      .map((line) => line.slice(2).replace(/\s*\(#\d+(?:,\s*#\d+)*\)/g, '').replace(/\s+#\d+(?=[.,;]?\s*$)/, '').trim());

    if (items.length === 0) {
      continue;
    }

    if (name === 'Unreleased') {
      notes.push({ version: 'Unreleased', items });
    } else if (name.startsWith(`${release}.`)) {
      const same = notes.find((note) => note.version === name);

      if (same) {
        same.items.push(...items);
      } else {
        notes.push({ version: name, items });
      }
    }
  }

  return notes;
}

// The app's manifest of the same build, beside the app's files; the hub's goes beside the server's.
const app = JSON.parse(readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
const { imageLevel } = JSON.parse(readFileSync('apps/tilez-hub/image-level.json', 'utf8'));
// The version without the commit (1.0.4.11132+abc1234), and its release (1.0.4).
const version = app.version.split('+')[0];
const release = version.split('.').slice(0, 3).join('.');
const server = readdirSync(hubDist)
  .filter((name) => name.endsWith('.cjs'))
  .sort()
  .map((name) => {
    const bytes = readFileSync(path.join(hubDist, name));

    return { path: `server/${name}`, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
const manifest = {
  format: 1,
  kind: 'hub',
  version: app.version,
  build: app.build,
  imageLevel,
  schemaVersion: app.schemaVersion,
  created: app.created,
  files: [...server, ...app.files.map((file) => ({ ...file, path: `www/${file.path}` }))],
  notes: { hub: notesOf('docs/release-notes/hub.md', release), app: notesOf('docs/release-notes/mobile.md', release) },
};

if (!server.some((file) => file.path === 'server/main.cjs')) {
  console.error(`hub-manifest: no main.cjs in ${hubDist}: build tilez-hub first`);
  process.exit(1);
}

writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`hub release ${manifest.build} (${manifest.version}, image level ${imageLevel}): ${server.length} server files and ${app.files.length} of the app's, in ${manifestFile}`);
