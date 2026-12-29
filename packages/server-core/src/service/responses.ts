import type { FastifyReply, FastifyRequest } from 'fastify';

// Small answers the modules share, and their bodies, which come as text (http_service.ts); each
// route's body limit is Fastify's (413 above it).

export function sendJson(reply: FastifyReply, status: number, value: unknown, headers: Record<string, string | string[]> = {}) : void {
    reply.code(status).headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }).send(JSON.stringify(value));
}

export function sendHtml(reply: FastifyReply, html: string) : void {
    reply.code(200).headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).send(html);
}

/** A redirect that is not cached. */
export function redirect(reply: FastifyReply, location: string) : void {
    reply.redirect(location, 302);
}

/** The body as text; empty without one. */
export function readText(request: FastifyRequest) : string {
    return typeof request.body === 'string' ? request.body : '';
}

/** The JSON body of a request; undefined when it is not JSON. */
export function readJson(request: FastifyRequest) : unknown {
    try {
        return JSON.parse(readText(request));
    } catch {
        return undefined;
    }
}
