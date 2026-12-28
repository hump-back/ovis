import { describe, expect, it, spyOn } from "bun:test";
import { ANOTHER_CLAUDE, CLAUDE_NOT_STARTED, createClaudeStart, TYPED_WHILE_CLAUDE_STARTED } from "./claude-start.ts";
import type { PendingItem } from "./pending.ts";

/** A launch's first message in a queue of its own, the conversation `now` in front, and why it was held. */
function first(processPid: number | null, own = false) {
  const item = { paneId: "p", message: { state: "queued" }, identity: { agent: "claude", terminalId: "t", session: null, processPid } } as unknown as PendingItem;
  let now = "A";
  const held: string[] = [];
  const start = createClaudeStart<null>({
    input: () => ({ typed: 0, sent: 0 }), own: async () => own, asks: async () => false, named: async () => true,
    conversation: () => now, launched: () => true, open: () => true, drain: () => {}, hold: (_item, fault) => { held.push(fault.code); },
  });
  start.begin(item, { typed: 0, sent: 0 });
  const identity = (session: string) => ({ agent: "claude", terminalId: "t", session, processPid: 7, claudeSelection: session, claudeSession: session });
  return { item, held, shows: (session: string) => { now = session; }, bind: (session: string) => start.bind(item, identity(session), null) };
}

describe("the watch of a Claude that starts", () => {
  it("does not call a Claude not started whose conversation the last look in time has seen", async () => {
    const item = { paneId: "p", message: { state: "queued" }, identity: { processPid: 7 } } as unknown as PendingItem;
    const held: string[] = [], sent = Promise.withResolvers<void>();
    let now = 0;
    using _clock = spyOn(Date, "now").mockImplementation(() => now);
    const start = createClaudeStart<null>({
      // the look ends after the time a start may take, as it does where the PC slept meanwhile
      input: () => ({ typed: 0, sent: 0 }), own: async () => true, asks: async () => false, named: async () => { now = 60_000; return true; },
      conversation: () => "A", launched: () => true, open: () => true, hold: (_item, fault) => { held.push(fault.code); },
      // the queue takes the conversation a moment later
      drain: () => queueMicrotask(() => { item.identity.claudeSelection = "A"; sent.resolve(); }),
      pollMs: 1,
    });
    start.begin(item, { typed: 0, sent: 0 });
    start.watch(item);
    await sent.promise;
    expect(held).toEqual([]);
  });

  it("counts its minute from the last question it saw, not from a screen it could not read, and lets nothing go meanwhile", async () => {
    const item = { paneId: "p", message: { state: "queued" }, identity: { processPid: 7 } } as unknown as PendingItem;
    const held: unknown[] = [], ended = Promise.withResolvers<void>();
    let now = 0, looks = 0, drained = 0;
    using _clock = spyOn(Date, "now").mockImplementation(() => now);
    const start = createClaudeStart<null>({
      input: () => ({ typed: 0, sent: 0 }), own: async () => true, named: async () => true, conversation: () => "A", launched: () => true,
      // a look each 20 s: five see the question, no later one can be read, and the test ends with the twelfth
      asks: async () => {
        now += 20_000;
        if (++looks <= 5) return true;
        if (looks === 12) ended.resolve();
        throw new Error("unreadable");
      },
      open: () => looks < 12, drain: () => { drained++; }, hold: (_item, fault) => { held.push([fault.code, now]); ended.resolve(); },
      pollMs: 1,
    });
    start.begin(item, { typed: 0, sent: 0 });
    start.watch(item);
    await ended.promise;
    expect(held).toEqual([[CLAUDE_NOT_STARTED.code, 160_000]]);
    expect(drained).toBe(0);
  });
});

describe("the conversation of a launch's first message", () => {
  it("is the first one its process names", async () => {
    const message = first(7);
    await message.bind("A");
    expect(message.item.identity).toMatchObject({ claudeSelection: "A", claudeSession: "A" });
    expect(message.held).toEqual([]);
  });

  it("is not one that followed another it was seen in, though nothing went into the pane through Ovis", async () => {
    const message = first(7);
    message.item.identity.claudeSession = "A";
    message.shows("B");
    // a read that another one overtook tells nothing
    await message.bind("A");
    expect(message.held).toEqual([]);
    await message.bind("B");
    expect(message.held).toEqual([TYPED_WHILE_CLAUDE_STARTED.code]);
    expect(message.item.identity).toMatchObject({ claudeRecovery: "B", claudeSession: "B", session: "B" });
    expect(message.item.identity.claudeSelection).toBeUndefined();
  });

  it.each([true, false])("needs the launch's own arguments where its process was not known as the launch answered: %p", async (own) => {
    const message = first(null, own);
    message.item.identity.processPid = 7;
    await message.bind("A");
    expect(message.held).toEqual(own ? [] : [ANOTHER_CLAUDE.code]);
    expect(message.item.identity).toMatchObject(own ? { claudeSelection: "A" } : { claudeRecovery: "A" });
  });
});
