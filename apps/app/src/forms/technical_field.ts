/**
 * For a field that takes an address, a host, a URL, JSON or anything else a system reads: no capital
 * first letter, no corrections and no spelling marks from the on-screen keyboard. iOS capitalized "Its
 * address" and offered words for it; `autocomplete="off"` did not stop that (the Mac's check of
 * 2026-11-10, keyboard-in-landscape note 3), and it made "setpoint" in a request's JSON "point"
 * (2026-12-28, thermostat-values note 1).
 */
export const TECHNICAL_FIELD = { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } as const;
