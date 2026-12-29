// Makes the app's icons and splash images for every platform from the logo, apps/app/public/
// app-icon-new.svg: four green quadrants, with a house in the white between them. Run it after
// changing the logo; what it writes is committed, so builds need nothing of this. The logo is not under
// the code's license: BRANDING.md in the public repository lists its files, so a new one goes there too.
//
// Usage: node scripts/make-app-icons.mjs   (CHROME=<path> if Chrome is not where it usually is)
//
// The logo is drawn on nothing; its gaps are meant to be white, and every icon puts it on white, as
// a full square: iOS and Play round its corners, and Android's launchers cut it to their shape (a
// circle, mostly), which takes off the logo's corners rather than shrinking it to fit inside. On the
// app's own pages and its splash, the logo sits in a thin white border instead.
//
// PNGs are drawn by headless Chrome (no image library); Android's icons are vector drawables made
// from the logo's paths. Writes:
//   apps/app/public: app-icon.svg (the logo in a white border: the favicon, the app's pages, the splash), app-icon-180.png
//     (apple-touch-icon), app-icon-512.png (Electron's window, the dock; the Play listing's icon by way of make-store-art.mjs)
//   apps/ios/Casa/Assets.xcassets: AppIcon (1024 px), Splash (@2x, @3x: the icon and "Tilez"), LaunchBackground
//   apps/android/app/src/main/res: the adaptive icon (white, the quadrants)
//   apps/electron/build/icon-mac.png: the Mac's icon (1024 px, Apple's shape), for the desktop installer
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = join(root, 'apps', 'app', 'public');
const logoSvg = readFileSync(join(publicDir, 'app-icon-new.svg'), 'utf8');
const font = pathToFileURL(join(root, 'apps', 'app', 'src', 'assets', 'fonts', 'TitilliumWeb-Regular.ttf')).href;

/** The splash image, in points: the icon, its corners rounded, above "Tilez", as the page's own splash shows them. */
const SPLASH = { width: 240, height: 300, icon: 176, radius: 40, text: 46 };

function fail(message) {
    console.error(`make-app-icons: ${message}`);
    process.exit(1);
}

/** The logo's side, in its own units (its viewBox). */
const LOGO = Number(logoSvg.match(/viewBox="0 0 (\d+) \1"/)?.[1]);
/** Its shapes, as [d, '#RRGGBB']. Only M, L and Z, as the bleed on Android needs (below). */
const shapes = [...logoSvg.matchAll(/<path d="([^"]+)" style="fill:rgb\((\d+),(\d+),(\d+)\);"\/>/g)].map(([, d, ...rgb]) => [
    d,
    `#${rgb.map((c) => Number(c).toString(16).padStart(2, '0')).join('').toUpperCase()}`,
]);
if (!LOGO || shapes.length === 0) {
    fail('app-icon-new.svg: expected a square viewBox="0 0 n n" and <path d="…" style="fill:rgb(r,g,b);"/>');
}
if (shapes.some(([d]) => /[^MLZ\d.,\s-]/.test(d))) {
    fail('app-icon-new.svg: a path with more than M, L and Z');
}

function findChrome() {
    const candidates = [
        process.env.CHROME,
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
    ];
    const found = candidates.find((candidate) => candidate && existsSync(candidate));
    if (!found) {
        fail('Chrome not found; set CHROME to its executable');
    }

    return found;
}

const chrome = findChrome();
const work = mkdtempSync(join(os.tmpdir(), 'casa-icons-'));

/** Draws this HTML at width × height pixels, on a transparent background, into a PNG file. */
function render(html, width, height, file) {
    const page = join(work, 'page.html');
    writeFileSync(page, `<!doctype html><html><head><style>html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:transparent}</style></head><body>${html}</body></html>`);
    mkdirSync(dirname(file), { recursive: true });
    const result = spawnSync(chrome, [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        '--default-background-color=00000000',
        `--user-data-dir=${join(work, 'profile')}`,
        `--window-size=${width},${height}`,
        `--screenshot=${file}`,
        pathToFileURL(page).href,
    ], { stdio: 'pipe' });
    if (!existsSync(file)) {
        fail(`Chrome drew nothing for ${file}: ${result.stderr?.toString().slice(0, 500)}`);
    }
    console.log(`wrote ${file.slice(root.length + 1)}`);
}

const write = (file, text) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    console.log(`wrote ${file.slice(root.length + 1)}`);
};

const sized = (svg, size) => svg.replace(/width="\d+" height="\d+"/, `width="${size}" height="${size}"`);

/** The shape with what lies on the logo's edge (0 or LOGO) moved `by` further out, so that it runs on past the edge. */
const bled = (d, by) => d.replace(/-?[\d.]+/g, (n) => {
    const value = Number(n);

    return String(value === 0 ? -by : value === LOGO ? LOGO + by : value);
});

