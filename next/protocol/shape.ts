import type { Shape } from "./v1.ts";

export const panesIn = (shape: Shape): string[] => "pane" in shape ? [shape.pane] : [...panesIn(shape.first), ...panesIn(shape.second)];

/** No pane gets so little that nothing of it is seen, and half where nothing sensible was said. */
export const fair = (share: number): number => Number.isFinite(share) ? Math.min(0.9, Math.max(0.1, share)) : 0.5;

/** `shape` with another share for the split at the end of `path`: false for `first`, true for `second`. */
export function shareAt(shape: Shape, [second, ...path]: readonly boolean[], share: number): Shape {
  if ("pane" in shape) throw new Error("There is no such split in this tab");
  if (second === undefined) return { ...shape, share: fair(share) };
  return second ? { ...shape, second: shareAt(shape.second, path, share) } : { ...shape, first: shareAt(shape.first, path, share) };
}
