import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Box, Stack, Text } from '@chakra-ui/react';
import { isOwnBuild } from '../diagnostics/app_version.ts';
import { SettingsGroup, SettingsRow } from './settings_ui.tsx';

// "Licenses", a part of the settings (docs/specs/settings.md §4.7): what Tilez uses from others, each
// with its license, as those licenses ask of every copy. The list is made by scripts/third-party.mjs
// for the app, its shells and Tilez Hub together, and loaded only here.

export interface License {
    name: string;
    /** The license's own name, such as MIT. */
    license: string;
    /** The packages under this text, with their versions; none for what is not a package. */
    packages: string[];
    text: string;
    /** Only in someone's own build, from the public code. */
    isInOwnBuilds?: boolean;
}

function detailOf({ license, packages }: License) : string {
    return packages.length > 1 ? `${license} · ${packages.length} packages` : license;
}

export function LicensesPart() : ReactNode {
    const [licenses, setLicenses] = useState<readonly License[]>([]);
    const [opened, setOpened] = useState<string>();

    useEffect(() => {
        void import('./licenses.json').then(({ default: list }) => setLicenses((list as License[]).filter((license) => isOwnBuild || !license.isInOwnBuilds)));
    }, []);

    return (
        <Stack gap="4">
            <Text color="fg.muted">Tilez is made with the work of many others. Tap a name to read its license.</Text>
            {licenses.length > 0 ? (
                <SettingsGroup>
                    {licenses.map((license) => {
                        const isOpen = opened === license.name;

                        return (
                            <Fragment key={license.name}>
                                <SettingsRow
                                    title={license.name}
                                    detail={detailOf(license)}
                                    wraps
                                    isExpanded={isOpen}
                                    onClick={() => setOpened(isOpen ? undefined : license.name)}
                                />
                                {isOpen ? (
                                    <Box px="4" py="3" bg="bg.muted" userSelect="text">
                                        {license.packages.length > 1 ? (
                                            <Text fontSize="sm" color="fg.muted" mb="3">
                                                {license.packages.join(', ')}
                                            </Text>
                                        ) : null}
                                        <Text fontSize="sm" whiteSpace="pre-wrap" overflowWrap="anywhere" data-testid="license-text">
                                            {license.text}
                                        </Text>
                                    </Box>
                                ) : null}
                            </Fragment>
                        );
                    })}
                </SettingsGroup>
            ) : null}
        </Stack>
    );
}
