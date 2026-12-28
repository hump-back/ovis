import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { chatTurnAnchor } from "./chatScrollMemory.ts";

export interface ChatRowScope {
  readonly machineId: string;
  readonly paneId: string;
  readonly historyId: string | null;
  readonly incarnation: number;
}

export interface ChatRowSlot {
  readonly key: string;
}

export interface ChatRowSlots {
  readonly scope: ChatRowScope;
  readonly rows: readonly ChatRowSlot[];
  readonly nextSlot: number;
}

function slotRows(scope: ChatRowScope, firstSlot: number, count: number): readonly ChatRowSlot[] {
  return Array.from({ length: count }, (_, offset) => ({
    key: JSON.stringify([scope.machineId, scope.paneId, scope.historyId, scope.incarnation, firstSlot + offset]),
  }));
}

export function createChatRowSlots(scope: ChatRowScope, count: number): ChatRowSlots {
  return { scope, rows: slotRows(scope, 0, count), nextSlot: count };
}

export function insertChatRowSlots(slots: ChatRowSlots, index: number, count: number): ChatRowSlots {
  const rows = slotRows(slots.scope, slots.nextSlot, count);
  return {
    scope: slots.scope,
    rows: [...slots.rows.slice(0, index), ...rows, ...slots.rows.slice(index)],
    nextSlot: slots.nextSlot + count,
  };
}

export function prependChatRowSlots(slots: ChatRowSlots, count: number): ChatRowSlots {
  return insertChatRowSlots(slots, 0, count);
}

export function appendChatRowSlots(slots: ChatRowSlots, count: number): ChatRowSlots {
  return insertChatRowSlots(slots, slots.rows.length, count);
}

/** Deterministic key that the next appended row slot will receive (for zero-unmount live streaming overlays). */
export function nextChatRowSlotKey(slots: ChatRowSlots): string {
  return JSON.stringify([slots.scope.machineId, slots.scope.paneId, slots.scope.historyId, slots.scope.incarnation, slots.nextSlot]);
}

/**
 * Which drawn row a waiting copy's turn will be recorded after, when that row is an answer (else -1): it
 * stands before a user's turn from then on. That is the last row, or the answer above it when the last row
 * is the live row and follows an answer: a reply streaming under a recorded answer has run ahead of the read
 * that records the sent turn, which goes between the two. A live row under a user's turn answers that turn,
 * and the copy's turn is recorded after it.
 */
export function answerBeforeWaitingCopy(rows: readonly { readonly turn: Pick<ConversationTurn, "role"> | null }[], liveLast: boolean): number {
  const at = rows.length - (liveLast && rows.at(-2)?.turn?.role === "assistant" ? 2 : 1);
  return rows[at]?.turn?.role === "assistant" ? at : -1;
}

/**
 * Where turns were written between turns already shown, by their index in `after`: a notice or a
 * subagent's result Claude Code records while a turn is at work goes before that turn
 * (apps/host/agents/claude/claude-transcript.ts noticeAt), and the turns after it must keep their rows.
 */
export function insertedTurns(before: readonly string[], after: readonly string[]): number[] {
  const inserted: number[] = [];
  let shown = 0;
  for (let index = 0; index < after.length && shown < before.length; index++) {
    if (after[index] === before[shown]) shown++;
    else if (after.indexOf(before[shown]!, index + 1) !== -1) inserted.push(index);
    else shown++;
  }
  return inserted;
}

function rowAnchor(turn: ConversationTurn): string {
  return turn.role === "assistant" && turn.ts !== null ? `assistant|${turn.ts}` : chatTurnAnchor(turn);
}

export function growChatRowSlots(slots: ChatRowSlots, start: number, shown: readonly ConversationTurn[], moved: readonly ConversationTurn[], newest: readonly ConversationTurn[]): ChatRowSlots {
  const now = [...moved, ...newest];
  const count = start + now.length;
  let grown = slots;
  for (const at of insertedTurns(shown.map(rowAnchor), now.map(rowAnchor))) {
    if (grown.rows.length < count) grown = insertChatRowSlots(grown, start + at, 1);
  }
  return grown.rows.length < count ? appendChatRowSlots(grown, count - grown.rows.length) : grown;
}
