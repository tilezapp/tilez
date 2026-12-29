import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { CARD_BUTTON, CARD_COLORS, CardButton, PickerCard, stopEvent } from '../../view/picker_card.tsx';
import { TILE_FONT_FAMILY } from '../../view/theme.ts';
import { SETPOINT_COLORS, apartRanges, stepSetpoint, type SetpointKey, type SetpointRange, type ThermostatModeChoice } from './thermostat_tile.ts';

// The set-point picker (docs/specs/tiles.md §5): a card over the tile with the set point large in
// the middle, − and + beside it (held, they repeat), and Close and Set. No set point is sent before
// Set. Its range and step are the set-point command's (device-roles.md TH-3), within the tile's own
// limits. Where the thermostat has modes, a row of them: a tap sends one at once (TH-4). With a
// heating and a cooling set point that both apply, a row for each (thermostat-tile.md TV-10), kept a
// step apart; with none, as while it is off, only the modes.

/** A held − or + repeats after this, then every `REPEAT_MS`. */
const REPEAT_AFTER_MS = 400;
const REPEAT_MS = 110;

/** One set point the card can set. */
export interface PickerSetpoint {
    /** Where it starts (`startingSetpoint`): as it is now, until it is changed on the card. */
    readonly start: number;
    /** As it is now, to tell whether Set changes it; null when unknown. */
    readonly current: number | null;
    readonly range: SetpointRange;
}

const SETPOINT_NAMES: Readonly<Record<SetpointKey, string>> = { setpoint: 'Heating', cooling: 'Cooling' };

export interface SetpointPickerProps {
    /** The tile's place on the page. */
    anchor: DOMRect;
    /** The tile's label, at the top. */
    title: string;
    /** The set points there are; a change to one is kept while the mode hides it. */
    setpoints: Readonly<Record<SetpointKey, PickerSetpoint>>;
    /** Those that apply now (`setpointsFor`) and can be set: a row for each. */
    shown: readonly SetpointKey[];
    /** The room's temperature as the tile shows it, with its unit; empty when unknown. */
    nowText: string;
    /** A set point's number as the card shows it (the tile's format). */
    format(value: number) : string;
    /** Its unit after the number: at half size, except a lone degree sign. */
    unit: string;
    /** The modes to choose from; none: no row of modes. */
    modes?: readonly ThermostatModeChoice[] | undefined;
    onMode?: ((value: string | number | boolean) => void) | undefined;
    /** Whether another mode has a set point of its own under the same name (a device's, DR-7): a change made for the old mode is dropped. */
    followsMode?: boolean | undefined;
    /** The set points that were changed, of those shown. */
    onSet(values: Partial<Record<SetpointKey, number>>) : void;
    onClose() : void;
}

function StepButton({ label, steps, isDisabled, onStep }: { label: string; steps: number; isDisabled: boolean; onStep: (steps: number) => void }) : ReactNode {
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const stopRepeating = () : void => {
        clearTimeout(timer.current);
        timer.current = undefined;
    };
    useEffect(() => stopRepeating, []);
    useEffect(() => {
        if (isDisabled) {
            stopRepeating();
        }
    }, [isDisabled]);

    const press = (event: PointerEvent) : void => {
        stopEvent(event);
        if (isDisabled || event.button !== 0) {
            return;
        }
        onStep(steps);
        const repeat = () : void => {
            onStep(steps);
            timer.current = setTimeout(repeat, REPEAT_MS);
        };
        timer.current = setTimeout(repeat, REPEAT_AFTER_MS);
    };

    return (
        <button
            type="button"
            aria-label={label}
            disabled={isDisabled}
            onPointerDown={press}
            onPointerUp={stopRepeating}
            onPointerLeave={stopRepeating}
            onPointerCancel={stopRepeating}
            onContextMenu={(event) => event.preventDefault()}
            // A press steps on the pointer; a click from the keyboard (Enter, Space) has no pointer.
            onClick={(event) => {
                stopEvent(event);
                if (event.detail === 0 && !isDisabled) {
                    onStep(steps);
                }
            }}
            style={{
                ...CARD_BUTTON,
                width: 56,
                height: 56,
                flex: 'none',
                borderRadius: 28,
                background: CARD_COLORS.raised,
                fontSize: 30,
                lineHeight: '56px',
                opacity: isDisabled ? 0.35 : 1,
                cursor: isDisabled ? 'default' : 'pointer',
            }}
        >
            {steps < 0 ? '−' : '+'}
        </button>
    );
}

