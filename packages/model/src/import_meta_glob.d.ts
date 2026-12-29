// `import.meta.glob`, as the model uses it to find its style files (style_files.ts): Vite's, which the
// app and vitest have, and rolldown's `importGlobPlugin`, which the hub's and the cloud's builds add.
// Declared here so that every package compiling the model's sources knows it.
interface ImportMeta {
    glob(pattern: string, options: { eager: true; import: 'default'; query?: '?raw' }): Record<string, unknown>;
}
