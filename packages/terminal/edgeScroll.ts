/** How long a finger holds a key or a row before it can be carried, and how a list scrolls under what is held at its end. */
export const HOLD_MS = 400;
const EDGE_ZONE_PX = 48;
const EDGE_SPEED_PX = 14;

export function edgeScrollStep(y: number, top: number, bottom: number): number {
  const zone = Math.min(EDGE_ZONE_PX, (bottom - top) / 4);
  if (zone <= 0) return 0;
  if (y < top + zone) return -Math.round(EDGE_SPEED_PX * Math.min(1, (top + zone - y) / zone));
  if (y > bottom - zone) return Math.round(EDGE_SPEED_PX * Math.min(1, (y - (bottom - zone)) / zone));
  return 0;
}