/** The logo's sides, each as the coordinate it lies on and which of a point's coordinates runs along it. */
const SIDES = [
    { name: 'top', fixed: 1, value: 0 },
    { name: 'bottom', fixed: 1, value: LOGO },
    { name: 'left', fixed: 0, value: 0 },
    { name: 'right', fixed: 0, value: LOGO },
];

/** Where a side of the logo has no shape on it: the white lines that reach the edge, as [from, to]. */
function edgeGaps(side) {
    const covered = [];
    for (const [d] of shapes) {
        const points = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(([, x, y]) => [Number(x), Number(y)]);
        for (const [index, point] of points.entries()) {
            const next = points[(index + 1) % points.length];
            if (point[side.fixed] === side.value && next[side.fixed] === side.value) {
                const along = 1 - side.fixed;
                covered.push([Math.min(point[along], next[along]), Math.max(point[along], next[along])]);
            }
        }
    }

    const gaps = [];
    let reached = 0;
    for (const [from, to] of covered.sort((a, b) => a[0] - b[0])) {
        if (from > reached) {
            gaps.push([reached, from]);
        }
        reached = Math.max(reached, to);
    }
    if (reached < LOGO) {
        gaps.push([reached, LOGO]);
    }

    return gaps;
}

// The icon: the logo on white, a full square. Its outer edge has nothing under the green: where the
// edge falls between pixels (a page drawing it at 56 px), browsers that smooth each shape on its own
// let white under green show through as a light rim. So the white is inset, but for the white lines
// that reach the edge, and the quadrants run a little past the edge.
const INSET = 2;
const whites = [
    `<rect x="${INSET}" y="${INSET}" width="${LOGO - 2 * INSET}" height="${LOGO - 2 * INSET}" fill="#FFFFFF"/>`,
    ...SIDES.flatMap((side) => edgeGaps(side).map(([from, to]) => {
        // A little wider than the line, so that its sides lie under green as inside the logo.
        const start = Math.max(0, from - 1);
        const length = Math.min(LOGO, to + 1) - start;
        const depth = INSET + 1;
        const across = side.value === 0 ? 0 : LOGO - depth;

        return side.fixed === 1
            ? `<rect x="${start}" y="${across}" width="${length}" height="${depth}" fill="#FFFFFF"/>`
            : `<rect x="${across}" y="${start}" width="${depth}" height="${length}" fill="#FFFFFF"/>`;
    })),
];
const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${LOGO} ${LOGO}" width="1024" height="1024">
<!-- Tilez's app icon: the logo (app-icon-new.svg) on white. Written by scripts/make-app-icons.mjs. -->
${whites.map((white) => `  ${white}`).join('\n')}
${shapes.map(([d, fill]) => `  <path d="${bled(d, 2)}" fill="${fill}"/>`).join('\n')}
</svg>
`;
// The pages' icon (app-icon.svg: the favicon, the app's own pages, the splash): the logo inside a
// white border of BORDER units, 2 px where a page shows it at 56 px (the owner, 2026-11-04). Its
// corners are rounded here, as the pages round them (12 px at 56 px), and the logo inside follows
// them, so that the border is as wide at the corners. Only white is at its edge, so no rim; the home
// screens' and stores' icons stay edge to edge (above).
const BORDER = 4;
const SIDE = LOGO + 2 * BORDER;
const RADIUS = 28;
/** The logo in its white border, the border's outer corners rounded by `radius` units and the logo's by `radius - BORDER`, so that they are concentric. */
const borderedIconSvg = (radius) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-BORDER} ${-BORDER} ${SIDE} ${SIDE}" width="1024" height="1024">
<!-- Tilez's icon on its pages: the logo (app-icon-new.svg) in a white border. Written by scripts/make-app-icons.mjs. -->
  <defs><clipPath id="logo"><rect width="${LOGO}" height="${LOGO}" rx="${radius - BORDER}"/></clipPath></defs>
  <rect x="${-BORDER}" y="${-BORDER}" width="${SIDE}" height="${SIDE}" rx="${radius}" fill="#FFFFFF"/>
  <g clip-path="url(#logo)">
${shapes.map(([d, fill]) => `    <path d="${d}" fill="${fill}"/>`).join('\n')}
  </g>
</svg>
`;
const pageIconSvg = borderedIconSvg(RADIUS);
write(join(publicDir, 'app-icon.svg'), pageIconSvg);

