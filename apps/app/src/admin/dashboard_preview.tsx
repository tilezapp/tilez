import { useState, type ReactNode } from 'react';
import { Box, HStack, NativeSelect } from '@chakra-ui/react';
import type { Dashboard } from '@tilez/model';
import { cssColor } from '@tilez/tiles';
import { ScreenView } from '../screens/screen_view.tsx';
import { useElementSize } from '../ui/use_element_size.ts';

// The preview beside a dashboard's JSON on the admin page (docs/specs/server-admin.md, A-9): one
// screen drawn by the app's own screen view at a device's size, scaled down to fit. Without data
// (A-10, the owner's QA-3): no tile environment is provided, so every value shows "-" and no
// connection is opened.

const SIZES = {
    pane: { label: 'This pane', size: undefined },
    tablet: { label: 'Tablet, 1280 × 800', size: { width: 1280, height: 800 } },
    phone: { label: 'Phone, 390 × 844', size: { width: 390, height: 844 } },
} as const;

type SizeName = keyof typeof SIZES;

export function DashboardPreview({ dashboard }: { dashboard: Dashboard }) : ReactNode {
    const [screenIndex, setScreenIndex] = useState(0);
    // A scrolling grid is usually a phone's, a fixed one a tablet's.
    const [sizeName, setSizeName] = useState<SizeName>(dashboard.grid.rows === undefined ? 'phone' : 'tablet');
    const [ref, pane] = useElementSize<HTMLDivElement>();

    const screen = dashboard.screens[Math.min(screenIndex, dashboard.screens.length - 1)];
    const frame = SIZES[sizeName].size ?? pane;
    const scale = frame.width > 0 && frame.height > 0 ? Math.min(pane.width / frame.width, pane.height / frame.height, 1) : 1;

    return (
        <Box display="flex" flexDirection="column" gap="2" height="100%" minH="0">
            <HStack gap="2" flexWrap="wrap">
                <NativeSelect.Root size="sm" width="auto">
                    <NativeSelect.Field aria-label="Screen" value={String(screenIndex)} onChange={(event) => setScreenIndex(Number(event.target.value))}>
                        {dashboard.screens.map((entry, index) => (
                            <option key={index} value={index}>
                                {entry.name || `Screen ${index + 1}`}
                            </option>
                        ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                </NativeSelect.Root>
                <NativeSelect.Root size="sm" width="auto">
                    <NativeSelect.Field aria-label="Size" value={sizeName} onChange={(event) => setSizeName(event.target.value as SizeName)}>
                        {Object.entries(SIZES).map(([name, entry]) => (
                            <option key={name} value={name}>
                                {entry.label}
                            </option>
                        ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                </NativeSelect.Root>
            </HStack>
            <Box ref={ref} position="relative" flex="1" minH="0" overflow="hidden">
                {screen && pane.width > 0 ? (
                    <div
                        data-preview
                        style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            width: frame.width,
                            height: frame.height,
                            transform: `scale(${scale})`,
                            transformOrigin: 'top left',
                            background: dashboard.background ? cssColor(dashboard.background) : '#000',
                            outline: '1px solid #333',
                        }}
                    >
                        <ScreenView screen={screen} grid={dashboard.grid} />
                    </div>
                ) : null}
            </Box>
        </Box>
    );
}
