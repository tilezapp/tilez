import { Component, type ErrorInfo, type ReactNode } from 'react';
import { TILE_FONT_FAMILY } from './theme.ts';

// A tile whose drawing fails fails alone (tiles spec TF-1 to TF-4): what its view throws while
// rendering, or in an effect, is caught here, inside the tile's frame, and the tile says so in place
// of its content. Without it, one tile's error took down the whole app (a black screen, 2026-11-12).
// Errors in event handlers and in work a view starts later (a timer, a canvas's drawing on the next
// frame) are not React's to catch, and are not caught here.

/** How long a tile that failed waits before it is drawn again (TF-3). */
export const TILE_RETRY_MS = 60_000;

interface TileErrorBoundaryProps {
    tileId: string;
    /** Drawn again at once when this changes: the tile, edited. */
    resetKey: unknown;
    children: ReactNode;
}

interface TileErrorBoundaryState {
    error: Error | undefined;
}

export class TileErrorBoundary extends Component<TileErrorBoundaryProps, TileErrorBoundaryState> {
    override state: TileErrorBoundaryState = { error: undefined };

    #retry: ReturnType<typeof setTimeout> | undefined;
    /** The last error written to the console, so that a tile failing the same way at each retry says it once. */
    #logged: string | undefined;

    static getDerivedStateFromError(error: unknown) : TileErrorBoundaryState {
        return { error: error instanceof Error ? error : new Error(String(error)) };
    }

    override componentDidCatch(error: Error, info: ErrorInfo) : void {
        if (error.message !== this.#logged) {
            this.#logged = error.message;
            console.error(`tile ${this.props.tileId} cannot be drawn`, error, info.componentStack);
        }

        clearTimeout(this.#retry);
        this.#retry = setTimeout(() => this.setState({ error: undefined }), TILE_RETRY_MS);
    }

    override componentDidUpdate(previous: TileErrorBoundaryProps) : void {
        if (this.state.error !== undefined && previous.resetKey !== this.props.resetKey) {
            clearTimeout(this.#retry);
            this.setState({ error: undefined });
        }
    }

    override componentWillUnmount() : void {
        clearTimeout(this.#retry);
    }

    override render() : ReactNode {
        const { error } = this.state;

        return error === undefined ? this.props.children : <TileFailure message={error.message} />;
    }
}

/** What a tile shows in place of its content when it cannot be drawn (TF-2). */
function TileFailure({ message }: { message: string }) : ReactNode {
    return (
        <div
            role="alert"
            style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                padding: 8,
                textAlign: 'center',
                overflow: 'hidden',
                // A tap still reaches the frame: in edit mode it selects the tile.
                pointerEvents: 'none',
                font: `13px/1.3 ${TILE_FONT_FAMILY}`,
            }}
        >
            <div style={{ color: '#f59e0b' }}>This tile cannot be drawn</div>
            <div style={{ color: '#9a9a9a', fontSize: 11, overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{message}</div>
        </div>
    );
}
