import { expect, it } from "bun:test";
import { viewTop } from "./viewTop.ts";

const LINE = 17;
/** A box of 18 lines over a terminal, which goes from one state to the next: the line the cursor is on, the last one with anything in it, and whether only the cursor went. What it begins with, in lines. */
function box(room = 18 * LINE) {
  let was: Parameters<typeof viewTop>[3] = null;
  return (cursor: number, row: number, stayed = false): number => {
    const at = { cursor: (cursor + 1) * LINE, row: (row + 1) * LINE }, top = viewTop(at, LINE, room, was && { ...was, stayed });
    was = { ...at, top, stayed };
    return top / LINE;
  };
}

it("shows what is under the cursor down to its end, and of a long menu what leaves a quarter of the box over the cursor", () => {
  const top = box();
  expect(top(20, 24)).toBe(7);
  // a line or two of it that come and go move nothing
  expect([top(20, 22), top(20, 24), top(20, 23)]).toEqual([7, 7, 7]);
  // a menu opens, goes on out of view while the agent writes over it, and gets short
  expect([top(20, 41), top(21, 42), top(21, 40), top(21, 24), top(21, 25)]).toEqual([15, 16, 16, 7, 8]);
});

it("keeps the line one types in where it is while a menu gets shorter under it on a full screen", () => {
  const top = box(), under = (cursor: number): number => cursor - top(cursor, 39);
  expect([35, 18, 22, 25, 31, 35].map(under)).toEqual([13, 5, 5, 5, 9, 13]);
});

it("lets a text stand still while a cursor goes about in it, and goes on with it line by line", () => {
  const top = box(), to = (row: number): number => top(row, 39, true);
  expect(to(0)).toBe(0);
  const down = Array.from({ length: 39 }, (_, row) => to(row + 1));
  expect(down.slice(0, 12)).toEqual(Array(12).fill(0));
  expect(down.slice(12)).toEqual([...Array.from({ length: 21 }, (_, at) => at + 1), 22, 22, 22, 22, 22, 22]);
  expect([38, 30, 24, 23, 22, 21, 30].map(to)).toEqual([22, 22, 22, 22, 21, 20, 20]);
});

it("keeps the cursor in a box of a few lines", () => {
  for (const lines of [1, 2, 3, 4, 6]) for (const stayed of [false, true]) {
    const top = box(lines * LINE);
    for (const [cursor, row] of [[20, 24], [20, 41], [3, 41], [30, 41], [30, 31]] as const) {
      const at = top(cursor, row, stayed);
      expect(at <= cursor && cursor < at + lines).toBe(true);
    }
  }
});
