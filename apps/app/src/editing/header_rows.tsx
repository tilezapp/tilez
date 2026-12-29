import { useState, type ReactNode } from 'react';
import { Button, HStack, IconButton, Input, Stack, Text } from '@chakra-ui/react';
import { formatHeaders, headersProblem, parseHeaders } from '@tilez/drivers/config';
import { TECHNICAL_FIELD } from '../forms/technical_field.ts';
import { IconGlyph } from '../ui/icon_glyph.tsx';

// A connection's HTTP headers (docs/specs/http-api-driver.md HA-2): a row each, its name shown and
// its value hidden. A value kept is never shown again: its field is empty, and typing in it replaces
// it. The whole is one credential, a line per header.

interface HeaderRow {
    readonly id: number;
    readonly name: string;
    readonly typed: string;
    /** The value kept, which the row does not show. */
    readonly saved?: string;
}

const textOf = (rows: readonly HeaderRow[]) : string => formatHeaders(rows.map(({ name, typed, saved }) => ({ name, value: typed.trim() === '' ? (saved ?? '') : typed })));

export function HeaderRows({ value, onChange }: { value: string; onChange: (value: string) => void }) : ReactNode {
    const [rows, setRows] = useState<readonly HeaderRow[]>(() => parseHeaders(value).map((header, id) => ({ id, name: header.name, typed: '', saved: header.value })));

    const change = (next: readonly HeaderRow[]) : void => {
        setRows(next);
        onChange(textOf(next));
    };
    const set = (id: number, changed: Partial<HeaderRow>) : void => change(rows.map((row) => (row.id === id ? { ...row, ...changed } : row)));
    const add = () : void => change([...rows, { id: Math.max(-1, ...rows.map((row) => row.id)) + 1, name: '', typed: '' }]);

    const problem = headersProblem(textOf(rows));

    return (
        <Stack gap="2" width="full" align="start">
            {rows.map(({ id, name, typed, saved }, index) => (
                <HStack key={id} gap="2" width="full">
                    <Input aria-label={`Header ${index + 1}: name`} flex="2" minW="0" placeholder="Name" autoComplete="off" {...TECHNICAL_FIELD} value={name} onChange={(event) => set(id, { name: event.target.value })} />
                    <Input
                        aria-label={`Header ${index + 1}: value`}
                        flex="3"
                        minW="0"
                        type="password"
                        autoComplete="off"
                        placeholder={saved === undefined ? 'Value' : 'Saved. Type to change it.'}
                        {...TECHNICAL_FIELD}
                        value={typed}
                        onChange={(event) => set(id, { typed: event.target.value })}
                    />
                    <IconButton aria-label={`Remove header ${index + 1}`} title="Remove" variant="ghost" flex="none" onClick={() => change(rows.filter((row) => row.id !== id))}>
                        <IconGlyph name="trash" size={18} color="#f87171" />
                    </IconButton>
                </HStack>
            ))}
            {problem !== undefined ? <Text fontSize="sm" color="orange.300">{`${problem}.`}</Text> : null}
            <Button variant="outline" size="sm" onClick={add}>
                Add a header
            </Button>
        </Stack>
    );
}
