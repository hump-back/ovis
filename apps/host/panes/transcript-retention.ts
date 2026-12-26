import { withinRetentionBudget } from "../platform/retention-budget.ts";
import type { clearScans } from "./transcript-state.ts";
import type { LiveScan } from "./transcript-pages.ts";

const MIB = 1024 * 1024;
const INDEX_BUDGET = 32 * MIB;
type BoundaryScan = NonNullable<ReturnType<typeof clearScans.get>>;
const measured = new WeakMap<BoundaryScan, { scanned: number; through: number; bytes: number }>();

// A cold Claude boundary check walks the entire log. Reserve at most four slots
// *inside* the existing FIFO, sharing one index budget. Prefer costly rescans
// (log size by powers of two), newest first within a band. A 15 MiB index can
// now coexist with two 8 MiB ones without raising our total retention budget.
export function rememberTranscript<T>(map: Map<string, T>, key: string, value: T, limit: number,
  scanFor: (key: string, item: T) => BoundaryScan | undefined, compact?: (item: T) => boolean): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= limit) return;
  const oldest = map.keys().next().value!;
  const first = map.get(oldest)!;
  if (!costlyClaude(scanFor(oldest, first)) || (compact && !compact(first))) {
    map.delete(oldest);
    return;
  }
  const candidates: { key: string; band: number; bytes: number }[] = [];
  for (const [name, item] of map) {
    const scan = scanFor(name, item);
    if (!scan || !costlyClaude(scan) || (compact && !compact(item))) continue;
    candidates.push({ key: name, band: Math.floor(Math.log2(scan.scanned)), bytes: measured.get(scan)!.bytes });
  }
  let remaining = INDEX_BUDGET;
  const keep = new Set<string>();
  for (const candidate of candidates.reverse().sort((a, b) => b.band - a.band)) {
    if (candidate.bytes > remaining) continue;
    keep.add(candidate.key);
    remaining -= candidate.bytes;
    if (keep.size === 4) break;
  }
  for (const name of map.keys()) if (!keep.has(name)) { map.delete(name); break; }
}

// Account for the index, not the file. Include variable-length UUIDs, setting
// lines and backing buffers. Measure only under eviction pressure, once per
// scanned extent (a partial record can advance the picture digest alone).
export function costlyClaude(scan: BoundaryScan | undefined): boolean {
  if (scan?.source !== "claude-transcript" || scan.scanned < 4 * MIB || !scan.branch || !scan.pictures || !scan.claude) return false;
  const { branch, pictures, claude, scanned } = scan;
  const through = pictures.bytes.through;
  const held = measured.get(scan);
  if (held && held.scanned === scanned && held.through === through) return held.bytes <= INDEX_BUDGET;
  let bytes = 4096 + 2 * (scan.id.length + scan.tail.length + (branch.last?.length ?? 0) + (pictures.vouched?.key.length ?? 0))
    + branch.ends.size * 128 + branch.answers.length * 16 + branch.forks.length * 128 + (branch.echo?.line.size ?? 0) * 128
    + (claude.model.length + claude.effort.length) * 128 + pictures.at.size * 192 + pictures.unread.length * 128
    + pictures.unreadIds.length * 128 + pictures.unreadMarks * 4 + pictures.bytes.marks.length * 128
    + pictures.bytes.pending.buffer.byteLength + pictures.loose.table.buffer.byteLength + pictures.loose.log.buffer.byteLength;
  if (bytes <= INDEX_BUDGET) {
    for (const id of branch.ends.keys()) bytes += 2 * id.length;
    if (branch.echo) for (const id of branch.echo.line) bytes += 2 * id.length;
    for (const id of pictures.at.keys()) bytes += 2 * id.length;
    for (const rows of [claude.model, claude.effort]) for (const row of rows) bytes += 2 * row.line.length;
  }
  measured.set(scan, { scanned, through, bytes });
  return bytes <= INDEX_BUDGET;
}

export function compactStarts(scan: LiveScan): boolean {
  return 2048 + 16 * scan.starts.length + 2 * (scan.id.length + scan.tail.length + (scan.chain.parent?.length ?? 0)) <= MIB;
}

const pages = new WeakMap<object, boolean>();
export function compactPage(value: object): boolean {
  const held = pages.get(value);
  if (held !== undefined) return held;
  const fits = withinRetentionBudget(value, 4 * MIB);
  pages.set(value, fits);
  return fits;
}
