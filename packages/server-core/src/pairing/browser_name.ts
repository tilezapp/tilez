// A name for a browser paired without a code, from its User-Agent ("Chrome on Android"), as the
// pairing page suggests one. A browser may say anything here; the name is only shown. An iPad's
// Safari presents itself as a Mac: only its page can tell (`isIPad`, from its touch points), so the
// hub names it "on Mac" until the page says so (pairing_module.ts, /api/session/ipad).

export function browserName(userAgent: string | undefined, { isIPad = false }: { isIPad?: boolean } = {}) : string {
    const ua = userAgent ?? '';
    const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const system = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? (isIPad ? 'iPad' : 'Mac') : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';

    return system ? `${browser} on ${system}` : browser;
}
