import type { QwenRewinds } from "../agents/qwen/qwen.ts";
import { remember } from "../platform/remember.ts";
import type { ConversationMetadata, ConversationTurn } from "../../../packages/protocol/protocol.ts";
import { awaitingClaudeReply, awaitingCodexReply } from "../../../packages/protocol/conversation.ts";
import { forgetAllCodexState, forgetCodexStateFor, rolloutThread } from "../agents/codex/codex.ts";
import { codexPreviewTurn } from "../agents/codex/codex-transcript-parser.ts";
import { forgetOmpBlobTypes } from "../agents/common/codex-images.ts";
import { forgetClaudeSessionFile, forgetClaudeSessions } from "../agents/claude/claude-store.ts";
import { claudeGeneration } from "../agents/claude/claude-generation.ts";
import { forgetWindowsHeldFile } from "../platform/windows-held-file.ts";
import { forgetOpencodeRead, forgetOpencodeState } from "../agents/opencode/opencode.ts";
import { forgetGrokState } from "../agents/grok/grok.ts";
import { forgetAgyState } from "../agents/agy/agy.ts";
import { forgetAllPiIndexes, forgetPiIndex } from "../agents/pi/pi-tree.ts";
import type { RecognizedConversation } from "../agents/common/conversation-shared.ts";
import { forgetHermesTranscriptState } from "../agents/hermes/hermes.ts";
import { forgetSubagents } from "../agents/claude/claude-subagents.ts";
import { launchedAgents } from "./launched-agents.ts";
import type { CommandTranscriptRecord } from "./outcome.ts";
import type { ClaudeBranch } from "./transcript-turns.ts";
import type { TranscriptRevision, SettingType, ClaudeSettings, OmoAskIndex, PictureIndex } from "./transcript-stream.ts";
import type { NativeTranscript } from "./transcript-paths.ts";
import type { PictureCheck } from "./transcript-images.ts";
import type { LiveScan, SettledTurns, LiveTranscriptTurn } from "./transcript-pages.ts";

export const writtenSessions = new Set<string>();

export const cache = new Map<string, { source: RecognizedConversation["source"]; signature: string; turns: ConversationTurn[]; metadata: ConversationMetadata; cursor: string | null; abandoned?: { count: number; branches: number; summary: string | null } | undefined }>();
export const transcriptRevisions = new Map<string, TranscriptRevision>();

export const uncheckedGrowths = new Map<string, true>();
export const clearScans = new Map<string, { id: string; source: RecognizedConversation["source"]; scanned: number; read?: number; floor: number; tail: string; settings: Partial<Record<SettingType, { offset: number; end: number; line: string }>>; branch?: ClaudeBranch; claude?: ClaudeSettings; pictures?: PictureIndex; omoAsks?: OmoAskIndex; qwenRewinds?: QwenRewinds }>();
export const liveScans = new Map<string, LiveScan>();
export const settledTurns = new Map<string, SettledTurns>();

/**
 * Every cache below is keyed by file, not by pane, and a bridge runs for weeks: without
 * this, everything a pane ever read stays for the life of the process.
 */
export interface ClaudePreviewTarget {
  path: string;
  file: string;
  selection: string;
  history_id: string;
  transcript_bytes: number;
}
export interface CodexPreviewTarget {
  path: string;
  file: string;
  home: string;
  terminal: string;
  socket: string;
  threadId: string;
  turnId: string;
  prompt: string;
  history_id: string;
  transcript_bytes: number;
}
interface PaneReads { paths: Set<string>; sessions: Set<string>; preview?: ClaudePreviewTarget; codex?: CodexPreviewTarget }
const paneReads = new Map<string, PaneReads>();
const PANE_READS_MAX = 128;

function emptyPaneReads(): PaneReads { return { paths: new Set<string>(), sessions: new Set<string>() }; }

export function rememberPaneRead(paneId: string, path: string): void {
  const reads = paneReads.get(paneId) ?? emptyPaneReads();
  reads.paths.add(path);
  remember(paneReads, paneId, reads, PANE_READS_MAX);
}

export function rememberPaneSession(paneId: string, session: string): void {
  const reads = paneReads.get(paneId) ?? emptyPaneReads();
  reads.sessions.add(session);
  remember(paneReads, paneId, reads, PANE_READS_MAX);
}

export function rememberClaudePreviewTarget(paneId: string, session: string, path: string, answer: RecognizedConversation): void {
  const reads = paneReads.get(paneId);
  if (!reads || answer.transcript_bytes === undefined) return;
  const revision = transcriptRevisions.get(path);
  const selection = claudeGeneration(paneId, session);
  if (!revision || revision.size !== answer.transcript_bytes || !selection || !awaitingClaudeReply(answer.turns.at(-1))) {
    delete reads.preview;
    return;
  }
  const file = `${revision.identity}:${revision.size}:${revision.changed}`;
  if (reads.preview?.file === file && reads.preview.selection === selection && reads.preview.history_id === answer.history_id && reads.preview.path === path) return;
  reads.preview = { path, file, selection, history_id: answer.history_id, transcript_bytes: revision.size };
}

export function claudePreviewTarget(paneId: string, path: string, file: string): ClaudePreviewTarget | undefined {
  const target = paneReads.get(paneId)?.preview;
  return target?.path === path && target.file === file && target.selection === claudeGeneration(paneId) ? target : undefined;
}

