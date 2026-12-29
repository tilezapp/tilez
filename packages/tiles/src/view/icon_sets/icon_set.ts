/** The icons of one style, as scripts/extract-icons.mjs writes them. */
export interface IconSet {
    /** Name to `[width, height, path]`. */
    icons: Record<string, [number, number, string | string[]]>;
    /** Alias to name. */
    aliases: Record<string, string>;
}
