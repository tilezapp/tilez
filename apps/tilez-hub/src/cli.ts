import path from 'node:path';
import { driverSecretKeys } from '@tilez/drivers/config';
import { createAdminStore, createDashboardStore, createPairingSettingsStore, createPairingStore, createSecretStore, loadSecretKey } from '@tilez/server-core';
import { fail, hubCommands, pairingCommands, runCommands, secretCommands, type Commands } from '@tilez/server-core/cli';

// tilez-hub's command line, for the machine it runs on (in Docker: docker compose -f
// apps/tilez-hub/compose.yaml exec casa node cli.cjs ...). It works on the same files as the running
// server, which picks up the change.
//
//   pair            a one-time pairing code for a browser or an app (ten minutes)
//   clients         the paired browsers and apps
//   revoke <id>     unpairs a browser or an app and removes its data
//
// Pairing and the admin password (docs/specs/hub-pairing.md HP-5, HP-6), also set on the admin page:
//   pairing                            how devices pair now
//   pairing open | code | pin [<6 digits>]
//                                      sets it; a new PIN when none is given
//   admin-password                     sets the admin password, also when it is forgotten; asked
//                                      without showing it, or read from the first line of the input
//   admin-password remove              removes it: the admin page is open to every paired browser
//
// Credentials kept apart (CASA_SECRETS=store, docs/specs/secrets.md SE-7), with CASA_SECRET_KEY_FILE set:
//   secrets migrate                    every dashboard's credentials into the store now
//   secrets export                     back into the dashboard files; then run with CASA_SECRETS=file

const dataDir = path.resolve(process.env.CASA_DATA ?? 'data');
const store = createPairingStore(dataDir);
const keyFile = process.env.CASA_SECRET_KEY_FILE;
const secrets: Commands = keyFile
    ? secretCommands(createDashboardStore(dataDir), createSecretStore(dataDir, loadSecretKey(path.resolve(keyFile)).key), driverSecretKeys)
    : { secrets: () => fail("secrets: set CASA_SECRET_KEY_FILE to the server's key file, as for the server") };

void runCommands(
    { ...pairingCommands(store, { roles: false }), ...hubCommands(createAdminStore(dataDir), createPairingSettingsStore(dataDir)), ...secrets },
    process.argv.slice(2),
    'usage: cli pair | clients | revoke <id> | pairing [open | code | pin [<6 digits>]] | admin-password [remove] | secrets migrate|export',
);
