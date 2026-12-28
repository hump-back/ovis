import { qwenPrompt } from "../../../next/agents/qwen/format.ts";
import type { StreamSource } from "../agents/common/conversation-shared.ts";
import { claudeHandback, claudePeerNotice, piMessage, piPromptImages } from "../agents/common/transcript-records.ts";
import type { TranscriptEntry } from "../agents/claude/claude-transcript.ts";
import { claudeImages, isClaudeStopEntry, isCommandEntry, senpiPrompt, withoutPictureBytes } from "../agents/claude/claude-transcript.ts";

/**
 * A Claude session's branch, followed as the file is scanned. Claude Code links each record to the
 * one before it (`parentUuid`) and never rewrites the file: a /rewind (or a send cancelled and sent
 * again) leaves the turns it went back over in place, and the next prompt hangs from the record it
 * went back to (null: from before the first message), not from the last one written (recorded on
 * 2.1.304). Such a prompt forks the session: what lies between that record and the prompt is off
 * the branch, when an answer lies there too. A send cancelled
 * before any reply and sent again is a sibling of the same kind, and stays with the cancelled-prompt
 * rule (pushPrompt, turnStarts): it moves no history. Only a prompt forks, or a slash command's echo
 * (a /context sent first after a Restore hangs from the record gone back to, and the prompts after it
 * follow it on the chain, recorded on 2.1.304), once the conversation goes on from that echo: other records off the
 * chain (a hook's progress) hide nothing, and a parent the scan does not know (a record too long to
 * read here) hides nothing either.
 */
export interface ClaudeBranch {
  last: string | null;
  ends: Map<string, number>;
  answers: number[];
  forks: [number, number][];
  echo?: { range: [number, number]; line: Set<string> } | undefined;
}

export function claudeForks(branch: ClaudeBranch): [number, number][] {
  return branch.echo && branch.last !== null && branch.echo.line.has(branch.last) ? [...branch.forks, branch.echo.range] : branch.forks;
}

function answeredBetween(answers: readonly number[], from: number, to: number): boolean {
  let low = 0, high = answers.length;
  while (low < high) { const middle = (low + high) >> 1; if (answers[middle]! < from) low = middle + 1; else high = middle; }
  return low < answers.length && answers[low]! < to;
}

/** a slash command the user ran, as Claude Code echoes it: a local_command record, or a user one on older versions */
export function claudeCommandEchoRecord(entry: { type?: unknown; subtype?: unknown; isMeta?: unknown; content?: unknown; message?: { content?: unknown } }): boolean {
  const text = entry.type === "system" && entry.subtype === "local_command" ? entry.content : entry.type === "user" && !entry.isMeta ? entry.message?.content : undefined;
  return typeof text === "string" && /^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>\//.test(text);
}

const CLAUDE_CHAIN_LINE_BYTES = 1024 * 1024;

export function followClaudeBranch(branch: ClaudeBranch, line: Buffer, start: number, end: number, floor: number): unknown {
  if (!line.includes('"uuid"')) return undefined;
  const text = line.length > CLAUDE_CHAIN_LINE_BYTES ? withoutPictureBytes(line.toString("utf8")) : line.toString("utf8");
  if (text.length > CLAUDE_CHAIN_LINE_BYTES) {
    branch.last = null;
    try { return JSON.parse(text) as unknown; } catch { return undefined; }
  }
  let entry: TranscriptEntry & { isSidechain?: unknown; logicalParentUuid?: unknown };
  try { entry = JSON.parse(text) as typeof entry; } catch { branch.last = null; return undefined; }
  if (entry === null || typeof entry !== "object" || typeof entry.uuid !== "string" || entry.isSidechain === true) return entry;
  // a compaction's boundary starts a chain of its own, and names the record it continues
  const parent = entry.parentUuid === null ? typeof entry.logicalParentUuid === "string" ? entry.logicalParentUuid : null
    : typeof entry.parentUuid === "string" ? entry.parentUuid : undefined;
  const prompt = entryOpensTurn("claude-transcript", entry, null);
  const echo = !prompt && claudeCommandEchoRecord(entry as Parameters<typeof claudeCommandEchoRecord>[0]);
  if (branch.echo && typeof parent === "string" && branch.echo.line.has(parent)) {
    if (prompt) { branch.forks.push(branch.echo.range); branch.echo = undefined; } else branch.echo.line.add(entry.uuid);
  } else if (prompt) branch.echo = undefined;
  if (branch.last !== null && parent !== undefined && parent !== branch.last && (prompt || echo)) {
    const from = parent === null ? floor : branch.ends.get(parent);
    if (from !== undefined && Math.max(from, floor) < start && answeredBetween(branch.answers, Math.max(from, floor), start)) {
      const range: [number, number] = [Math.max(from, floor), start];
      if (prompt) branch.forks.push(range);
      else branch.echo = { range, line: new Set([entry.uuid]) };
    }
  }
  if (entry.type === "assistant") branch.answers.push(start);
  branch.ends.set(entry.uuid, end);
  branch.last = entry.uuid;
  return entry;
}

/** the mark of another session's message in a Claude record, in either of its forms (claudePeerNotice) */
const PEER_MARK = Buffer.from('"kind":"peer"');
const TURN_MARK: Record<StreamSource, Buffer> = {
  "qwen-transcript": Buffer.from('"user"'),
  "grok-transcript": Buffer.from('"user_message_chunk"'),
  "agy-transcript": Buffer.from('"USER_INPUT"'),
  "codex-transcript": Buffer.from('"task_started"'),
  "claude-transcript": Buffer.from('"user"'),
  "omp-transcript": Buffer.from('"user"'),
  "omo-transcript": Buffer.from('"user"'),
  "pi-transcript": Buffer.from('"user"'),
};

