import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Checkbox, Field, HStack, Input, NativeSelect, Spinner, Stack, Switch, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { DriverCatalog, ResolvedDriver } from '@tilez/driver-host';
import { fieldsInPlay, formFor, isFormComplete, readForm, typedExample, withFixedValues, type Choice, type FormField } from '@tilez/driver-sdk';
import { BUILT_IN_MANIFESTS } from '@tilez/drivers/manifests';
import { signatureOf } from '@tilez/drivers/signature';
import type { Dashboard } from '@tilez/model';
import { isHomeNetworkAddress } from '@tilez/util';
import type { HubInfluxTarget, HubLogging, HubLoggingChange, LoggedConnectionSettings, LoggedValueStatus } from '../data/casa_server.ts';
import { groupByCategory } from '../drivers/driver_groups.ts';
import { formAskOf, useDriverProbe } from '../drivers/driver_explorer.tsx';
import { loadDrivers } from '../drivers/drivers.ts';
import { ConnectionForm } from '../editing/connections_dialog.tsx';
import { FormView } from '../forms/form_view.tsx';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeError, ChromeNote } from '../ui/chrome_page.tsx';
import { Since } from '../ui/menu_page.tsx';
import { tickedValues } from './ticked_values.ts';

// Setting up a hub's data logging on its admin page (docs/specs/data-logging.md DL-23, step 2): how
// long values are kept, the logger's connections (taken from a dashboard, which they follow, or new,
// with the editor's form and test), their values chosen with check marks (DL-5), and each value's name, unit and
// transform (DL-3). The drivers run here, in the browser, through the hub's bridge, as in the editor:
// for a connection's test and the choices of its values. The hub checks each change again.

/** Makes a change on the hub; why it was refused, or undefined when it was made. */
export type ApplyChange = (change: HubLoggingChange) => Promise<string | undefined>;

const messageOf = (error: unknown) : string => (error instanceof Error ? error.message : String(error));

/** The logger's connections as a dashboard's, for the connection form's name checks. */
const asDashboard = (logging: HubLogging) : Dashboard => ({ connections: Object.fromEntries(logging.connections.map((each) => [each.id, { driver: each.driver, config: each.config }])), screens: [] }) as unknown as Dashboard;

const LOGGING_NAME_HELP = 'The name this page shows for it.';

/** The drivers, loaded once for a dialog. */
function useCatalog(shell: Bridge) : DriverCatalog | undefined {
    const [catalog, setCatalog] = useState<DriverCatalog>();

    useEffect(() => {
        void loadDrivers(shell).then(setCatalog);
    }, [shell]);

    return catalog;
}

export const driverNameOf = (driver: string) : string => (Object.hasOwn(BUILT_IN_MANIFESTS, driver) ? BUILT_IN_MANIFESTS[driver as keyof typeof BUILT_IN_MANIFESTS].name : driver);

function Working({ text }: { text: string }) : ReactNode {
    return (
        <HStack gap="2" color="fg.muted">
            <Spinner size="sm" />
            <Text>{text}</Text>
        </HStack>
    );
}

/** How long the history keeps values (DL-17). */
export function KeepDialog({ keep, apply, onClose }: { keep: HubLogging['keep']; apply: ApplyChange; onClose: () => void }) : ReactNode {
    const [rawDays, setRawDays] = useState(String(keep.rawDays));
    const [rollupDays, setRollupDays] = useState(String(keep.rollupDays));
    const [error, setError] = useState<string>();
    const [isSaving, setSaving] = useState(false);

    const save = async () : Promise<void> => {
        setSaving(true);

        const refused = await apply({ kind: 'settings', keep: { rawDays: Number(rawDays), rollupDays: Number(rollupDays) } });

        setSaving(false);

        if (refused) {
            setError(refused);
        } else {
            onClose();
        }
    };

    return (
        <ChromeDialog
            title="How long values are kept"
            onClose={onClose}
            footer={
                <>
                    <Button variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button colorPalette="tilez" loading={isSaving} onClick={() => void save()}>
                        Save
                    </Button>
                </>
            }
        >
            <Stack gap="4">
                <Field.Root>
                    <Field.Label>Keep every value for (days)</Field.Label>
                    <Input aria-label="Keep every value for (days)" inputMode="numeric" value={rawDays} onChange={(event) => setRawDays(event.target.value)} />
                </Field.Root>
                <Field.Root>
                    <Field.Label>Keep hourly averages for (days)</Field.Label>
                    <Input aria-label="Keep hourly averages for (days)" inputMode="numeric" value={rollupDays} onChange={(event) => setRollupDays(event.target.value)} />
                    <Field.HelperText>365 days is a year. Older values are deleted.</Field.HelperText>
                </Field.Root>
                {error ? <ChromeError text={error} /> : null}
            </Stack>
        </ChromeDialog>
    );
}

