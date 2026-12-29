// Holds the browser check's page (README.md): one DevTools session that keeps the page a computer
// without touch and with the focus (both last only as long as the session), writes the page's
// errors to errors.log, opens the app and chooses the dashboard on its first start, then runs the
// steps that step.mjs hands it, in the same session. Started by start.mjs.
//
// Usage: node scripts/browser-check/session.mjs <check folder>
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectPage, find } from './cdp.mjs';

const dir = process.argv[2];
const state = JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8'));
const errorsFile = path.join(dir, 'errors.log');
const hubFile = path.join(dir, 'hub.log');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// On a computer with a touchscreen, Chakra and zag behave as on a tablet, which hides a bug that only
// a computer without one shows (2026-10-17). A check is a computer without touch unless it says
// otherwise.
const NON_TOUCH = "Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 0 });";

const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

const page = await connectPage(state.ports.devtools);

/** What a step gets besides the page: the check's folder, its logs, and the dashboard as the server keeps it. */
const check = {
  dir,
  sleep,
  /** Saves a screenshot as shots/<name>.png; gives its path. */
  shot: (name) => page.screenshot(path.join(dir, 'shots', `${name}.png`)),
  /** The hub stand-in's requests, a line each ("… GET /apps/api/1/devices/7/push/2"). */
  hubLog: () => lines(hubFile),
  /** The page's console errors and exceptions so far. */
  errors: () => lines(errorsFile),
  /** The dashboard file the server keeps, as JSON (what Save wrote). */
  dashboard: () => JSON.parse(readFileSync(path.join(dir, 'data', 'dashboards', `${state.dashboard}.json`), 'utf8')),
  /** The name of the screen shown (the menu's current button). */
  screen: () => page.evaluate(`[...document.querySelectorAll('[aria-current=page]')].map((element) => element.getAttribute('aria-label') || element.innerText.trim())[0]`),
};

try {
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  page.onEvent(({ method, params }) => {
    const at = new Date().toISOString();
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      appendFileSync(errorsFile, `${at} console.error: ${params.args.map((arg) => arg.value ?? arg.description ?? '').join(' ')}\n`);
    } else if (method === 'Runtime.exceptionThrown') {
      appendFileSync(errorsFile, `${at} exception: ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}\n`);
    } else if (method === 'Log.entryAdded' && params.entry.level === 'error') {
      appendFileSync(errorsFile, `${at} log: ${params.entry.text} ${params.entry.url ?? ''}\n`);
    }
  });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (!state.touch) {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: NON_TOUCH });
  }
  await page.resize(state.size.width, state.size.height, false, state.scale ?? 1);
  await page.send('Page.navigate', { url: state.url });

  // The first start lists the server's dashboards (FirstStartPage): choose the check's, unless the
  // check is of the first start itself (--first-start). A click
  // while the page still connects to the server does nothing, so the row is clicked again while it
  // is there, until the tiles show.
  const row = find.text(state.dashboard);
  const end = Date.now() + 60_000;
  if (state.firstStart) {
    // Its rows are drawn before the page acts on them: a click at once can be lost.
    await page.waitFor(row, { timeout: 60_000, what: 'the first start' });
    await sleep(2000);
  }
  let clicked = 0;
  while (!state.firstStart && !(await page.evaluate(`!!document.querySelector('[data-tile]')`))) {
    if (Date.now() > end) {
      // What the first start says, where it says why (a dashboard that is not valid).
      const said = await page.evaluate(`document.body.innerText.split('\n').filter((line) => /not valid|^- /.test(line)).join(' ')`).catch(() => '');
      throw new Error(`the dashboard "${state.dashboard}" did not show within 60 s${said ? `: ${said}` : ''}`);
    }
    if (Date.now() - clicked > 4_000 && (await page.evaluate(`!!(${row})`))) {
      await page.click(row, { wait: 0 });
      clicked = Date.now();
    }
    await sleep(300);
  }
  writeFileSync(path.join(dir, 'ready'), new Date().toISOString());
} catch (error) {
  writeFileSync(path.join(dir, 'failed'), error instanceof Error ? error.message : String(error));
  process.exit(1);
}

http
  .createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
    }
    try {
      // A fresh import each time, so that a steps file can be changed and run again.
      const steps = await import(`${pathToFileURL(body.trim()).href}?${Date.now()}`);
      const result = await steps.default({ page, find, check });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(result ?? null, null, 2));
    } catch (error) {
      response.writeHead(500, { 'content-type': 'text/plain' });
      response.end(error instanceof Error ? (error.stack ?? error.message) : String(error));
    }
  })
  .listen(state.ports.session, '127.0.0.1');