/**
 * "inline": a prompt that stays on the page of earlier calls it may interrupt or answer
 * (a senpi message alongside host tool results or a mid-turn Qwen message). An inline
 * Claude prompt still forks the branch and starts a prompt chain. Other prompts start pages,
 * so a page never splits
 * a turn: a Codex task (its prompt, duplicate records and tool calls all follow
 * task_started), a Claude or omp prompt (tool results answer the turn before it),
 * and the same for pi, whose prompts are `message` records with a user role.
 */
export function opensTurn(source: StreamSource, line: string, blobs: string | null): boolean | "inline" {
  let entry: unknown;
  try { entry = JSON.parse(line); } catch { return false; }
  return entryOpensTurn(source, entry, blobs);
}

function entryOpensTurn(source: StreamSource, parsed: unknown, blobs: string | null): boolean | "inline" {
  if (parsed === null || typeof parsed !== "object") return false;
  const entry = parsed as { type?: unknown; subtype?: unknown; uuid?: unknown; origin?: unknown; permissionMode?: unknown; isMeta?: unknown; isCompactSummary?: unknown; payload?: { type?: unknown }; message?: { role?: unknown; content?: unknown } };
  if (source === "qwen-transcript") {
    if (qwenPrompt(entry) === null) return false;
    return entry.subtype === "mid_turn_user_message" ? "inline" : true;
  }
  if (source === "codex-transcript") return entry.type === "event_msg" && entry.payload?.type === "task_started";
  if (source !== "claude-transcript") {
    const message = piMessage(entry);
    if (message?.role !== "user") return false;
    if ((message.content as Record<string, unknown>[]).some((part) => part.type === "text" && typeof part.text === "string" && part.text.length > 0)) return true;
    // a pi, omp or omo prompt that is only pictures is drawn as a turn of its own, so it opens one (omp's
    // pictures in its blob store `blobs`, as the parser names them)
    if (source === "omp-transcript") return piPromptImages(entry, message, blobs).length > 0;
    return (source === "pi-transcript" || source === "omo-transcript") && piPromptImages(entry, message).length > 0;
  }
  if (claudePeerNotice(entry) !== null) return claudeHandback(entry) === null;
  if (entry.type !== "user" || entry.isMeta || entry.isCompactSummary) return false;
  const content = entry.message?.content;
  if (isClaudeStopEntry(entry, content)) return false;
  if (typeof content === "string") return !isCommandEntry(content, entry);
  if (!Array.isArray(content)) return false;
  // senpi's host tool results answer the calls before them and its notices are no one's typing: only a
  // message sent along with them is a prompt, and with host results it stays on those calls' page
  const sent = senpiPrompt(entry as Parameters<typeof senpiPrompt>[0], content);
  const own = sent.own.filter((block) => block !== null) as ({ type?: unknown; text?: unknown } | null)[];
  const prompt = own.some((block) =>
    block?.type === "text" && typeof block.text === "string" && block.text.trim().length > 0 && !isCommandEntry(block.text.trim(), entry))
    || (!content.some((block: { type?: unknown } | null) => block?.type === "tool_result") && claudeImages(entry.uuid, own).length > 0);
  return prompt && sent.hosts.length > 0 ? "inline" : prompt;
}

/**
 * Where the last turn-opening Claude prompt hangs, and whether an assistant entry has
 * answered it since. A prompt Claude Code cancelled before any reply is written again as
 * the re-send's sibling (same parentUuid): it continues the cancelled prompt's turn rather
 * than opening a new one, so the cancelled record never settles into a page that reparses
 * without it — the same sibling rule parseClaudeTranscript applies to the bytes.
 */
export interface PromptChain { parent: string | null; answered: boolean }

export function turnStarts(bytes: Buffer, source: StreamSource, chain: PromptChain = { parent: null, answered: true }, blobs: string | null = null): number[] {
  const starts: number[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const newline = bytes.indexOf(0x0a, offset);
    const end = newline === -1 ? bytes.length : newline;
    const line = bytes.subarray(offset, end);
    if (source === "claude-transcript" && line.includes('"type":"assistant"')) chain.answered = true;
    // a queued attachment carrying another session's message has no "user" in it: its own mark
    const candidate = line.includes(TURN_MARK[source]) || (source === "claude-transcript" && line.includes(PEER_MARK));
    const opens = candidate ? opensTurn(source, line.toString("utf8"), blobs) : false;
    if (opens) {
      if (source === "claude-transcript") {
        let parent: string | null = null;
        let peer = false;
        try {
          const entry = JSON.parse(line.toString("utf8")) as TranscriptEntry | null;
          const uuid: unknown = entry?.parentUuid;
          parent = typeof uuid === "string" ? uuid : null;
          peer = claudePeerNotice(entry) !== null;
        } catch { }
        if (peer) { starts.push(offset); offset = end + 1; continue; }
        if (opens === true && (chain.answered || parent === null || parent !== chain.parent)) starts.push(offset);
        chain.parent = parent;
        chain.answered = false;
      } else if (opens === true) {
        starts.push(offset);
      }
    }
    offset = end + 1;
  }
  return starts;
}
