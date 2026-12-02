import { describe, expect, it, vi } from 'vitest';
import { installViewportZoomLock } from '../src/scripts/utils/viewport-lock.js';

interface MockTouchEventInit {
  cancelable?: boolean;
  touches?: Array<{ identifier: number }>;
  target?: EventTarget | null;
}

function createMockEvent(type: string, init: MockTouchEventInit = {}): Event {
  const evt = new Event(type, { cancelable: init.cancelable ?? true });
  if (init.touches) {
    Object.defineProperty(evt, 'touches', { value: init.touches, configurable: true });
  }
  if (init.target !== undefined) {
    Object.defineProperty(evt, 'target', { value: init.target, configurable: true });
  }
  return evt;
}

describe('viewport-lock utility', () => {
  it('safely returns a no-op cleanup in SSR or null target environments', () => {
    const cleanup = installViewportZoomLock(null);
    expect(() => cleanup()).not.toThrow();
  });

  it('prevents iOS Safari gesturestart, gesturechange, and gestureend events', () => {
    const target = new EventTarget();
    const cleanup = installViewportZoomLock(target);

    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      const evt = createMockEvent(type, { cancelable: true });
      target.dispatchEvent(evt);
      expect(evt.defaultPrevented).toBe(true);
    }

    cleanup();

    const afterCleanup = createMockEvent('gesturestart', { cancelable: true });
    target.dispatchEvent(afterCleanup);
    expect(afterCleanup.defaultPrevented).toBe(false);
  });

  it('blocks multi-finger touchmove pinch gestures while allowing single-finger scrolling and panning', () => {
    const target = new EventTarget();
    const cleanup = installViewportZoomLock(target);

    const singleFinger = createMockEvent('touchmove', {
      cancelable: true,
      touches: [{ identifier: 0 }],
    });
    target.dispatchEvent(singleFinger);
    expect(singleFinger.defaultPrevented).toBe(false);

    const pinchMove = createMockEvent('touchmove', {
      cancelable: true,
      touches: [{ identifier: 0 }, { identifier: 1 }],
    });
    target.dispatchEvent(pinchMove);
    expect(pinchMove.defaultPrevented).toBe(true);

    cleanup();
  });

  it('suppresses rapid double-tap on non-interactive elements while allowing interactive controls', () => {
    vi.useFakeTimers();
    try {
      const target = new EventTarget();
      const cleanup = installViewportZoomLock(target);

      const nonInteractive = { tagName: 'DIV', closest: () => null } as unknown as EventTarget;
      const buttonTarget = {
        tagName: 'BUTTON',
        closest: (selector: string) => (selector.includes('button') ? {} : null),
      } as unknown as EventTarget;

      vi.setSystemTime(1000);
      const firstTap = createMockEvent('touchend', {
        cancelable: true,
        touches: [],
        target: nonInteractive,
      });
      target.dispatchEvent(firstTap);
      expect(firstTap.defaultPrevented).toBe(false);

      vi.setSystemTime(1150);
      const secondTap = createMockEvent('touchend', {
        cancelable: true,
        touches: [],
        target: nonInteractive,
      });
      target.dispatchEvent(secondTap);
      expect(secondTap.defaultPrevented).toBe(true);

      vi.setSystemTime(1250);
      const interactiveTap = createMockEvent('touchend', {
        cancelable: true,
        touches: [],
        target: buttonTarget,
      });
      target.dispatchEvent(interactiveTap);
      expect(interactiveTap.defaultPrevented).toBe(false);

      vi.setSystemTime(1800);
      const slowTap = createMockEvent('touchend', {
        cancelable: true,
        touches: [],
        target: nonInteractive,
      });
      target.dispatchEvent(slowTap);
      expect(slowTap.defaultPrevented).toBe(false);

      cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is idempotent when registered twice on the same target', () => {
    const target = new EventTarget();
    const cleanup1 = installViewportZoomLock(target);
    const cleanup2 = installViewportZoomLock(target);
    expect(cleanup2).toBe(cleanup1);
    cleanup1();
  });
});
