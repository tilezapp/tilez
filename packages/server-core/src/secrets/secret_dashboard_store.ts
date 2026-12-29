import { joinSecretsInText, splitSecretsInText } from '@tilez/model';
import type { DashboardStore } from '../dashboards/dashboard_store.ts';
import type { SecretStore, SecretValues } from './secret_store.ts';

// A dashboard store whose files hold placeholders for their credentials, the values kept in a
// secret store (docs/specs/secrets.md SE-6 to SE-9). A save takes the dashboard as a device sends
// it, with its values, and keeps the credential fields apart; a read puts them back, so devices and
// browsers get dashboards as before (SE-9). A value typed into a file by hand is used, and moved at
// the next save (SE-8). The credential fields are those of the built-in drivers (`secretKeysOf`);
// an installed driver's stay in the file. A dashboard's version is that of its file, placeholders
// and all.

/**
 * A dashboard file with its credential fields as placeholders, and the values to keep: those it
 * held, and those kept before for the placeholders it still has. Undefined when the text is not
 * JSON with connections: it is kept as it is.
 */
function split(text: string, kept: SecretValues, secretKeysOf: (driver: string) => readonly string[]) : { text: string; values: SecretValues } | undefined {
    const parts = splitSecretsInText(text, secretKeysOf);

    if (!parts) {
        return undefined;
    }

    const values: SecretValues = {};

    for (const name of parts.placeholders) {
        const value = parts.values[name] ?? kept[name];

        if (value !== undefined) {
            values[name] = value;
        }
    }

    return { text: parts.text, values };
}

export function withSecretStore(dashboards: DashboardStore, secrets: SecretStore, secretKeysOf: (driver: string) => readonly string[]) : DashboardStore {
    return {
        list: () => dashboards.list(),

        async read(name) {
            const found = await dashboards.read(name);

            return found ? { ...found, text: joinSecretsInText(found.text, await secrets.read(name)) } : undefined;
        },

        async save(name, text, condition) {
            const parts = split(text, await secrets.read(name), secretKeysOf);
            const result = await dashboards.save(name, parts?.text ?? text, condition);

            if (result.ok) {
                await secrets.write(name, parts?.values ?? {});
            }

            return result;
        },

        async remove(name, version) {
            const result = await dashboards.remove(name, version);

            if (result.ok) {
                await secrets.remove(name);
            }

            return result;
        },

        async rename(name, to, version) {
            const values = await secrets.read(name);
            const result = await dashboards.rename(name, to, version);

            if (result.ok) {
                await secrets.write(to, values);
                await secrets.remove(name);
            }

            return result;
        },

        async duplicate(name, to, version) {
            const values = await secrets.read(name);
            const result = await dashboards.duplicate(name, to, version);

            if (result.ok) {
                await secrets.write(to, values);
            }

            return result;
        },
    };
}