export function rememberCodexPreviewTarget(paneId: string, terminal: string, socket: string, home: string, path: string, answer: RecognizedConversation): void {
  const reads = paneReads.get(paneId);
  if (!reads || answer.transcript_bytes === undefined) return;
  const last = answer.turns.at(-1);
  const turnId = codexPreviewTurn(last);
  const threadId = rolloutThread(path);
  const revision = transcriptRevisions.get(path);
  if (!turnId || !threadId || !revision || revision.size !== answer.transcript_bytes || !awaitingCodexReply(last)) {
    delete reads.codex;
    return;
  }
  const file = `${revision.identity}:${revision.size}:${revision.changed}`;
  const held = reads.codex;
  if (held?.file === file && held.turnId === turnId && held.socket === socket && held.terminal === terminal &&
    held.home === home && held.path === path && held.history_id === answer.history_id) return;
  const part = last?.role === "user" && last.parts.length === 1 ? last.parts[0] : undefined;
  const prompt = part?.kind === "text" && part.text.length <= 8192 ? part.text : "";
  reads.codex = { path, home, file, terminal, socket, threadId, turnId, prompt, history_id: answer.history_id, transcript_bytes: revision.size };
}

export function codexPreviewTarget(paneId: string): CodexPreviewTarget | undefined {
  return paneReads.get(paneId)?.codex;
}

export function forgetCodexPreviewTarget(paneId: string, target: CodexPreviewTarget): void {
  const reads = paneReads.get(paneId);
  if (reads?.codex === target) delete reads.codex;
}

let bindingCount = 0;
const paneBindings = new Map<string, { key: string; generation: number }>();
const resolvedGenerations = new WeakMap<object, number>();
export function noteBinding<T extends NativeTranscript>(paneId: string, resolved: T): T {
  const key = `${resolved.source}\0${resolved.path}`;
  const previous = paneBindings.get(paneId);
  const generation = previous?.key === key ? previous.generation : ++bindingCount;
  remember(paneBindings, paneId, { key, generation }, PANE_READS_MAX);
  resolvedGenerations.set(resolved, generation);
  return resolved;
}
export const rebound = (paneId: string, resolved: NativeTranscript): boolean => paneBindings.get(paneId)?.generation !== resolvedGenerations.get(resolved);
export const liveTranscriptTurns = new Map<string, LiveTranscriptTurn>();

export let forgets = 0;
let forgottenFloor = 0;
const forgottenPanes = new Map<string, number>();
export const forgottenSince = (paneId: string, at: number): boolean => forgottenFloor > at || (forgottenPanes.get(paneId) ?? 0) > at;

export function forgetTranscriptState(): void {
  forgottenFloor = ++forgets;
  forgottenPanes.clear();
  launchedAgents.clear();
  cache.clear();
  commandTranscripts.clear();
  writtenSessions.clear();
  forgetClaudeSessions();
  forgetSubagents();
  forgetOpencodeState();
  forgetOmpBlobTypes();
  forgetWindowsHeldFile();
  liveScans.clear();
  settledTurns.clear();
  liveTranscriptTurns.clear();
  transcriptRevisions.clear();
  uncheckedGrowths.clear();
  clearScans.clear();
  pictureChecks.clear();
  paneReads.clear();
  paneBindings.clear();
  forgetAllCodexState();
  forgetAllPiIndexes();
  forgetGrokState();
  forgetAgyState();
  forgetHermesTranscriptState();
}

export function forgetPaneTranscriptState(paneId: string): void {
  forgottenPanes.delete(paneId);
  forgottenPanes.set(paneId, ++forgets);
  for (const [oldest, at] of forgottenPanes) {
    if (forgottenPanes.size <= PANE_READS_MAX) break;
    forgottenPanes.delete(oldest);
    forgottenFloor = Math.max(forgottenFloor, at);
  }
  const reads = paneReads.get(paneId);
  paneReads.delete(paneId);
  paneBindings.delete(paneId);
  launchedAgents.forget(paneId);
  forgetWindowsHeldFile(paneId);
  if (reads === undefined) return;
  const shared = (pick: (other: PaneReads) => Set<string>, value: string): boolean => [...paneReads.values()].some((other) => pick(other).has(value));
  for (const session of reads.sessions) if (!shared((other) => other.sessions, session)) writtenSessions.delete(session);
  for (const path of reads.paths) {
    if (shared((other) => other.paths, path)) continue;
    for (const key of [...cache.keys()]) if (key.startsWith(`${path}\0`)) cache.delete(key);
    transcriptRevisions.delete(path);
    uncheckedGrowths.delete(path);
    commandTranscripts.delete(path);
    liveScans.delete(path);
    for (const key of [...settledTurns.keys()]) if (key.startsWith(`${path}\0`)) settledTurns.delete(key);
    liveTranscriptTurns.delete(path);
    clearScans.delete(path);
    forgetCodexStateFor(path);
    forgetPiIndex(path);
    forgetGrokState(path);
    forgetAgyState(path);
    forgetClaudeSessionFile(path);
    forgetOpencodeRead(path);
    forgetHermesTranscriptState(path);
  }
}

export interface CommandTranscript {
  readonly identity: string;
  readonly records: readonly CommandTranscriptRecord[];
}
export const commandTranscripts = new Map<string, {
  signature: string; file: string; start: number; end: number; digests: BigUint64Array;
  partialStart: number; records: CommandTranscriptRecord[]; identity: string;
  branch: string; leaf: string | null; answer: CommandTranscript | null;
  branches: Map<string, { id: string; offset: number }>;
}>();
export const pictureChecks = new Map<string, PictureCheck>();
