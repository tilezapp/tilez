// The query templating of the legacy InfluxDB service (Handlebars-style, rendered by Iridium):
// `{{now`yyyy-MM-dd}}` puts a date, formatted with a .NET custom date format, into a query.
// Only what dashboards use: the names `now`, `today` and `yesterday` (local time), and the
// format specifiers below.

export interface DateTemplateContext {
    readonly now: Date;
}

const TEMPLATE_PATTERN = /\{\{\s*([A-Za-z_]\w*)\s*(?:`([^}]*))?\}\}/g;
const FORMAT_TOKEN = /yyyy|yy|MM|M|dd|d|HH|H|hh|h|mm|m|ss|s|fff|ff|f|tt|'[^']*'|"[^"]*"|\\.|./g;

const pad = (value: number, length: number) : string => String(value).padStart(length, '0');

/** Formats a local date with a .NET custom date and time format string. */
export function formatDate(date: Date, format: string) : string {
    return format.replace(FORMAT_TOKEN, (token) => {
        switch (token) {
            case 'yyyy':
                return pad(date.getFullYear(), 4);
            case 'yy':
                return pad(date.getFullYear() % 100, 2);
            case 'MM':
                return pad(date.getMonth() + 1, 2);
            case 'M':
                return String(date.getMonth() + 1);
            case 'dd':
                return pad(date.getDate(), 2);
            case 'd':
                return String(date.getDate());
            case 'HH':
                return pad(date.getHours(), 2);
            case 'H':
                return String(date.getHours());
            case 'hh':
                return pad(date.getHours() % 12 || 12, 2);
            case 'h':
                return String(date.getHours() % 12 || 12);
            case 'mm':
                return pad(date.getMinutes(), 2);
            case 'm':
                return String(date.getMinutes());
            case 'ss':
                return pad(date.getSeconds(), 2);
            case 's':
                return String(date.getSeconds());
            case 'fff':
                return pad(date.getMilliseconds(), 3);
            case 'ff':
                return pad(Math.floor(date.getMilliseconds() / 10), 2);
            case 'f':
                return String(Math.floor(date.getMilliseconds() / 100));
            case 'tt':
                return date.getHours() < 12 ? 'AM' : 'PM';
            default:
                if (token.length >= 2 && (token[0] === "'" || token[0] === '"')) {
                    return token.slice(1, -1);
                }

                return token.startsWith('\\') ? token.slice(1) : token;
        }
    });
}

function dateValues(now: Date) : Readonly<Record<string, Date>> {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);

    return { now, today, yesterday };
}

/** Renders `{{name`format}}` placeholders. Throws on an unknown name, as the legacy parser did. */
export function renderDateTemplate(template: string, context: DateTemplateContext) : string {
    const values = dateValues(context.now);

    return template.replace(TEMPLATE_PATTERN, (_match, name: string, format: string | undefined) => {
        const date = values[name];
        if (!date) {
            throw new Error(`unknown template value "${name}"`);
        }

        return formatDate(date, format ?? 'yyyy-MM-dd HH:mm:ss');
    });
}
