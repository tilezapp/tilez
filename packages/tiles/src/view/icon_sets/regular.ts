import freeIcons from './free_icons.json';
import type { IconSet } from './icon_set.ts';

// The regular icons: the free set, unless the build puts others in this module's place
// (apps/app/vite/icon_set.ts).
export default freeIcons as unknown as IconSet;
