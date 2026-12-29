// Ends a browser check (README.md): stops the session, Chrome, the server and the hub stand-in,
// and deletes the scratch data and the browser profile, which hold the dashboard and its
// credentials. The screenshots and logs stay, for the report, unless --clean.
//
// Usage: node scripts/browser-check/stop.mjs [--clean] [--dir <folder>]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const index = args.indexOf('--dir');
const dir = path.resolve(index >= 0 ? args[index + 1] : path.join(os.tmpdir(), 'casa-browser-check'));
const stateFile = path.join(dir, 'state.json');
if (!existsSync(stateFile)) {
  console.log(`browser-check: nothing set up in ${dir}`);
  process.exit(0);
}

const { pids } = JSON.parse(readFileSync(stateFile, 'utf8'));
for (const pid of pids) {
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      // Started detached: the process group, Chrome's helpers included.
      process.kill(-pid, 'SIGTERM');
    }
  } catch {
    // Gone already.
  }
}

// Chrome lets go of its profile a moment after it is stopped.
const remove = (target) => rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
if (args.includes('--clean')) {
  remove(dir);
  console.log(`browser-check: stopped; ${dir} deleted`);
} else {
  for (const part of ['data', 'profile', 'state.json', 'ready', 'failed']) {
    remove(path.join(dir, part));
  }
  console.log(`browser-check: stopped; the data and the profile deleted, the shots and logs kept in ${dir}`);
}
