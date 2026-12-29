// What a schema check found wrong with a form's value, for the form to say.

export interface SchemaIssue {
    readonly path: readonly PropertyKey[];
    readonly message: string;
    readonly code?: string;
    /** A union's: each alternative's issues, their paths from the union's. */
    readonly errors?: readonly (readonly SchemaIssue[])[];
}

/**
 * The issue to tell. A union that failed says only "Invalid input": its issue is that of the
 * alternative the value was meant for, the one that has all its keys (a camera's typed-in address
 * rather than its source), at its whole path. A union with no such alternative stays as it is.
 */
export function innermostIssue(issue: SchemaIssue) : SchemaIssue {
    const meant = issue.code === 'invalid_union' ? issue.errors?.find((issues) => !issues.some((each) => each.code === 'unrecognized_keys')) : undefined;
    const inner = meant?.[0];

    return inner ? innermostIssue({ ...inner, path: [...issue.path, ...inner.path] }) : issue;
}
