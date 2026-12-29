import { PollingDriver, type Driver } from '@tilez/driver-sdk';

// An example driver to start from: polls one URL that answers JSON and reports the answer as one
// reading; a data source picks a field of it with `attribute`, as with the built-in drivers.
// The host lets it reach only the host in its `url` setting (driver.json, "permissions").

class JsonHttpDriver extends PollingDriver {
    #url = '';
    #headers: Record<string, string> = {};

    protected override _configure(config: Readonly<Record<string, unknown>>) : void {
        if (typeof config.url !== 'string' || !/^https?:\/\//i.test(config.url)) {
            throw new Error('json-http: "url" must be an http or https URL');
        }

        this.#url = config.url;
        this.#headers = typeof config.token === 'string' && config.token !== '' ? { Authorization: `Bearer ${config.token}` } : {};
    }

    protected override async _refresh() : Promise<void> {
        const response = await this.host.fetch(this.#url, { headers: this.#headers, timeoutMs: 10_000 });
        if (!response.ok) {
            throw new Error(`the URL answered ${response.status}`);
        }

        this.setReadings([{ value: await response.json() }]);
    }
}

/** The module's default export creates the driver; the host calls it once per connection. */
export default function createDriver() : Driver {
    return new JsonHttpDriver();
}
