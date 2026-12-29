// What a request may do (docs/specs/casa-server.md CS-24; S2 of docs/iterations/casa-server.md).
// Each route names one permission; a principal has a role, and a role is a set of permissions. On
// tilez-hub the principals are the paired devices; users and their roles come later (S3, S9), as
// more principals with the same permissions, not as new access rules.

export type Permission =
    /** The app bundle and its pages. */
    | 'app'
    | 'dashboards.read'
    /** Saving a dashboard, from a device's editor. */
    | 'dashboards.write'
    /** Deleting, renaming, duplicating and migrating dashboards: the admin page. */
    | 'dashboards.admin'
    /** The paired devices, pairing codes and roles: the admin page. */
    | 'devices.admin'
    /** The bridge into the home network. */
    | 'bridge'
    /** How tilez-cloud's services are used (public-services.md SV-2): the admin page. */
    | 'services.admin'
    /**
     * Publishing the app's releases on tilez-cloud (app-updates AU-17): only with a release key, which
     * may do nothing else; no role has it, so a paired device's token does not reach it.
     */
    | 'releases'
    /** The app's releases and their channels, and the release keys: the admin page. */
    | 'releases.admin';

export type Role = 'admin' | 'reader';

export const ROLES: Readonly<Record<Role, readonly Permission[]>> = {
    admin: ['app', 'dashboards.read', 'dashboards.write', 'dashboards.admin', 'devices.admin', 'bridge', 'services.admin', 'releases.admin'],
    // A wall tablet that shows its dashboard live: it reads, and its drivers reach the devices.
    reader: ['app', 'dashboards.read', 'bridge'],
};

export const isRole = (value: unknown) : value is Role => value === 'admin' || value === 'reader';

export function may(role: Role, permission: Permission) : boolean {
    return ROLES[role].includes(permission);
}

/** tilez-hub's one space; tilez-cloud has a space per account (S6). */
export const HOME_SPACE = 'home';
