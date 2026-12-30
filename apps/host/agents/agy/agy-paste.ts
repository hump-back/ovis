// A stopped job can leave another prompt above the live editor on resume.
// Anchor a short paste to the *previously empty* row. A suffix alone could
// be the effort in the footer, or the pointer could now be in the task tray.
export function agyPasteGuard(before: string, words: string): ((screen: string) => boolean) | undefined {
  const rows = (text: string) => Bun.stripANSI(text).trimEnd().split(/\r?\n/).map(line => line.trimEnd());
  const prior = rows(before);
  let end = prior.length - 1;
  while (end >= 0 && !/^─{8,}$/.test(prior[end]!)) end--;
  const rule = prior[end];
  if (!rule || !/^\? for shortcuts(?: |$)/.test(prior[end + 1] ?? "")) return;
  // Wrapped or folded input has no literal frame to compare.
  const lines = words.trimEnd().split(/\r?\n/);
  if (!words.trim() || /[\t\x1b]|\r(?!\n)/.test(words) || lines.some(line => Bun.stringWidth(line) > rule.length - 4)) return;
  const from = prior.lastIndexOf(">", end);
  if (from < 1 || from >= end || prior[from - 1] !== rule || prior[from + 1] !== rule) return;
  const tray = prior.slice(from + 2, end);
  if (end !== from + 1 && (!tray.length || !tray.every(line => /^ +[●○] /.test(line)))) return;
  const expected = prior.slice();
  // Extra rows apply only to the ambiguous stopped-prompt layout. Keep
  // ordinary pastes, long messages and their existing delivery checks intact.
  if (lines.length > 1 && (!prior.slice(0, from).includes(">") || lines.length > from)) return;
  expected[end + 1] = expected[end + 1]!.replace(/^\? for shortcuts/, hint => " ".repeat(hint.length)).trimEnd();
  // AGY aligns continuations under the prompt, including separator text.
  expected.splice(from, 1, ...lines.map((line, i) => ((i ? "  " : "> ") + line).trimEnd()));
  const painted = expected.join("\n").trimEnd();
  return screen => rows(screen).join("\n") === painted;
}
