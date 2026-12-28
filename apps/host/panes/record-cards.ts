import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";
import { paneTranscript } from "./transcript-paths.ts";
import { ConversationUnavailable } from "../agents/common/conversation-shared.ts";
import { grokHeldTranscript } from "../agents/grok/grok-store.ts";
import { sessionSnapshot } from "../herdr/client.ts";
import { FileBusyError, fileTask, type FileOperation } from "../platform/file-pool.ts";
import { AgyUnavailable, agyPendingStepsOffThread } from "../agents/agy/agy.ts";
import { hermesPendingMessagesOffThread } from "../agents/hermes/hermes.ts";
import { SnapshotUnavailable } from "../platform/sqlite-snapshot.ts";
import { type AgentRecord, type RecordRequest, commandCut, withRecord } from "../dialogs/record.ts";
import { parsedByPublicPrompt, publicPrompt } from "../dialogs/shared.ts";
import { grokRecord } from "../dialogs/grok-record.ts";
import { agyRecord } from "../dialogs/agy-record.ts";
import { hermesRecord } from "../dialogs/hermes-record.ts";

/**
 * Where an agent's record of a pane's session says which command waits (`read`), and the dialog that shows it.
 */
interface RecordSource {
  readonly record: Omit<AgentRecord, "pending">;
  /** The request the record holds open, null when it holds none, undefined when no record of the pane's session was found. */
  read(paneId: string): Promise<RecordRequest | null | undefined>;
}

/** A request named by the record it is read from too, so the same call id in another session is another request. */
function within(record: string, request: RecordRequest | null): RecordRequest | null {
  return request === null ? null : { ...request, id: `${record}\0${request.id}` };
}

/** Grok's session as herdr names it, or else the one its process holds (grok-store.ts `grokHeldTranscript`). */
async function grokSessionFile(paneId: string): Promise<string | null> {
  try {
    const found = await paneTranscript(paneId);
    if (found.source === "grok-transcript") return found.grokDatabase ? null : found.path;
  } catch (error) {
    if (!(error instanceof ConversationUnavailable)) throw error;
  }
  const pane = (await sessionSnapshot()).panes.find((candidate) => candidate.pane_id === paneId);
  return pane === undefined ? null : await grokHeldTranscript(pane);
}

/** The agents that answer their approvals in their own dialog only (no hook Ovis can hold them with). */
const RECORDS: Readonly<Record<string, RecordSource>> = {
  grok: { record: grokRecord, read: async (paneId) => { const path = await grokSessionFile(paneId); return path === null ? undefined : within(path, grokRecord.pending(await tail(path))); } },
  // the conversation database, read from a private copy on a file thread (agy.ts)
  agy: { record: agyRecord, read: async (paneId) => {
    const found = await paneTranscript(paneId);
    return found.source === "agy-transcript" ? within(found.path, agyRecord.pending(await agyPendingStepsOffThread(found.path))) : undefined;
  } },
  // state.db, read the same way (hermes.ts)
  // its own dangerous-command panel card takes it (prompt-read.ts), the generic card too
  hermes: { record: hermesRecord, read: async (paneId) => {
    const found = await paneTranscript(paneId);
    return found.source === "hermes-transcript"
      ? within(`${found.path}\0${found.sessionId}`, hermesRecord.pending(await hermesPendingMessagesOffThread(found.path, found.sessionId))) : undefined;
  } },
};

export function recordFor(agent: string): Omit<AgentRecord, "pending"> | undefined {
  return RECORDS[agent]?.record;
}

export type RecordTailOperation = FileOperation<"record-tail", { readonly path: string }, string>;

/** A session file's last lines (record-tail.ts), read on a file thread. */
async function tail(path: string): Promise<string> {
  return await fileTask({ op: "record-tail", path });
}

/**
 * The request the pane's agent's record holds open, or null when nothing proves one: no record for this agent, no
 * session found for the pane, or a record that cannot be read as expected (logged once per agent and error). The
 * card then stays the screen's own, and a key for a card read from the record is refused.
 */
const unreadable = new Set<string>();

export async function recordRequest(paneId: string, agent: string): Promise<RecordRequest | null> {
  return (await readRecord(paneId, agent)) ?? null;
}

/** The record's open request as `read` gives it; undefined for no record, one not found or one that cannot be read. */
async function readRecord(paneId: string, agent: string): Promise<RecordRequest | null | undefined> {
  const source = RECORDS[agent];
  if (source === undefined) return undefined;
  try {
    return await source.read(paneId);
  } catch (error) {
    if (error instanceof ConversationUnavailable || error instanceof FileBusyError || error instanceof AgyUnavailable || error instanceof SnapshotUnavailable
      || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    const kind = `${agent}\0${error instanceof Error ? error.name : typeof error}`;
    if (!unreadable.has(kind)) {
      unreadable.add(kind);
      console.warn(`prompt: ${agent}'s record could not be read for pane ${paneId}; its card stays the screen's (${error instanceof Error ? error.message : String(error)})`);
    }
    return undefined;
  }
}

/** What the record says of a request after its card's key went (recordSettled). */
export type RecordOutcome = "closed" | "open" | "unread";

const SETTLE_MS = 1_000;
const LOOK_MS = 100;

/**
 * Whether request `id`, which the record held when its card's key went, is closed now, looked at for at most a second:
 * "closed" when the record is read and holds no request or another one, "open" when it still holds that one by then (a
 * key that did not take, or an agent that leaves a refused request open in its record), "unread" when
 * no record could be read. None of them is a reason to send anything again.
 */
export async function recordSettled(paneId: string, agent: string, id: string, settleMs = SETTLE_MS, read = readRecord): Promise<RecordOutcome> {
  const deadline = Date.now() + settleMs;
  for (;;) {
    // a read still under way at the deadline proves nothing
    const request = await Promise.race([read(paneId, agent), Bun.sleep(Math.max(0, deadline - Date.now())).then(() => "late" as const)]);
    if (request === "late" || request === undefined) return "unread";
    if (request?.id !== id) return "closed";
    if (Date.now() + LOOK_MS > deadline) return "open";
    await Bun.sleep(LOOK_MS);
  }
}

/**
 * A generic card for the pane, with the command its agent's record holds when the dialog on the screen shows it whole;
 * none for a dialog that says it cut its command (`cut`), which the terminal answers.
 */
export async function withAgentRecord(paneId: string, agent: string, card: InteractivePrompt, screen: string): Promise<InteractivePrompt | null> {
  const source = RECORDS[agent];
  const parsed = parsedByPublicPrompt.get(card);
  if (source === undefined || parsed === undefined || !parsed.responder.startsWith("fallback")) return card;
  if (commandCut(screen, source.record)) return null;
  const shown = withRecord(parsed, await recordRequest(paneId, agent), screen, source.record);
  return shown === parsed ? card : publicPrompt(shown);
}

declare module "../platform/file-pool.ts" {
  interface FileOperations {
    "record-tail": RecordTailOperation;
  }
}
