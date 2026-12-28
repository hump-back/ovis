import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import type { ConversationPart, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { FileBusyError, fileTask, type FileOperation } from "../../platform/file-pool.ts";
import { fields, first, text } from "../../platform/protobuf.ts";
import { readSqliteSnapshot, SnapshotUnavailable } from "../../platform/sqlite-snapshot.ts";
import { answerVersion, ConversationReadPending, ConversationUnavailable, HistoryChanged, TRANSCRIPT_WINDOW_BYTES, type ConversationPage, type RecognizedConversation } from "../common/conversation-shared.ts";

/** The turns one page shows of the root `root`, with `cursor` where the page before it ends. */
type Page = { turns: ConversationTurn[]; model: string | null; root: string; cursor: string | null; span: [start: number, end: number] };
const SNAPSHOT_BYTES = 256 * 1024 * 1024;
const MAX_BLOBS = 100_000;
/** Grok's turns on a page that names no number of prompts: a prompt and its answer each. */
const PAGE_TURNS = 25;
const MAX_PROMPTS = 50;
/** The page's limit is spent: the turn being read does not fit on it any more. */
class PageFull extends Error {}

function timestamp(bytes: Uint8Array, number: number): string | null {
  const ms = fields(bytes)?.find((field) => field.number === number)?.integer;
  return ms !== undefined && ms > 0 && ms <= 8.64e15 ? new Date(ms).toISOString() : null;
}

function children(bytes: Uint8Array, number: number): Uint8Array[] {
  const list = fields(bytes);
  if (!list) throw new SnapshotUnavailable();
  return list.filter((field) => field.number === number).map((field) => {
    if (!field.bytes) throw new SnapshotUnavailable();
    return field.bytes;
  });
}

function toolPart(bytes: Uint8Array): ConversationPart {
  const read = first(bytes, 8);
  const path = text(first(read, 1, 1));
  const result = text(first(read, 2, 1, 1));
  const id = text(first(bytes, 57));
  return {
    kind: "tool", name: read ? "Read" : "Tool", summary: path ?? "Grok tool call",
    input: path ? JSON.stringify({ path }) : "", output: result ?? "", ...(id ? { call_id: id } : {}),
  };
}

/**
 * Grok 2.0.13 stores many roots, including intermediate replies. Only the manifest's current
 * root names the visible turns (field 8). Field 1 is private model context, including synthetic
 * user messages. Never display it or scan the key-value table for role-tagged JSON.
 *
 * TRANSCRIPT_WINDOW_BYTES and MAX_BLOBS bound the root and the page asked for, not the conversation: turns are read
 * from the page's end back until one does not fit, and the page starts after that one. A cursor names a turn by its
 * place and the ids before it. An id is its content's hash, so nothing outside the page is read to check one. Null
 * for a cursor whose turns are not this root's.
 */
function readPage(db: Database, session: string, page: ConversationPage, historyId: string): Page | null {
  const item = db.query<{ value: string }, [string]>("SELECT value FROM ItemTable WHERE key = ? AND length(value) <= 65536");
  const manifest: { manifestVersion?: unknown; sessionId?: unknown; origin?: unknown; latestRootBlobIdHex?: unknown } | null =
    JSON.parse(item.get("agentHost:sessionManifest")?.value ?? "null");
  if (manifest?.manifestVersion !== 1 || manifest.sessionId !== session || manifest.origin !== "host-native") throw new SnapshotUnavailable();
  const root = manifest.latestRootBlobIdHex;
  if (typeof root !== "string" || !/^[a-f0-9]{64}$/.test(root)) throw new SnapshotUnavailable();
  const model: unknown = JSON.parse(item.get("agentHost:turnModel")?.value ?? "null")?.modelId;
  const get = db.query<{ size: number; value: Uint8Array | null }, [string, number]>(
    "SELECT length(value) AS size, CASE WHEN length(value) <= ?2 THEN value END AS value FROM cursorDiskKV WHERE key = ?1");
  let budget = TRANSCRIPT_WINDOW_BYTES;
  let remaining = MAX_BLOBS;
  function blob(id: Uint8Array): Uint8Array {
    if (id.length !== 32) throw new SnapshotUnavailable();
    if (--remaining < 0) throw new PageFull();
    const hex = Buffer.from(id).toString("hex");
    const row = get.get("agentKv:blob:" + hex, budget);
    if (row && row.size > budget) throw new PageFull();
    const bytes = row?.value;
    if (!(bytes instanceof Uint8Array) || createHash("sha256").update(bytes).digest("hex") !== hex) throw new SnapshotUnavailable();
    budget -= bytes.byteLength;
    return bytes;
  }
  const ids = children(blob(Buffer.from(root, "hex")), 8);
  if (ids.length === 0) throw new SnapshotUnavailable();

  const cursorAt = (index: number): string => {
    const before = createHash("sha256");
    for (const id of ids.slice(0, index)) before.update(id);
    return `${historyId}:${index}:${before.digest("hex").slice(0, 16)}`;
  };
  const placeOf = (cursor: string): number | null => {
    const index = Number(cursor.split(":")[1]);
    return Number.isSafeInteger(index) && index >= 0 && index <= ids.length && cursor === cursorAt(index) ? index : null;
  };
  const end = page.before === undefined ? ids.length : placeOf(page.before);
  const since = page.since === undefined ? 0 : placeOf(page.since);
  const from = page.from === undefined ? undefined : placeOf(page.from);
  if (end === null || since === null || from === null) return null;
  const prompts = typeof page.prompts === "number" && Number.isFinite(page.prompts) ? Math.min(MAX_PROMPTS, Math.max(1, Math.floor(page.prompts))) : PAGE_TURNS;
  const wanted = Math.max(since, Math.min(from ?? end - prompts, end));

  const shown: ConversationTurn[][] = [];
  let start = end;
  while (start > wanted) {
    try { shown.push(readTurn(ids[start - 1]!, blob)); }
    catch (error) {
      if (error instanceof PageFull && shown.length > 0) break;
      throw error;
    }
    start--;
  }
  return { turns: shown.reverse().flat(), root, model: typeof model === "string" ? model : null, cursor: start > 0 ? cursorAt(start) : null, span: [start, end] };
}

/** A prompt and, once there is one, the answer to it. */
function readTurn(id: Uint8Array, blob: (id: Uint8Array) => Uint8Array): ConversationTurn[] {
  const turn = first(blob(id), 1);
  const promptId = first(turn, 1);
  if (!turn || !promptId) throw new SnapshotUnavailable();
  const prompt = blob(promptId);
  const question = text(first(prompt, 1));
  if (question === null) throw new SnapshotUnavailable();
  const user: ConversationTurn = { role: "user", ts: timestamp(prompt, 25), parts: [{ kind: "text", text: question }] };
  const assistant: ConversationTurn = { role: "assistant", ts: null, parts: [] };
  for (const stepId of children(turn, 2)) {
    const step = blob(stepId);
    const reply = first(step, 1);
    const tool = first(step, 2);
    if (reply) {
      const content = text(first(reply, 1));
      if (content === null) throw new SnapshotUnavailable();
      assistant.ts ??= timestamp(reply, 2);
      assistant.end_ts = timestamp(reply, 3) ?? undefined;
      assistant.parts.push({ kind: "text", text: content });
    } else if (tool) {
      assistant.ts ??= timestamp(tool, 59);
      assistant.end_ts = timestamp(tool, 60) ?? undefined;
      assistant.parts.push(toolPart(tool));
    }
  }
  const last = assistant.parts.at(-1);
  const completed = first(turn, 17);
  if (last?.kind === "text" && completed && fields(completed)?.find((field) => field.number === 2)?.integer === 2) last.phase = "final_answer";
  return last ? [user, assistant] : [user];
}

export function grokUnifiedHistory(path: string, page: ConversationPage, historyId: string): Page | null {
  return readSqliteSnapshot(path, (db) => readPage(db, basename(dirname(path)), page, historyId), null, SNAPSHOT_BYTES, undefined, "always");
}

export type GrokHistoryOperation = FileOperation<"grok-history", { path: string; page: ConversationPage; historyId: string }, Page | null>;
declare module "../../platform/file-pool.ts" {
  interface FileOperations { "grok-history": GrokHistoryOperation }
}

export async function grokUnifiedPage(path: string, page: ConversationPage): Promise<RecognizedConversation> {
  const historyId = "grok-" + createHash("sha256").update(path).digest("base64url");
  const { before, since, from, prompts } = page;
  let read: Page | null;
  try { read = await fileTask({ op: "grok-history", path, page: { before, since, from, prompts }, historyId }); }
  catch (error) {
    if (error instanceof FileBusyError) throw new ConversationReadPending();
    throw new ConversationUnavailable("transcript_unreadable");
  }
  if (read === null) throw new HistoryChanged();
  return {
    source: "grok-transcript", turns: read.turns, metadata: { model: read.model, reasoning_effort: null },
    cursor: read.cursor, history_id: historyId, version: answerVersion(historyId, JSON.stringify([read.root, read.model, read.span])),
  };
}