function splashHtml(scale) {
    const { width, height, icon, radius, text } = SPLASH;

    return `<style>@font-face{font-family:T;src:url('${font}')}svg{display:block}</style>
<div style="width:${width * scale}px;height:${height * scale}px;display:flex;flex-direction:column;align-items:center;justify-content:center">
  <div style="width:${icon * scale}px;height:${icon * scale}px;border-radius:${radius * scale}px;overflow:hidden">${sized(pageIconSvg, icon * scale)}</div>
  <div style="font:${text * scale}px T,sans-serif;letter-spacing:${0.3 * text * scale}px;padding-left:${0.3 * text * scale}px;color:#f4f4f5">Tilez</div>
</div>`;
}

// The web app (and Electron, which loads it).
for (const size of [180, 512]) {
    render(sized(iconSvg, size), size, size, join(publicDir, `app-icon-${size}.png`));
}

// iOS: the asset catalog. The app icon is one 1024 px image; the launch screen shows Splash on
// LaunchBackground (Info.plist UILaunchScreen).
const assets = join(root, 'apps', 'ios', 'Casa', 'Assets.xcassets');
const json = (file, value) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const INFO = { author: 'xcode', version: 1 };
json(join(assets, 'Contents.json'), { info: INFO });
render(sized(iconSvg, 1024), 1024, 1024, join(assets, 'AppIcon.appiconset', 'app-icon-1024.png'));
json(join(assets, 'AppIcon.appiconset', 'Contents.json'), {
    images: [{ filename: 'app-icon-1024.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }],
    info: INFO,
});
for (const scale of [2, 3]) {
    render(splashHtml(scale), SPLASH.width * scale, SPLASH.height * scale, join(assets, 'Splash.imageset', `splash@${scale}x.png`));
}
json(join(assets, 'Splash.imageset', 'Contents.json'), {
    images: [
        { idiom: 'universal', scale: '1x' },
        { filename: 'splash@2x.png', idiom: 'universal', scale: '2x' },
        { filename: 'splash@3x.png', idiom: 'universal', scale: '3x' },
    ],
    info: INFO,
});
json(join(assets, 'LaunchBackground.colorset', 'Contents.json'), {
    colors: [{ color: { 'color-space': 'srgb', components: { red: '0.000', green: '0.000', blue: '0.000', alpha: '1.000' } }, idiom: 'universal' }],
    info: INFO,
});

// Android: an adaptive icon, white behind the logo's quadrants as a vector drawable. The icon is
// 108 dp, of which launchers show the middle 72 dp, cut to their shape: the logo fills those 72 dp,
// so a circle takes its corners off. The 18 dp around them only show when a launcher moves or grows
// the foreground, so the quadrants run on into them: what lies on the logo's edge moves out to the
// drawable's.
const res = join(root, 'apps', 'android', 'app', 'src', 'main', 'res');
const LOGO_DP = 72;
const scale = LOGO_DP / LOGO;
const offset = (108 - LOGO_DP) / 2;
const bleed = offset / scale;
const vector = (comment) => `<?xml version="1.0" encoding="utf-8"?>
<!-- ${comment} Written by scripts/make-app-icons.mjs from apps/app/public/app-icon-new.svg. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group
        android:scaleX="${scale.toFixed(6)}"
        android:scaleY="${scale.toFixed(6)}"
        android:translateX="${offset.toFixed(4)}"
        android:translateY="${offset.toFixed(4)}">
${shapes.map(([d, fill]) => `        <path android:fillColor="${fill}" android:pathData="${bled(d, bleed)}" />`).join('\n')}
    </group>
</vector>
`;
write(join(res, 'drawable', 'ic_launcher_foreground.xml'), vector('The logo\'s quadrants, running on past its edge: the adaptive icon\'s foreground.'));
const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by scripts/make-app-icons.mjs. -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/app_icon_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`;
write(join(res, 'mipmap-anydpi', 'ic_launcher.xml'), adaptive);
write(join(res, 'mipmap-anydpi', 'ic_launcher_round.xml'), adaptive);

// The Mac's (the desktop installer, docs/specs/electron-installers.md EI-2): macOS shows an app's
// icon as it is, without a mask, so it is drawn in Apple's shape: the logo edge to edge, as on iOS,
// its corners rounded, 824 px on a 1024 px canvas, with room around it for its shadow.
// electron-builder makes the .icns from it. No white border (the owner, 2026-11-10): the Dock trims
// the corners to its own curve, which left a border narrower there, even when drawn even.
const MAC_ICON = 824;
const MAC_RADIUS = 185;
render(
    `<style>svg{display:block}</style>
<div style="width:1024px;height:1024px;display:flex;align-items:center;justify-content:center">
  <div style="width:${MAC_ICON}px;height:${MAC_ICON}px;border-radius:${MAC_RADIUS}px;overflow:hidden;box-shadow:0 10px 22px rgba(0,0,0,0.28)">${sized(iconSvg, MAC_ICON)}</div>
</div>`,
    1024,
    1024,
    join(root, 'apps', 'electron', 'build', 'icon-mac.png'),
);

rmSync(work, { recursive: true, force: true });
