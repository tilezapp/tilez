import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

// What the on-screen keyboard leaves of the window (the visual viewport). iOS does not shrink the
// page for its keyboard: it moves the page up instead, by at most the keyboard's height. A layer
// that lies over the whole window (a dialog, the settings) is placed in what is left instead, so
// that nothing it holds goes under the keyboard or off the top (the Mac's checks of 2026-10-17 and
// 2026-11-10, keyboard-in-landscape notes 1 and 2).

export interface UncoveredArea {
    /** Where the visible part starts, in the page's coordinates: how far iOS moved the page up. */
    readonly top: number;
    readonly height: number;
}

/** The part of the page not under the on-screen keyboard while the keyboard is up; undefined otherwise. */
export function useUncoveredArea() : UncoveredArea | undefined {
    const [area, setArea] = useState<UncoveredArea>();

    useEffect(() => {
        const viewport = window.visualViewport;
        if (!viewport) {
            return undefined;
        }

        const measure = () : void => {
            const isCovered = viewport.height < window.innerHeight - 1 || viewport.offsetTop > 1;
            setArea((current) => {
                if (!isCovered) {
                    return undefined;
                }
                if (current && current.top === viewport.offsetTop && current.height === viewport.height) {
                    return current;
                }

                return { top: viewport.offsetTop, height: viewport.height };
            });
        };
        measure();
        viewport.addEventListener('resize', measure);
        viewport.addEventListener('scroll', measure);

        return () => {
            viewport.removeEventListener('resize', measure);
            viewport.removeEventListener('scroll', measure);
        };
    }, []);

    return area;
}

/** Once the keyboard is up, the focused field in `within` is scrolled into view in its own pane. */
export function useFocusedFieldInView(uncovered: UncoveredArea | undefined, within: RefObject<HTMLElement | null>) : void {
    useLayoutEffect(() => {
        const focused = document.activeElement;
        if (!uncovered || !(focused instanceof HTMLElement) || !within.current?.contains(focused)) {
            return;
        }

        focused.scrollIntoView({ block: 'nearest' });
    }, [uncovered, within]);
}
