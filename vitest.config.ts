import { defineConfig } from 'vitest/config';
import { iconSetPlugin } from './apps/app/vite/icon_set.ts';

export default defineConfig({
    // The icons the app is built with.
    plugins: [iconSetPlugin()],
    test: {
        include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.{ts,tsx}', 'scripts/test/**/*.test.ts', 'templates/*/test/**/*.test.ts'],
        environment: 'node',
    },
});
