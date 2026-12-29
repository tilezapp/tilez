import type { Bridge } from '@tilez/bridge';
import { startDriverProbe, type ResolvedDriver } from '@tilez/driver-host';
import type { Choice, TestResult } from '@tilez/driver-sdk';
import { createDriverWorker } from '../drivers.ts';

// A driver started for a setup flow's questions (driver-setup spec DS-1): its test and its choices,
// with a configuration that may not be kept yet. One per configuration; disposed when done.

export type ReadyDriver = Extract<ResolvedDriver, { ok: true }>;

export interface SetupProbe {
    test(): Promise<TestResult>;
    choices(parameter: string, chosen: Readonly<Record<string, unknown>>): Promise<Choice[]>;
    dispose(): void;
}

export function openSetupProbe(shell: Bridge, resolved: ReadyDriver, connection: string, config: Readonly<Record<string, unknown>>) : SetupProbe {
    const probe = startDriverProbe({
        bridge: shell,
        createWorker: createDriverWorker,
        connection: `setup-${connection}`,
        driver: resolved.code,
        permissions: resolved.permissions,
        config: { ...config },
        // A driver's log may name what it was given: the key goes nowhere but the connection.
        log: () => undefined,
    });

    return {
        test: () => probe.ask({ kind: 'test' }),
        choices: (parameter, chosen) => probe.ask({ kind: 'choices', parameter, chosen }),
        dispose: () => probe.dispose(),
    };
}
