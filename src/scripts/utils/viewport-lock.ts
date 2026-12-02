const INTERACTIVE_SELECTOR =
  'input, textarea, select, button, a, label, summary, [role="button"], [role="tab"], [role="menuitem"]';

const DOUBLE_TAP_WINDOW_MS = 300;

const activeCleanups = new WeakMap<EventTarget, () => void>();

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as Partial<Element>;
  if (typeof el.closest === 'function') {
    return el.closest(INTERACTIVE_SELECTOR) !== null;
  }
  const tagName = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return (
    tagName === 'INPUT' ||
    tagName === 'TEXTAREA' ||
    tagName === 'SELECT' ||
    tagName === 'BUTTON' ||
    tagName === 'A' ||
    tagName === 'LABEL' ||
    tagName === 'SUMMARY'
  );
}

/**
 * Prevents pinch-zoom and accidental double-tap zoom on touch browsers (including iOS Safari,
 * which ignores user-scalable=no in viewport meta) while leaving single-finger vertical and
 * horizontal scrolling (and zoomed lightbox panning) completely untouched.
 */
export function installViewportZoomLock(
  target: EventTarget | null = typeof document !== 'undefined' ? document : null
): () => void {
  if (!target || typeof target.addEventListener !== 'function') {
    return () => {};
  }

  const existing = activeCleanups.get(target);
  if (existing) {
    return existing;
  }

  let lastTouchEndAt = 0;

  const preventGesture = (event: Event): void => {
    if (event.cancelable) {
      event.preventDefault();
    }
  };

  const handleTouchMove = (event: Event): void => {
    const touchEvent = event as TouchEvent;
    if (touchEvent.touches && touchEvent.touches.length > 1 && touchEvent.cancelable) {
      touchEvent.preventDefault();
    }
  };

  const handleTouchEnd = (event: Event): void => {
    const touchEvent = event as TouchEvent;
    if (touchEvent.touches && touchEvent.touches.length > 0) {
      return;
    }

    const now = Date.now();
    const delta = now - lastTouchEndAt;
    lastTouchEndAt = now;

    if (
      delta > 0 &&
      delta < DOUBLE_TAP_WINDOW_MS &&
      touchEvent.cancelable &&
      !isInteractiveTarget(touchEvent.target)
    ) {
      touchEvent.preventDefault();
    }
  };

  const listenerOpts: AddEventListenerOptions = { passive: false };
  target.addEventListener('gesturestart', preventGesture, listenerOpts);
  target.addEventListener('gesturechange', preventGesture, listenerOpts);
  target.addEventListener('gestureend', preventGesture, listenerOpts);
  target.addEventListener('touchmove', handleTouchMove, listenerOpts);
  target.addEventListener('touchend', handleTouchEnd, listenerOpts);

  const cleanup = (): void => {
    target.removeEventListener('gesturestart', preventGesture);
    target.removeEventListener('gesturechange', preventGesture);
    target.removeEventListener('gestureend', preventGesture);
    target.removeEventListener('touchmove', handleTouchMove);
    target.removeEventListener('touchend', handleTouchEnd);
    activeCleanups.delete(target);
  };

  activeCleanups.set(target, cleanup);
  return cleanup;
}
