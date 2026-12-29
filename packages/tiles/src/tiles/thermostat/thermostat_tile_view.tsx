import type { CommandArgument, CommandInfo } from '@tilez/driver-sdk';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { drawElements } from '../../elements/layout_elements.ts';
import { CanvasView } from '../../view/canvas_view.tsx';
import { useLegacyIcon } from '../../view/icons.ts';
import { TILE_FONT } from '../../view/theme.ts';
import { useResolvedTileStyle, useTileTextColor } from '../../view/tile_style.ts';
import { useTileEnvironment } from '../../view/tile_environment.ts';
import { useTween } from '../../view/tween.ts';
import { DEFAULT_VALUE_COLOR, GAUGE_MOVE_MS, formatTileNumber, gaugeValues, valueTileElements, withGaugeValues } from '../value/value_tile.ts';
import { SetpointPicker } from './setpoint_picker.tsx';
import {
    allowedModesOf,
    byValuesOf,
    modeChoicesOf,
    modeKindOf,
    modeNameOf,
    numberFormatsOf,
    sendingNamesOf,
    sendingOrder,
    sentReadings,
    separateData,
    setpointRange,
    setpointsFor,
    sourceNamesOf,
    startingSetpoint,
    stateIconOf,
    thermostatData,
    thermostatTileContent,
    type SetpointKey,
    type ThermostatTile,
} from './thermostat_tile.ts';

/** The thermostat role's commands (device-roles.md DR-6). */
const SET_SETPOINT = 'set_setpoint';
const SET_MODE = 'set_mode';

/** Whether a source can be set: not where its driver says it takes no commands at all (TV-7). */
const canSend = (commands: readonly CommandInfo[] | undefined) : boolean => commands === undefined || commands.length > 0;

/** The argument of the command `name`, as the source's driver describes it. */
const argumentOf = (commands: readonly CommandInfo[] | undefined, name: string | undefined) : CommandArgument | undefined => commands?.find((command) => command.name === name)?.argument;

/**
 * The content area of a `thermostat` tile (`thermostatTileContent`), with its live temperature, set
 * point, mode and state. A tap opens the set-point picker; a value set there is shown at once and
 * sent to the set point's driver. A mode chosen there is sent at once (device-roles.md TH-4). A
 * heating and a cooling set point have a source each (thermostat-tile.md TV-1).
 */
