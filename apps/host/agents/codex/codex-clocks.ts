const CLOCK = String.raw`(?:\d+h )?(?:\d+m )?\d+s`;
const STATUS_ROW = new RegExp(String.raw`^(• [^\s(][^(]*\()${CLOCK}( • esc to interrupt\)(?: · .*)?)$`);
const QUEUE_HEADER = /^• Queued follow-up inputs$/;
const QUEUE_AGE = new RegExp(String.raw`^(  \? \d+ questions? · )${CLOCK}$`);

/**
 * A Codex screen without the two clocks it redraws while it works, and nothing else:
 * - its status row, the last "• <what> (<time> • esc to interrupt)" row at the left edge, followed only by its "└"
 *   detail rows and blank rows down to the queue's header or the editor ("Working (1m 5s • …", "Compacting context (0s • …")
 * - the age of its queued questions, the row right under "• Queued follow-up inputs" ("  ? 2 questions · 11s")
 * Every other row, spaces included, and the same text in the editor, an answer, a question, its options or a code block
 * are compared as they are.
 */
export function withoutCodexClocks(screen: string): string {
  const rows = screen.split("\n");
  const last = (test: (row: string) => boolean) => { for (let at = rows.length - 1; at >= 0; at -= 1) if (test(rows[at]!)) return at; return -1; };
  const header = last(row => QUEUE_HEADER.test(row.trimEnd()));
  const age = rows[header + 1];
  if (header >= 0 && age !== undefined && QUEUE_AGE.test(age.trimEnd())) rows[header + 1] = age.trimEnd().replace(QUEUE_AGE, "$1");
  const status = last(row => STATUS_ROW.test(row.trimEnd()));
  if (status >= 0) {
    let next = status + 1;
    while (next < rows.length && (rows[next]!.trim() === "" || rows[next]!.startsWith("  └ "))) next += 1;
    const below = rows[next]?.trimEnd();
    if (below !== undefined && (QUEUE_HEADER.test(below) || /^[›»]/.test(below))) rows[status] = rows[status]!.trimEnd().replace(STATUS_ROW, "$1$2");
  }
  return rows.join("\n");
}
