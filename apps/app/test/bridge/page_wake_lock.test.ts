import { describe, expect, it } from 'vitest';
import { createMockBridge } from '@tilez/bridge';
import { withPageWakeLock } from '../../src/bridge/page_wake_lock.ts';

/** A page whose Screen Wake Lock is recorded, and which can be hidden and shown. */
function page(hasWakeLock = true) {
    const taken: { released: boolean; release() : Promise<void> }[] = [];
    let onVisibility: () => void = () => {};
    const document = {
        visibilityState: 'visible',
        addEventListener(_type: 'visibilitychange', listener: () => void) {
            onVisibility = listener;
        },
    };
    const navigator = hasWakeLock
        ? {
              wakeLock: {
                  async request() {
                      const lock = {
                          released: false,
                          async release() {
                              lock.released = true;
                          },
                      };
                      taken.push(lock);

                      return lock;
                  },
              },
          }
        : {};

    return {
        page: { navigator, document },
        taken,
        setVisible(isVisible: boolean) {
            document.visibilityState = isVisible ? 'visible' : 'hidden';
            onVisibility();
        },
    };
}

describe('keeping a browser page awake', () => {
    it('takes the wake lock, takes it again when the page comes back, and lets it go', async () => {
        const { page: browser, taken, setVisible } = page();
        const bridge = withPageWakeLock(createMockBridge(), browser);

        await bridge.device.keepAwake(true);
        expect(taken).toHaveLength(1);

        // The browser lets the lock go while the page is hidden.
        taken[0]!.released = true;
        setVisible(false);
        expect(taken).toHaveLength(1);
        setVisible(true);
        await Promise.resolve();
        expect(taken).toHaveLength(2);

        await bridge.device.keepAwake(false);
        expect(taken[1]!.released).toBe(true);
        setVisible(true);
        await Promise.resolve();
        expect(taken).toHaveLength(2);
    });

    it('says so where the browser cannot', async () => {
        const bridge = withPageWakeLock(createMockBridge(), page(false).page);

        await expect(bridge.device.keepAwake(true)).rejects.toThrow('this browser cannot keep the screen on');
        await expect(bridge.device.keepAwake(false)).resolves.toBeUndefined();
    });
});
