import type { ReactNode } from 'react';
import type { Bridge } from '@tilez/bridge';
import { ChromeNote, ChromePage } from '../ui/chrome_page.tsx';

// What a browser shows on Tilez Cloud. Its pages are not in this code: Tilez Cloud's own build puts them
// in the place of this module (vite/cloud_pages.ts). The apps and a Tilez Hub never show them.

export interface CloudPagesProps {
    shell: Bridge;
    route: string;
    /** Whether people can sign in to it with an account. */
    hasAccounts: boolean;
}

export function CloudPages(_props: CloudPagesProps) : ReactNode {
    return (
        <ChromePage title="Tilez Cloud">
            <ChromeNote status="info" text="This build of Tilez does not have Tilez Cloud's pages." />
        </ChromePage>
    );
}
