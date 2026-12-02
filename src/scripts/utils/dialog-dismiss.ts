function isOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

/**
 * Progressive-enhancement light-dismiss fallback for <dialog closedby="any">
 * on browsers (such as Safari) that do not yet implement HTMLDialogElement.prototype.closedBy.
 * Requires both pointerdown and pointerup outside the dialog bounding box so text-selection
 * drags ending on the backdrop do not accidentally dismiss the dialog.
 */
export function attachDialogLightDismissFallback(
  dialog: HTMLDialogElement | null,
  onDismiss?: () => void
): () => void {
  if (
    !dialog ||
    typeof HTMLDialogElement === 'undefined' ||
    'closedBy' in HTMLDialogElement.prototype
  ) {
    return () => {};
  }

  let pressedOutside = false;

  const onPointerDown = (event: PointerEvent): void => {
    if (!dialog.open) return;
    pressedOutside = isOutsideDialog(event, dialog);
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!dialog.open) return;
    if (pressedOutside && isOutsideDialog(event, dialog)) {
      pressedOutside = false;
      if (onDismiss) {
        onDismiss();
      } else {
        dialog.close();
      }
      return;
    }
    pressedOutside = false;
  };

  dialog.addEventListener('pointerdown', onPointerDown);
  dialog.addEventListener('pointerup', onPointerUp);

  return () => {
    dialog.removeEventListener('pointerdown', onPointerDown);
    dialog.removeEventListener('pointerup', onPointerUp);
  };
}