export function ThermostatTileView({ tile }: { tile: ThermostatTile }) : ReactNode {
    const byValues = byValuesOf(tile.options);
    // The same hooks either way, in the same order: a thermostat is one source for all three.
    const names = sourceNamesOf(tile.options);
    const environment = useTileEnvironment();
    const [temperatureReadings, setpointReadings, coolingReadings, modeReadings, stateReadings] = environment.useReadingsList(tile, [names.temperature, names.setpoint, names.cooling, names.mode, names.state]);
    // Each value may be set through another source than it is read from (TV-14).
    const sendingNames = sendingNamesOf(tile.options);
    const sendSetpoint = environment.useCommand(tile, sendingNames.setpoint, names.setpoint);
    const sendCooling = environment.useCommand(tile, sendingNames.cooling, names.cooling);
    const sendMode = environment.useCommand(tile, sendingNames.mode, names.mode);
    const setpointCommands = environment.useCommands(tile, sendingNames.setpoint);
    const coolingCommands = environment.useCommands(tile, sendingNames.cooling);
    const modeCommands = environment.useCommands(tile, sendingNames.mode);

    const data = byValues
        ? separateData(byValues, { temperature: temperatureReadings, setpoint: setpointReadings, cooling: coolingReadings, mode: modeReadings, state: stateReadings })
        : thermostatData(setpointReadings);
    const setpointCommand = byValues?.setpoint.command ?? SET_SETPOINT;
    const coolingCommand = byValues?.cooling?.command ?? SET_SETPOINT;
    const modeCommand = byValues ? byValues.mode?.command : SET_MODE;
    const allowedModes = allowedModesOf(tile.options);
    const modeKind = modeKindOf(data.mode, allowedModes);
    const modeValues = argumentOf(modeCommands, modeCommand)?.values ?? [];
    const modes = modeCommand !== undefined && canSend(modeCommands) ? modeChoicesOf(allowedModes, modeValues, data.mode) : [];
    const hasCooling = names.cooling !== undefined;

    const textColor = useTileTextColor(DEFAULT_VALUE_COLOR);
    const stateIcon = useLegacyIcon(stateIconOf(modeKind, data.state)?.name);
    const look = { stateIcon, modeName: modeNameOf(allowedModes, modeValues, data.mode) };
    const content = thermostatTileContent(tile, data, environment.locale, textColor, useResolvedTileStyle().gaugeStyle, look);
    // The dial moves to a new temperature or set point (docs/specs/gauge-styles.md §7).
    const moving = useTween(gaugeValues(content), GAUGE_MOVE_MS);
    // The set point's unit in the picker; a degree sign where the tile shows none.
    const unit = byValues && byValues.setpoint.unit !== '' ? byValues.setpoint.unit : '°';
    const ranges = useMemo(() => {
        const { options } = tile;
        const own = { step: options.step, unit };
        const limits = 'temperature' in options ? options.setpoint : options;
        const cooling = 'temperature' in options ? options.cooling : undefined;

        return {
            setpoint: setpointRange(argumentOf(setpointCommands, setpointCommand), { ...own, min: limits.min, max: limits.max }),
            cooling: setpointRange(argumentOf(coolingCommands, coolingCommand), { ...own, min: cooling?.min, max: cooling?.max }),
        };
    }, [tile, unit, setpointCommands, setpointCommand, coolingCommands, coolingCommand]);
    const setpointFormat = numberFormatsOf(tile.options).setpoint;
    const area = useRef<HTMLDivElement>(null);
    const [anchor, setAnchor] = useState<DOMRect | null>(null);

    const warn = (command: string, value: unknown) => (error: unknown) : void => {
        // The tile shows the failure with its warning mark; this is for the console.
        console.warn(`${tile.label ?? 'thermostat'}: ${command} ${String(value)}: ${error instanceof Error ? error.message : String(error)}`);
    };
    const sendValue = async (key: SetpointKey, choice: number) : Promise<void> => {
        const isCooling = key === 'cooling';
        const [send, command, readings] = isCooling ? [sendCooling, coolingCommand, coolingReadings] : [sendSetpoint, setpointCommand, setpointReadings];

        try {
            await send(command, choice, sentReadings(readings, !byValues, 'setpoint', choice));
        } catch (error) {
            warn(command, choice)(error);
        }
    };
    const pick = async (choices: Partial<Record<SetpointKey, number>>) : Promise<void> => {
        setAnchor(null);

        // One after the other (TV-12): a device that keeps them apart never sees them cross.
        for (const key of sendingOrder(data.cooling ?? null, choices.cooling)) {
            const choice = choices[key];

            if (choice !== undefined) {
                await sendValue(key, choice);
            }
        }
    };
    const chooseMode = (choice: string | number | boolean) : void => {
        if (modeCommand !== undefined) {
            sendMode(modeCommand, choice, sentReadings(modeReadings, !byValues, 'mode', choice)).catch(warn(modeCommand, choice));
        }
    };

    const canSet: Readonly<Record<SetpointKey, boolean>> = { setpoint: canSend(setpointCommands), cooling: canSend(coolingCommands) };
    const applying = setpointsFor(hasCooling, modeKind);
    // While none applies, only the modes (TV-10); without a mode to choose, what there is to set.
    const settable: readonly SetpointKey[] = applying.length > 0 || modes.length > 0 ? applying : hasCooling ? ['setpoint', 'cooling'] : ['setpoint'];
    const shown = settable.filter((key) => canSet[key]);
    const opensCard = shown.length > 0 || modes.length > 0;
    const open = () : void => {
        if (opensCard) {
            setAnchor(area.current?.closest('[data-tile]')?.getBoundingClientRect() ?? area.current?.getBoundingClientRect() ?? null);
        }
    };
    const setpoints = {
        setpoint: { start: startingSetpoint(data.setpoint, data.temperature, ranges.setpoint), current: data.setpoint, range: ranges.setpoint },
        cooling: { start: startingSetpoint(data.cooling ?? null, data.temperature, ranges.cooling), current: data.cooling ?? null, range: ranges.cooling },
    };

    return (
        <div ref={area} style={{ position: 'absolute', inset: 0, cursor: opensCard ? 'pointer' : 'default' }} onClick={open}>
            <CanvasView
                // Everything drawn, so that a change in the editor (the gauge's colors) draws it again.
                deps={[JSON.stringify(content), stateIcon]}
                animate={moving.isMoving}
                draw={(ctx, width, height, now) => drawElements(ctx, { left: 0, top: 0, width, height }, valueTileElements(withGaugeValues(content, moving.at(now)), TILE_FONT))}
            />
            {anchor && (
                <SetpointPicker
                    anchor={anchor}
                    title={tile.label ?? 'Thermostat'}
                    setpoints={setpoints}
                    shown={shown}
                    nowText={data.temperature === null ? '' : `${content.numberText}${unit}`}
                    format={(value) => formatTileNumber(value, setpointFormat, environment.locale)}
                    unit={unit}
                    modes={modes}
                    onMode={chooseMode}
                    followsMode={!byValues}
                    onSet={(choices) => void pick(choices)}
                    onClose={() => setAnchor(null)}
                />
            )}
        </div>
    );
}