/** A connection added for logging: one of a dashboard's, which it follows (hub-usability.md HB-19), or a new one (DL-1). */
export function AddConnectionDialog({ shell, logging, apply, onClose }: { shell: Bridge; logging: HubLogging; apply: ApplyChange; onClose: () => void }) : ReactNode {
    const catalog = useCatalog(shell);
    const [driver, setDriver] = useState<string>();
    const [error, setError] = useState<string>();

    if (driver !== undefined) {
        const resolved: ResolvedDriver = catalog?.resolve(driver) ?? { ok: false, reason: 'loading the drivers' };

        return (
            <ConnectionForm
                shell={shell}
                dashboard={asDashboard(logging)}
                driver={driver}
                resolved={resolved}
                name={undefined}
                stored={{}}
                nameHelp={LOGGING_NAME_HELP}
                error={error}
                onKeep={(id, config) => {
                    void apply({ kind: 'keepConnection', id, driver, config }).then((refused) => (refused ? setError(refused) : onClose()));
                }}
                onDelete={undefined}
                onBack={() => {
                    setError(undefined);
                    setDriver(undefined);
                }}
            />
        );
    }

    const copy = async (dashboard: string, connection: string) : Promise<void> => {
        const refused = await apply({ kind: 'copyConnection', dashboard, connection });

        if (refused) {
            setError(refused);
        } else {
            onClose();
        }
    };

    const drivers = Object.values(BUILT_IN_MANIFESTS);

    return (
        <ChromeDialog title="Add a connection" onClose={onClose} focusesField={false} fillsPhone footer={<Button variant="outline" onClick={onClose}>Cancel</Button>}>
            <Stack gap="5">
                {error ? <ChromeError text={error} /> : null}
                {logging.dashboardConnections.length > 0 ? (
                    <SettingsGroup title="From a dashboard" note="Data logging follows the dashboard's connection: a change made there, such as a new password, reaches it when the dashboard is saved.">
                        {logging.dashboardConnections.map((each) => (
                            <SettingsRow
                                key={`${each.dashboard}/${each.connection}`}
                                icon="plug"
                                title={each.connection}
                                detail={[driverNameOf(each.driver), `the dashboard ${each.dashboard}`, each.logged === undefined ? undefined : `logged already, as "${each.logged}"`].filter(Boolean).join(' · ')}
                                opens={false}
                                onClick={each.logged === undefined ? () => void copy(each.dashboard, each.connection) : undefined}
                            />
                        ))}
                    </SettingsGroup>
                ) : null}
                {groupByCategory(drivers, (manifest) => manifest).map((group) => (
                    <SettingsGroup key={group.title} title={group.title}>
                        {group.items.map((manifest) => (
                            <SettingsRow key={manifest.id} icon="puzzle-piece" title={manifest.name} detail={manifest.description} onClick={() => setDriver(manifest.id)} />
                        ))}
                    </SettingsGroup>
                ))}
            </Stack>
        </ChromeDialog>
    );
}

