import { useState, type ReactNode } from 'react';
import { Box, Stack, Text } from '@chakra-ui/react';
import { CONTENT_POSITION_LABELS, CONTENT_POSITIONS, type ContentPosition } from '@tilez/model';
import { ScreenRow } from '../forms/form_rows.tsx';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';

// Where a tile's content goes (tile-layout.md TL-2): one row, opening a 3×3 grid to tap (the owner's
// choice, of one 3×3 position or two alignments). The position anchors the content; it does not
// shrink it (TL-3).

export interface ContentPositionRowProps {
    /** What the tile sets; undefined: what is below it shows. */
    value: ContentPosition | undefined;
    /** What it comes to where the tile sets nothing. */
    fallback: ContentPosition;
    /** Where that comes from (tile-editor.md TE-2): "Standard", "Dashboard style", a style's name. */
    source: string;
    onChange: (position: ContentPosition | undefined) => void;
}

export function ContentPositionRow({ value, fallback, source, onChange }: ContentPositionRowProps) : ReactNode {
    const [isOpen, setOpen] = useState(false);
    const shown = value ?? fallback;
    const pick = (position: ContentPosition | undefined) : void => {
        onChange(position);
        setOpen(false);
    };

    return (
        <ScreenRow
            label="Position"
            value={value ? CONTENT_POSITION_LABELS[value] : `${source} (${CONTENT_POSITION_LABELS[fallback]})`}
            isOpen={isOpen}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            screen={
                <Stack gap="5">
                    <Text fontSize="sm" color="fg.muted" px="1">
                        Where the number (on a value tile) or the icon (on a light or a switch) sits in the tile. To make it smaller, use Size.
                    </Text>
                    <SettingsGroup>
                        <SettingsRow title={`${source} (${CONTENT_POSITION_LABELS[fallback]})`} isCurrent={value === undefined} opens={false} onClick={() => pick(undefined)} />
                    </SettingsGroup>
                    <Box display="grid" gridTemplateColumns="repeat(3, 1fr)" gap="2" maxWidth="18rem" alignSelf="center" width="100%" data-testid="content-positions">
                        {CONTENT_POSITIONS.map((position) => {
                            const isChosen = position === shown;

                            return (
                                <Box
                                    as="button"
                                    key={position}
                                    aria-label={CONTENT_POSITION_LABELS[position]}
                                    aria-pressed={value === position}
                                    onClick={() => pick(position)}
                                    aspectRatio="1"
                                    borderRadius="lg"
                                    borderWidth="2px"
                                    borderColor={isChosen ? 'tilez.fg' : 'casa.groupBorder'}
                                    bg={isChosen ? 'bg.muted' : 'bg.panel'}
                                    display="flex"
                                    alignItems="center"
                                    justifyContent="center"
                                    cursor="pointer"
                                    _hover={{ bg: 'bg.muted' }}
                                >
                                    <Box width="30%" height="30%" borderRadius="sm" bg={isChosen ? 'tilez.fg' : 'fg.muted'} opacity={isChosen ? 1 : 0.35} />
                                </Box>
                            );
                        })}
                    </Box>
                </Stack>
            }
        />
    );
}
