import { describe, expect, it } from 'vitest';
import { adminTarget, dashboardRoute } from '../../src/admin/admin_routes.ts';

describe('adminTarget', () => {
    it('opens no section for /admin itself, so that the page goes to the first', () => {
        expect(adminTarget('/admin')).toEqual({ section: undefined });
    });

    it('opens a section by its route', () => {
        expect(adminTarget('/admin/devices')).toEqual({ section: 'devices' });
        expect(adminTarget('/admin/logging')).toEqual({ section: 'logging' });
    });

    it("opens a dashboard's JSON under the dashboards", () => {
        expect(adminTarget(dashboardRoute('main phone'))).toEqual({ dashboard: 'main phone' });
    });

    it('takes a dashboard named after a section from under the dashboards', () => {
        expect(adminTarget(dashboardRoute('users'))).toEqual({ dashboard: 'users' });
    });

    it("still opens a dashboard's JSON at its address before the sections", () => {
        expect(adminTarget('/admin/main-tablet')).toEqual({ dashboard: 'main-tablet' });
    });
});