/** Points a connection of Data logging's own at a dashboard's connection of its kind, which it follows from then on (hub-usability.md HB-22). */
export function FollowConnectionDialog({ logging, connection, apply, onClose }: { logging: HubLogging; connection: LoggedConnectionSettings; apply: ApplyChange; onClose: () => void }) : ReactNode {
    const [error, setError] = useState<string>();
    const choices = logging.dashboardConnections.filter((each) => each.driver === connection.driver);

    const follow = async (dashboard: string, name: string) : Promise<void> => {
        const refused = await apply({ kind: 'followConnection', id: connection.id, dashboard, connection: name });

        if (refused) {
            setError(refused);
        } else {
            onClose();
        }
    };

    return (
        <ChromeDialog title="Use a dashboard's connection" onClose={onClose} focusesField={false} fillsPhone footer={<Button variant="outline" onClick={onClose}>Cancel</Button>}>
            <Stack gap="5">
                {error ? <ChromeError text={error} /> : null}
                <SettingsGroup
                    title={`For "${connection.id}"`}
                    note="It takes the dashboard connection's settings and follows it from then on: a change made there, such as a new password, reaches it when the dashboard is saved. Its values go on being logged."
                >
                    {choices.length === 0 ? <Text color="fg.muted">No dashboard has a connection of this kind.</Text> : null}
                    {choices.map((each) => {
                        // Another of logging's connections reads that system: it would be read twice.
                        const isLoggedElsewhere = each.logged !== undefined && each.logged !== connection.id;

                        return (
                            <SettingsRow
                                key={`${each.dashboard}/${each.connection}`}
                                icon="plug"
                                title={each.connection}
                                detail={[`the dashboard ${each.dashboard}`, isLoggedElsewhere ? `logged already, as "${each.logged}"` : undefined].filter(Boolean).join(' · ')}
                                opens={false}
                                onClick={isLoggedElsewhere ? undefined : () => void follow(each.dashboard, each.connection)}
                            />
                        );
                    })}
                </SettingsGroup>
            </Stack>
        </ChromeDialog>
    );
}

/** A logging connection's settings, with its test; removing it stops its values (DL-23). */
export function ConnectionSettingsDialog({ shell, logging, connection, apply, onClose }: { shell: Bridge; logging: HubLogging; connection: LoggedConnectionSettings; apply: ApplyChange; onClose: () => void }) : ReactNode {
    const catalog = useCatalog(shell);
    const [error, setError] = useState<string>();
    const [isAskingRemove, setAskingRemove] = useState(false);
    const values = logging.values.filter((value) => value.connection === connection.id).length;

    if (isAskingRemove) {
        return (
            <RemoveConnectionQuestion
                id={connection.id}
                values={values}
                onCancel={() => setAskingRemove(false)}
                onRemove={() => void apply({ kind: 'removeConnection', id: connection.id }).then((refused) => (refused ? setError(refused) : onClose()))}
                error={error}
            />
        );
    }

    return (
        <ConnectionForm
            // The form takes the stored settings when it starts: start it again once the drivers, and so its fields, are known.
            key={catalog ? 'ready' : 'loading'}
            shell={shell}
            dashboard={asDashboard(logging)}
            driver={connection.driver}
            resolved={catalog?.resolve(connection.driver) ?? { ok: false, reason: 'loading the drivers' }}
            name={connection.id}
            stored={connection.config}
            nameHelp={LOGGING_NAME_HELP}
            error={error}
            note={
                connection.following && connection.from
                    ? `It follows the dashboard ${connection.from.dashboard}: change it there, and Data logging takes the change when the dashboard is saved. A change made here makes it Data logging's own.`
                    : undefined
            }
            onKeep={(id, config) => {
                void apply({ kind: 'keepConnection', id, previous: connection.id, driver: connection.driver, config }).then((refused) => (refused ? setError(refused) : onClose()));
            }}
            onDelete={() => setAskingRemove(true)}
            onBack={onClose}
        />
    );
}

export function RemoveConnectionQuestion({ id, values, onCancel, onRemove, error }: { id: string; values: number; onCancel: () => void; onRemove: () => void; error?: string | undefined }) : ReactNode {
    return (
        <ChromeDialog
            title={`Stop logging "${id}"?`}
            onClose={onCancel}
            isQuestion
            footer={
                <>
                    <Button variant="outline" onClick={onCancel}>
                        Keep it
                    </Button>
                    <Button colorPalette="red" onClick={onRemove}>
                        Stop logging
                    </Button>
                </>
            }
        >
            <Stack gap="3">
                <Text>
                    {values === 0 ? 'The connection is removed.' : `${values === 1 ? 'Its value stops' : `Its ${values} values stop`} being logged.`} What was logged so far stays as long as you keep values.
                </Text>
                {error ? <ChromeError text={error} /> : null}
            </Stack>
        </ChromeDialog>
    );
}

