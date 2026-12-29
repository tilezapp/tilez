import type { ReactNode } from 'react';
import { drawElements } from '../../elements/layout_elements.ts';
import { CanvasView } from '../../view/canvas_view.tsx';
import { useLegacyIcon } from '../../view/icons.ts';
import { useTapCommand } from '../../view/tap_command.ts';
import { useTileEnvironment } from '../../view/tile_environment.ts';
import { useTileTextColor } from '../../view/tile_style.ts';
import { ACTION_ICON_COLOR, actionTileElements, type ActionTile } from './action_tile.ts';

/** The content area of an `action` tile: its icon; a tap sends its command, or goes to its screen (tiles.md TA-9). */
export function ActionTileView({ tile }: { tile: ActionTile }) : ReactNode {
    const environment = useTileEnvironment();
    const tap = useTapCommand(tile, tile.options.source);
    const icon = useLegacyIcon(tile.options.icon);
    const color = useTileTextColor(ACTION_ICON_COLOR);
    const screen = tile.tap?.kind === 'screen' ? tile.tap.screen : undefined;
    const { command, argument } = tile.options;

    const onTap = () : void => {
        if (screen !== undefined) {
            environment.showScreen?.(screen);
        } else if (command !== undefined) {
            void tap(command, argument);
        }
    };

    return (
        <div style={{ position: 'absolute', inset: 0, cursor: 'pointer' }} onClick={onTap}>
            <CanvasView deps={[icon, color]} draw={(ctx, width, height) => drawElements(ctx, { left: 0, top: 0, width, height }, actionTileElements(icon, color))} />
        </div>
    );
}
