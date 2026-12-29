// Vite's `?raw` imports (a file's text), for the tests that read source files.
declare module '*?raw' {
    const text: string;
    export default text;
}
