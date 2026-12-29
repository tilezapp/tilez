import { describe, expect, it } from 'vitest';
import { TileSchema } from '@tilez/model';
import type { IconDefinition } from '../../../src/elements/icon.ts';
import { switchTileLook, type SwitchTile } from '../../../src/tiles/switch/switch_tile.ts';

const icon = (name: string) : IconDefinition => ({ iconName: name, icon: [10, 10, [], '', ''] });
const icons = { on: icon('toggle-large-on'), off: icon('toggle-large-off') };

function switchTile(options: Record<string, unknown> = {}) : SwitchTile {
    return TileSchema.parse({ type: 'switch', label: 'FAN', layout: { x: 1, y: 1, width: 2, height: 2 }, ...(Object.keys(options).length ? { options } : {}) }) as SwitchTile;
}

describe('switch tile (legacy SwitchTile.cs)', () => {
    it('shows the icon and color of its state, a toggle in yellow and gray by default', () => {
        expect(switchTileLook(switchTile(), true, icons)).toEqual({ icon: icons.on, color: '#ffff00' });
        expect(switchTileLook(switchTile(), false, icons)).toEqual({ icon: icons.off, color: '#808080' });
        // Not known yet: off, as the legacy tile showed it.
        expect(switchTileLook(switchTile(), null, icons)).toEqual({ icon: icons.off, color: '#808080' });
    });

    it('takes its icons and colors from its options', () => {
        const tile = switchTile({ onIcon: 'fan', offIcon: 'fan', onColor: '#00ff00', offColor: '#333333' });

        expect(tile.options).toMatchObject({ source: 'primary', onIcon: 'fan', offIcon: 'fan' });
        expect(switchTileLook(tile, true, icons).color).toBe('#00ff00');
    });

    it('takes the tile style of its state, the off one while not known (SW-1)', () => {
        const tile = switchTile({ onStyle: { background: '#aa0000' }, offStyle: { background: '#0000aa', text: '#ffffff' } });

        expect(switchTileLook(tile, true, icons).style).toEqual({ background: '#aa0000' });
        expect(switchTileLook(tile, false, icons).style).toEqual({ background: '#0000aa', text: '#ffffff' });
        expect(switchTileLook(tile, null, icons).style).toEqual({ background: '#0000aa', text: '#ffffff' });
        expect(switchTileLook(switchTile(), true, icons).style).toBeUndefined();
    });
});
