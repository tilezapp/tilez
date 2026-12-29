import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Box, Portal } from '@chakra-ui/react';

// Names by touch (editor-usability.md EU-27): a long press on an icon button of edit mode shows its
// name, as a tooltip does for a mouse, and does nothing else. A mouse has the button's own tooltip
// (`title`); touch has no hover.

/** How long a press is held before the name shows. */
const LONG_PRESS_MS = 500;
/** How far the finger may move and still be pressing the button. */
const SLACK_PX = 10;
/** How long the name stays once the finger is lifted. */
const SHOWN_AFTER_MS = 1_500;
/** Between the name and the button, and the screen's edge. */
const GAP_PX = 8;
/** Nearer the screen's top than this, below the status bar, the name shows below the button. */
const ROOM_ABOVE_PX = 48;

/**
 * The top inset (`--casa-top-inset`: the status bar, the notch, a window's title bar) in pixels, as
 * the page's root is padded by it (index.css): an iPhone's buttons sit below it, and a name above them
 * would be in the status bar (the Mac's editor-tools results, note 2).
 */
function topInsetPx() : number {
    const root = document.getElementById('root');

    return root ? parseFloat(getComputedStyle(root).paddingTop) || 0 : 0;
}

interface Press {
    readonly x: number;
    readonly y: number;
    readonly timer: number;
}

/** The name over the button, centered on it and kept on the screen. */
function NameBubble({ name, over }: { name: string; over: DOMRect }) : ReactNode {
    const bubble = useRef<HTMLDivElement>(null);
    const [left, setLeft] = useState(over.left + over.width / 2);
    const isBelow = over.top - topInsetPx() < ROOM_ABOVE_PX;

    useLayoutEffect(() => {
        const half = (bubble.current?.offsetWidth ?? 0) / 2;
        const center = over.left + over.width / 2;

        setLeft(Math.min(Math.max(center, GAP_PX + half), window.innerWidth - GAP_PX - half));
    }, [over]);

    return (
        <Portal>
            <Box
                ref={bubble}
                className="chrome"
                role="tooltip"
                position="fixed"
                left={`${left}px`}
                top={`${isBelow ? over.bottom + GAP_PX : over.top - GAP_PX}px`}
                transform={isBelow ? 'translateX(-50%)' : 'translate(-50%, -100%)'}
                zIndex="tooltip"
                pointerEvents="none"
                whiteSpace="nowrap"
                bg="casa.raised"
                color="white"
                fontSize="sm"
                px="2.5"
                py="1"
                borderRadius="md"
                border="1px solid"
                borderColor="casa.line"
                boxShadow="lg"
            >
                {name}
            </Box>
        </Portal>
    );
}

/**
 * Its child, one icon button, shows `name` on a long press by touch, and that press does nothing
 * else: its click is dropped. It takes no room of its own (`display: contents`).
 */
export function NamedByTouch({ name, children }: { name: string; children: ReactNode }) : ReactNode {
    const [shownOver, setShownOver] = useState<DOMRect>();
    const press = useRef<Press | undefined>(undefined);
    const hideTimer = useRef<number | undefined>(undefined);
    const hasShown = useRef(false);

    useEffect(
        () => () => {
            clearTimeout(press.current?.timer);
            clearTimeout(hideTimer.current);
        },
        [],
    );

    const endPress = () : void => {
        clearTimeout(press.current?.timer);
        press.current = undefined;

        if (hasShown.current) {
            clearTimeout(hideTimer.current);
            hideTimer.current = window.setTimeout(() => setShownOver(undefined), SHOWN_AFTER_MS);
        }
    };

    const startPress = (event: PointerEvent<HTMLSpanElement>) : void => {
        const button = event.currentTarget.firstElementChild;

        if (event.pointerType !== 'touch' || !(button instanceof HTMLElement)) {
            return;
        }

        hasShown.current = false;
        clearTimeout(press.current?.timer);
        press.current = {
            x: event.clientX,
            y: event.clientY,
            timer: window.setTimeout(() => {
                hasShown.current = true;
                clearTimeout(hideTimer.current);
                setShownOver(button.getBoundingClientRect());
            }, LONG_PRESS_MS),
        };
    };

    return (
        <span
            style={{ display: 'contents' }}
            onPointerDown={startPress}
            onPointerMove={(event) => {
                const pressed = press.current;

                if (pressed && (Math.abs(event.clientX - pressed.x) > SLACK_PX || Math.abs(event.clientY - pressed.y) > SLACK_PX)) {
                    endPress();
                }
            }}
            onPointerUp={endPress}
            onPointerCancel={endPress}
            onClickCapture={(event) => {
                if (hasShown.current) {
                    event.preventDefault();
                    event.stopPropagation();
                    hasShown.current = false;
                }
            }}
            // A long touch opens no menu of the system's over the name.
            onContextMenu={(event) => {
                if (press.current || hasShown.current) {
                    event.preventDefault();
                }
            }}
        >
            {children}
            {shownOver ? <NameBubble name={name} over={shownOver} /> : null}
        </span>
    );
}
