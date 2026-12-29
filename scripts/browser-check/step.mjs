// Runs a steps file in the browser check's session (README.md) and prints what it returns.
// The file's default export: async ({ page, find, check }) => { …; return { what: 'was seen' }; }
//
// Usage: node scripts/browser-check/step.mjs <steps.mjs> [--dir <folder>]
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const index = args.indexOf('--dir');
const dir = path.resolve(index >= 0 ? args[index + 1] : path.join(os.tmpdir(), 'casa-browser-check'));
const file = args.find((arg, position) => !arg.startsWith('--') && args[position - 1] !== '--dir');
if (!file) {
  console.error('usage: node scripts/browser-check/step.mjs <steps.mjs>');
  process.exit(2);
}

const state = JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8'));
const response = await fetch(`http://127.0.0.1:${state.ports.session}/`, { method: 'POST', body: path.resolve(file) });
const text = await response.text();
if (!response.ok) {
  console.error(text);
  process.exit(1);
}
console.log(text);
