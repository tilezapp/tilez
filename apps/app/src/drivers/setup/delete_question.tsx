import type { ReactNode } from 'react';
import { Button, Stack, Text } from '@chakra-ui/react';
import type { ScreenTile } from '@tilez/model';
import { ChromeDialog } from '../../ui/chrome_dialog.tsx';

/** Deleting a connection that tiles use: which ones, and keep it or delete it (C-5). */
export function DeleteQuestion({ name, using, onKeep, onDelete }: { name: string; using: readonly { screen: string; tile: ScreenTile }[]; onKeep: () => void; onDelete: () => void }) : ReactNode {
    return (
        <ChromeDialog
            title={`Delete "${name}"?`}
            onClose={onKeep}
            isQuestion
            footer={
                <>
                    <Button variant="outline" onClick={onKeep}>
                        Keep it
                    </Button>
                    <Button colorPalette="red" onClick={onDelete}>
                        Delete
                    </Button>
                </>
            }
        >
            <Stack gap="2">
                <Text>These tiles use it. They will be empty until you give them another connection:</Text>
                {using.map(({ screen, tile }) => (
                    <Text key={tile.id} color="fg.muted">
                        {screen}: {tile.label || tile.type}
                    </Text>
                ))}
            </Stack>
        </ChromeDialog>
    );
}
