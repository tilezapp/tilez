import { createInterface } from 'node:readline';
import { AdminPasswordError, type AdminStore } from '../admin/admin_store.ts';
import type { DashboardStore } from '../dashboards/dashboard_store.ts';
import { isPairingMode, isPin, newPin, type PairingSettingsStore } from '../pairing/pairing_settings.ts';
import type { PairingStore } from '../pairing/pairing_store.ts';
import { withSecretStore } from '../secrets/secret_dashboard_store.ts';
import type { SecretStore } from '../secrets/secret_store.ts';
import { isRole } from '../service/permissions.ts';

// The commands of the servers' command lines, by what they work on; each server's cli.ts puts
// together those it has. They work on the same files as the running server, which picks up the change.

/** A command, with the words after its name. */
export type Commands = Readonly<Record<string, (args: readonly (string | undefined)[]) => void | Promise<void>>>;

export function fail(message: string, code = 1) : never {
    console.error(message);
    process.exit(code);
}

/** A line of input; on a terminal, not shown as it is typed. */
async function readSecret(prompt: string) : Promise<string> {
    const input = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });

    if (process.stdin.isTTY) {
        process.stdout.write(prompt);
        // Typed characters are not echoed: readline writes through this, and it writes nothing.
        (input as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = () => undefined;
    }

    const line = await new Promise<string>((resolve) => {
        input.once('line', resolve);
        input.once('close', () => resolve(''));
    });

    input.close();

    if (process.stdin.isTTY) {
        process.stdout.write('\n');
    }

    return line;
}

async function newPassword() : Promise<string> {
    const password = await readSecret('Password: ');

    if (process.stdin.isTTY && (await readSecret('The same again: ')) !== password) {
        fail('The two passwords differ; nothing was changed.');
    }

    return password;
}

/** pair, clients, revoke <id>, and where devices have roles (not on tilez-hub), role <id> admin|reader. */
export function pairingCommands(store: PairingStore, options: { roles?: boolean } = {}) : Commands {
    const { roles = true } = options;

    return {
        pair: async () => {
            const { code, expires } = await store.createCode();
            console.log(`Pairing code: ${code}  (until ${expires.toLocaleTimeString()})`);
        },

        clients: async () => {
            for (const client of await store.clients()) {
                console.log(`${client.id}  ${client.name}  ${roles ? `${client.role}, ` : ''}paired ${client.paired}, last seen ${client.lastSeen}`);
            }
        },

        revoke: async ([id]) => {
            if (!id) {
                fail('usage: cli revoke <id>  (ids: cli clients)', 2);
            }
            if (!(await store.revoke(id))) {
                fail(`no paired browser ${id}`);
            }

            console.log(`Revoked ${id}; its open pages are disconnected within seconds.`);
        },

        ...(roles ? {
            role: async ([id, role]: readonly (string | undefined)[]) => {
                if (!id || !isRole(role)) {
                    fail('usage: cli role <id> admin|reader  (ids: cli clients)', 2);
                }
                if (!(await store.setRole(id, role))) {
                    fail(`no paired browser or app ${id}`);
                }

                console.log(`${id} is ${role === 'admin' ? 'an admin' : 'a reader'} now.`);
            },
        } : {}),
    };
}

/**
 * tilez-hub's admin password and pairing (docs/specs/hub-pairing.md HP-5, HP-6): `admin-password`
 * sets a new one (also when it is forgotten), `admin-password remove` removes it; `pairing` says how
 * devices pair, `pairing open | code | pin [<6 digits>]` sets it (a new PIN when none is given).
 */
export function hubCommands(admin: AdminStore, settings: PairingSettingsStore) : Commands {
    return {
        'admin-password': async ([action]) => {
            if (action === 'remove') {
                admin.removePassword();
                console.log('Removed the admin password: the admin page is open to every paired browser now.');

                return;
            }

            if (action !== undefined) {
                fail('usage: cli admin-password | admin-password remove', 2);
            }

            try {
                await admin.setPassword(await newPassword());
            } catch (error) {
                if (error instanceof AdminPasswordError) {
                    fail(error.message);
                }

                throw error;
            }

            admin.endSessions();
            console.log('Set the admin password; browsers signed in with the old one sign in again.');
        },

        pairing: ([mode, pin]) => {
            if (mode === undefined) {
                const current = settings.get();

                console.log(current.mode === 'pin' ? `Pairing: with the PIN ${current.pin ?? ''}` : `Pairing: ${current.mode === 'open' ? 'open, without a code' : 'with temporary codes (cli pair)'}`);

                return;
            }

            if (!isPairingMode(mode) || (pin !== undefined && (mode !== 'pin' || !isPin(pin)))) {
                fail('usage: cli pairing open | code | pin [<6 digits>]', 2);
            }

            const before = settings.get().pin;
            const kept = mode === 'pin' ? (pin ?? newPin()) : before;

            settings.set({ mode, ...(kept === undefined ? {} : { pin: kept }) });
            console.log(mode === 'pin' ? `Pairing: with the PIN ${kept ?? ''}` : `Pairing: ${mode === 'open' ? 'open, without a code' : 'with temporary codes'}`);
        },
    };
}

/**
 * secrets migrate: every dashboard's credentials moved into the store now, rather than at its next
 * save; secrets export: back into the files, the store emptied (docs/specs/secrets.md SE-7). Each
 * says how many credentials it moved, never which. `files` is the dashboard store without secrets.
 */
export function secretCommands(files: DashboardStore, secrets: SecretStore, secretKeysOf: (driver: string) => readonly string[]) : Commands {
    const kept = withSecretStore(files, secrets, secretKeysOf);
    const count = async (name: string) : Promise<number> => Object.keys(await secrets.read(name)).length;

    return {
        secrets: async ([what]) => {
            let moved = 0;
            let dashboards = 0;

            for (const entry of await files.list()) {
                const found = await kept.read(entry.name);

                if (!found) {
                    continue;
                }

                const before = await count(entry.name);
                const result = what === 'export' ? await files.save(entry.name, found.text, { version: found.version }) : what === 'migrate' ? await kept.save(entry.name, found.text, { version: found.version }) : undefined;

                if (!result) {
                    fail('usage: cli secrets migrate | secrets export');
                }

                if (!result.ok) {
                    console.error(`"${entry.name}" changed while this ran; run it again`);
                    continue;
                }

                if (what === 'export') {
                    await secrets.remove(entry.name);
                }

                const changed = what === 'export' ? before : (await count(entry.name)) - before;

                moved += changed;
                dashboards += changed > 0 ? 1 : 0;
            }

            console.log(what === 'export'
                ? `${moved} credential(s) of ${dashboards} dashboard(s) written back into the files. Run the server with CASA_SECRETS=file now.`
                : `${moved} credential(s) of ${dashboards} dashboard(s) moved into the store.`);
        },
    };
}

/** Runs the command `argv` names (process.argv without node and the script), or prints `usage`. */
export async function runCommands(commands: Commands, argv: readonly string[], usage: string) : Promise<void> {
    const [name, ...args] = argv;
    const command = name !== undefined && Object.hasOwn(commands, name) ? commands[name] : undefined;

    if (!command) {
        fail(usage, 2);
    }

    try {
        await command(args);
    } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
    }
}
