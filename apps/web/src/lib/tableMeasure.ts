import type { InlineNode } from "../../../../packages/protocol/markdown.ts";
import { inlinePlain } from "./tableCopy.ts";

const MEASURE_RE = /^ *[^\p{L}\s]{0,2} ?\d[\d.,:/]*[ \t]+[^\s\d]\S{0,7} *$/u;

/** Whether a table's cell is one number and its unit ("120 ms"): read as one word, it stays on one line. */
export function isMeasure(cell: readonly InlineNode[]): boolean {
  return MEASURE_RE.test(inlinePlain(cell));
}
