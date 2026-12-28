import { paneRead } from "../../herdr/client.ts";
import { HELD_THREAD_LIMIT } from "./codex-held-threads.ts";
import { codexProcessesOf, readHeldRollouts } from "./codex-processes.ts";
import {
  answerAnchor,
  answersOf,
  askedOf,
  bareLetters,
  CODEX_TURN_FOOTER,
  codexScreenParts,
  collapsed,
  completedAnswerMatches,
  footedView,
  idleTurnFooter,
  lastTurnOf,
  normalizeDisplay,
  saidBy,
  shownBlocks,
  turnOf,
  turnsOf,
  withoutFences,
  type Candidate,
} from "./codex-screen-match.ts";

/** The one row Codex keeps a question on: its words, cut to the pane's width with an ellipsis. Only
 * Codex 0.159 and later mark that row with "›" (codex-rs, tui/src/transcript_view/prompt_header.rs);
 * an earlier one draws "›" on a question itself, whose answer then follows with its bullet. */
function keptOnTop(asked: string, row: string): boolean {
  const words = collapsed(asked);
  return words !== "" && (words === row || row.length > 1 && row.endsWith("…") && words.startsWith(row.slice(0, -1).trimEnd()));
}

/** A tall answer can scroll its opening bullet away while Codex keeps the question on the pane's
 * top row, right above whichever row of the answer comes next. Require that question and every
 * visible row through the end of that same turn. */
function retainedQuestion(lines: string[], footer: number, candidates: Candidate[]): string | null {
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first < 0 || !lines[first]!.startsWith("› ")) return null;
  const rows = lines.slice(first + 1, footer);
  if (rows.some((line) => line.trim() && (!line.startsWith("  ") || /^\s+[└↳▸▾⌕]/.test(line) || CODEX_TURN_FOOTER.test(line)))) return null;
  const kept = lines[first]!.slice(2).trim();
  const drawn = lines.slice(first + 1, footer - 1).join("\n");
  const anchor = normalizeDisplay(drawn).slice(-160);
  if (anchor.length < 64 || new Set(anchor).size < 12) return null;
  const matches = candidates.filter((candidate) => {
    const turn = lastTurnOf(candidate);
    return turn?.asked && turnOf(candidate) === false && keptOnTop(turn.asked, kept)
      && completedAnswerMatches(turn.answer, drawn, "web", true);
  });
  const own = matches[0];
  if (!own || matches.length !== 1) return null;
  const bare = bareLetters(drawn).slice(-160);
  return candidates.some((candidate) => candidate !== own && (saidBy(candidate, anchor, bare, null)
    || askedOf(candidate).some((asked) => keptOnTop(asked, kept) || collapsed(asked).startsWith(kept)))) ? null : own.path;
}

/** Codex 0.177 can show web labels without URLs and code without fences, even when the work
 * summary has scrolled away. Without a verified question and footer, require a complete bulleted
 * answer. A competing rendering rules it out even if its many links leave no single piece long enough to identify it. */
export function renderedCodexAnswer(screen: string, candidates: Candidate[]): string | null {
  const view = screen.slice(Math.max(0, screen.lastIndexOf("OpenAI Codex (v")));
  const lines = footedView(view).split("\n");
  const footer = idleTurnFooter(lines, true);
  if (footer !== null) {
    const retained = retainedQuestion(lines, footer, candidates);
    if (retained !== null || CODEX_TURN_FOOTER.test(lines[footer]!)) return retained;
  }
  const part = codexScreenParts(view).reverse().find((entry) => !entry.prompt && !entry.tool);
  const block = part && shownBlocks(part.text).at(-1);
  if (!block?.bulleted) return null;
  const letters = normalizeDisplay(block.text);
  if (letters.length < 64) return null;
  const answers = candidates.map((candidate) => answersOf(turnsOf(candidate)));
  const owner = answers.findIndex((texts) => texts.slice(-8).some((answer) => {
    if (!answer.includes("](") && !answer.includes("\x60\x60\x60") && !/^[-*+] /m.test(answer)) return false;
    const anchor = answerAnchor(withoutFences(answer));
    return anchor !== null && letters.includes(anchor.anchor) && completedAnswerMatches(answer, block.text, "web");
  }));
  if (owner < 0) return null;
  const ambiguous = answers.some((texts, index) => index !== owner && texts.some((answer) =>
    completedAnswerMatches(answer, block.text, "web") || completedAnswerMatches(answer, block.text)));
  return ambiguous ? null : candidates[owner]!.path;
}

/** Verify a display-only rendered Codex match against every other open/loaded rollout and recheck the pane. */
export async function verifyRenderedCodexMatch(input: {
  paneId: string;
  processes: string;
  screenText: string;
  paths: readonly string[];
  candidates: Candidate[];
  open: ReadonlySet<string>;
  home: string;
  loadedKeys: () => Promise<Set<string> | null>;
  historyTail: (path: string) => string;
  shownScreen: (text: string) => string;
  readPane?: () => Promise<{ text: string }>;
  readProcesses?: () => Promise<{ key: string }>;
}): Promise<{ path: string; how: "inferred" } | "unmatched" | null> {
  const rendered = renderedCodexAnswer(input.screenText, input.candidates);
  if (rendered === null) return "unmatched";
  let active = input.open, limit = HELD_THREAD_LIMIT;
  if (input.open.size === 0) {
    if (process.platform === "darwin") {
      const mac = await readHeldRollouts("all-codex", input.home);
      if (!mac.complete) return null;
      active = mac.open;
    } else {
      const loaded = await input.loadedKeys();
      if (loaded === null) return null;
      active = loaded;
      limit = Infinity; // loadedRollouts has counted the tabs among them
    }
  }
  if (!active.has(rendered) || active.size > limit) return null;
  const allPaths = [...new Set([...input.paths, ...active])];
  try {
    const readPane = input.readPane ?? (() => paneRead({ paneId: input.paneId, source: "recent", lines: 400, stripAnsi: true }));
    const readProcesses = input.readProcesses ?? (() => codexProcessesOf(input.paneId));
    const [now, running] = await Promise.all([readPane(), readProcesses()]);
    if (running.key !== input.processes || input.shownScreen(now.text) !== input.shownScreen(input.screenText)) return null;
    const all = allPaths.map((path) => ({ path, text: input.historyTail(path) }));
    if (renderedCodexAnswer(input.screenText, all) !== rendered) return null;
  } catch { return null; }
  return { path: rendered, how: "inferred" };
}
