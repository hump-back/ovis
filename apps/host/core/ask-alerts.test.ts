import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ask } from "../../../packages/protocol/ask.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import * as collector from "../herdr-host/collector.ts";
import { createServer } from "../index.ts";
import * as served from "../runtime/capabilities.ts";
import { startFakePushService, type FakePushService } from "../services/notify/push.fake.ts";

/**
 * A whole server on a runtime of one agent, a project's Collie, whose question card waits while the Collie itself is at
 * rest: what a phone hears of it, and what the pages do not. Both runtimes hand the collector the same events.
 */
const COLLIE = "w1:p1", TALK = "talk-1", PERSON = { device: null, grant: null };
let row: { pane_id: string; workspace_id: string; tab_id: string; terminal_id: string; agent: string; agent_status: AgentStatus; terminal_title: string; focused: boolean; revision: number };
let handlers: collector.StatusCollectorHandlers;
let stubs: { mockRestore(): void }[];
let stateDir: string;
let phone: FakePushService;
let app: ReturnType<typeof createServer>;
const snapshot = () => ({ agents: [], layouts: [], panes: [{ ...row }], protocol: 1, tabs: [], version: "test", workspaces: [] });

beforeEach(async () => {
  row = { pane_id: COLLIE, workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_1", agent: "claude", agent_status: "working", terminal_title: "Collie", focused: false, revision: 0 };
  stateDir = mkdtempSync(join(tmpdir(), "ovis-ask-"));
  stubs = [
    spyOn(herdr, "sessionSnapshot").mockImplementation(async () => snapshot() as never),
    spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...row }) as never),
    spyOn(herdr, "paneProcessInfo").mockResolvedValue(undefined),
    spyOn(herdr, "agentGet").mockRejectedValue(new herdr.HerdrError("agent_not_found", "none")),
    spyOn(collector, "startStatusCollector").mockImplementation((given) => {
      handlers = given;
      return { ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), trackPane() {}, refresh() {}, stop() {} } as never;
    }),
  ];
  phone = await startFakePushService();
});
afterEach(async () => {
  await phone.stop();
  await app.stop();
  for (const stub of stubs) stub.mockRestore();
  rmSync(stateDir, { recursive: true, force: true });
});

/** A server on this state folder that has read its runtime. */
async function start() {
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", sidecar: false, tailscaleOwner: null, accountService: { url: "off" }, pushLoopbackHttp: true,
    alertTiming: { short: 0, long: 0, longTurn: 0 }, cardTimer: () => () => {} } as Parameters<typeof createServer>[0]);
  const { asks, push, clientSnapshot } = app.context.services.core;
  const { herdr_lifetime: lifetime = "none" } = await clientSnapshot();
  handlers.onBaseline(snapshot().panes as never, new Set(), Date.now(), new Map(), []);
  return {
    is: (...next: AgentStatus[]): void => { for (const status of next) { row.agent_status = status; handlers.onStatus(row.pane_id, status, "claude"); } },
    ask: (key: string): Ask => asks.create("local", { from: row.pane_id, key, question: "Merge fix-cart?", choices: [{ label: "Merge it" }, { label: "Not yet" }] },
      { paneId: row.pane_id, binding: "b", conversation: TALK, terminal: row.terminal_id, lifetime, agent: "claude" }),
    answer: ({ id, rev }: Ask, conversation = TALK): Ask => asks.answer({ id, rev, choice: 0 }, { paneId: row.pane_id, binding: "b", conversation }, PERSON),
    withdraw: ({ id }: Ask): Ask => asks.withdraw(id),
    /** What the phone heard since the last look. */
    heard: async (): Promise<string[]> => { await push.settled(); return phone.received.splice(0).map(({ payload }) => `${payload.pane_id} ${payload.body}`); },
    subscribe: () => push.subscribe(phone.subscription, { input: true, done: "always" }),
  };
}
const ASKS = `${COLLIE} waiting for your input`, FINISHED = `${COLLIE} work finished`;

