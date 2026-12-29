// One object laid over another, at every depth: what `over` gives wins, what it leaves out is kept.
// For settings written as JSON over settings made in code (a graph tile's Chart.js options), so
// `over` is plain data, while `base` may hold functions and other objects, which are kept as they
// are where `over` does not replace them.

/** Keys that would reach an object's prototype: never copied. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A plain object (from JSON, or an object literal): not a list, a function, a class's instance or null. */
export function isPlainObject(value: unknown) : value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }

    const prototype = Object.getPrototypeOf(value) as unknown;

    return prototype === Object.prototype || prototype === null;
}

/**
 * `over` laid over `base`: plain objects on both sides are merged, key by key; anything else in
 * `over` (a value, a list, null) replaces what `base` has. Neither is changed; what is merged is new.
 */
export function deepMerge<T>(base: T, over: unknown) : T {
    if (!isPlainObject(over)) {
        return (over === undefined ? base : over) as T;
    }

    if (!isPlainObject(base)) {
        return deepMerge({}, over) as T;
    }

    const merged: Record<string, unknown> = { ...base };

    for (const [key, value] of Object.entries(over)) {
        if (UNSAFE_KEYS.has(key)) {
            continue;
        }

        merged[key] = deepMerge(merged[key], value);
    }

    return merged as T;
}
