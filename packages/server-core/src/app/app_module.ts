import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { RequestContext, ServiceModule } from '../service/http_service.ts';
import { redirect, sendJson } from '../service/responses.ts';

// The app bundle (apps/app/dist) for paired browsers, served the way the shells serve it.

// As in the shells (apps/electron/src/main.ts): driver and probe Workers under /sandbox/ get no
// network access, and scripts only from the app and from blob: URLs (an installed driver's module).
const SANDBOX_CSP = "default-src 'none'; script-src 'self' blob:";

const CONTENT_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8',
};

/**
 * The app's own pages in a browser (docs/specs/settings.md §4.7; the app's ui/route.ts): each is
 * index.html. Its files are named relative to it (the shells load it from their own root), so a
 * page at /dash/main-tablet gets `<base href="/">` to find them.
 */
const APP_PAGE = /^\/(?:(?:dash|settings|admin|account)(?:\/.*)?|diagnostics)?$/;

/** Vite names built files after their content (name-1a2b3c4d.js): they never change. */
const HASHED = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;

/**
 * `isPublic`: the bundle for every browser, not only paired ones: tilez-cloud with accounts, whose
 * pages are for browsers that are not paired (cloud-accounts.md). The bundle holds no data; the
 * dashboards stay behind pairing.
 */
export function createAppModule(webRoot: string, { isPublic = false }: { isPublic?: boolean } = {}) : ServiceModule {
    const root = path.resolve(webRoot);

    /** index.html, with the base its relative files are found from. */
    async function servePage({ reply }: RequestContext) : Promise<void> {
        const page = await readFile(path.join(root, 'index.html'), 'utf8').catch(() => undefined);
        if (page === undefined) {
            return sendJson(reply, 404, { error: 'not found' });
        }

        await reply.code(200).headers({ 'Content-Type': CONTENT_TYPES['.html']!, 'Cache-Control': 'private, no-cache' }).send(page.replace(/<head>/i, '<head><base href="/">'));
    }

    async function serve(context: RequestContext) : Promise<void> {
        const { reply, url } = context;
        const page = url.pathname.replace(/\/+$/, '') || '/';
        if (APP_PAGE.test(page)) {
            return servePage(context);
        }

        let relative: string;
        try {
            relative = decodeURIComponent(url.pathname);
        } catch {
            return sendJson(reply, 400, { error: 'bad path' });
        }

        const file = path.normalize(path.join(root, relative));
        // Nothing outside the bundle, and no hidden files.
        if (!file.startsWith(root + path.sep) || relative.split('/').some((part) => part.startsWith('.') && part !== '')) {
            return sendJson(reply, 404, { error: 'not found' });
        }

        const info = await stat(file).catch(() => undefined);
        if (!info?.isFile()) {
            return sendJson(reply, 404, { error: 'not found' });
        }

        const headers: Record<string, string> = {
            'Content-Type': CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
            'Content-Length': String(info.size),
            // Only for this browser: the bundle is served to paired browsers only.
            'Cache-Control': HASHED.test(file) ? 'private, max-age=31536000, immutable' : 'private, no-cache',
        };
        if (relative.startsWith('/sandbox/')) {
            headers['Content-Security-Policy'] = SANDBOX_CSP;
        }
        // HEAD as GET: Fastify's HEAD route sends the headers, Content-Length included, and no body.
        await reply.code(200).headers(headers).send(createReadStream(file));
    }

    return {
        name: 'app',
        routes: [
            // The admin page is a page of the app (docs/specs/server-admin.md, A-1, A-2), at /admin.
            { method: 'GET', path: '/', permission: isPublic ? 'public' : 'app', handle: serve },
        ],
    };
}
