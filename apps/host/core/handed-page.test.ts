import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import * as collector from "../herdr-host/collector.ts";
import { createServer } from "../index.ts";
import * as served from "../runtime/capabilities.ts";
import * as headless from "../services/browser/headless-page.ts";
import { fakePage } from "../services/browser/page-wire.test-helpers.ts";
import { startFakePushService, type FakePushService } from "../services/notify/push.fake.ts";

/**
 * A whole server on a runtime of one agent, which hands its web page over to the person: what today's list says of it,
 * and what a phone hears, while its turn goes on and after that is over.
 */
const PANE = "w1:p1", REASON = "Check it, then press Apply", /** its agent's words, as an older client shows them */ SAID = `“${REASON}”`;
let row: { pane_id: string; workspace_id: string; tab_id: string; terminal_id: string; agent?: string | undefined; agent_status: AgentStatus; terminal_title: string; focused: boolean; revision: number };
let handlers: collector.StatusCollectorHandlers, stubs: { mockRestore(): void }[], stateDir: string, phone: FakePushService, app: ReturnType<typeof createServer>;
const snapshot = () => ({ agents: [{ ...row }], layouts: [], panes: [{ ...row }], protocol: 1, tabs: [], version: "test", workspaces: [] });

beforeEach(async () => {
  row = { pane_id: PANE, workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_1", agent: "claude", agent_status: "working", terminal_title: "Apply", focused: false, revision: 0 };
  stateDir = mkdtempSync(join(tmpdir(), "ovis-handed-"));
  stubs = [
    spyOn(herdr, "sessionSnapshot").mockImplementation(async () => snapshot() as never),
    spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...row }) as never),
    spyOn(herdr, "paneProcessInfo").mockResolvedValue(undefined),
    spyOn(herdr, "agentGet").mockRejectedValue(new herdr.HerdrError("agent_not_found", "none")),
    spyOn(collector, "startStatusCollector").mockImplementation((given) => {
      handlers = given;
      return { ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), trackPane() {}, refresh() {}, stop() {} } as never;
    }),
    spyOn(headless, "AgentBrowser").mockImplementation((() => ({ openPage: async () => fakePage("https://example.com/", () => undefined) })) as never),
  ];
  phone = await startFakePushService();
});
afterEach(async () => {
  await phone.stop();
  await app.stop();
  for (const stub of stubs) stub.mockRestore();
  rmSync(stateDir, { recursive: true, force: true });
});

/** A server that has read its runtime, with a page that its agent drives; `late`: that one came into its pane only after that. */
async function start(late = false) {
  if (late) delete row.agent;
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", sidecar: false, tailscaleOwner: null, accountService: { url: "off" }, pushLoopbackHttp: true,
    alertTiming: { short: 0, long: 0, longTurn: 0 }, cardTimer: () => () => {} } as Parameters<typeof createServer>[0]);
  const { core, browserPanels, browserControls } = app.context.services, controls = browserControls!, { push, clientSnapshot, passiveSnapshot, machines, readPaneServices } = core;
  await clientSnapshot();
  await machines!.refreshLocal();
  handlers.onBaseline(snapshot().panes as never, new Set(), Date.now(), new Map(), []);
  push.subscribe(phone.subscription, { input: true, done: "always" });
  row.agent = "claude";
  const { id } = await browserPanels!.open({ machineId: "local", paneId: PANE, url: "https://example.com/" }), { key } = await controls.start(id, PANE);
  const status = readPaneServices(), rowIn = async (read: () => ReturnType<typeof clientSnapshot>) => { const { panes: [pane], agents: [agent] } = await read(); return [pane!.agent_status, pane!.agent_message, agent?.agent_status]; };
  return {
    is: (...next: AgentStatus[]): void => { for (const status of next) { setRow(status); handlers.onStatus(PANE, status, "claude"); } },
    handOver: () => controls.handOver(id, key, REASON), back: () => controls.handBack(id), close: () => controls.close(id),
    /** Once the list that this PC keeps has the agent. */
    kept: () => new Promise<void>((done) => { machines!.subscribe((event) => { if (event.type === "machines" && event.machines[0]!.snapshot?.panes[0]?.agent) done(); }, { internal: true }); }),
    /** How today's list has it: as a page reads it, and as another part of this PC does. */
    listed: async () => [await rowIn(clientSnapshot), await rowIn(passiveSnapshot)],
    /** How whoever writes to it is told it is. */
    written: async () => (await status.deliverySnapshot()).panes[0]!.agent_status,
    /** What the phone heard since the last look. */
    heard: async (): Promise<string[]> => { await push.settled(); return phone.received.splice(0).map(({ payload }) => `${payload.pane_id} ${payload.body}`); },
  };
}
const setRow = (status: AgentStatus): void => { row.agent_status = status; };
const ASKS = `${PANE} waiting for your input`, FINISHED = `${PANE} work finished`, both = <T,>(one: T): [T, T] => [one, one];

for (const runtime of ["herdr", "herdr-core"] as const) describe(runtime, () => {
  beforeEach(() => { stubs.push(spyOn(served, "capabilities").mockReturnValue(runtime === "herdr" ? served.HERDR : served.HERDR_CORE)); });

  it("shows it as one that asks, with its reason, and tells a phone so, once, also when its turn is over", async () => {
    const { is, handOver, listed, written, heard } = await start();
    is("working");
    await handOver();
    expect(await listed()).toEqual(both(["blocked", SAID, "blocked"]));
    expect(await heard()).toEqual([ASKS]);
    is("done");
    expect(await listed()).toEqual(both(["blocked", SAID, "blocked"]));
    expect(await heard()).toEqual([]);
    // no question on its screen keeps anybody from writing to it
    expect(await written()).toBe("done");
  });

  it("shows it as it is once the person gave the page back or closed it, tells nothing of that, and the next finish as ever", async () => {
    const { is, handOver, back, close, listed, heard } = await start();
    for (const ends of [back, close]) {
      is("working");
      await handOver();
      is("done");
      expect(await heard()).toEqual([ASKS]);
      ends();
      expect(await heard()).toEqual([]);
      const [[status, message]] = await listed() as [[string, string | undefined]];
      expect([status, message]).toEqual(["done", undefined]);
      is("working", "done");
      expect(await heard()).toEqual([FINISHED]);
    }
  });

  it("calls a phone for one that came into its pane just before as well, once the list of this PC has it there", async () => {
    const { handOver, back, kept, listed, heard } = await start(true);
    await handOver();
    await kept();
    expect(await heard()).toEqual([ASKS]);
    expect(await listed()).toEqual(both(["blocked", SAID, "blocked"]));
    back();
    expect(await listed()).toEqual(both(["working", undefined, "working"]));
    expect(await heard()).toEqual([]);
  });

  it("tells what it asks on its screen while the page waits as another question", async () => {
    const { is, handOver, back, heard } = await start();
    is("working");
    await handOver();
    expect(await heard()).toEqual([ASKS]);
    is("blocked");
    expect(await heard()).toEqual([ASKS]);
    back();
    expect(await heard()).toEqual([]);
  });
});