export function SetpointPicker({ anchor, title, setpoints, shown, nowText, format, unit, modes = [], onMode, followsMode = false, onSet, onClose }: SetpointPickerProps) : ReactNode {
    // Set points changed on the card, not sent yet.
    const [edits, setEdits] = useState<Readonly<Partial<Record<SetpointKey, number>>>>({});
    const valuesOf = (from: typeof edits) : Record<SetpointKey, number> => ({ setpoint: from.setpoint ?? setpoints.setpoint.start, cooling: from.cooling ?? setpoints.cooling.start });
    const values = valuesOf(edits);
    // Set has the focus, so that Enter sets; Close where there is nothing to set.
    const setButton = useRef<HTMLButtonElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const hasSetpoint = shown.length > 0;

    const hasBoth = shown.length > 1;
    const [onlyKey] = hasBoth ? [] : shown;
    const ownRanges = { setpoint: setpoints.setpoint.range, cooling: setpoints.cooling.range };
    const rangesFor = (at: Readonly<Record<SetpointKey, number>>) : Record<SetpointKey, SetpointRange> => (hasBoth ? apartRanges(ownRanges, at) : ownRanges);
    const ranges = rangesFor(values);

    const step = (key: SetpointKey, steps: number) : void => setEdits((previous) => {
        const from = valuesOf(previous);

        return { ...previous, [key]: stepSetpoint(from[key], steps, rangesFor(from)[key]) };
    });
    const confirm = () : void => {
        const isChanged = (key: SetpointKey) : boolean => {
            const { current } = setpoints[key];

            // Of two, only one that was touched: the other's start may be rounded, or within limits it is outside of.
            return (!hasBoth || edits[key] !== undefined) && (current === null || Math.abs(current - values[key]) >= 0.01);
        };
        const changed = shown.filter(isChanged);

        // Set without a change sends nothing.
        if (changed.length === 0) {
            onClose();
        } else {
            onSet(Object.fromEntries(changed.map((key) => [key, values[key]])));
        }
    };

    // The arrow keys step, wherever the focus is; not with two set points, where they would not say which.
    useEffect(() => {
        if (onlyKey === undefined) {
            return undefined;
        }

        const onKey = (event: KeyboardEvent) : void => {
            const steps = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0;
            if (steps !== 0) {
                event.preventDefault();
                step(onlyKey, steps);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [onlyKey, setpoints]);

    const numberSize = hasBoth ? 44 : 56;

    return (
        <PickerCard anchor={anchor} title={title} aside={nowText === '' ? undefined : `now ${nowText}`} label={hasSetpoint ? 'set point' : 'mode'} initialFocus={hasSetpoint ? setButton : closeButton} onClose={onClose}>
            {shown.map((key) => {
                const value = values[key];
                const range = ranges[key];
                const name = SETPOINT_NAMES[key];

                return (
                    <div key={key} role="group" aria-label={hasBoth ? name : undefined} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: hasBoth ? '14px 0' : '18px 0' }}>
                        <StepButton label={hasBoth ? `${name}: lower` : 'Lower'} steps={-1} isDisabled={value <= range.min} onStep={(steps) => step(key, steps)} />
                        <div style={{ textAlign: 'center', flex: 1, minWidth: 0, whiteSpace: 'nowrap' }}>
                            {hasBoth ? <div style={{ fontSize: 13, color: SETPOINT_COLORS[key] }}>{name}</div> : null}
                            <div aria-live="polite" style={{ font: `${numberSize}px/1 ${TILE_FONT_FAMILY}` }}>
                                {format(value)}
                                {/* A degree sign is small already; a unit with letters (°C) at half size. */}
                                {unit.trim() === '°' ? '°' : <span style={{ fontSize: numberSize / 2, verticalAlign: 'top', marginLeft: 2 }}>{unit.trim()}</span>}
                            </div>
                        </div>
                        <StepButton label={hasBoth ? `${name}: higher` : 'Higher'} steps={1} isDisabled={value >= range.max} onStep={(steps) => step(key, steps)} />
                    </div>
                );
            })}

            {modes.length > 0 && onMode ? (
                // Sent at once, unlike the set point (TH-4); the tile shows it.
                <div role="group" aria-label="mode" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 14 }}>
                    {modes.map((each) => (
                        <button
                            key={String(each.value)}
                            type="button"
                            aria-pressed={each.isCurrent}
                            // The mode it is in, but not one the tile allows: shown, not to be chosen.
                            disabled={each.isFixed}
                            onClick={(event) => {
                                stopEvent(event);
                                if (each.isCurrent) {
                                    return;
                                }
                                if (followsMode) {
                                    setEdits({});
                                }
                                onMode(each.value);
                                // Enter then sets, instead of pressing the mode's button again.
                                setButton.current?.focus({ preventScroll: true });
                            }}
                            style={{ ...CARD_BUTTON, flex: '1 1 auto', height: 40, padding: '0 12px', borderRadius: 20, background: each.isCurrent ? CARD_COLORS.accent : CARD_COLORS.raised, font: `16px ${TILE_FONT_FAMILY}`, ...(each.isFixed ? { opacity: 0.6, cursor: 'default' } : {}) }}
                        >
                            {each.label}
                        </button>
                    ))}
                </div>
            ) : null}

            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
                <CardButton label="Close" buttonRef={closeButton} onPress={onClose} />
                <CardButton label="Set" isMain isDisabled={!hasSetpoint} buttonRef={setButton} onPress={confirm} />
            </div>
        </PickerCard>
    );
}
