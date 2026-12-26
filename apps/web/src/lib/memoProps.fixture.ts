/** What the memoized parts of a page (React's memo) were last given, so a test can name the prop that has one drawn again. */
import type { ComponentType } from "react";

interface Fiber { elementType: unknown; memoizedProps: Record<string, unknown>; child: Fiber | null; sibling: Fiber | null }

function* fibers(first: Fiber | null): Generator<Fiber> {
  for (let fiber = first; fiber !== null; fiber = fiber.sibling) { yield fiber; yield* fibers(fiber.child); }
}

/** The props of the one `part` drawn in `container`, a root of react-dom. */
export function memoProps(container: Element, part: ComponentType<never>): Record<string, unknown> {
  const key = Object.keys(container).find((name) => name.startsWith("__reactContainer$"));
  if (!key) throw new Error("React has no root here");
  const root = (container as unknown as Record<string, { stateNode: { current: Fiber } }>)[key]!.stateNode.current;
  const found = [...fibers(root)].filter((fiber) => fiber.elementType === part);
  if (found.length !== 1) throw new Error(`Expected this part once on the page, found it ${found.length} times`);
  return found[0]!.memoizedProps;
}

/** The names of the props that are not the same value: with any, memo draws the part again. */
export const changedProps = (before: Record<string, unknown>, after: Record<string, unknown>): string[] =>
  Object.keys({ ...before, ...after }).filter((name) => !Object.is(before[name], after[name]));
