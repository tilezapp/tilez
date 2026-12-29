import { useRef } from 'react';

/**
 * A value as an effect reads it, without restarting it: the Connections dialog resolves the driver
 * anew at each redraw, which a connection's status changing causes, and a test or a wait that
 * started over each time made a connection's page jump (the owner, 2026-11-07).
 */
export function useLatest<T>(value: T) : { readonly current: T } {
    const latest = useRef(value);
    latest.current = value;

    return latest;
}
