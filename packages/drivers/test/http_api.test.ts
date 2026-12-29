import { describe, expect, it } from 'vitest';
import type { HostFetchInit } from '@tilez/driver-sdk';
import type { RecordedResponse } from '@tilez/driver-sdk/testing';
import { checkDriverConfig } from '../src/config.ts';
import { HttpApiDriver } from '../src/http_api.ts';
import { fakeHost, source } from './support/fake_host.ts';

// The HTTP API driver (docs/specs/http-api-driver.md), against answers made up here.

const URL = 'https://my-api.test/v1/{location}/{room}';
const KITCHEN = { location: 'home', room: 'kitchen' };
const KITCHEN_URL = 'https://my-api.test/v1/home/kitchen';
const TOKEN = 'abc123secret';
const ANSWER = JSON.stringify({ current: { temperature: 21.4, humidity: '55' }, alarm: null });

type Answer = (url: string, init: HostFetchInit) => RecordedResponse;

async function started(config: Record<string, unknown> = {}, answer: Answer = () => ({ body: ANSWER })) {
    const full = { url: URL, headers: `Authorization: Bearer ${TOKEN}`, ...config };
    const sent: { url: string; init: HostFetchInit }[] = [];
    const fake = fakeHost('http-api', full, (url, init) => {
        sent.push({ url, init });

        return answer(url, init);
    });
    const driver = new HttpApiDriver();

    await driver.init(full, fake.host);

    return { driver, fake, sent, asked: () => sent.map(({ url, init }) => `${init.method ?? 'GET'} ${url}`) };
}

const redirect = (status: number, location: string) : RecordedResponse => ({ status, headers: { location }, body: '' });

describe('showing a value', () => {
    it('asks one address once for all its tiles, with the headers, and gives each its value (HA-15)', async () => {
        const { driver, fake, sent } = await started();
        const temperature = source('t', { values: KITCHEN, path: '$.current.temperature' });
        const humidity = source('h', { values: KITCHEN, path: '$.current.humidity' });

        await driver.refresh([temperature, humidity]);

        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ url: KITCHEN_URL, init: { method: 'GET', redirect: 'manual', headers: { Authorization: `Bearer ${TOKEN}` } } });
        expect(fake.notified).toEqual(['t', 'h']);
        expect(await driver.read(temperature)).toEqual([{ value: 21.4 }]);
        expect(await driver.read(humidity)).toEqual([{ value: 55 }]);
    });

    it('says what the answer does not have, for that tile only (HA-20)', async () => {
        const { driver, fake } = await started();

        await driver.refresh([source('a', { values: KITCHEN, path: '$.current.wind' }), source('b', { values: KITCHEN, path: '$.alarm' }), source('c', { values: KITCHEN, path: '$.current.temperature' })]);

        expect(fake.failed).toEqual(['a: the answer has no $.current.wind', 'b: $.alarm has no value now']);
        expect(fake.notified).toEqual(['c']);
    });

    it('reads an answer that is not JSON as text, a number as one', async () => {
        const { driver } = await started({}, () => ({ body: ' 12.5\n' }));
        const plain = await started({}, () => ({ body: 'open' }));
        const whole = source('w', { values: KITCHEN, path: '$' });

        await driver.refresh([whole]);
        await plain.driver.refresh([whole]);

        expect(await driver.read(whole)).toEqual([{ value: 12.5 }]);
        expect(await plain.driver.read(whole)).toEqual([{ value: 'open' }]);
    });

    it('keeps a placeholder\'s value in its place, and refuses . and .. (HA-8)', async () => {
        const { driver, fake, asked } = await started();

        await driver.refresh([source('a', { values: { location: 'a/b?c&d', room: 'my room' }, path: '$' })]);
        await driver.refresh([source('b', { values: { location: '..', room: 'x' }, path: '$' }), source('c', { values: { room: 'x' }, path: '$' })]);

        expect(asked()).toEqual(['GET https://my-api.test/v1/a%2Fb%3Fc%26d/my%20room']);
        expect(fake.failed).toEqual(["b: Location can't be ..", 'c: fill in Location first']);
    });

    it('fills in the connection\'s key, and never says it (HA-3, HA-17)', async () => {
        const { driver, fake, asked } = await started({ url: 'https://my-api.test/data?apikey={key}', key: 'topsecret' }, () => ({ status: 500, body: JSON.stringify({ message: `no topsecret, no ${TOKEN}` }) }));

        await driver.refresh([source('a', { path: '$' })]);

        expect(asked()).toEqual(['GET https://my-api.test/data?apikey=topsecret']);
        expect(fake.failed).toEqual(['a: the server answered 500: no •••, no •••']);
    });

    it.each([
        [401, "the server answered 401: check the connection's headers and key"],
        [404, 'the server answered 404: there is nothing at /v1/home/kitchen'],
        [503, 'the server answered 503'],
    ])('says what %i means', async (status, reason) => {
        const { driver, fake } = await started({}, () => ({ status, body: '<html>' }));

        await driver.refresh([source('a', { values: KITCHEN, path: '$' })]);

        expect(fake.failed).toEqual([`a: ${reason}`]);
    });

    it('refuses an answer larger than 2 MB (HA-19)', async () => {
        const { driver, fake } = await started({}, () => ({ body: `"${'x'.repeat(2 * 1024 * 1024)}"` }));

        await driver.refresh([source('a', { values: KITCHEN, path: '$' })]);

        expect(fake.failed).toEqual(['a: the answer is larger than 2 MB']);
    });
});

