import type { QueuedQuestion } from "./codex.ts";
import { screenFromAnsi } from "../../../../packages/protocol/input-row.ts";
import type { InteractivePrompt } from "../../../../packages/protocol/protocol.ts";
import { cleanLine, findLastIndex, finishPrompt, isDivider, normalizeText, own, publicPrompt, type ParsedPrompt } from "../../dialogs/shared.ts";
import { CODEX_ASYNC_ASK_HINT_RE, CODEX_QUEUE_HEADER_RE, codexQueueKey } from "../../dialogs/codex.ts";
import { sameText } from "../../dialogs/omo.ts";

const CODEX_QUEUE_COUNT_RE = /^\?\s*(\d+)\s+questions?\b/;

/** the questions waiting, and the key Codex shows for opening them: null for one Ovis does not press (codexQueueKey) */
interface QueueInfo { count: number; openKey: string | null }

/**
 * In Codex, a message of the user's own waiting to be submitted replaces the questions' block
 * (alt+↑ then opens nothing, checked on Codex 0.156.1), and an open question (its "enter submit …
 * skip" hint) or an approval under the queue holds the input itself.
 */
export function codexQueueInfo(screen: string): QueueInfo | null {
  // without a background colour to draw its composer on, Codex rules it above and below: the rule is not a row of its own
  const lines = Bun.stripANSI(screen).split(/\r?\n/).map(cleanLine).filter((line) => line && !isDivider(line));
  const header = findLastIndex(lines, (line) => CODEX_QUEUE_HEADER_RE.test(line));
  // the queue sits right above the main prompt and its status line
  if (header < 0 || lines.length - header > 16) return null;
  if (lines.slice(header).some((line) => /^↳\s/.test(line) || /Messages to be submitted/i.test(line) || CODEX_ASYNC_ASK_HINT_RE.test(line))) return null;
  const at = lines.findIndex((line, index) => index > header && index <= header + 7 && CODEX_QUEUE_COUNT_RE.test(line));
  // (the main prompt, not a numbered menu row the parser did not recognise; Codex 0.164 draws
  // the main prompt as » at Ultra reasoning effort, numbered menu rows keep ›)
  if (at < 0 || !/\bto answer$/.test(lines[at + 1] ?? "") || !/^[›»]\s(?!\d+\.)/.test(lines[at + 2] ?? "")) return null;
  const openKey = codexQueueKey(lines[at + 1]!.replace(/ to answer$/, ""));
  return { count: Number(lines[at]!.match(CODEX_QUEUE_COUNT_RE)![1]), openKey };
}

/** Codex's own keys for its queue, since 0.156: without a question waiting they only bring back a queued message */
const CODEX_OWN_OPEN_KEYS: ReadonlySet<string> = new Set(["alt+up", "shift+left"]);

/**
 * Whether `key` needs codexDrewQueue before it is pressed. A key the person chose does something else wherever Codex did
 * not write that hint (alt+d deletes a word, shift+↑ raises the reasoning effort), and plain text cannot tell the hint
 * from a reply that shows one.
 */
export const queueKeyNeedsProof = (key: string): boolean => !CODEX_OWN_OPEN_KEYS.has(key);

/**
 * Whether Codex itself drew the last queue block of `colors` (a read with format "ansi"): its three rows at their own
 * columns, `?` and "to answer" dim and the key not. A reply is not dim, a reasoning summary is all dim and italic, and
 * a command's output, which may have any style, is indented under its command.
 */
export function codexDrewQueue(colors: string): boolean {
  const { rows } = screenFromAnsi(colors);
  const at = rows.map((row) => row.text).lastIndexOf("• Queued follow-up inputs");
  const count = rows[at + 1], hint = rows[at + 2];
  if (at < 0 || !count || !hint || !/^ {2}\? \d+ questions?(?: · .*)?$/.test(count.text) || !/^ {4}\S+ to answer$/.test(hint.text)) return false;
  const label = hint.text.length - " to answer".length;
  const drawnDim = (cell: { dim: boolean; italic: boolean }): boolean => cell.dim && !cell.italic;
  return drawnDim(count.cells[2]!) && hint.cells.slice(4, label).every((cell) => !cell.dim)
    && hint.cells.slice(label + 1, hint.text.length).every((cell) => cell.char === " " || drawnDim(cell));
}

export function queuedQuestionCount(screen: string): number {
  return codexQueueInfo(screen)?.count ?? 0;
}

export interface QueueFront { question: string; options: string[] }

interface QueueSource {
  path: string;
  thread: string;
  cwd: string;
  home: string | undefined;
}

export const queueSources = new WeakMap<ParsedPrompt, QueueSource & QueueInfo & { key: string; latest: string }>();

/**
 * The collapsed queue shows only a count: the card takes its first question from the
 * rollout, the newest `count` unanswered ones (a skipped question leaves no record).
 */
export function codexQueuedPrompt(screen: string, unanswered: QueuedQuestion[], front: QueueFront | null = null, source?: QueueSource): InteractivePrompt | null {
  const info = codexQueueInfo(screen);
  if (!info || info.count === 0) return null;
  const { count } = info;
  const waiting = unanswered.slice(-count);
  const first = (front !== null ? [...unanswered].reverse().find((question) => sameText(front.question, question.title)
    && question.options.length === front.options.length && question.options.every((option, index) => sameText(front.options[index]!, option))) : undefined)
    ?? waiting[0];
  if (!first || waiting.length !== count || !first.title.trim()) return null;
  if (source && first.key.startsWith(":")) return null;
  // A fresh read at answer time must not give an old card a different shortcut.
  const queued = finishPrompt("codex", {
    kind: "question", title: count > 1 ? own("Question {n} of {total}", { n: 1, total: count }) : own("Question"), question: normalizeText(first.title), body: null,
    options: first.options.map((label) => ({ label, description: null })),
    multi_select: false, custom_option_index: first.options.length, queued: "collapsed",
  }, {
    responder: "codex-queued-question", menuLabels: first.options.length ? [...first.options, "Other"] : [],
    selectedIndex: 0, checkedOptionIndices: [], customMenuIndex: first.options.length, rejectWithEscapeIndex: null,
  }, { call: JSON.stringify([source?.thread, source?.path, first.key, info.openKey]) });
  if (source) queueSources.set(queued, { ...source, ...info, key: first.key, latest: unanswered.at(-1)!.key });
  return publicPrompt(queued);
}
