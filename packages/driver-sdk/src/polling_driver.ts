import type { DataSource, Driver, Host, Reading } from './driver.ts';
import { choicesFromReadings, describeFromReadings, type Choice, type ReadingsShape, type SourceDescription, type SourceOptions, type TestResult } from './metadata.ts';
import { selectReadings } from './readings.ts';

/**
 * Base for drivers that poll one device for everything it has (the legacy `PollDataProvider`):
 * `_refresh` fetches and calls `setReadings`; sources pick their part with `tag` and `attribute`.
 * One poll answers every source, so all of them are notified; a failed poll fails the due ones.
 */
export abstract class PollingDriver implements Driver {
    protected host!: Host;

    #sources: DataSource[] = [];
    #readings: Reading[] = [];

    async init(config: Readonly<Record<string, unknown>>, host: Host) : Promise<void> {
        this.host = host;
        this._configure(config);
    }

    register(source: DataSource) : void {
        this.#sources.push(source);
    }

    /** Do not override; subclasses implement `_refresh`. */
    async refresh(due: readonly DataSource[]) : Promise<void> {
        try {
            await this._refresh();
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            for (const source of due) {
                this.host.fail(source, reason);
            }
        }
    }

    async read(source: DataSource) : Promise<Reading[] | null> {
        return selectReadings(this.#readings, source);
    }

    async dispose() : Promise<void> {
        this.#sources = [];
    }

    /** The tag's values, then the attributes of the reading chosen, from a fresh poll if none yet. */
    async choices(parameter: string, chosen: SourceOptions) : Promise<Choice[]> {
        return choicesFromReadings(await this.#current(), parameter, chosen, this._shape());
    }

    async describeSource(options: SourceOptions) : Promise<SourceDescription> {
        const gives = describeFromReadings(await this.#current(), options, this._shape());

        return { ...(gives ? { gives } : {}), commands: this._commands() };
    }

    async test() : Promise<TestResult> {
        try {
            await this._refresh();
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : String(error) };
        }

        const count = this.#readings.length;

        return count > 0 ? { ok: true, detail: `Read ${count === 1 ? 'one reading' : `${count} readings`}.` } : { ok: false, reason: 'it answered, but with no readings' };
    }

    /** Replaces all readings and notifies every registered source. */
    protected setReadings(readings: Reading[]) : void {
        this.#readings = readings;
        for (const source of this.#sources) {
            this.host.notify(source);
        }
    }

    /** How the readings are tagged, and the units of their attributes, for the editor's choices. */
    protected _shape() : ReadingsShape {
        return {};
    }

    /** The commands the driver takes, for the editor. */
    protected _commands() : SourceDescription['commands'] {
        return [];
    }

    /** The readings, polled once now if there are none yet (a driver asked before any refresh). */
    async #current() : Promise<readonly Reading[]> {
        if (this.#readings.length === 0) {
            await this._refresh();
        }

        return this.#readings;
    }

    /** Reads the driver's own settings from its dashboard entry. */
    protected abstract _configure(config: Readonly<Record<string, unknown>>) : void;

    protected abstract _refresh() : Promise<void>;
}
