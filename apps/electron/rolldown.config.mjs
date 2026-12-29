import { defineConfig } from 'rolldown';

// The main process and the preload script, each bundled into one CommonJS file: the main process
// takes the shared bridge host from @tilez/bridge-node (TypeScript source), and a sandboxed preload
// may not import anything but `electron`.
export default defineConfig({
    input: { main: 'src/main.ts', preload: 'src/preload.ts' },
    platform: 'node',
    external: ['electron'],
    output: {
        dir: 'dist',
        format: 'cjs',
        entryFileNames: '[name].js',
        sourcemap: true,
    },
});
