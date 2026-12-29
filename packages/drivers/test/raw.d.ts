// Vite's `?raw` imports (a file's text), for the tests that read recorded pages.
declare module '*?raw' {
    const text: string;
    export default text;
}
