import { type Open, same } from "./open.ts";

/** The box `id` as it was a step before. */
export const withBack = (all: readonly Open[], id: number): readonly Open[] =>
  all.map((box) => box.id === id && box.was.length > 0 ? { ...box, ...box.was.at(-1)!, was: box.was.slice(0, -1) } : box);

/**
 * What stands in `box` goes on to `at`, unless something else was opened there meanwhile, of which it may not know yet.
 * `meant`: that is the file its name stood for. Where it was open already, there or in another box, all is as it was before.
 */
export function withNext(all: readonly Open[], box: Open, at: string, meant = false): readonly Open[] {
  if (!all.includes(box)) return all;
  const before = box.was.at(-1), place = { pane: box.pane, at }, stands = meant && all.some((other) => other !== box && same(other, place));
  if (meant && before && (stands || same(before, place))) return withBack(all, box.id);
  return stands ? all.filter((other) => other !== box) : all.map((other) => other === box ? { ...box, at } : other);
}
