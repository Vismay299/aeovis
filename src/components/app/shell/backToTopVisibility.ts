/** Below this width the button sits over the content column itself. */
export const NARROW = "(max-width: 767px)";

/**
 * Whether the button shows, from the pane's scroll position and direction.
 *
 * Past `threshold` it shows. On a narrow screen, where it floats over the
 * content rather than beside it, it shows only while the reader scrolls back
 * up (or rests at the very end): reading down, it would cover the values it
 * passes over.
 */
export function backToTopShown({
  top,
  previousTop,
  wasShown,
  threshold,
  narrow,
  atEnd,
}: {
  top: number;
  previousTop: number;
  wasShown: boolean;
  threshold: number;
  narrow: boolean;
  atEnd: boolean;
}): boolean {
  if (top <= threshold) return false;
  if (!narrow) return true;
  if (atEnd) return true;
  if (top < previousTop) return true;
  if (top > previousTop) return false;
  return wasShown;
}
