import { expect, it } from "bun:test";

import { parseInline } from "../../../../packages/protocol/markdown.ts";
import { isMeasure } from "./tableMeasure.ts";

it("tells a cell of one number and its unit from any other", () => {
  for (const cell of ["120 ms", "1.4 s", "**840 ms**", "~3 GB/s", "< 5 ms", "1,234 개", "-12.5 %", "+3 건", "120  ms", "120\tms"]) expect([cell, isMeasure(parseInline(cell))]).toEqual([cell, true]);
  for (const cell of ["", "web", "120", "120 ms (p95)", "3 files changed", "120\nms", "120 \nms", "step 2", "2026-12-23 10:00", "1 averyverylongword"]) expect([cell, isMeasure(parseInline(cell))]).toEqual([cell, false]);
});
