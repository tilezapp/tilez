import { useEffect, useState } from 'react';
import type { Bridge } from '@tilez/bridge';
import { onAppSettingsChanged, readAppSettings } from '../data/app_settings.ts';

// Advanced editing (editor-usability.md EU-10 to EU-12): a setting of this device. Where it is on, a
// tile's dialog shows the contents of More options and Advanced in place, and the technical names
// beside the friendly ones. It changes what is shown first, never what can be done.

/** Whether Advanced editing is on on this device, following the setting as it changes. */
export function useAdvancedEditing(shell: Bridge) : boolean {
    const [isOn, setOn] = useState(false);

    useEffect(() => {
        let isCurrent = true;

        void readAppSettings(shell).then((settings) => {
            if (isCurrent) {
                setOn(settings.advancedEditing);
            }
        });

        const stop = onAppSettingsChanged((settings) => setOn(settings.advancedEditing));

        return () => {
            isCurrent = false;
            stop();
        };
    }, [shell]);

    return isOn;
}