/** Stands for the source read whole, where the driver lists no values of it. */
const THE_WHOLE: Choice = { value: '', label: 'Its value' };

/** A choice's value as its field takes it. */
const valueOf = (field: FormField, choice: Choice) : unknown => (field.kind === 'choice' && field.valueType === 'number' ? Number(choice.value) : choice.value);

/**
 * A connection's values, chosen with check marks (DL-5): its source form up to the last field the
 * driver lists (a device), then that field's choices, each with its value now. InfluxDB's, whose
 * last field others wait for, adds one value at a time, by its whole form and a name.
 */
export function AddValuesDialog({ shell, connection, logging, apply, onClose }: { shell: Bridge; connection: LoggedConnectionSettings; logging: HubLogging; apply: ApplyChange; onClose: () => void }) : ReactNode {
    const catalog = useCatalog(shell);
    const resolved = useMemo(() => catalog?.resolve(connection.driver), [catalog, connection.driver]);
    const driver = resolved?.ok ? resolved : undefined;
    // As it was when the dialog opened: the page reads the hub again meanwhile, and a new object would start the driver again.
    const [config] = useState(connection.config);
    const probe = useDriverProbe(shell, `logging-${connection.id}`, config, driver);
    const form = useMemo(() => formFor(readForm(driver?.manifest.sourceSchema), 'reading'), [driver]);
    const ask = useMemo(() => (probe ? formAskOf(probe, form) : undefined), [probe, form]);
    const [value, setValue] = useState<Record<string, unknown>>({});
    const { last, upstream } = useMemo(() => tickedValues(form, value), [form, value]);
    const [name, setName] = useState('');
    const [choices, setChoices] = useState<{ labels: string[]; items: Choice[] } | string>();
    const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
    const [error, setError] = useState<string>();
    const [isSaving, setSaving] = useState(false);

    const logged = useMemo(() => new Set(logging.values.map((each) => each.signature)), [logging.values]);
    const isComplete = isFormComplete(upstream, value);
    const chosen = withFixedValues(upstream, value);
    const chosenKey = JSON.stringify(chosen);

    useEffect(() => {
        if (!ask || !last || !isComplete) {
            setChoices(undefined);

            return undefined;
        }

        let isCurrent = true;

        const load = async () : Promise<void> => {
            try {
                const items = await ask.choices(last, [last.name], value);
                // The chosen device's name, for the values' names.
                const labels: string[] = [];

                for (const field of fieldsInPlay(upstream, value).filter((each) => each.kind === 'choice' && each.isListed)) {
                    // One that may be typed (an MQTT topic) names itself.
                    const listed = typedExample(field) === undefined ? await ask.choices(field, [field.name], value) : [];

                    labels.push(listed.find((choice) => String(choice.value) === String(value[field.name]))?.label ?? String(value[field.name]));
                }

                if (isCurrent) {
                    // What gives one value has none to pick from (a plain MQTT topic): it is logged whole.
                    setChoices({ labels, items: items.length === 0 && !last.isRequired ? [THE_WHOLE] : items });
                    setTicked(new Set());
                }
            } catch (caught) {
                if (isCurrent) {
                    setChoices(messageOf(caught));
                }
            }
        };

        setChoices(undefined);
        void load();

        return () => {
            isCurrent = false;
        };
        // The choices follow what is chosen above them (`chosenKey`), not each new object of it.
    }, [ask, last, isComplete, chosenKey]);

    const optionsOf = (choice: Choice) : Record<string, unknown> => (choice === THE_WHOLE ? chosen : { ...chosen, [last!.name]: valueOf(last!, choice) });

    const add = async () : Promise<void> => {
        let values: { options: Record<string, unknown>; name: string }[];

        if (last) {
            const listed = typeof choices === 'object' ? choices : { labels: [], items: [] };

            values = listed.items.filter((choice) => ticked.has(choice.value)).map((choice) => ({ options: optionsOf(choice), name: (choice === THE_WHOLE ? listed.labels : [...listed.labels, choice.label]).join(' – ') }));
        } else {
            values = [{ options: chosen, name: name.trim() }];
        }

        setSaving(true);

        const refused = await apply({ kind: 'addValues', connection: connection.id, values });

        setSaving(false);

        if (refused) {
            setError(refused);
        } else {
            onClose();
        }
    };

    const canAdd = last ? ticked.size > 0 : isComplete && name.trim() !== '';
    let body: ReactNode;

    if (!resolved) {
        body = <Working text="Loading the drivers…" />;
    } else if (!driver) {
        body = <ChromeError text={`This connection does not work on this hub: ${resolved.ok ? '' : resolved.reason}.`} />;
    } else if (form.fields.length === 0 && (form.alternatives ?? []).length === 0) {
        body = <ChromeNote status="info" text="Its values can't be picked from a list. Log them from a tile instead: Log on the hub, in its dialog." />;
    } else {
        body = (
            <Stack gap="5">
                {upstream.fields.length > 0 || (form.alternatives ?? []).length > 0 ? (
                    <SettingsGroup>
                        <FormView form={upstream} value={value} onChange={setValue} ask={ask} />
                    </SettingsGroup>
                ) : null}
                {last ? (
                    isComplete ? (
                        choices === undefined ? (
                            <Working text="Asking for its values…" />
                        ) : typeof choices === 'string' ? (
                            <ChromeError text={`Its values could not be read: ${choices}`} />
                        ) : choices.items.length === 0 ? (
                            <ChromeNote status="info" text="It has no values to log." />
                        ) : (
                            <SettingsGroup title={choices.labels.join(' – ') || 'Its values'} note="Only numbers are logged: a value that turns out not to be one is left out.">
                                <Stack gap="0" px="4" py="2">
                                    {choices.items.map((choice) => {
                                        const isLogged = logged.has(signatureOf(connection.driver, config, optionsOf(choice)) ?? '');

                                        return (
                                            <Checkbox.Root
                                                key={choice.value}
                                                py="2"
                                                disabled={isLogged}
                                                checked={isLogged || ticked.has(choice.value)}
                                                onCheckedChange={(change) =>
                                                    setTicked((before) => {
                                                        const next = new Set(before);

                                                        if (change.checked === true) {
                                                            next.add(choice.value);
                                                        } else {
                                                            next.delete(choice.value);
                                                        }

                                                        return next;
                                                    })
                                                }
                                            >
                                                <Checkbox.HiddenInput />
                                                <Checkbox.Control />
                                                <Checkbox.Label>
                                                    <Text as="span">{choice.label}</Text>
                                                    {choice.detail || isLogged ? (
                                                        <Text as="span" color="fg.muted" fontSize="sm">
                                                            {' · '}
                                                            {[isLogged ? 'logged already' : undefined, choice.detail].filter(Boolean).join(' · ')}
                                                        </Text>
                                                    ) : null}
                                                </Checkbox.Label>
                                            </Checkbox.Root>
                                        );
                                    })}
                                </Stack>
                            </SettingsGroup>
                        )
                    ) : null
                ) : (
                    <Field.Root>
                        <Field.Label>Name</Field.Label>
                        <Input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
                        <Field.HelperText>How this page and dashboards show the value.</Field.HelperText>
                    </Field.Root>
                )}
                {error ? <ChromeError text={error} /> : null}
            </Stack>
        );
    }

    return (
        <ChromeDialog
            title={`Values of "${connection.id}"`}
            onClose={onClose}
            focusesField={false}
            fillsPhone
            footer={
                <>
                    <Button variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button colorPalette="tilez" disabled={!canAdd} loading={isSaving} onClick={() => void add()}>
                        {last && ticked.size > 1 ? `Add ${ticked.size} values` : 'Add'}
                    </Button>
                </>
            }
        >
            {body}
        </ChromeDialog>
    );
}

