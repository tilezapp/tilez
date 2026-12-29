import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button, Stack, Text } from '@chakra-ui/react';
import { ChromeDialog } from './chrome_dialog.tsx';
import { ChromeError } from './chrome_page.tsx';

// Edit mode's dialogs, kept from taking the app down with them: a dialog that throws while it is
// drawn is replaced by one that says so, with Close. The working copy lives above the dialogs, in the
// dashboard's page, so the edits made before stay (the review of 2026-12-15, D1). Errors in event
// handlers and promises are not caught here; React does not pass them to a boundary.

interface DialogErrorBoundaryProps {
    /** Closes the dialog that failed, so that the next one is drawn afresh. */
    onClose: () => void;
    children: ReactNode;
}

interface DialogErrorBoundaryState {
    error: Error | undefined;
}

export class DialogErrorBoundary extends Component<DialogErrorBoundaryProps, DialogErrorBoundaryState> {
    override state: DialogErrorBoundaryState = { error: undefined };

    static getDerivedStateFromError(error: unknown) : DialogErrorBoundaryState {
        return { error: error instanceof Error ? error : new Error(String(error)) };
    }

    override componentDidCatch(error: Error, info: ErrorInfo) : void {
        console.error('a dialog of edit mode cannot be drawn', error, info.componentStack);
    }

    override render() : ReactNode {
        const { error } = this.state;

        if (error === undefined) {
            return this.props.children;
        }

        const close = () : void => {
            this.setState({ error: undefined });
            this.props.onClose();
        };

        return (
            <ChromeDialog
                title="Something went wrong"
                onClose={close}
                size="sm"
                footer={
                    <Button colorPalette="tilez" onClick={close}>
                        Close
                    </Button>
                }
            >
                <Stack gap="3">
                    <Text>This window stopped working and closes. The changes you made before it are still there: Save keeps them.</Text>
                    <ChromeError text={error.message} />
                </Stack>
            </ChromeDialog>
        );
    }
}
