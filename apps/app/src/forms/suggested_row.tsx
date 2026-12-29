import { useState, type ReactNode } from 'react';
import { Button, HStack, Input, Stack, Text } from '@chakra-ui/react';
import { SettingsGroup, SettingsRow } from '../settings/settings_ui.tsx';
import { ScreenRow } from './form_rows.tsx';
import type { Suggestion } from './suggestions.ts';
import { TECHNICAL_FIELD } from './technical_field.ts';

// A text field with values to pick (number-fields.md NF-4, NF-5; issue #44): a row opening a screen
// with the values, as other choices do, and "Other…" at the end for one of one's own. A value the
// list does not have shows as it is.

/** From how many values the screen offers a filter, as the other choices do. */
const FILTER_FROM = 12;

export function SuggestedTextRow(props: { label: string; detail?: string | undefined; value: string | undefined; suggestions: readonly Suggestion[]; isOptional: boolean; placeholder?: string | undefined; otherLabel?: ((value: string) => string) | undefined; onChange: (value: string | undefined) => void }) : ReactNode {
    const { label, detail, value, suggestions, isOptional, placeholder, otherLabel, onChange } = props;
    const [isOpen, setOpen] = useState(false);
    const [filter, setFilter] = useState('');
    const [isTyping, setTyping] = useState(false);
    const [typed, setTyped] = useState('');
    const known = suggestions.find((suggestion) => suggestion.value === value);
    // A value of one's own as it is, or as `otherLabel` names it ("Other (#,##0.0)").
    const shown = value === undefined || value === '' ? (placeholder ?? 'None') : known?.detail ? `${known.label} (${known.detail})` : (known?.label ?? otherLabel?.(value) ?? value);
    const needle = filter.trim().toLowerCase();
    const listed = needle === '' ? suggestions : suggestions.filter((suggestion) => `${suggestion.label} ${suggestion.value}`.toLowerCase().includes(needle));

    const close = () : void => {
        setOpen(false);
        setFilter('');
        setTyping(false);
    };
    const choose = (next: string | undefined) : void => {
        onChange(next);
        close();
    };
    const useTyped = () : void => {
        const trimmed = typed.trim();
        choose(trimmed === '' ? undefined : trimmed);
    };

    return (
        <ScreenRow
            label={label}
            value={shown}
            isOpen={isOpen}
            onOpen={() => {
                setTyped(known ? '' : (value ?? ''));
                setOpen(true);
            }}
            onClose={close}
            screen={
                <Stack gap="4" role="listbox" aria-label={label}>
                    {detail ? (
                        <Text fontSize="sm" color="fg.muted" px="1">
                            {detail}
                        </Text>
                    ) : null}
                    {suggestions.length > FILTER_FROM ? <Input aria-label={`Filter ${label.toLowerCase()}`} placeholder="Search…" value={filter} onChange={(event) => setFilter(event.target.value)} {...TECHNICAL_FIELD} /> : null}
                    {isOptional && needle === '' ? (
                        <SettingsGroup>
                            <SettingsRow title={<Text as="span" color="fg.muted">{placeholder ?? 'None'}</Text>} isCurrent={value === undefined || value === ''} opens={false} onClick={() => choose(undefined)} />
                        </SettingsGroup>
                    ) : null}
                    {listed.length > 0 ? (
                        <SettingsGroup>
                            {listed.map((suggestion) => (
                                <SettingsRow key={suggestion.value} title={suggestion.label} detail={suggestion.detail} isCurrent={suggestion.value === value} opens={false} onClick={() => choose(suggestion.value)} />
                            ))}
                        </SettingsGroup>
                    ) : null}
                    {/* One's own (NF-5): a value the list has not, typed. */}
                    <SettingsGroup>
                        <SettingsRow
                            title={<Text as="span" color="tilez.fg">Other…</Text>}
                            detail={value !== undefined && value !== '' && !known ? `Now: ${value}` : undefined}
                            isCurrent={value !== undefined && value !== '' && !known}
                            opens={false}
                            onClick={() => setTyping(true)}
                        />
                        {isTyping ? (
                            <HStack px="4" py="3" gap="2">
                                <Input
                                    aria-label={`Your own ${label.toLowerCase()}`}
                                    autoFocus
                                    {...TECHNICAL_FIELD}
                                    value={typed}
                                    onChange={(event) => setTyped(event.target.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter') {
                                            useTyped();
                                        }
                                    }}
                                />
                                <Button colorPalette="tilez" onClick={useTyped}>
                                    Use
                                </Button>
                            </HStack>
                        ) : null}
                    </SettingsGroup>
                </Stack>
            }
        />
    );
}
