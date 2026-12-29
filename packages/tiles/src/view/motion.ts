// Motion on the dashboard: moves follow the system's wish for reduced motion, and a display's page has
// none at all (docs/specs/displays.md DY-22), since every change on it goes to its screen as a picture.

let isStill = false;

/** Turns all motion off for the page's life: a display's page. */
export function keepStill() : void {
    isStill = true;
}

/** Whether the page has no motion at all (`keepStill`): not even what reduced motion keeps. */
export function isKeptStill() : boolean {
    return isStill;
}

/** Whether moves are skipped: the system asks for reduced motion, or the page is kept still. Read while drawing. */
export function prefersReducedMotion() : boolean {
    return isStill || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
}
