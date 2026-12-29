import type { ReactNode } from 'react';
import { Box } from '@chakra-ui/react';
import { CanvasView, drawIcon, useLegacyIcon } from '@tilez/tiles';

/**
 * An icon's name in words, as the editor shows it (editor-usability.md EU-30): `temperature-half` is
 * "Temperature half".
 */
export function iconWords(name: string) : string {
    const words = name.replace(/[-_]+/g, ' ').trim();

    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** An icon by its legacy or Font Awesome name, drawn in a square. */
export function IconGlyph({ name, size = 28, color = '#ffffff' }: { name: string | undefined; size?: number; color?: string }) : ReactNode {
    const icon = useLegacyIcon(name);

    return (
        <Box width={`${size}px`} height={`${size}px`} flex="none">
            <CanvasView deps={[icon, color]} draw={(ctx, width, height) => icon && drawIcon(ctx, icon, { left: 0, top: 0, width, height }, color)} />
        </Box>
    );
}
