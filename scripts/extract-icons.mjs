// Writes the icons the app draws from a Font Awesome package into one JSON file per set, so that builds
// need neither the package nor Font Awesome's registry (its bandwidth allowance ran out on CI downloads;
// 2026-10-15). What it writes is committed.
//
// Usage: node scripts/extract-icons.mjs free <path to the package @fortawesome/free-solid-svg-icons>
//          The free set, for builds of the public code: packages/tiles/src/view/icon_sets/free_icons.json.
//        node scripts/extract-icons.mjs regular|light <path to the kit package>
//          Font Awesome Pro, for the official builds only: private/icons/<style>_icons.json. Its license
//          does not allow these files in a public repository.
// Each set's license is copied beside it.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [set, source] = process.argv.slice(2);
const SETS = {
  free: { module: 'index.mjs', file: 'packages/tiles/src/view/icon_sets/free_icons.json', license: 'Font Awesome Free (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/), by Fonticons, Inc. (https://fontawesome.com)' },
  regular: { module: 'icons/modules/classic/regular.mjs', file: 'private/icons/regular_icons.json', license: 'Font Awesome Pro, see LICENSE.txt' },
  light: { module: 'icons/modules/classic/light.mjs', file: 'private/icons/light_icons.json', license: 'Font Awesome Pro, see LICENSE.txt' },
};
const chosen = Object.hasOwn(SETS, set ?? '') ? SETS[set] : undefined;
if (!chosen || !source) {
  console.error('usage: node scripts/extract-icons.mjs free|regular|light <path to the package>');
  process.exit(2);
}

const sourcePackage = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8'));
const module = await import(pathToFileURL(path.resolve(source, chosen.module)).href);
const definitions = Object.values(module).filter((value) => value && typeof value.iconName === 'string' && Array.isArray(value.icon));

const icons = new Map();
for (const definition of definitions) {
  const [width, height, , , pathData] = definition.icon;
  icons.set(definition.iconName, [width, height, pathData]);
}
// An alias never hides an icon of that name, and the first icon to claim an alias keeps it, as the
// app's lookup did with the kit's module.
const aliases = new Map();
for (const definition of definitions) {
  for (const alias of Array.isArray(definition.icon[2]) ? definition.icon[2] : []) {
    if (typeof alias === 'string' && !icons.has(alias) && !aliases.has(alias)) {
      aliases.set(alias, definition.iconName);
    }
  }
}

// One icon per line, sorted, so that a regeneration diffs line by line.
const lines = (map) => [...map.keys()].sort().map((key) => `    ${JSON.stringify(key)}: ${JSON.stringify(map.get(key))}`).join(',\n');
const text = `{
  "source": ${JSON.stringify(`${sourcePackage.name} ${sourcePackage.version}, ${chosen.module}`)},
  "license": ${JSON.stringify(chosen.license)},
  "icons": {
${lines(icons)}
  },
  "aliases": {
${lines(aliases)}
  }
}
`;
writeFileSync(path.resolve(chosen.file), text);
copyFileSync(path.join(source, 'LICENSE.txt'), path.join(path.dirname(path.resolve(chosen.file)), 'LICENSE.txt'));
console.log(`${icons.size} icons, ${aliases.size} aliases, ${text.length} bytes`);
