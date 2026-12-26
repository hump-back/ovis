import { cleanLine, isDivider } from "./shared.ts";

/**
 * The line of keys Claude Code ends a dialog with, read as what each key does, in any order and in any words: Claude
 * turned `Esc to cancel · Tab to amend` into `tab to amend · esc to cancel`, and `Enter to set as default · s to use
 * this session only · Esc to cancel` into `↑/↓ to navigate · s to use this session only · enter to save · esc to
 * cancel`, and every reader that went by the old line took an open dialog for none (2.1.353).
 *
 * A line counts only when all of it is such hints, parted by ` · `, each a key and what it does (`esc to cancel`,
 * `s for this session only`, `ctrl+x ctrl+k twice to stop background agents`). So no line of text that names a key
 * counts, no line that quotes one, and not Claude's own footer (`⏸ manual mode on · ? for shortcuts`).
 */
export interface ClaudeKeys {
  /** the first and the last of the lines a narrow pane wraps the hints on */
  readonly start: number;
  readonly end: number;
  /** what a key does, both in lower case and without spaces: `esc` → `cancel`, `s` → `usethissessiononly` */
  readonly does: ReadonlyMap<string, string>;
}

/** lines the hints are read over at most: a phone-width pane wraps the model list's over seven (#542) */
const SPAN = 16;

// Read with the spaces out, as a narrow pane also breaks the line inside a word.
const CHORD = String.raw`(?:(?:ctrl|shift|alt|opt|option|cmd|meta|fn)\+)+(?:[a-z0-9]|enter|tab|space|esc|[↑↓←→])`;
const NAMED = "esc|escape|enter|return|tab|space|backspace|arrowkeys|pgup|pgdn|[↑↓←→↵⏎]";
const HINT_RE = new RegExp(String.raw`^((?:${CHORD}|${NAMED})(?:\/?(?:${CHORD}|${NAMED}))*|[a-z])(?:twice)?(?:to|for)(\p{L}(?:[\p{L}\p{N}'’/+-]|\.(?=\p{L}))*)$`, "u");

/**
 * What a hint may say on a line after the one Esc's hint begins on. Every dialog's keys name Esc, so what stands right
 * under an answered dialog could only be read as more of its keys from there on (`esc to cancel` + `Running tests`), in a
 * pane of any width. Before Esc's hint, and on its line, a hint says what it likes. Another hint on such a line is only
 * of a Claude that names Esc first (`Esc to cancel · Tab to amend`).
 */
const OVER_LINES_RE = /^(?:cancel|close|decline|dismiss|exit|goback|reject|amend|explain|stopbackgroundagents)$/;

/** The plan's file, which its keys stand around. */
const PLAN_FILE_RE = /^(?:…|~|\/|\\|[a-z]:).*\.md$/u;

/** The keys a text names, null where it is not all hints or names a key twice: two dialogs' keys are not one's. */
function keysOf(text: string): Map<string, string> | null {
  const does = new Map<string, string>();
  let over = false, escFirst = false;
  for (const part of text.trim().toLowerCase().split("·")) {
    const hint = part.trim();
    const words = hint.replace(/\s+/g, "");
    if (!does.has("esc") && PLAN_FILE_RE.test(words)) continue;
    const [, key, effect] = HINT_RE.exec(words) ?? [];
    // a key of one letter is a word of its own: `stop` is no `s to p`
    if (!key || !effect || does.has(key) || (/^[a-z]$/.test(key) && !/^\S\s/.test(hint))) return null;
    over ||= (does.has("esc") ? part.trimEnd() : key === "esc" ? hint : "").includes("\n");
    if (over && (!OVER_LINES_RE.test(effect) || (key !== "esc" && !escFirst))) return null;
    if (key === "esc") escFirst = does.size === 0;
    does.set(key, effect);
    // the line may end before the ` · ` as well
    over ||= does.has("esc") && part.trimStart().includes("\n");
  }
  return does;
}

