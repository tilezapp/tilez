/** "5 minutes ago", "yesterday", "3 Oct": how long ago, for the admin page's lists. */
export function sinceText(iso: string, now: Date = new Date(), locale?: string) : string {
    const then = new Date(iso);
    const seconds = Math.round((then.getTime() - now.getTime()) / 1000);
    const words = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });

    if (Math.abs(seconds) < 60) {
        return words.format(0, 'second');
    }
    if (Math.abs(seconds) < 3600) {
        return words.format(Math.round(seconds / 60), 'minute');
    }
    if (Math.abs(seconds) < 86_400) {
        return words.format(Math.round(seconds / 3600), 'hour');
    }
    if (Math.abs(seconds) < 7 * 86_400) {
        return words.format(Math.round(seconds / 86_400), 'day');
    }

    const isThisYear = then.getFullYear() === now.getFullYear();

    return then.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: isThisYear ? undefined : 'numeric' });
}
