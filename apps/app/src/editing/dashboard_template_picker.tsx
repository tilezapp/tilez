import { useMemo, useState, type ReactNode } from 'react';
import { Box, Stack, Text } from '@chakra-ui/react';
import { BUILT_IN_DASHBOARD_TEMPLATES, STYLE_DEFAULTS, tileStylesReplacedBy, tilesWithOwnStyle, type Dashboard, type DashboardTemplate, type Tile } from '@tilez/model';
import { CanvasMagnificationContext, TileEnvironmentContext, TileView, cssColor, previewTileOf, sampleEnvironment, useTileEnvironment } from '@tilez/tiles';
import { useStyleLibrary } from '../data/style_library.ts';
import { Working } from '../drivers/setup/steps.tsx';
import { ChromeDialog } from '../ui/chrome_dialog.tsx';
import { ChromeNote } from '../ui/chrome_page.tsx';
import { ConfirmDialog } from '../ui/confirm_dialog.tsx';
import { useElementSize } from '../ui/use_element_size.ts';
import { newTileOf } from './dashboard_edits.ts';

// Dashboard style templates (style-templates spec SY-7, SY-8): a grid of the built-in ones, each
// shown as a few sample tiles on its background, at its spacing, in its tile style.

/** The sample tiles of a preview, side by side: a value, a switch on, a light at 60 % (as TY-5's samples). */
const SAMPLES = [
    { type: 'value', title: 'Living room' },
    { type: 'switch', title: 'Plug' },
    { type: 'light', title: 'Lamp' },
] as const;

/** A sample tile's side on the screen, in pixels, before the preview is scaled to its cell. */
const SAMPLE_SIDE = 110;
const MAX_SCALE = 3;

/** The samples' width and height laid out with a margin and a spacing. */
const samplesSize = (margin: number, spacing: number) : { width: number; height: number } => ({
    width: 2 * margin + SAMPLES.length * SAMPLE_SIDE + (SAMPLES.length - 1) * spacing,
    height: 2 * margin + SAMPLE_SIDE,
});

/** Every preview's shape, the same for all (the Chrome check, 2026-11-09: rows of different heights): the samples' at the default spacing. */
const PREVIEW = samplesSize(STYLE_DEFAULTS.grid.margin, STYLE_DEFAULTS.grid.spacing);

/** The template's look as a few sample tiles, scaled to the width of its cell. */
function TemplatePreview({ template }: { template: DashboardTemplate }) : ReactNode {
    const live = useTileEnvironment();
    const environment = useMemo(() => {
        const sample = sampleEnvironment(live);

        return { ...sample, tileStyles: template.tileStyles };
    }, [live, template]);
    const tiles = useMemo(() => SAMPLES.flatMap(({ type, title }) : Tile[] => {
        const tile = newTileOf(type, { width: 1, height: 1 });

        return tile.type === 'group' ? [] : [previewTileOf(tile, title)];
    }), []);
    const [ref, box] = useElementSize<HTMLDivElement>();
    const margin = template.grid?.margin ?? STYLE_DEFAULTS.grid.margin;
    const spacing = template.grid?.spacing ?? STYLE_DEFAULTS.grid.spacing;
    const { width, height } = samplesSize(margin, spacing);
    // Fitted into the common shape, centered on the template's background.
    const scale = box.width > 0 ? Math.min(MAX_SCALE, box.width / width, box.height / height) : 0;

    return (
        // `inert`: a picture of tiles, not tiles to use. The light's chip in it was a button inside the template's button, and opened the light's card (the Mac's check of 2026-11-10, note 1).
        <Box ref={ref} width="100%" aspectRatio={PREVIEW.width / PREVIEW.height} position="relative" pointerEvents="none" inert borderRadius="md" overflow="hidden" style={{ background: cssColor(template.background ?? STYLE_DEFAULTS.background) }}>
            {scale > 0 ? (
                <div style={{ position: 'absolute', left: (box.width - width * scale) / 2, top: (box.height - height * scale) / 2, width, height, transform: `scale(${scale})`, transformOrigin: '0 0' }}>
                    <TileEnvironmentContext.Provider value={environment}>
                        <CanvasMagnificationContext.Provider value={Math.max(1, scale)}>
                            {tiles.map((tile, index) => (
                                <div key={tile.type} style={{ position: 'absolute', left: margin + index * (SAMPLE_SIDE + spacing), top: margin, width: SAMPLE_SIDE, height: SAMPLE_SIDE }}>
                                    <TileView tile={tile} />
                                </div>
                            ))}
                        </CanvasMagnificationContext.Provider>
                    </TileEnvironmentContext.Provider>
                </div>
            ) : null}
        </Box>
    );
}

