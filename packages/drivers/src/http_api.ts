import {
    describeValue,
    filledJson,
    filledText,
    isSentValue,
    jsonToCheck,
    kindOfValue,
    takesValue,
    VALUE_PLACEHOLDER,
    type Choice,
    type CommandInfo,
    type DataSource,
    type Driver,
    type FormPath,
    type Host,
    type HostResponse,
    type Reading,
    type SentValue,
    type SourceDescription,
    type SourceOptions,
    type TestResult,
} from '@tilez/driver-sdk';
import { allowedMethods, filledUrl, HTTP_METHODS, KEY_PLACEHOLDER, parseHeaders, placeholdersIn, placeholderTitle, urlProblem, type HttpHeader, type HttpMethod } from './http_api_request.ts';
import { namesIn, parsePath, pathChoices, shownValue, valueAtPath, WHOLE } from './json_path.ts';

// Any HTTP API (docs/specs/http-api-driver.md): the connection has the address, with placeholders
// that tiles fill in, and the headers; a tile takes one value of the answer.
//
// - A tile that shows a value asks with GET, again and again; POST and PUT are sent only by a tap,
//   once (HA-12). The editor sends nothing but that GET (HA-13).
// - A tap that sets a value sends it where the address or the body has `{value}` (HA-21).
// - Sources with the same address share one request (HA-15).
// - Redirects are followed here, to the same server only: the bridge would take the headers, tokens
//   included, to any other (HA-16).

declare const URL: new (url: string, base?: string) => { readonly href: string; readonly protocol: string; readonly hostname: string; readonly port: string; readonly pathname: string; readonly origin: string };

const TIMEOUT_MS = 15_000;
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
/** The editor's questions about one request share an answer for this long. */
const ANSWER_FRESH_MS = 10_000;
/** Sources asked for this recently are on a screen: a command reads them again (HA-14). */
const IN_USE_MS = 5 * 60_000;
const MAX_MESSAGE_LENGTH = 120;
/** Shorter texts are not taken out of messages: they would be found in any word. */
const MIN_SECRET_LENGTH = 4;
const HIDDEN = '•••';

const METHOD_LABELS: Readonly<Record<HttpMethod, string>> = { GET: 'GET', POST: 'POST', PUT: 'PUT' };
const SEND: CommandInfo = { name: 'send', label: 'Send the request' };
/** The same for a request with a place for a value (HA-21). */
const SEND_VALUE: CommandInfo = { ...SEND, argument: { kind: 'text', label: 'Value' } };

interface Answer {
    readonly value: unknown;
    readonly isJson: boolean;
    readonly at: number;
}

interface Sent {
    readonly method: HttpMethod;
    readonly url: string;
    readonly body?: string;
    readonly contentType?: string;
}

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

function isRecord(value: unknown) : value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (value: unknown) : string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

const isSending = (source: SourceOptions) : boolean => source.method !== undefined;

/** What a source fills the address's placeholders with. */
const valuesOf = (source: SourceOptions) : Record<string, unknown> => (isRecord(source.values) ? source.values : {});

const sendsBody = (source: SourceOptions) : boolean => source.method !== 'GET';

/** Whether a source's request has a place for the value a tap sets (HA-21). */
const setsValue = (source: SourceOptions) : boolean => Object.values(valuesOf(source)).some(takesValue) || (sendsBody(source) && takesValue(source.body));

/** `kitchen_temp` in words. */
const inWords = (name: string) : string => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();

export class HttpApiDriver implements Driver {
    #host!: Host;
    #url = '';
    #headers: readonly HttpHeader[] = [];
    #key: string | undefined;
    #methods: readonly HttpMethod[] = [];
    /** What no message may show (HA-17), longest first. */
    #secrets: readonly string[] = [];
    #sources: DataSource[] = [];
    /** The last answer of each address. */
    #answers = new Map<string, Answer>();
    #lastAsked = new Map<string, number>();

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        const url = text(config.url) ?? '';
        const problem = urlProblem(url);

        if (problem !== undefined) {
            throw new Error(problem);
        }

        this.#host = host;
        this.#url = url;
        this.#headers = typeof config.headers === 'string' ? parseHeaders(config.headers) : [];
        this.#key = text(config.key);
        this.#methods = allowedMethods(config);

