// The pairing page and the admin's sign-in page, served by the service itself (not the app): a
// browser that is not paired gets nothing of the app. Nothing a browser sent is put into the HTML;
// the pages fill in names with textContent.

const STYLE = `
  :root { color-scheme: dark; --bg: #000; --panel: #1b1b1f; --text: #e8e8ec; --muted: #9a9aa5; --accent: #4f8ff7; --danger: #e5484d; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
  main { max-width: 32rem; margin: 0 auto; padding: 2rem 1rem; }
  h1 { font-size: 1.5rem; margin: 0 0 1rem; }
  p { color: var(--muted); }
  label { display: block; margin: 1rem 0 0.25rem; }
  input { box-sizing: border-box; width: 100%; padding: 0.6rem; font: inherit; background: var(--panel); color: var(--text); border: 1px solid #333; border-radius: 6px; }
  #code { font: 1.5rem ui-monospace, monospace; letter-spacing: 0.1em; text-transform: uppercase; }
  button { margin-top: 1rem; padding: 0.6rem 1.2rem; font: inherit; background: var(--accent); color: #fff; border: 0; border-radius: 6px; cursor: pointer; }
  .error { color: var(--danger); min-height: 1.5em; }
  a { color: var(--accent); }
`;

/**
 * The browser's name, as "Chrome on Windows", put in the field `#name` and in `browserName`, as
 * browser_name.ts makes it; an iPad's Safari, which presents itself as a Mac, told by its touch points.
 */
const BROWSER_NAME_SCRIPT = `
const ua = navigator.userAgent;
const browser = /Edg\\//.test(ua) ? 'Edge' : /Firefox\\//.test(ua) ? 'Firefox' : /Chrome\\//.test(ua) ? 'Chrome' : /Safari\\//.test(ua) ? 'Safari' : 'Browser';
const system = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? (navigator.maxTouchPoints > 1 ? 'iPad' : 'Mac') : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
const browserName = system ? browser + ' on ' + system : browser;
`;

/** Sends the form's fields to `endpoint`; on success, back to the page asked for (a path of this server only), else the start. */
const submitScript = (endpoint: string, fields: string, failed: string) : string => `
document.getElementById('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = document.getElementById('error');
  error.textContent = '';
  try {
    const response = await fetch('${endpoint}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(${fields}),
    });
    if (response.ok) {
      const next = new URLSearchParams(location.search).get('next');
      location.replace(next && next.charCodeAt(0) === 47 && next.charCodeAt(1) !== 47 && next.charCodeAt(1) !== 92 ? next : '/');
      return;
    }
    const answer = await response.json().catch(() => ({}));
    error.textContent = answer.error || ${JSON.stringify(failed)};
  } catch (failure) {
    error.textContent = "The hub didn't answer. Check that you're on your home network, and try again.";
  }
});
`;

function page(title: string, body: string, script: string) : string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
<script>
${script}
</script>
</body>
</html>
`;
}

/** The way to the admin's sign-in, on a hub with an admin password (docs/specs/hub-pairing.md HP-3). */
const ADMIN_LINK = `<p>The admin of this Tilez Hub? <a id="admin" href="/signin">Sign in with the admin password</a>.</p>
<script>
// The page asked for goes along.
document.getElementById('admin').search = location.search;
</script>`;

/**
 * The page a visitor sees where the hub asks for its PIN (HP-7) or a temporary code: what the
 * visitor needs, in the visitor's words (hub-usability.md HB-17, HB-25). Making a code is the
 * admin's, on the admin page or the command line (the README).
 */
export function pairPage(way: 'pin' | 'code', hasAdminPassword: boolean) : string {
    const isPin = way === 'pin';
    const intro = isPin
        ? 'You need this hub\'s PIN, or a one-time code. Ask whoever runs it.'
        : 'You need a code to join. Ask whoever runs this hub for one.';

    return page(
        'Join – Tilez Hub',
        `<h1>Join this Tilez Hub</h1>
<p>${intro}</p>
<form id="form">
  <label for="code">${isPin ? 'PIN' : 'Code'}</label>
  <input id="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="${isPin ? '123456' : 'XXXX-XXXX'}"${isPin ? ' inputmode="numeric"' : ''} required>
  <label for="name">Name of this browser</label>
  <input id="name" maxlength="60" required>
  <button type="submit">Join</button>
  <p class="error" id="error"></p>
</form>
${hasAdminPassword ? ADMIN_LINK : ''}`,
        `${BROWSER_NAME_SCRIPT}
document.getElementById('name').value = browserName;
${submitScript('/api/pair', "{ code: document.getElementById('code').value, name: document.getElementById('name').value }", 'Joining didn\'t work. Try again.')}`,
    );
}

/** The admin's sign-in (HP-3): the admin password signs this browser in to the admin page, and pairs it. */
export const ADMIN_SIGN_IN_PAGE = page(
    'Sign in – Tilez Hub',
    `<h1>Sign in as the admin</h1>
<p>Sign in to manage this hub from this browser. You stay signed in for 30 days.</p>
<form id="form">
  <label for="password">Admin password</label>
  <input id="password" type="password" autocomplete="current-password" required>
  <button type="submit">Sign in</button>
  <p class="error" id="error"></p>
</form>`,
    `${BROWSER_NAME_SCRIPT}
${submitScript('/api/admin/signin', "{ password: document.getElementById('password').value, name: browserName }", 'Signing in didn\'t work. Try again.')}`,
);
