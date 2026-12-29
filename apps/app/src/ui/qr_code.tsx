import type { ReactNode } from 'react';
import { Box } from '@chakra-ui/react';
import { renderSVG } from 'uqr';

/** A QR code of `value`: dark on white, with a narrow border, as a camera reads it best. */
export function QrCode({ value, size = '44', testId }: { value: string; size?: string; testId?: string }) : ReactNode {
    return (
        <Box
            bg="white"
            p="2"
            borderRadius="md"
            width={size}
            height={size}
            data-testid={testId}
            dangerouslySetInnerHTML={{ __html: renderSVG(value, { border: 1 }) }}
            css={{ '& svg': { width: '100%', height: '100%' } }}
        />
    );
}