        const values = this.#headers.flatMap(({ value }) => [value, value.replace(/^\S+\s+/, '')]);

        this.#secrets = [...values, ...(this.#key === undefined ? [] : [this.#key, encodeURIComponent(this.#key)])].filter((secret) => secret.length >= MIN_SECRET_LENGTH).sort((one, other) => other.length - one.length);
    }

    register(source: DataSource) : void {
        this.#sources.push(source);
    }

    async refresh(due: readonly DataSource[]) : Promise<void> {
        const byUrl = new Map<string, DataSource[]>();

        for (const source of due) {
            if (isSending(source)) {
                // It only sends: nothing to read, which is not a failure.
                this.#host.notify(source);
                continue;
            }

            try {
                const url = this.#readUrl(source);

                this.#lastAsked.set(source.id, Date.now());
                byUrl.set(url, [...(byUrl.get(url) ?? []), source]);
            } catch (error) {
                this.#host.fail(source, messageOf(error));
            }
        }

        await Promise.all([...byUrl].map(([url, sources]) => this.#readFor(url, sources)));
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        if (isSending(source)) {
            return [];
        }

        const answer = this.#answers.get(this.#readUrl(source));
        const value = answer ? this.#valueOf(source, answer) : undefined;

        return value === undefined || value === null ? null : [{ value }];
    }

    async command(name: string, arg?: unknown, source?: DataSource) : Promise<boolean> {
        if (name !== SEND.name || !source) {
            return false;
        }

        const value = isSentValue(arg) && arg !== '' ? arg : undefined;

        if (value === undefined && setsValue(source)) {
            throw new Error(`there is no value to put at ${VALUE_PLACEHOLDER}`);
        }

        await this.#request(this.#sentBy(source, value));

        const isInUse = (other: DataSource) : boolean => Date.now() - (this.#lastAsked.get(other.id) ?? 0) < IN_USE_MS;

        void this.refresh(this.#sources.filter((other) => !isSending(other) && isInUse(other)));

        return true;
    }

    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        if (parameter === 'method') {
            return this.#methods.map((method) => ({ value: method, label: METHOD_LABELS[method] }));
        }
        if (parameter !== 'path') {
            return [];
        }

        const { value } = await this.#recent(this.#readUrl(chosen));
        const whole = shownValue(value);
        const gives = kindOfValue(whole);

        return [...pathChoices(value), { value: WHOLE, label: 'The whole answer', detail: describeValue(whole), ...(gives ? { gives } : {}) }];
    }

    /** A field per placeholder of the connection's address (HA-7). */
    async describeForm(path: FormPath) : Promise<Record<string, unknown>> {
        const names = path.at(-1) === 'values' ? this.#placeholders() : [];

        return { type: 'object', properties: Object.fromEntries(names.map((name) => [name, { type: 'string', title: placeholderTitle(name) }])), required: names };
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        if (isSending(options)) {
            const sent = this.#sentBy(options);

            // Short: a new tile is named after it.
            const place = this.#shownPath(sent.url).split('/').filter((part) => part !== '').slice(-2).join('/').replaceAll(encodeURIComponent(VALUE_PLACEHOLDER), VALUE_PLACEHOLDER);

            return { label: `${sent.method} ${place === '' ? '/' : place}`, commands: [setsValue(options) ? SEND_VALUE : SEND] };
        }

        const answer = await this.#recent(this.#readUrl(options));
        const gives = kindOfValue(this.#valueOf(options, answer));

        return { ...(gives ? { gives } : {}), label: this.#labelOf(options), commands: [] };
    }

    /** Asks the address itself where it can; else only whether the server answers (HA-6). */
    async test() : Promise<TestResult> {
        try {
            if (this.#methods.includes('GET') && this.#placeholders().length === 0) {
                const { value, isJson } = await this.#ask(this.#readUrl({}));

                if (!isJson) {
                    return { ok: true, detail: `Answered with text: ${this.#masked(describeValue(value))}` };
                }

                const count = pathChoices(value).length;

                return { ok: true, detail: `Answered with JSON${count === 0 ? '' : `: ${count === 1 ? 'one value' : `${count} values`}`}.` };
            }

            // Any answer will do, and it needs no credentials.
            await this.#host.fetch(`${new URL(this.#url.replace(/[{}]/g, '')).origin}/`, { timeoutMs: TIMEOUT_MS, redirect: 'manual' });

            return { ok: true, detail: 'The server answers. The address, headers and key were not tried: a tile shows whether they are right.' };
        } catch (error) {
            return { ok: false, reason: this.#masked(messageOf(error)) };
        }
    }

    async dispose() : Promise<void> {
        this.#sources = [];
        this.#answers.clear();
    }

    // ---- Requests ---------------------------------------------------------------------------------

    /** The placeholders tiles fill in. */
    #placeholders() : string[] {
        return placeholdersIn(this.#url).filter((name) => name !== KEY_PLACEHOLDER);
    }

    /** A source's address; with a value to send, in place of `{value}`. */
    #urlFor(source: SourceOptions, value?: SentValue) : string {
        const filled = Object.entries(valuesOf(source)).map(([name, each]) => [name, value !== undefined && typeof each === 'string' ? filledText(each, value) : each] as const);

        return filledUrl(this.#url, { ...Object.fromEntries(filled), [KEY_PLACEHOLDER]: this.#key });
    }

    #readUrl(source: SourceOptions) : string {
        if (!this.#methods.includes('GET')) {
            throw new Error("the connection does not allow GET, so it can't show values");
        }

        return this.#urlFor(source);
    }

    /** The request a source sends, checked before anything goes out; without a value, `{value}` stays in it, to describe it. */
    #sentBy(source: SourceOptions, value?: SentValue) : Sent {
        const method = HTTP_METHODS.find((each) => each === source.method);

        if (method === undefined || !this.#methods.includes(method)) {
            throw new Error(`the connection does not allow ${String(source.method)}`);
        }

        const url = this.#urlFor(source, value);
        const template = typeof source.body === 'string' ? source.body : '';

        if (!sendsBody(source) || template.trim() === '') {
            return { method, url };
        }
        if (source.bodyType === 'text') {
            return { method, url, body: value === undefined ? template : filledText(template, value), contentType: 'text/plain; charset=utf-8' };
        }

        const body = value === undefined ? template : filledJson(template, value);

        try {
            JSON.parse(jsonToCheck(template));
        } catch {
            throw new Error('the body is not valid JSON');
        }

        return { method, url, body, contentType: 'application/json' };
    }

    /** Sends a request, following redirects on its own server. Throws for any answer but a 2xx, in words. */
    async #request(sent: Sent) : Promise<HostResponse> {
        try {
            let { method, body } = sent;
            let url = sent.url;

            for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
                const response = await this.#host.fetch(url, { method, headers: this.#headersFor(body === undefined ? undefined : sent.contentType), ...(body === undefined ? {} : { body }), timeoutMs: TIMEOUT_MS, redirect: 'manual' });
                const location = response.status >= 300 && response.status < 400 ? response.headers.location : undefined;

                if (location === undefined) {
                    if (!response.ok) {
                        throw new Error(await this.#refusal(response, url));
                    }

                    return response;
                }

                url = this.#redirected(url, location);

                // "See other": the request was taken, and its outcome is elsewhere.
                if (method !== 'GET' && (response.status === 302 || response.status === 303)) {
                    method = 'GET';
                    body = undefined;
                }
            }

            throw new Error(`the server sent the request on more than ${MAX_REDIRECTS} times`);
        } catch (error) {
            throw new Error(this.#masked(messageOf(error)), { cause: error });
        }
    }

    #headersFor(contentType: string | undefined) : Record<string, string> {
        const own = Object.fromEntries(this.#headers.map(({ name, value }) => [name, value]));
        const has = (name: string) : boolean => this.#headers.some((header) => header.name.toLowerCase() === name);

        return {
            ...(has('accept') ? {} : { Accept: 'application/json, */*;q=0.5' }),
            ...(contentType === undefined || has('content-type') ? {} : { 'Content-Type': contentType }),
            ...own,
        };
    }

    /** Where a redirect goes, when that is the same server: the headers must not go to another. */
    #redirected(from: string, location: string) : string {
        const before = new URL(from);
        const after = new URL(location, from);
        const isSecured = before.protocol === 'http:' && after.protocol === 'https:' && before.port === '' && after.port === '';
        const isSame = after.hostname === before.hostname && (isSecured || (after.protocol === before.protocol && after.port === before.port));

        if (!isSame) {
            throw new Error(`the server sent the request on to ${after.origin}, another server: use that address in the connection if you trust it`);
        }

        return after.href;
    }

    async #refusal(response: HostResponse, url: string) : Promise<string> {
        const { status } = response;

        if (status === 401 || status === 403) {
            return `the server answered ${status}: check the connection's headers and key`;
        }
        if (status === 404) {
            return `the server answered 404: there is nothing at ${this.#shownPath(url)}`;
        }

        // What a server says of it, where it says so in a field of its own.
        let said: unknown;

        try {
            const answer: unknown = JSON.parse(await response.text());

            said = isRecord(answer) ? (answer.message ?? answer.error) : undefined;
        } catch {
            // Not JSON: a page, which says nothing in a few words.
        }

        return `the server answered ${status}${typeof said === 'string' && said !== '' ? `: ${said.slice(0, MAX_MESSAGE_LENGTH)}` : ''}`;
    }

    async #ask(url: string) : Promise<Answer> {
        const response = await this.#request({ method: 'GET', url });
        const bytes = await response.bytes();

        if (bytes.length > MAX_ANSWER_BYTES) {
            throw new Error('the answer is larger than 2 MB');
        }

        const body = (await response.text()).trim();
        let answer: Answer;

        try {
            answer = { value: JSON.parse(body) as unknown, isJson: true, at: Date.now() };
        } catch {
            answer = { value: body, isJson: false, at: Date.now() };
        }

        this.#answers.set(url, answer);

        return answer;
    }

    /** An answer of a moment ago, or a new one: the editor asks several things about one request. */
    async #recent(url: string) : Promise<Answer> {
        const answer = this.#answers.get(url);

        return answer && Date.now() - answer.at < ANSWER_FRESH_MS ? answer : this.#ask(url);
    }

    async #readFor(url: string, sources: readonly DataSource[]) : Promise<void> {
        let answer: Answer;

        try {
            answer = await this.#ask(url);
        } catch (error) {
            for (const source of sources) {
                this.#host.fail(source, messageOf(error));
            }

            return;
        }

        for (const source of sources) {
            try {
                this.#valueOf(source, answer);
                this.#host.notify(source);
            } catch (error) {
                this.#host.fail(source, messageOf(error));
            }
        }
    }

    // ---- The answer -------------------------------------------------------------------------------

    /** The value a source takes from an answer. Throws, saying why, when there is none. */
    #valueOf(source: SourceOptions, answer: Answer) : unknown {
        const path = text(source.path) ?? WHOLE;
        const parsed = parsePath(path);

        if (!parsed.ok) {
            throw new Error(parsed.reason);
        }

        const value = valueAtPath(answer.value, parsed.steps);

        if (value === undefined) {
            throw new Error(answer.isJson ? `the answer has no ${path}` : `the answer is text, not JSON: it has no ${path}`);
        }
        if (value === null) {
            throw new Error(`${path} has no value now`);
        }

        return shownValue(value);
    }

    /** What a source reads, in words: the last two of its placeholders and its path's names. */
    #labelOf(source: SourceOptions) : string {
        const values = valuesOf(source);
        const parsed = parsePath(text(source.path) ?? WHOLE);
        const names = [...this.#placeholders().map((name) => String(values[name] ?? '')), ...(parsed.ok ? namesIn(parsed.steps) : [])].filter((name) => name !== '');
        const words = names.slice(-2).map(inWords).join(' ');

        return words === '' ? 'The whole answer' : words.charAt(0).toUpperCase() + words.slice(1);
    }

    /** An address's path, without what may hold a key. */
    #shownPath(url: string) : string {
        return this.#masked(new URL(url).pathname);
    }

    #masked(message: string) : string {
        return this.#secrets.reduce((shown, secret) => shown.replaceAll(secret, HIDDEN), message);
    }
}
