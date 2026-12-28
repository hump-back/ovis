import type { DialogReader } from "./registry.ts";
import { lastClaudeKeys, leaves } from "./claude-keys.ts";
import { KEY, type ParsedPrompt, cleanLine, findLastIndex, finishPrompt, isDivider, keySteps, normalizeText } from "./shared.ts";

/**
 * Claude Code in auto mode where its safety check cannot run (a gateway that does not pass it), at the first action
 * that needs the check (2.1.353):
 *
 *   ────────────────────────────────
 *     Auto mode can't check actions in this session
 *
 *     Auto mode's safety check runs on the server. …
 *
 *     enter to stay in auto mode · shift+tab to leave for accept edits mode and stop · esc to cancel
 *
 * It has no rows: its keys are its answers. So the card's options are those hints in Claude's own words, each with the
 * key it names, and a hint for a key the card cannot send makes no card.
 */
const CLAUDE_AUTO_CHECK_RE = /^Auto mode can['’]t check actions in this session$/i;

const CLAUDE_ANSWER_KEYS: Readonly<Record<string, string>> = { enter: KEY.enter, "shift+tab": KEY.backtab, tab: KEY.tab, esc: KEY.escape };

function parseClaudeAutoCheck(screen: string): ParsedPrompt | null {
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  const keys = lastClaudeKeys(lines, leaves);
  if (!keys) return null;
  const rule = findLastIndex(lines.slice(0, keys.start), (line) => isDivider(line));
  const blocks: string[][] = [[]];
  for (const line of lines.slice(rule + 1, keys.start).map(cleanLine)) {
    if (line) blocks.at(-1)!.push(line); else if (blocks.at(-1)!.length > 0) blocks.push([]);
  }
  const title = normalizeText(blocks[0]!.join(" "));
  if (rule < 0 || !CLAUDE_AUTO_CHECK_RE.test(title)) return null;
  const choices = normalizeText(lines.slice(keys.start, keys.end + 1).map(cleanLine).join(" ")).split(" · ").map((hint) => {
    const [, key = "", does = ""] = /^(\S+) to (.+)$/i.exec(hint) ?? [];
    return { label: does.slice(0, 1).toUpperCase() + does.slice(1), key: CLAUDE_ANSWER_KEYS[key.toLowerCase()] };
  });
  if (choices.length < 2 || choices.some(({ label, key }) => !label || key === undefined)) return null;
  return finishPrompt("claude", {
    kind: "menu", title, question: title, body: blocks.slice(1).map((block) => block.join("\n")).join("\n\n").trim() || null,
    options: choices.map(({ label }) => ({ label, description: null })), multi_select: false, custom_option_index: null,
  }, {
    responder: "claude-auto-check", menuLabels: choices.map(({ label }) => label), selectedIndex: -1,
    checkedOptionIndices: [], customMenuIndex: null, rejectWithEscapeIndex: null,
    optionSteps: choices.map(({ key }) => keySteps([key!])),
  });
}

export const readers: readonly DialogReader[] = [
  {
    id: "claude-auto-check", agents: ["claude"], priority: 45,
    reread: "before-commit", list: "none",
    parse: parseClaudeAutoCheck,
  },
];