/** A logged value: its name, unit and transform (DL-3), on or off, removed. */
export function ValueDialog({ value, apply, onClose }: { value: LoggedValueStatus; apply: ApplyChange; onClose: () => void }) : ReactNode {
    const [name, setName] = useState(value.name);
    const [unit, setUnit] = useState(value.unit ?? '');
    const [transform, setTransform] = useState(value.transform ?? '');
    const [isOn, setOn] = useState(value.status !== 'off');
    const [error, setError] = useState<string>();
    const [isSaving, setSaving] = useState(false);

    const run = async (change: HubLoggingChange) : Promise<void> => {
        setSaving(true);

        const refused = await apply(change);

        setSaving(false);

        if (refused) {
            setError(refused);
        } else {
            onClose();
        }
    };

    return (
        <ChromeDialog
            title={value.name}
            onClose={onClose}
            focusesField={false}
            footer={
                <>
                    <Button colorPalette="red" variant="ghost" me="auto" onClick={() => void run({ kind: 'removeValue', signature: value.signature })}>
                        Remove
                    </Button>
                    <Button variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button
                        colorPalette="tilez"
                        loading={isSaving}
                        disabled={name.trim() === ''}
                        onClick={() => void run({ kind: 'changeValue', signature: value.signature, name, unit: unit.trim() === '' ? null : unit, transform: transform.trim() === '' ? null : transform, off: !isOn })}
                    >
                        Save
                    </Button>
                </>
            }
        >
            <Stack gap="4">
                <HStack justifyContent="space-between" gap="4">
                    <Stack gap="0">
                        <Text fontWeight="medium">Logged</Text>
                        <Text fontSize="sm" color="fg.muted">
                            Off pauses it. Its history stays.
                        </Text>
                    </Stack>
                    <Switch.Root checked={isOn} onCheckedChange={(details) => setOn(details.checked)} aria-label="Logged">
                        <Switch.HiddenInput />
                        <Switch.Control />
                    </Switch.Root>
                </HStack>
                <Field.Root>
                    <Field.Label>Name</Field.Label>
                    <Input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
                    <Field.HelperText>How this page and dashboards show it. A new name keeps its history.</Field.HelperText>
                </Field.Root>
                <Field.Root>
                    <Field.Label>Unit</Field.Label>
                    <Input aria-label="Unit" value={unit} placeholder="°C, kW, %" onChange={(event) => setUnit(event.target.value)} />
                </Field.Root>
                <Field.Root>
                    <Field.Label>Adjust the value</Field.Label>
                    <Input aria-label="Adjust the value" value={transform} placeholder="value / 1000" {...{ autoCapitalize: 'off', spellCheck: false }} onChange={(event) => setTransform(event.target.value)} />
                    <Field.HelperText>Arithmetic on the value before it's logged, as in a tile: value / 1000, or ftoc(value) for °F to °C.</Field.HelperText>
                </Field.Root>
                {value.from && value.usedBy.length === 0 ? (
                    <Text fontSize="sm" color="fg.muted">
                        Added from the dashboard {value.from.dashboard}, which no longer shows it.
                    </Text>
                ) : null}
                {value.from ? (
                    <Text fontSize="sm" color="fg.muted">
                        To stop logging it for good, turn it off. Removed, it comes back the next time {value.from.dashboard} is saved.
                    </Text>
                ) : null}
                {error ? <ChromeError text={error} /> : null}
            </Stack>
        </ChromeDialog>
    );
}

