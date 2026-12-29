// The admin page's routes (docs/specs/server-admin.md §3.5): a section at /admin/<section>, a
// dashboard's JSON at /admin/dashboards/<name>; /admin/<name>, a dashboard's address before the
// sections, still opens its JSON.

/**
 * The sections' routes under /admin, in the side menu's order; `pairing`, `password` and `updates`
 * were sections before Settings took them in (hub-usability.md HB-15), and lead there.
 */
export const ADMIN_SECTION_PATHS = ['overview', 'dashboards', 'devices', 'logging', 'settings', 'pairing', 'password', 'updates'] as const;

/** A route that was a section of its own, and the section that holds it now. */
export const ADMIN_SECTION_MOVED: Readonly<Partial<Record<AdminSectionPath, AdminSectionPath>>> = { pairing: 'settings', password: 'settings', updates: 'settings' };

export type AdminSectionPath = (typeof ADMIN_SECTION_PATHS)[number];

export type AdminTarget = { section: AdminSectionPath | undefined } | { dashboard: string };

const isSectionPath = (part: string) : part is AdminSectionPath => (ADMIN_SECTION_PATHS as readonly string[]).includes(part);

/** A dashboard's JSON page. */
export const dashboardRoute = (name: string) : string => `/admin/dashboards/${encodeURIComponent(name)}`;

/** What a route under /admin opens: a section (none for /admin itself), or a dashboard's JSON. */
export function adminTarget(route: string) : AdminTarget {
    const parts = route.split('/').slice(2);
    const [first, second] = parts;

    if (first === 'dashboards' && second !== undefined) {
        return { dashboard: decodeURIComponent(parts.slice(1).join('/')) };
    }

    if (first !== undefined && !isSectionPath(first)) {
        return { dashboard: decodeURIComponent(parts.join('/')) };
    }

    return { section: first };
}
