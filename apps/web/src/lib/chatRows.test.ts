import { describe, expect, it } from "bun:test";

import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { answerBeforeWaitingCopy, appendChatRowSlots, createChatRowSlots, growChatRowSlots, insertChatRowSlots, insertedTurns, prependChatRowSlots } from "./chatRows.ts";

const scope = { machineId: "local", paneId: "pane-a", historyId: "history-a", incarnation: 0 };
const keys = (rows: readonly { readonly key: string }[]) => rows.map((row) => row.key);

describe("chat row slots", () => {
  it("keeps existing keys when an older page prepends", () => {
    const newest = createChatRowSlots(scope, 2);
    const before = keys(newest.rows);

    const loaded = prependChatRowSlots(newest, 3);

    expect(keys(loaded.rows.slice(3))).toEqual(before);
    expect(new Set(keys(loaded.rows)).size).toBe(5);
  });

  it("keeps both sides stable when a held-page gap fills", () => {
    const loaded = createChatRowSlots(scope, 3);
    const before = keys(loaded.rows);

    const filled = insertChatRowSlots(loaded, 1, 2);

    expect(keys(filled.rows.slice(0, 1))).toEqual(before.slice(0, 1));
    expect(keys(filled.rows.slice(3))).toEqual(before.slice(1));
    expect(new Set(keys(filled.rows)).size).toBe(5);
  });

  it("keeps existing slots and allocates a distinct one when a new turn arrives", () => {
    const previous = createChatRowSlots(scope, 2);
    const loaded = appendChatRowSlots(previous, 1);

    expect(keys(loaded.rows.slice(0, 2))).toEqual(keys(previous.rows));
    expect(loaded.rows).toHaveLength(3);
    expect(new Set(keys(loaded.rows)).size).toBe(3);
  });

  it("does not reuse a slot when new turns arrive after a prepend", () => {
    const previous = prependChatRowSlots(createChatRowSlots(scope, 2), 3);
    const loaded = appendChatRowSlots(previous, 2);

    expect(keys(loaded.rows.slice(0, 5))).toEqual(keys(previous.rows));
    expect(new Set(keys(loaded.rows)).size).toBe(7);
  });

  it("separates replacements when the bridge supplies no history ID", () => {
    const first = createChatRowSlots({ ...scope, historyId: null }, 2);
    const replacement = createChatRowSlots({ ...scope, historyId: null, incarnation: 1 }, 2);

    expect(keys(first.rows).some((key) => keys(replacement.rows).includes(key))).toBeFalse();
  });

  it("separates machine, pane, and history identities", () => {
    const local = keys(createChatRowSlots(scope, 1).rows);
    const remote = keys(createChatRowSlots({ ...scope, machineId: "studio-mac" }, 1).rows);
    const otherPane = keys(createChatRowSlots({ ...scope, paneId: "pane-b" }, 1).rows);
    const otherHistory = keys(createChatRowSlots({ ...scope, historyId: "history-b" }, 1).rows);

    expect(local).not.toEqual(remote);
    expect(local).not.toEqual(otherPane);
    expect(local).not.toEqual(otherHistory);
  });
});

describe("answerBeforeWaitingCopy", () => {
  const user = { turn: { role: "user" } } as const;
  const answer = { turn: { role: "assistant" } } as const;
  const command = { turn: null };

  it("is the last row when the chat ends on an answer, and none when it ends on a user's turn or a sent command", () => {
    expect(answerBeforeWaitingCopy([user, answer], false)).toBe(1);
    expect(answerBeforeWaitingCopy([answer, user], false)).toBe(-1);
    expect(answerBeforeWaitingCopy([answer, command], false)).toBe(-1);
    expect(answerBeforeWaitingCopy([], false)).toBe(-1);
  });

  it("is the live row when it answers a recorded turn: a message sent meanwhile is recorded after it", () => {
    expect(answerBeforeWaitingCopy([answer, user, answer], true)).toBe(2);
    expect(answerBeforeWaitingCopy([answer, command, answer], true)).toBe(2);
    expect(answerBeforeWaitingCopy([answer], true)).toBe(0);
  });

  it("is the answer above the live row when the reply ran ahead of the read that records the sent turn", () => {
    expect(answerBeforeWaitingCopy([user, answer, answer], true)).toBe(1);
  });
});

describe("insertedTurns", () => {
  it("finds a notice Claude Code wrote before the turn at work, so the turn keeps its row", () => {
    expect(insertedTurns(["u1", "a1", "u2", "a2"], ["u1", "a1", "u2", "notice", "a2"])).toEqual([3]);
    expect(insertedTurns(["u1", "a1"], ["u1", "result-1", "result-2", "a1"])).toEqual([1, 2]);
  });

  it("inserts nothing for turns appended after the last one shown, or for a turn changed in place", () => {
    expect(insertedTurns(["u1", "a1"], ["u1", "a1", "u2", "a2"])).toEqual([]);
    expect(insertedTurns(["u1", "a1", "u2"], ["u1", "a1", "u2-again", "a2"])).toEqual([]);
    expect(insertedTurns([], ["u1", "a1"])).toEqual([]);
  });
});

describe("growChatRowSlots", () => {
  const prompt = (text: string, ts: string): ConversationTurn => ({ role: "user", ts, parts: [{ kind: "text", text }] });
  const held: ConversationTurn = { role: "user", ts: "10:05", parts: [{ kind: "notice", text: "Message held", source: "informational" }] };
  const atWork = (output: string): ConversationTurn => ({ role: "assistant", ts: "10:01", parts: [{ kind: "tool", name: "Bash", summary: "ls", input: "{}", output }] });
  const answer = (ts: string): ConversationTurn => ({ role: "assistant", ts, parts: [{ kind: "text", text: `answer at ${ts}` }] });

  it("gives a notice before the turn at work its own row while that turn's first tool answers", () => {
    const slots = createChatRowSlots(scope, 2);
    const [asked, working] = keys(slots.rows);

    const grown = growChatRowSlots(slots, 0, [prompt("list the files", "10:00"), atWork("")], [], [prompt("list the files", "10:00"), held, atWork("a.ts\nb.ts")]);

    expect(keys(grown.rows)[0]).toBe(asked!);
    expect(keys(grown.rows)[2]).toBe(working!);
    expect(new Set(keys(grown.rows)).size).toBe(3);
  });

  it("matches the turns that left the newest page too: a notice among them takes no shown turn's row", () => {
    const shown = [prompt("one", "10:00"), atWork("a.ts")];
    const slots = createChatRowSlots(scope, 2);
    const [asked, working] = keys(slots.rows);

    const grown = growChatRowSlots(slots, 0, shown, [prompt("one", "10:00"), held, atWork("a.ts")], [prompt("two", "10:06"), answer("10:07")]);

    expect(keys(grown.rows)[0]).toBe(asked!);
    expect(keys(grown.rows)[2]).toBe(working!);
    expect(new Set(keys(grown.rows)).size).toBe(5);
  });
});
