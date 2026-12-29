// How often something may happen per key (a browser's address, say) in a window of time. Each key
// counts its own window from its first attempt; keys whose window ended are forgotten.

export interface RateLimit {
    /** Counts an attempt; false when the key has used up its window. */
    take(key: string, now?: number) : boolean;
}

export function createRateLimit(limit: number, windowMs: number) : RateLimit {
    const windows = new Map<string, { start: number; count: number }>();

    return {
        take(key, now = Date.now()) {
            for (const [other, window] of windows) {
                if (now - window.start >= windowMs) {
                    windows.delete(other);
                }
            }

            const window = windows.get(key) ?? { start: now, count: 0 };
            windows.set(key, window);
            window.count++;

            return window.count <= limit;
        },
    };
}
