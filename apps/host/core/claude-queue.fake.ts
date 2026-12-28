import { spyOn } from "bun:test";
import type { HerdrPane, PendingMessage, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { claudeShowing } from "../agents/claude/claude-box.fake.ts";
import { selectedClaudePane } from "../agents/claude/claude-selection.ts";
import { handOver } from "../herdr/channel.ts";
import * as herdr from "../herdr/client.ts";
import { connectionData, type Client } from "./connections.ts";
import { createPendingDelivery, FIRST_MESSAGE_OWNER } from "./pending.ts";

/**
 * One attached writer and a pane whose serialized lane the test can release. `start`: what was typed into the pane so far,
 * counted, how long a launch's Claude may take to name its conversation, how often it is looked at meanwhile, whether the
 * runtime names the agent only once it calls it idle, as Herdr 1 does, and which command line is the launch's own.
 */
export function claudeQueue(paneId: string, lane: Promise<void>, beforeWrite?: (step: "paste" | "Enter") => void | string, busy = false,
  start: { typed?: () => number; ms?: number; pollMs?: number; namedLate?: boolean; launchedAs?: (argv: readonly string[]) => boolean } = {}) {
  const settled = Promise.withResolvers<void>();
  const writes: string[] = [];
  /** the generation each message sent at once was bound to */
  const bound: (string | undefined)[] = [];
  let refusal: string | undefined;
  const visible = new Map<string, PendingMessage>();
  let reply: Extract<ServerMessage, { type: "pending-result" }> | undefined;
  let screen = "", readable = true;
  spyOn(herdr, "paneScrollInfo").mockResolvedValue(null);
  /** how often the screen was read, and who waits for one more read */
  let looks = 0;
  let next = Promise.withResolvers<void>();
  spyOn(herdr, "paneRead").mockImplementation(async () => {
    looks++;
    next.resolve();
    if (!readable) throw new herdr.HerdrError("read_failed", "The screen cannot be read");
    return { text: screen, pane_id: paneId, tab_id: "t", workspace_id: "w", revision: 0, truncated: false, source: "visible", format: "text" };
  });
  spyOn(herdr, "paneSendText").mockImplementation(async (_id, text, _socket, guard, confirm, _automatic, hand) => {
    if (beforeWrite && ((confirm && !await confirm()) || (guard && !guard()))) throw new herdr.HerdrError("cancelled", "Admission refused");
    const given = beforeWrite?.("paste");
    screen = given ?? screen;
    if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "Paste refused");
    writes.push("paste");
    if (hand) handOver(hand, () => true);
    // Claude draws the paste in its box
    if (given === undefined) screen = claudeShowing(text);
  });
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_id, keys, _socket, guard, confirm, _automatic, hand) => {
    screen = beforeWrite?.("Enter") ?? screen;
    if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "Enter refused");
    writes.push(...keys);
    if (hand) handOver(hand, () => true);
  });
  const row: HerdrPane = { pane_id: paneId, terminal_id: paneId, workspace_id: "w", tab_id: "t", agent: start.namedLate ? null : "claude",
    agent_status: "working", cwd: "/tmp", focused: false, revision: 0 };
  const owner = {
    data: connectionData({ deviceId: undefined, readOnly: false }),
    getBufferedAmount: () => 0,
    send: (value: string) => {
      const frame = JSON.parse(value) as ServerMessage;
      if (frame.type === "pending-result") reply = frame;
      if (frame.type === "submit-result" && !frame.ok) refusal = frame.code;
      if (frame.type === "pending-messages") {
        for (const item of frame.messages) visible.set(item.id, item);
        for (const item of frame.removed ?? []) visible.delete(item.id);
        if (frame.removed?.length || frame.messages.some(message => message.state === "held" || message.state === "uncertain")) settled.resolve();
      }
      return 1;
    },
  } as Client;
  owner.data.attached.set(paneId, { keepSize: false });
  let tail: Promise<unknown> = lane;
  const serialize = <T>(_pane: string, task: () => T | Promise<T>): Promise<T> => {
    const run = tail.then(task);
    tail = run;
    return run;
  };
  const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true,
    member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 120 };
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0, claudeStartPollMs: start.pollMs ?? 100, claudeStartMs: start.ms ?? 5_000 }, ...(start.typed ? { typedInto: start.typed } : {}), launchedAs: (_pane, argv) => start.launchedAs?.(argv) ?? false, clients: new Set([owner]), attachments: new Map(),
    sight: (() => ({ facts: () => facts, write: () => {} })) as unknown as Parameters<typeof createPendingDelivery>[0]["sight"],
    laneBusy: () => busy, serialize, lastTyped: new Map(), submitText: async (...[, , , , , , submission]) => { writes.push("immediate"); bound.push(submission?.submittedClaude); }, authorizeSocket: () => {},
    clientSnapshot: async (): Promise<SessionSnapshot> => ({ panes: [await selectedClaudePane(row)], agents: [], layouts: [],
      tabs: [], workspaces: [], protocol: 1, version: "test" }),
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  });
  return {
    occupy: (until: Promise<void>) => {
      busy = true;
      return serialize(paneId, () => until.finally(() => { busy = false; }));
    },
    steer: async (generation = 0, text?: string) => {
      const held = [...visible.values()].find(row => (row.state === "held" || row.state === "queued") && (text === undefined || row.text === text));
      if (!held) throw new Error("Expected a message that waits");
      await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 3, pane_id: paneId, pending_id: held.id, action: "steer", resend_generation: generation });
      return reply;
    },
    /** `page`: the connection that asked for the launch; none is a page that has gone */
    first: (page: string | null = owner.data.connectionId) => delivery.queueFirstMessage(paneId, "FIRST", "claude", page),
    submit: (text = "FOLLOWUP") => delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: paneId, text, payload: text, delivery: "queue" }),
    refusal: () => refusal,
    now: async () => {
      await delivery.pendingFrames.submit(owner, { type: "submit", id: 4, pane_id: paneId, text: "AT ONCE", payload: "AT ONCE" });
      return bound;
    },
    resend: async () => {
      await delivery.pendingFrames.submit(owner, { type: "submit", id: 2, pane_id: paneId, text: "FOLLOWUP", payload: "FOLLOWUP", resend_id: "old-copy" });
      return writes;
    },
    list: () => delivery.pending.list(owner, paneId),
    firsts: () => delivery.pending.list(FIRST_MESSAGE_OWNER, paneId),
    show: (text: string) => { screen = text; },
    /** from now on the screen can be read, or cannot */
    reads: (can: boolean) => { readable = can; },
    /** the screen has been read `times` more */
    looked: async (times: number) => {
      for (const until = looks + times; looks < until; await next.promise) next = Promise.withResolvers();
    },
    /** the runtime calls the agent idle, and the test does not wait for what follows */
    rest: () => {
      row.agent = "claude";
      row.agent_status = "idle";
      delivery.pending.status(paneId, "idle");
      delivery.drainPending(paneId);
    },
    settled: settled.promise,
    writes,
    drain: async () => {
      row.agent_status = "idle";
      delivery.pending.status(paneId, "idle");
      delivery.drainPending(paneId);
      await settled.promise;
      return writes;
    },
  };
}
