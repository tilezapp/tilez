import type { ReactNode } from 'react';
import { Stack, Text } from '@chakra-ui/react';
import type { Bridge } from '@tilez/bridge';
import type { AdminState, ServerInfo, ServerLink } from '../data/casa_server.ts';
import { MenuSection, PanelList, PanelRow } from '../ui/menu_page.tsx';
import { AdminPasswordSection, type PasswordChange } from './admin_password_section.tsx';
import { hubAddressOf } from './hub_address.ts';
import { HubUpdatesSection } from './hub_updates_section.tsx';
import { PairingSection } from './pairing_section.tsx';

// A Tilez Hub's settings (hub-usability.md HB-15): the hub itself, to read; how a new phone, tablet
// or computer gets in (HB-28), apart from the list of browsers and apps (HP-8, QHB-1); its updates;
// its admin password. Each keeps its own title, line and button (server-admin.md §3.5).

export interface SettingsSectionProps {
    shell: Bridge;
    link: ServerLink;
    info: ServerInfo | undefined;
    admin: AdminState | undefined;
    onPasswordChange: (change: PasswordChange) => void;
    onUpdateReady: (isReady: boolean) => void;
}

export function SettingsSection({ shell, link, info, admin, onPasswordChange, onUpdateReady }: SettingsSectionProps) : ReactNode {
    return (
        <Stack gap="12">
            <MenuSection title="Settings" description="This hub, how a new phone, tablet or computer gets in, its updates and its admin password.">
                <PanelList>
                    <PanelRow icon="tag" title="Name" detail={info?.name ?? 'Not known'} data-setting="name" />
                    <PanelRow icon="link" title="Address" detail={hubAddressOf(link, location.origin)} data-setting="address" />
                    <PanelRow icon="circle-info" title="Version" detail={`Tilez Hub ${info?.version ?? ''}`} data-setting="version" />
                </PanelList>
                <Text color="fg.muted" fontSize="sm">
                    The name is chosen when the hub is installed.
                </Text>
            </MenuSection>
            <PairingSection shell={shell} link={link} />
            <HubUpdatesSection shell={shell} link={link} onReady={onUpdateReady} />
            {admin ? <AdminPasswordSection admin={admin} onChange={onPasswordChange} /> : null}
        </Stack>
    );
}