describe('redirects (HA-16)', () => {
    it('follows one on the same server, also to https', async () => {
        const { driver, asked } = await started({ url: 'http://my-api.test/data' }, (url) => (url === 'http://my-api.test/data' ? redirect(301, 'https://my-api.test/data/') : { body: ANSWER }));
        const whole = source('a', { path: '$.current.temperature' });

        await driver.refresh([whole]);

        expect(asked()).toEqual(['GET http://my-api.test/data', 'GET https://my-api.test/data/']);
        expect(await driver.read(whole)).toEqual([{ value: 21.4 }]);
    });

    it.each(['https://other.test/data', 'http://my-api.test/data', 'https://my-api.test:8443/data'])('does not take the headers to %s', async (location) => {
        const { driver, fake, sent } = await started({}, () => redirect(302, location));

        await driver.refresh([source('a', { values: KITCHEN, path: '$' })]);

        expect(sent).toHaveLength(1);
        expect(fake.failed).toEqual([expect.stringContaining('another server')]);
    });

    it('stops after five', async () => {
        const { driver, fake, sent } = await started({}, () => redirect(302, KITCHEN_URL));

        await driver.refresh([source('a', { values: KITCHEN, path: '$' })]);

        expect(sent).toHaveLength(6);
        expect(fake.failed).toEqual(['a: the server sent the request on more than 5 times']);
    });

    it('repeats a body for 307, and asks for the outcome after 303', async () => {
        const post = source('p', { method: 'POST', values: KITCHEN, body: '{"on":true}' });
        const again = await started({ post: true }, (url) => (url === KITCHEN_URL ? redirect(307, '/v1/new') : { body: '' }));
        const elsewhere = await started({ post: true }, (url) => (url === KITCHEN_URL ? redirect(303, '/v1/done') : { body: '' }));

        await again.driver.command('send', undefined, post);
        await elsewhere.driver.command('send', undefined, post);

        expect(again.asked()).toEqual([`POST ${KITCHEN_URL}`, 'POST https://my-api.test/v1/new']);
        expect(again.sent[1]?.init.body).toBe('{"on":true}');
        expect(elsewhere.asked()).toEqual([`POST ${KITCHEN_URL}`, 'GET https://my-api.test/v1/done']);
        expect(elsewhere.sent[1]?.init.body).toBeUndefined();
    });
});

