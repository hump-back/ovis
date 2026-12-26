/**
 * Text and matches in an engine's kept rows, in screen points: the text of a range and the module's search over
 * the screen and the history. The engine hands in its memory, its terminal and its
 * searcher, and guards each call.
 */
import { AT, check, type EngineMemory } from "./memory.ts";
import { UTF8, UTF8_ENC } from "./module.ts";
import { gridRef } from "./rows.ts";
import type { ScreenPoint, ScreenRange } from "./types.ts";

function screenPoint(mem: EngineMemory, terminal: number, ref: number): ScreenPoint {
  const out = mem.scratch + AT.coordinate, coordinate = mem.f.GhosttyPointCoordinate;
  check(mem.x.ghostty_terminal_point_from_grid_ref(terminal, ref, mem.e.GhosttyPointTag.SCREEN, out), "point_from_grid_ref");
  const dv = mem.view();
  return { x: dv.getUint16(out + coordinate.x, true), y: dv.getUint32(out + coordinate.y, true) };
}

function rangeOf(mem: EngineMemory, terminal: number, selection: number): ScreenRange {
  const s = mem.f.GhosttySelection;
  return { start: screenPoint(mem, terminal, selection + s.start), end: screenPoint(mem, terminal, selection + s.end) };
}

/** The text of a range, soft wraps joined and trailing blanks dropped; "" when either end is outside the kept rows. `VT`: with its styles, row by row, as a program prints it. */
export function textOf(mem: EngineMemory, terminal: number, range: ScreenRange, as: "PLAIN" | "VT" = "PLAIN"): string {
  const x = mem.x, scratch = mem.scratch;
  const selection = scratch + AT.selection, s = mem.f.GhosttySelection;
  if (!gridRef(mem, terminal, range.start, scratch + AT.refStart) || !gridRef(mem, terminal, range.end, scratch + AT.refEnd)) return "";
  const dv = mem.view();
  const refBytes = mem.module.sizes.GhosttyGridRef;
  new Uint8Array(x.memory.buffer).copyWithin(selection + s.start, scratch + AT.refStart, scratch + AT.refStart + refBytes);
  new Uint8Array(x.memory.buffer).copyWithin(selection + s.end, scratch + AT.refEnd, scratch + AT.refEnd + refBytes);
  dv.setUint8(selection + s.rectangle, 0);
  const options = scratch + AT.formatOptions, o = mem.f.GhosttyTerminalSelectionFormatOptions;
  dv.setUint32(options + o.size, mem.module.sizes.GhosttyTerminalSelectionFormatOptions, true);
  dv.setUint32(options + o.emit, mem.e.GhosttyFormatterFormat[as], true);
  dv.setUint8(options + o.unwrap, as === "PLAIN" ? 1 : 0);
  dv.setUint8(options + o.trim, 1);
  dv.setUint32(options + o.selection, selection, true);
  const outPtr = scratch + AT.outPtr, outLen = scratch + AT.outLen;
  dv.setUint32(outPtr, 0, true);
  dv.setUint32(outLen, 0, true);
  check(x.ghostty_terminal_selection_format_alloc(terminal, 0, options, outPtr, outLen), "selection format");
  const ptr = mem.view().getUint32(outPtr, true), len = mem.view().getUint32(outLen, true);
  const text = UTF8.decode(new Uint8Array(x.memory.buffer, ptr, len));
  x.ghostty_free(0, ptr, len);
  return text;
}

/** Every match of `needle` that `searcher` finds, newest first; an empty needle ends the search (GhosttyEngine.search). */
export function search(mem: EngineMemory, terminal: number, searcher: number, needle: string): ScreenRange[] {
  const x = mem.x;
  const option = mem.e.GhosttySearchOption;
  const bytes = UTF8_ENC.encode(needle);
  if (bytes.length === 0) {
    check(x.ghostty_search_set(searcher, option.NEEDLE, 0), "search needle");
    return [];
  }
  const copy = mem.allocate(bytes.length, "a search needle");
  try {
    new Uint8Array(x.memory.buffer, copy, bytes.length).set(bytes);
    const string = mem.scratch + AT.string, str = mem.f.GhosttyString;
    mem.view().setUint32(string + str.ptr, copy, true);
    mem.view().setUint32(string + str.len, bytes.length, true);
    check(x.ghostty_search_set(searcher, option.NEEDLE, string), "search needle");
  } finally {
    x.ghostty_wasm_free(copy, bytes.length);
  }
  check(x.ghostty_search_run(searcher), "search run");
  const buffer = mem.scratch + AT.selectionBuffer, b = mem.f.GhosttySelectionBuffer;
  const matches = mem.e.GhosttySearchData.MATCHES;
  let dv = mem.view();
  dv.setUint32(buffer + b.ptr, 0, true);
  dv.setUint32(buffer + b.cap, 0, true);
  dv.setUint32(buffer + b.len, 0, true);
  const sized = x.ghostty_search_get(searcher, matches, buffer);
  if (sized !== 0 && sized !== mem.e.GhosttyResult.OUT_OF_SPACE) check(sized, "search matches");
  const count = mem.view().getUint32(buffer + b.len, true);
  if (count === 0) return [];
  const stride = mem.module.sizes.GhosttySelection;
  const list = mem.allocate(count * stride, "the search matches");
  try {
    dv = mem.view();
    dv.setUint32(buffer + b.ptr, list, true);
    dv.setUint32(buffer + b.cap, count, true);
    check(x.ghostty_search_get(searcher, matches, buffer), "search matches");
    const found = mem.view().getUint32(buffer + b.len, true);
    return Array.from({ length: found }, (_, index) => rangeOf(mem, terminal, list + index * stride));
  } finally {
    x.ghostty_wasm_free(list, count * stride);
  }
}
