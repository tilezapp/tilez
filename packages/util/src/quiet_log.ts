// A log that writes a line only once in a while: the same text again within the window is dropped.
// For something that retries for ever (a system that cannot be reached, read every 30 s), whose
// lines would otherwise fill a server's log.

export interface QuietLogOptions {
    /** How long the same line stays quiet after it was written. */
    windowMs: number;
    now?: () => number;
}

/** `log`, with a line it wrote within `windowMs` dropped. */
export function quietLog(log: (line: string) => void, options: QuietLogOptions) : (line: string) => void {
    const now = options.now ?? (() => Date.now());
    const written = new Map<string, number>();

    return (line) => {
        const at = now();

        // Forget lines whose window ended, so that the map stays small.
        for (const [text, writtenAt] of written) {
            if (at - writtenAt >= options.windowMs) {
                written.delete(text);
            }
        }

        if (written.has(line)) {
            return;
        }

        written.set(line, at);
        log(line);
    };
}