for (const runtime of ["herdr", "herdr-core"] as const) describe(runtime, () => {
  beforeEach(() => { stubs.push(spyOn(served, "capabilities").mockReturnValue(runtime === "herdr" ? served.HERDR : served.HERDR_CORE)); });

  it("tells a phone that the Collie asks, once, and not that it finished", async () => {
    const { is, ask, heard, subscribe } = await start();
    subscribe();
    ask("k1");
    is("done");
    expect(await heard()).toEqual([ASKS]);
    is("idle");
    expect(await heard()).toEqual([]);
  });

  it("tells nothing when the question is closed or answered, and the next finish as ever", async () => {
    const { is, ask, answer, withdraw, heard, subscribe } = await start();
    subscribe();
    const closed = ask("k1");
    is("done");
    await heard();
    withdraw(closed);
    expect(await heard()).toEqual([]);
    is("working", "done");
    expect(await heard()).toEqual([FINISHED]);
    const answered = ask("k2");
    expect(await heard()).toEqual([ASKS]);
    // it shows another conversation: the answer waits for the person, who is there
    expect(answer(answered, "talk-2").state).toBe("undelivered");
    withdraw(answered);
    is("working", "done");
    expect(await heard()).toEqual([FINISHED]);
  });

  it("tells a second question beside the first, and that it works on in between to nobody", async () => {
    const { is, ask, withdraw, heard, subscribe } = await start();
    subscribe();
    const first = ask("k1");
    is("done");
    expect(await heard()).toEqual([ASKS]);
    const second = ask("k2");
    expect(await heard()).toEqual([ASKS]);
    withdraw(first);
    is("working", "done");
    expect(await heard()).toEqual([]);
    withdraw(second);
    expect(await heard()).toEqual([]);
  });

  it("tells a prompt of the Collie itself beside its waiting card, as another question", async () => {
    const { is, ask, heard, subscribe } = await start();
    subscribe();
    ask("k1");
    is("done");
    expect(await heard()).toEqual([ASKS]);
    // a worker's report wakes it, and it stops at a prompt of its own
    is("working", "blocked");
    expect(await heard()).toEqual([ASKS]);
    is("blocked");
    expect(await heard()).toEqual([]);
    is("working", "done");
    expect(await heard()).toEqual([]);
    is("working", "blocked");
    expect(await heard()).toEqual([ASKS]);
    // moved with both open: neither is news at the new place
    row.pane_id = "w2:p1";
    handlers.onPaneMoved!(COLLIE, "w2:p1", "blocked");
    is("blocked");
    expect(await heard()).toEqual([]);
  });

  it("tells each card that comes while the Collie stands at a prompt of its own, and no end of one", async () => {
    const { is, ask, withdraw, heard, subscribe } = await start();
    subscribe();
    is("working", "blocked");
    expect(await heard()).toEqual([ASKS]);
    const cards: Ask[] = [];
    for (const key of ["k1", "k2", "k3"]) {
      cards.push(ask(key));
      expect(await heard()).toEqual([ASKS]);
      is("blocked");
      // the book takes two at a time
      if (cards.length === 2) withdraw(cards.shift()!);
      expect(await heard()).toEqual([]);
    }
    for (const card of cards) withdraw(card);
    expect(await heard()).toEqual([]);
  });

  it("does not tell the same question again after a restart, a gap, a move or another conversation in its pane", async () => {
    const before = await start();
    before.subscribe();
    before.ask("k1");
    expect(await before.heard()).toEqual([ASKS]);
    await app.stop();
    const { is, ask, heard } = await start();
    const worksOn = async (): Promise<string[]> => { is("working", "done"); return await heard(); };
    expect(await worksOn()).toEqual([]);
    handlers.onResync!(snapshot().panes as never, new Set(), Date.now());
    expect(await worksOn()).toEqual([]);
    is("working");
    row.pane_id = "w2:p1";
    handlers.onPaneMoved!(COLLIE, "w2:p1", "working");
    expect(await worksOn()).toEqual([]);
    for (const talk of ["one", "two"]) {
      Object.assign(row, { agent_session: { agent: "claude", source: "herdr:claude", kind: "id", value: talk } });
      await app.context.services.core.clientSnapshot();
      handlers.onBaseline(snapshot().panes as never, new Set(), Date.now(), new Map(), []);
      expect(await worksOn()).toEqual([]);
    }
    ask("k2");
    expect(await heard()).toEqual([ASKS.replace(COLLIE, "w2:p1")]);
  });

  it("tells the pages what the Collie itself says: only a device that shows Collies marks the card", async () => {
    const { is, ask } = await start();
    ask("k1");
    is("done");
    const { panes } = await app.context.services.core.clientSnapshot();
    expect(panes.map((pane) => [pane.agent_status, pane.agent_kind])).toEqual([["done", undefined]]);
  });
});