describe('sending (HA-12 to HA-14)', () => {
    it('sends the request once, then reads what is on the screen again', async () => {
        const { driver, sent, asked } = await started({ put: true });
        const shown = source('t', { values: KITCHEN, path: '$.current.temperature' });
        const button = source('b', { method: 'PUT', values: KITCHEN, body: '{ "on": true }' });

        driver.register(shown);
        driver.register(button);
        await driver.refresh([shown, button]);

        expect(await driver.command('send', undefined, button)).toBe(true);
        expect(asked()).toEqual([`GET ${KITCHEN_URL}`, `PUT ${KITCHEN_URL}`, `GET ${KITCHEN_URL}`]);
        expect(sent[1]?.init).toMatchObject({ body: '{ "on": true }', headers: { 'Content-Type': 'application/json' } });
    });

    it('sends plain text as it is, and no body where there is none', async () => {
        const { driver, sent } = await started({ post: true });

        await driver.command('send', undefined, source('a', { method: 'POST', values: KITCHEN, bodyType: 'text', body: 'on' }));
        await driver.command('send', undefined, source('b', { method: 'POST', values: KITCHEN }));

        expect(sent[0]?.init).toMatchObject({ body: 'on', headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        expect(sent[1]?.init.body).toBeUndefined();
        expect(sent[1]?.init.headers).not.toHaveProperty('Content-Type');
    });

    it('lets a header of the connection set the content type (HA-18)', async () => {
        const { driver, sent } = await started({ post: true, headers: 'content-type: application/vnd.api+json' });

        await driver.command('send', undefined, source('a', { method: 'POST', values: KITCHEN, body: '{}' }));

        expect(sent[0]?.init.headers).toMatchObject({ 'content-type': 'application/vnd.api+json' });
        expect(sent[0]?.init.headers).not.toHaveProperty('Content-Type');
    });

    it('sends nothing the connection does not allow, nor a body that is not JSON', async () => {
        const { driver, sent } = await started({ post: true });

        await expect(driver.command('send', undefined, source('a', { method: 'PUT', values: KITCHEN }))).rejects.toThrow('the connection does not allow PUT');
        await expect(driver.command('send', undefined, source('b', { method: 'POST', values: KITCHEN, body: '{on}' }))).rejects.toThrow('the body is not valid JSON');
        expect(sent).toEqual([]);
    });

    it('fails with what the server says', async () => {
        const { driver } = await started({ post: true }, () => ({ status: 422, body: '{"error":"unknown room"}' }));

        await expect(driver.command('send', undefined, source('a', { method: 'POST', values: KITCHEN }))).rejects.toThrow('the server answered 422: unknown room');
    });
});

describe('sending a value (HA-21)', () => {
    it('puts it in the body, as JSON or plain text', async () => {
        const { driver, sent } = await started({ put: true });
        const setpoint = source('s', { method: 'PUT', values: KITCHEN, body: '{"setpoint": {value}}' });
        const mode = source('m', { method: 'PUT', values: KITCHEN, body: '{"mode": "{value}"}' });
        const plain = source('p', { method: 'PUT', values: KITCHEN, bodyType: 'text', body: 'mode={value}' });

        await driver.command('send', 21.5, setpoint);
        await driver.command('send', 'heat', mode);
        await driver.command('send', 'cool', plain);

        expect(sent.map(({ init }) => init.body)).toEqual(['{"setpoint": 21.5}', '{"mode": "heat"}', 'mode=cool']);
        expect(sent[0]?.init.headers).toMatchObject({ 'Content-Type': 'application/json' });
    });

    it('puts it in the address, encoded, with GET too', async () => {
        const { driver, asked } = await started();

        await driver.command('send', 'heat/cool', source('s', { method: 'GET', values: { location: 'home', room: '{value}' } }));

        expect(asked()).toEqual(['GET https://my-api.test/v1/home/heat%2Fcool']);
        await expect(driver.command('send', '..', source('s', { method: 'GET', values: { location: 'home', room: '{value}' } }))).rejects.toThrow("Room can't be ..");
    });

    it('is a command that takes a value, and sends nothing without one', async () => {
        const { driver, sent } = await started({ put: true });
        const options = { method: 'PUT', values: { location: 'home', room: '{value}' }, body: '{"to": {value}}' };

        expect(await driver.describeSource(options)).toEqual({ label: 'PUT home/{value}', commands: [{ name: 'send', label: 'Send the request', argument: { kind: 'text', label: 'Value' } }] });
        await expect(driver.command('send', undefined, source('s', options))).rejects.toThrow('there is no value to put at {value}');
        await expect(driver.describeSource({ ...options, body: '{"to": {value}' })).rejects.toThrow('the body is not valid JSON');
        // A body that GET does not send has no place for one.
        expect((await driver.describeSource({ method: 'GET', values: KITCHEN, body: '{value}' })).commands).toEqual([{ name: 'send', label: 'Send the request' }]);
        expect(sent).toEqual([]);
    });
});

describe('in the editor', () => {
    it('asks for a field per placeholder, but not for the key (HA-7)', async () => {
        const { driver } = await started({ url: 'https://my-api.test/{location}/{sub_location}?again={location}&k={key}' });

        expect(await driver.describeForm(['values'])).toEqual({
            type: 'object',
            properties: { location: { type: 'string', title: 'Location' }, sub_location: { type: 'string', title: 'Sub location' } },
            required: ['location', 'sub_location'],
        });
    });

    it('lists the values of the answer, then the whole, asking once for a moment', async () => {
        const { driver, sent } = await started();

        expect(await driver.choices('path', { values: KITCHEN })).toMatchObject([
            { value: '$.current.temperature', label: 'current › temperature', detail: '21.4', gives: { kind: 'number' } },
            { value: '$.current.humidity', gives: { kind: 'number' } },
            { value: '$.alarm' },
            { value: '$', label: 'The whole answer' },
        ]);
        expect(await driver.describeSource({ values: KITCHEN, path: '$.current.temperature' })).toMatchObject({ gives: { kind: 'number' }, label: 'Current temperature', commands: [] });
        expect(sent).toHaveLength(1);
    });

    it('offers the methods allowed, and describes a request without sending it (HA-13)', async () => {
        const { driver, sent } = await started({ post: true, get: false });

        expect(await driver.choices('method', {})).toEqual([{ value: 'POST', label: 'POST' }]);
        expect(await driver.describeSource({ method: 'POST', values: KITCHEN })).toEqual({ label: 'POST home/kitchen', commands: [{ name: 'send', label: 'Send the request' }] });
        await expect(driver.choices('path', { values: KITCHEN })).rejects.toThrow('does not allow GET');
        expect(sent).toEqual([]);
    });

    it('tests by asking the address where it can, else only the server, without the headers (HA-6)', async () => {
        const whole = await started({ url: 'https://my-api.test/data' });
        const parts = await started();

        expect(await whole.driver.test()).toEqual({ ok: true, detail: 'Answered with JSON: 3 values.' });
        expect(await parts.driver.test()).toEqual({ ok: true, detail: 'The server answers. The address, headers and key were not tried: a tile shows whether they are right.' });
        expect(parts.asked()).toEqual(['GET https://my-api.test/']);
        expect(parts.sent[0]?.init.headers).toBeUndefined();
    });
});

describe('the connection\'s configuration', () => {
    const problems = (config: Record<string, unknown>) : string[] => checkDriverConfig('http-api', { url: URL, ...config });

    it('takes what the specification says', () => {
        expect(problems({ headers: `Authorization: Bearer ${TOKEN}\nX-Other: a: b`, key: 'k', get: false, put: true, refreshInterval: 30 })).toEqual([]);
        // A credential this device does not have yet (secrets.md SE-1).
        expect(problems({ headers: '${secret:api.headers}' })).toEqual([]);
    });

    it.each([
        [{ url: 'my-api.test' }, 'Address: The address must start with http:// or https://'],
        [{ url: 'https://{host}.test/' }, "Address: The server's name can't have a placeholder: only what comes after it"],
        [{ url: 'https://a:b@my-api.test/' }, 'Address: Leave the username and password out of the address: use a header'],
        [{ url: 'https://my-api.test/{a b}' }, 'Address: {a b} is not a placeholder: use letters, digits and _'],
        [{ url: 'https://my-api.test/{a' }, 'Address: A placeholder is a name between { and }'],
        [{ headers: 'Host: other' }, "Headers: Host can't be set: Tilez sends it itself"],
        [{ headers: 'Authorization:' }, 'Headers: Authorization needs a value'],
        [{ headers: 'A b: c' }, 'Headers: "A b" is not a header\'s name'],
        [{ headers: 'A: 1\na: 2' }, 'Headers: a is there twice'],
        [{ get: false }, 'Allow GET: allow at least one of GET, POST and PUT'],
    ])('refuses %j', (config, problem) => {
        expect(problems(config)).toEqual([problem]);
    });
});
