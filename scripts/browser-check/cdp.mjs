// A Chrome page driven over its DevTools port with real input: mouse moves, presses and releases at
// an element's centre, and key events, never element.click() (browser checks, README.md). Finders
// are JavaScript expressions that give an element, so that they run in the page (`find` below).
import { writeFileSync } from 'node:fs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Connects to the first page of the browser on DevTools port `port`. */
export async function connectPage(port) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const target = targets.find((each) => each.type === 'page' && !each.url.startsWith('devtools://'));
  if (!target) {
    throw new Error(`no page on DevTools port ${port}`);
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => reject(new Error(`could not connect to DevTools port ${port}`)));
  });

  return new Page(socket);
}

const KEYS = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Tab: { code: 'Tab', keyCode: 9 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
};

export class Page {
  #socket;
  #nextId = 0;
  #calls = new Map();
  #listeners = new Set();

  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      const call = message.id === undefined ? undefined : this.#calls.get(message.id);
      if (call) {
        this.#calls.delete(message.id);
        call(message);
      } else if (message.method) {
        for (const listener of this.#listeners) {
          listener(message);
        }
      }
    });
  }

  /** A DevTools protocol call. */
  send(method, params = {}) {
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      this.#calls.set(id, (message) => (message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)));
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Every DevTools event, as `{ method, params }`. Returns a function that stops the listening. */
  onEvent(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The value of a JavaScript expression in the page (awaited); throws what the page throws. */
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`in the page: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    }
    return result.result.value;
  }

  /**
   * Waits until `expression` is truthy in the page, and gives its value; an element counts as true
   * (DevTools cannot hand an element back, so it would read as nothing).
   */
  async waitFor(expression, { timeout = 10_000, what = expression } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await this.evaluate(`(() => { const value = (${expression}); return value instanceof Node ? true : value; })()`).catch(() => undefined);
      if (value) {
        return value;
      }
      if (Date.now() > end) {
        throw new Error(`waited ${timeout} ms for ${what}`);
      }
      await sleep(100);
    }
  }

  /** The element's box in the window after scrolling it into view, or null where there is none. */
  box(finder) {
    return this.evaluate(`(() => {
      const element = ${finder};
      if (!element) return null;
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    })()`);
  }

  /** A real click (move, press, release) at the centre of the element; waits for it to be there first. */
  async click(finder, { wait = 300, timeout = 10_000 } = {}) {
    await this.waitFor(`!!(${finder})`, { timeout, what: finder });
    const box = await this.box(finder);
    await this.clickAt(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(wait);
  }

  /** A real click at a point of the window. */
  async clickAt(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    await sleep(30);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(40);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }

  /** Types text into what has the focus, a key event per character. */
  async type(text) {
    for (const character of text) {
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: character, text: character });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: character });
    }
  }

  /** A key by name: Enter, Escape, Backspace, Tab, ArrowUp, ArrowDown. */
  async press(key) {
    const known = KEYS[key];
    if (!known) {
      throw new Error(`press: no key "${key}"`);
    }
    const { code, keyCode, text } = known;
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, ...(text ? { text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
  }

  /** Selects all of the focused field's text, so that typing replaces it. */
  async selectAll() {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  }

  /** The window's size; `mobile` for a phone (touch-sized viewport, no scrollbars). */
  async resize(width, height, mobile = false, deviceScaleFactor = 1) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile });
  }

  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  /** Reloads and waits for the dashboard's tiles. */
  async reload() {
    await this.send('Page.reload');
    await sleep(500);
    await this.waitFor(`document.querySelector('[data-tile]')`, { timeout: 20_000, what: 'the dashboard after a reload' });
  }

  close() {
    this.#socket.close();
  }
}

const json = (value) => JSON.stringify(value);
const visible = 'element.getClientRects().length > 0';
/** The topmost open dialog, else the document: where a row's text is looked for, so that the same name behind a dialog is not taken. */
const SCOPE = `([...document.querySelectorAll('[role=dialog]')].filter((element) => ${visible}).at(-1) ?? document)`;

/** Finders: expressions that give an element, for `click`, `box` and `evaluate`. */
export const find = {
  /** A tile by its title. */
  tile: (label) => `document.querySelector(${json(`[data-tile-label=${json(label)}]`)})`,
  /** A visible element by its aria-label (the menu's buttons, a tile's toolbar, a field's input). */
  label: (name) => `[...document.querySelectorAll(${json(`[aria-label=${json(name)}]`)})].find((element) => ${visible})`,
  /**
   * The visible button, row or option whose text starts with `text` (its first line for a row with
   * a detail), in the topmost dialog when one is open.
   */
  text: (text) => `[...${SCOPE}.querySelectorAll('button, [role=button], [role=option], [role=menuitem], a, label')]
    .filter((element) => ${visible})
    .find((element) => element.innerText.trim().split('\\n')[0].trim() === ${json(text)} || element.innerText.trim().startsWith(${json(text)}))`,
  /** The topmost open dialog. */
  dialog: () => `[...document.querySelectorAll('[role=dialog]')].filter((element) => ${visible}).at(-1)`,
  /** Any CSS selector, the first visible match. */
  css: (selector) => `[...document.querySelectorAll(${json(selector)})].find((element) => ${visible})`,
};