/** An InfluxDB's field, as the dialog shows it. */
function TextField({ label, value, onChange, isSecret = false, placeholder, help }: { label: string; value: string; onChange: (value: string) => void; isSecret?: boolean; placeholder?: string; help?: string }) : ReactNode {
    return (
        <Field.Root>
            <Field.Label>{label}</Field.Label>
            <Input aria-label={label} type={isSecret ? 'password' : 'text'} autoComplete="off" value={value} placeholder={placeholder} {...{ autoCapitalize: 'off', spellCheck: false }} onChange={(event) => onChange(event.target.value)} />
            {help ? <Field.HelperText>{help}</Field.HelperText> : null}
        </Field.Root>
    );
}

/**
 * An InfluxDB the hub writes every logged value to (data-logging.md DL-19): its address, and InfluxDB
 * 1's database, user and password, or InfluxDB 2's organization, bucket and token; tried from the hub.
 */
export function InfluxDialog({ target, test, apply, onClose }: { target: HubInfluxTarget | undefined; test: (target: HubInfluxTarget) => Promise<{ ok: true; detail: string } | { ok: false; reason: string }>; apply: ApplyChange; onClose: () => void }) : ReactNode {
    const [typed, setTyped] = useState<HubInfluxTarget>(() => target ?? { id: 'influx', version: 2, url: 'http://' });
    const [tested, setTested] = useState<{ ok: boolean; text: string } | 'testing'>();
    const [error, setError] = useState<string>();
    const [isSaving, setSaving] = useState(false);
    const set = (key: keyof HubInfluxTarget) => (value: string) : void => setTyped((before) => ({ ...before, [key]: value }));

    const run = async (change: HubLoggingChange) : Promise<void> => {
        setSaving(true);

        const refused = await apply(change);

        setSaving(false);

        if (refused) {
            setError(refused);
        } else {
            onClose();
        }
    };

    const tryIt = async () : Promise<void> => {
        setTested('testing');

        try {
            const result = await test(typed);

            setTested(result.ok ? { ok: true, text: result.detail } : { ok: false, text: result.reason });
        } catch (caught) {
            setTested({ ok: false, text: messageOf(caught) });
        }
    };

    return (
        <ChromeDialog
            title={target ? target.id : 'Add an InfluxDB'}
            onClose={onClose}
            focusesField={target === undefined}
            fillsPhone
            footer={
                <>
                    {target ? (
                        <Button colorPalette="red" variant="ghost" me="auto" onClick={() => void run({ kind: 'removeInflux', id: target.id })}>
                            Remove
                        </Button>
                    ) : null}
                    <Button variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button colorPalette="tilez" loading={isSaving} onClick={() => void run({ kind: 'keepInflux', target: typed, ...(target ? { previous: target.id } : {}) })}>
                        {target ? 'Save' : 'Add'}
                    </Button>
                </>
            }
        >
            <Stack gap="4">
                <Text fontSize="sm" color="fg.muted">
                    The hub sends every value it logs to this InfluxDB too, as it comes in, so that Grafana or another tool can chart it.
                </Text>
                <TextField label="Name" value={typed.id} onChange={set('id')} help="Any name, to tell it apart on this page." />
                <Field.Root>
                    <Field.Label>Version</Field.Label>
                    <NativeSelect.Root>
                        <NativeSelect.Field aria-label="Version" value={String(typed.version)} onChange={(event) => setTyped((before) => ({ ...before, version: event.target.value === '1' ? 1 : 2 }))}>
                            <option value="2">InfluxDB 2 or later</option>
                            <option value="1">InfluxDB 1</option>
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                    </NativeSelect.Root>
                </Field.Root>
                <TextField label="Address" value={typed.url} onChange={set('url')} placeholder="http://192.168.1.20:8086" help="Its address with the port, usually 8086." />
                {typed.version === 2 ? (
                    <>
                        <TextField label="Organization" value={typed.org ?? ''} onChange={set('org')} help="The organization name you gave when you set up InfluxDB." />
                        <TextField label="Bucket" value={typed.bucket ?? ''} onChange={set('bucket')} help="The bucket to send the values to. In InfluxDB: Load Data → Buckets." />
                        <TextField label="API token" value={typed.token ?? ''} onChange={set('token')} isSecret help="In InfluxDB: Load Data → API Tokens. It must be allowed to write to this bucket." />
                    </>
                ) : (
                    <>
                        <TextField label="Database" value={typed.database ?? ''} onChange={set('database')} help="The database to send the values to." />
                        <TextField label="User" value={typed.username ?? ''} onChange={set('username')} help="Leave empty if your InfluxDB has no login." />
                        <TextField label="Password" value={typed.password ?? ''} onChange={set('password')} isSecret />
                    </>
                )}
                <HStack justifyContent="space-between" gap="4">
                    <Text fontWeight="medium">Enabled</Text>
                    <Switch.Root checked={!typed.off} onCheckedChange={(details) => setTyped(({ off: _off, ...rest }) => (details.checked ? rest : { ...rest, off: true }))} aria-label="Enabled">
                        <Switch.HiddenInput />
                        <Switch.Control />
                    </Switch.Root>
                </HStack>
                <HStack>
                    <Button variant="outline" loading={tested === 'testing'} onClick={() => void tryIt()}>
                        Test it
                    </Button>
                </HStack>
                {tested && tested !== 'testing' ? tested.ok ? <ChromeNote status="success" text={tested.text} /> : <ChromeError text={`It did not work: ${tested.text}`} /> : null}
                {error ? <ChromeError text={error} /> : null}
            </Stack>
        </ChromeDialog>
    );
}

