/** The smallest side (CSS pixels) from which a screen is a tablet's: Android's own line (sw600dp), as the Android shell's; iPhones have 440 at most, iPads 744 or more. */
const TABLET_SMALLEST_SIDE = 600;

export function isPhoneScreen(size: { readonly width: number; readonly height: number }) : boolean {
    return Math.min(size.width, size.height) < TABLET_SMALLEST_SIDE;
}

/**
 * Whether this device is a phone, by its screen and not the app's window: a small tablet held
 * upright, or a narrow window on a computer, has the phone's layout (`md`) but is not one.
 */
export function isPhone() : boolean {
    return isPhoneScreen(window.screen);
}
