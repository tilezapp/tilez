import type { Form } from '@tilez/driver-sdk';

/**
 * A data source's options, with the settings its connection still has from before they were each
 * data source's: a Tilez weather or Tilez radar connection's place (docs/specs/public-services.md
 * SV-23). Only what the source needs and does not have is filled in; otherwise the same object.
 */
export function withConnectionSettings(form: Form, options: Record<string, unknown>, config: Readonly<Record<string, unknown>>) : Record<string, unknown> {
    const missing = form.fields.filter((field) => field.isRequired && options[field.name] === undefined && config[field.name] !== undefined);

    return missing.length === 0 ? options : { ...options, ...Object.fromEntries(missing.map((field) => [field.name, config[field.name]])) };
}
