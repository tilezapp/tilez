import type { ReactNode } from 'react';
import { Box } from '@chakra-ui/react';
import { BRAND_DARK_GREEN, BRAND_GREEN } from './theme.ts';
import { IconGlyph } from './icon_glyph.tsx';

// The brand's look for the screens a new person sees (docs/specs/accounts-and-storage.md AS-1, AS-2,
// AS-4): the picture of a home at dusk, faint over black, and the icon's greens (theme.ts).

/**
 * The first screen's picture (the owner, 2026-11-05): over black, at this opacity, from 0 (only black)
 * to 1 (the picture as it is). One number, to tweak the look.
 */
const PICTURE_OPACITY = 0.12;
const PICTURE = './first-start-background.jpg';

/** A page over the picture, which lies still while the page scrolls over it. */
export function PictureBackdrop({ children, 'data-testid': testId }: { children: ReactNode; 'data-testid'?: string }) : ReactNode {
    return (
        <Box className="chrome" position="relative" height="100%" bg="black" color="fg" colorPalette="tilez" data-testid={testId}>
            <Box position="absolute" inset="0" backgroundImage={`url(${PICTURE})`} backgroundSize="cover" backgroundPosition="center" opacity={PICTURE_OPACITY} pointerEvents="none" />
            <Box position="relative" height="100%" overflowY="auto" overscrollBehavior="none">
                {children}
            </Box>
        </Box>
    );
}

/** An icon in white on a small tile of the icon's greens, as the house on the app's icon: the rows of Load and Home. */
export function IconTile({ name, size = 36 }: { name: string; size?: number }) : ReactNode {
    return (
        <Box
            flexShrink={0}
            width={`${size}px`}
            height={`${size}px`}
            borderRadius="lg"
            display="flex"
            alignItems="center"
            justifyContent="center"
            bg={`linear-gradient(135deg, ${BRAND_GREEN}, ${BRAND_DARK_GREEN})`}
            borderWidth="1px"
            borderColor="rgba(255, 255, 255, 0.12)"
        >
            <IconGlyph name={name} size={Math.round(size * 0.5)} color="#ffffff" />
        </Box>
    );
}