/** The hints that end at `end`, the last line itself unless told otherwise; null where that line is none, or not all of it. */
export function claudeKeys(lines: string[], end = lines.length - 1): ClaudeKeys | null {
  let found: ClaudeKeys | null = null;
  let text = "";
  for (let start = end; start >= Math.max(0, end - SPAN + 1); start -= 1) {
    if (!cleanLine(lines[start]!) || isDivider(lines[start]!)) break;
    // whole already: a line above belongs to it only where a ` · ` stands at the break, or the first key of a pair
    // (`ctrl+x`, `ctrl+k twice`), not another hint of the dialog's over it (the model list's `←/→ to adjust`)
    if (found?.start === start + 1 && !/(?:·|\+\S)$/.test(cleanLine(lines[start]!)) && !cleanLine(lines[start + 1]!).startsWith("·")) break;
    text = `${cleanLine(lines[start]!)}\n${text}`;
    const does = keysOf(text);
    if (does?.size) found = { start, end, does };
  }
  return found;
}

/** The last keys over line `under` that leave a dialog. */
export function claudeKeysOver(lines: string[], under: number): ClaudeKeys | null {
  // every dialog names Esc: only the lines its hints can end at are looked at, as this runs on every read of a screen
  const text = lines.slice(0, under).map((line) => line.replace(/\s+/g, "").toLowerCase());
  for (let end = under - 1; end >= 0; end -= 1) {
    if (!text[end] || !text.slice(Math.max(0, end - SPAN + 1), end + 1).join("").includes("escto")) continue;
    const keys = claudeKeys(lines, end);
    if (leaves(keys)) return keys;
  }
  return null;
}

/** The keys of the last dialog on the screen where `ask` takes them: whether they end the screen is for live.ts to say. */
export function lastClaudeKeys(lines: string[], ask: (keys: ClaudeKeys) => boolean): ClaudeKeys | null {
  const keys = claudeKeysOver(lines, lines.length);
  return keys && ask(keys) ? keys : null;
}

/** The rule Claude Code draws over each of its dialogs, from the pane's first column. A plan's own rules are indented. */
export const CLAUDE_DIALOG_RULE_RE = /^(?:─{8,}|▔{3,}.*)$/u;

/**
 * Whether the screen's last keys stand under another dialog's with no rule between: one dialog has one line of keys, so
 * what a reader takes from above them is an answered dialog's, and the keys would answer something else.
 */
export function claudeKeysTwice(lines: string[]): boolean {
  const last = claudeKeysOver(lines, lines.length);
  const over = last && claudeKeysOver(lines, last.start);
  return over ? !lines.slice(over.end + 1, last.start).some((line) => CLAUDE_DIALOG_RULE_RE.test(line.trimEnd())) : false;
}

/** Hints of a dialog: Esc leaves it. While Claude works, its footer's Esc interrupts the turn, and that is no dialog. */
export const leaves = (keys: ClaudeKeys | null): keys is ClaudeKeys => {
  const way = keys?.does.get("esc");
  return way !== undefined && !way.startsWith("interrupt");
};

/** Hints of a menu whose Enter picks the row under the cursor and nothing more. */
export const confirms = (keys: ClaudeKeys | null): keys is ClaudeKeys => leaves(keys) && keys.does.get("enter") === "confirm";

/** Hints of a question's panel: Enter or Space answers it. Only its `Ask` header tells it from other menus. */
export const asks = (keys: ClaudeKeys | null): keys is ClaudeKeys => leaves(keys) && (keys.does.has("enter") || keys.does.has("space"));

/** Hints of the `/effort` slider: ←/→ move it, and Enter saves the level for new sessions, drawn with `s` or without. */
export const slides = (keys: ClaudeKeys | null): keys is ClaudeKeys => leaves(keys) && keys.does.has("enter") && keys.does.get("←/→") === "adjust";

/** `s` keeps a pick to this session, where Enter would save it as the default for new ones. */
export const keepsToSession = (keys: ClaudeKeys | null): keys is ClaudeKeys =>
  leaves(keys) && keys.does.has("enter") && /^(?:use)?thissession/.test(keys.does.get("s") ?? "");

/** The plan's own footer, `ctrl+g to edit in Vim · …/plans/quiet-otter.md · esc to cancel`: its keys and the plan's file. */
export const plans = (lines: string[]): boolean => {
  const keys = claudeKeys(lines);
  return leaves(keys) && /^edit/.test(keys.does.get("ctrl+g") ?? "");
};

/** What Claude draws between a dialog's answers and its hints when the dialog is taller than the pane: `↑ 45 more lines`. */
export const CLAUDE_MORE_LINES_RE = /^↑ \d+ more lines?$/;