/** A text to copy into a device's settings. */
function CopyField({ label, value, help, placeholder }: { label: string; value: string; help?: string | undefined; placeholder?: string }) : ReactNode {
    return (
        <Field.Root>
            <Field.Label>{label}</Field.Label>
            <Input aria-label={label} readOnly value={value} placeholder={placeholder} fontFamily="mono" onFocus={(event) => event.target.select()} />
            {help ? <Field.HelperText>{help}</Field.HelperText> : null}
        </Field.Root>
    );
}

/**
 * How a receiving connection's device is set up (data-logging.md DL-13, DL-14): the server, path and
 * port its settings ask for (Ambient Weather's "Customized" upload asks exactly these), and what came
 * last, field by field (DL-15).
 */
export function PushDialog({ connection, port, onClose }: { connection: LoggedConnectionSettings; port: number | undefined; onClose: () => void }) : ReactNode {
    const name = typeof connection.config.path === 'string' ? connection.config.path : connection.id;
    const secret = typeof connection.config.secret === 'string' ? connection.config.secret : '';
    // The page's own address, where it is one on the home network; through a proxy, the hub's is not known here.
    const host = window.location.protocol === 'http:' && isHomeNetworkAddress(window.location.hostname) ? window.location.hostname : '';
    const shownPort = port ?? (window.location.port === '' ? 80 : Number(window.location.port));
    const last = connection.push?.last;
    const refused = connection.push?.refused;
    const isAmbient = connection.driver === 'ambient-weather';

    return (
        <ChromeDialog
            title={connection.id}
            onClose={onClose}
            footer={
                <Button colorPalette="tilez" onClick={onClose}>
                    Done
                </Button>
            }
        >
            <Stack gap="4">
                <Text>
                    {isAmbient
                        ? 'In the awnet app: Weather Services → Customized, with the protocol Ambient Weather. Enter these there.'
                        : 'Set the device to send its readings to this address. It must be on your home network.'}
                </Text>
                <CopyField label="Server" value={host} placeholder="192.168.1.10" help={host ? undefined : 'This hub’s address on your home network, such as 192.168.1.10.'} />
                {/* A station appends its readings to the path as it is: hence its "?". */}
                <CopyField label="Path" value={`/push/${name}/${secret}${isAmbient ? '?' : ''}`} help="It holds a secret, so only your device can send here. Keep it to yourself." />
                <CopyField label="Port" value={String(shownPort)} />
                <Stack gap="1">
                    <Text fontWeight="semibold">Last received</Text>
                    {last ? (
                        <>
                            <Text color="fg.muted" fontSize="sm">
                                <Since iso={new Date(last.at).toISOString()} />
                            </Text>
                            <Stack gap="0" fontSize="sm" data-push-fields="">
                                {Object.entries(last.fields).map(([field, value]) => (
                                    <HStack key={field} justify="space-between" gap="4">
                                        <Text fontFamily="mono">{field}</Text>
                                        <Text color="fg.muted" textAlign="end" truncate>{value}</Text>
                                    </HStack>
                                ))}
                            </Stack>
                        </>
                    ) : (
                        <Text color="fg.muted" fontSize="sm">Nothing yet since the hub started. Each number it sends shows here, and is logged.</Text>
                    )}
                </Stack>
                {refused ? (
                    <ChromeNote
                        status="warning"
                        text={
                            <>
                                Refused {refused.count} {refused.count === 1 ? 'time' : 'times'}, the last <Since iso={new Date(refused.last.at).toISOString()} />: {refused.last.reason}.
                            </>
                        }
                    />
                ) : null}
            </Stack>
        </ChromeDialog>
    );
}