/** The grid of templates, two to a row, one on a phone, as the tile styles' (TY-5). */
export function TemplateGrid({ templates, current, onPick }: { templates: readonly DashboardTemplate[]; current?: string; onPick: (template: DashboardTemplate) => void }) : ReactNode {
    return (
        <Box display="grid" gridTemplateColumns={{ base: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }} gap="3">
            {templates.map((template) => (
                <Box
                    as="button"
                    key={template.id}
                    aria-label={template.name}
                    aria-pressed={current === undefined ? undefined : template.id === current}
                    data-template-choice={template.id}
                    onClick={() => onPick(template)}
                    display="flex"
                    flexDirection="column"
                    textAlign="left"
                    p="1.5"
                    borderRadius="lg"
                    borderWidth="2px"
                    borderColor={template.id === current ? 'tilez.fg' : 'transparent'}
                    _hover={{ bg: 'bg.muted' }}
                    cursor="pointer"
                >
                    <TemplatePreview template={template} />
                    <Text fontSize="sm" mt="1.5" fontWeight="semibold">
                        {template.name}
                    </Text>
                    {template.description ? (
                        <Text fontSize="xs" color="fg.muted">
                            {template.description}
                        </Text>
                    ) : null}
                </Box>
            ))}
        </Box>
    );
}

/**
 * The library's dashboard templates (SY-11), after the built-in ones, under their heading: read when
 * shown; a note where it cannot be read; nothing where it has none.
 */
export function LibraryTemplates({ current, onPick }: { current?: string; onPick: (template: DashboardTemplate) => void }) : ReactNode {
    const state = useStyleLibrary();

    if (state.status === 'ready' && state.library.dashboardTemplates.length === 0) {
        return null;
    }

    return (
        <Stack gap="2" pt="3" data-testid="library-templates">
            <Text fontWeight="semibold">From the library</Text>
            {state.status === 'loading' ? <Working text="Looking in the library…" /> : null}
            {state.status === 'failed' ? <ChromeNote status="info" text={`Couldn't load the templates from Tilez Cloud: ${state.reason}`} /> : null}
            {state.status === 'ready' ? <TemplateGrid templates={state.library.dashboardTemplates} {...(current === undefined ? {} : { current })} onPick={onPick} /> : null}
        </Stack>
    );
}

interface Question {
    template: DashboardTemplate;
    own: number;
    replaced: readonly string[];
}

/** The question's words for one tile or several (the Mac's check of 2026-11-10, note 2: "1 tile has a style of their own" mixed them). */
const ownWords = (count: number) : { has: string; keep: string; follow: string } => (count === 1
    ? { has: '1 tile has a style of its own. Keep its style, or let it follow the new look?', keep: 'Keep its own', follow: 'Let it follow' }
    : { has: `${count} tiles have a style of their own. Keep their styles, or let them follow the new look?`, keep: 'Keep their own', follow: 'Let them follow' });

/**
 * The dashboard's style from a template (SY-7): picking one applies it at once, or first asks
 * whether tiles with a style of their own keep it (QSY-2, kept by default), and before replacing
 * tile styles of the dashboard's own with the template's.
 */
export function DashboardTemplateDialog({ dashboard, onApply, onClose }: { dashboard: Dashboard; onApply: (template: DashboardTemplate, clearOwnStyles: boolean) => void; onClose: () => void }) : ReactNode {
    const [question, setQuestion] = useState<Question>();

    const pick = (template: DashboardTemplate) : void => {
        const own = tilesWithOwnStyle(dashboard);
        const replaced = tileStylesReplacedBy(dashboard, template);

        if (own === 0 && replaced.length === 0) {
            onApply(template, false);

            return;
        }

        setQuestion({ template, own, replaced });
    };

    if (question) {
        const { template, own, replaced } = question;
        const replacing = replaced.length === 0 ? '' : ` It replaces your tile ${replaced.length === 1 ? 'style' : 'styles'} ${replaced.map((name) => `"${name}"`).join(', ')}.`;

        return own > 0 ? (
            <ConfirmDialog
                title={`Use "${template.name}"?`}
                message={`${ownWords(own).has}${replacing}`}
                confirm={ownWords(own).follow}
                cancel={ownWords(own).keep}
                onConfirm={() => onApply(template, true)}
                onCancel={() => onApply(template, false)}
            />
        ) : (
            <ConfirmDialog title={`Use "${template.name}"?`} message={replacing.trim()} confirm="Replace" cancel="Cancel" onConfirm={() => onApply(template, false)} onCancel={() => setQuestion(undefined)} />
        );
    }

    return (
        <ChromeDialog title="Dashboard templates" onClose={onClose} focusesField={false} fillsPhone>
            <Stack gap="3">
                <Text fontSize="sm" color="fg.muted">
                    A template sets the background, the spacing and the look of every tile. Your screens and tiles stay.
                </Text>
                <TemplateGrid templates={BUILT_IN_DASHBOARD_TEMPLATES} onPick={pick} />
                <LibraryTemplates onPick={pick} />
            </Stack>
        </ChromeDialog>
    );
}
