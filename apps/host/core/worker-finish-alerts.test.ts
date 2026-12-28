import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Delegation, DelegationState } from "../../../packages/protocol/delegation.ts";
import type { NativeTask } from "../../../packages/protocol/native-task.ts";
import type { AgentStatus, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import * as collector from "../herdr-host/collector.ts";
import { createServer } from "../index.ts";
import * as prompt from "../panes/prompt-read.ts";
import * as served from "../runtime/capabilities.ts";
import { HERDR_CORE } from "../runtime/capabilities.ts";
import { startFakePushService, type FakePushService } from "../services/notify/push.fake.ts";
import * as kinds from "./connection-kinds.ts";
import { HEARD_WITHIN_MS } from "./worker-finish.ts";

/**
 * A whole server on a runtime of two agents, one of which gave the other a task: what its pages, its snapshots and a
 * phone hear of their finishes. The tasks are what the book publishes; that the real book and journal say it in this
 * order is in routes/native-task-routes.test.ts. The collector's handlers are the same for both runtimes.
 */

const MINUTE = 60_000;
const LEAD = "w1:p1", WORKER = "w1:p2";
type Row = { pane_id: string; workspace_id: string; tab_id: string; terminal_id: string; agent: string | null; agent_status: AgentStatus; terminal_title: string; focused: boolean; revision: number };
let rows: Map<string, Row>;
let handlers: collector.StatusCollectorHandlers;
let stubs: { mockRestore(): void }[];
let stateDir: string;
let phone: FakePushService;
let app: ReturnType<typeof createServer>;
let tickCards: () => Promise<void>;
const row = (paneId: string): Row => ({ pane_id: paneId, workspace_id: "w1", tab_id: "w1:t1", terminal_id: `term_${paneId}`, agent: "claude", agent_status: "working", terminal_title: paneId, focused: false, revision: 0 });
const snapshot = () => ({ agents: [], layouts: [], panes: [...rows.values()].map((pane) => ({ ...pane })), protocol: 1, tabs: [], version: "test", workspaces: [] });

beforeEach(async () => {
  rows = new Map([LEAD, WORKER].map((paneId) => [paneId, row(paneId)]));
  stateDir = mkdtempSync(join(tmpdir(), "ovis-worker-"));
  stubs = [
    spyOn(herdr, "sessionSnapshot").mockImplementation(async () => snapshot() as never),
    spyOn(herdr, "paneGet").mockImplementation(async (paneId) => ({ ...rows.get(paneId)! }) as never),
    spyOn(herdr, "paneProcessInfo").mockResolvedValue(undefined),
    spyOn(herdr, "agentGet").mockRejectedValue(new herdr.HerdrError("agent_not_found", "none")),
    spyOn(collector, "startStatusCollector").mockImplementation((given) => {
      handlers = given;
      return { ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), trackPane() {}, refresh() {}, stop() {} } as never;
    }),
  ];
  phone = await startFakePushService();
  const cardTimer = (tick: () => Promise<void>): (() => void) => { tickCards = tick; return () => {}; };
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", sidecar: false, tailscaleOwner: null, accountService: { url: "off" }, pushLoopbackHttp: true, cardTimer } as Parameters<typeof createServer>[0]);
});

afterEach(async () => {
  jest.useRealTimers();
  await phone.stop();
  await app.stop();
  for (const stub of stubs) stub.mockRestore();
  rmSync(stateDir, { recursive: true, force: true });
});

const base = (): string => `http://127.0.0.1:${app.port}`;
async function connect(headers: Record<string, string> = {}): Promise<WebSocket> {
  const ws = new WebSocket(`${base().replace("http", "ws")}/ws`, { headers: { origin: base(), ...headers } } as never);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  return ws;
}

/** Both agents at work, a page connected, a phone that wants every finish, and the worker's task taken. */
async function twoAgents() {
  const core = app.context.services.core;
  core.push.subscribe(phone.subscription, { input: true, done: "always" });
  const ws = await connect();
  const frames: string[] = [];
  let answered: (() => void) | undefined;
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as ServerMessage;
    if (message.type === "pane-status") frames.push([message.pane_id, message.agent_status, message.finish_alert].filter(Boolean).join(" "));
    if (message.type === "pane-exited") frames.push(`${message.pane_id} exited`);
    if (message.type === "pong") answered?.();
  };
  handlers.onBaseline(snapshot().panes as never, new Set(), Date.now(), new Map(), []);
  await core.clientSnapshot();
  const tasks = spyOn(core.delegations, "list");
  stubs.push(tasks);
  const task = (state: DelegationState): void => {
    const listed: Delegation = { id: "send", task_id: "t1", from: LEAD, from_agent: "claude", to: WORKER, to_agent: "claude", summary: "review", state, created_at: 0, updated_at: 0 };
    tasks.mockReturnValue([listed]);
    core.delegations["publishOnly"]();
  };
  const is = (paneId: string, ...next: AgentStatus[]): void => {
    for (const status of next) { rows.get(paneId)!.agent_status = status; handlers.onStatus(paneId, status, rows.get(paneId)!.agent); }
  };
  const reports = (): void => core.nativeTasks.onReport!({ id: "t1" } as NativeTask);
  /** What the pages were told since the last look. */
  const heard = async (): Promise<string[]> => {
    await new Promise<void>((resolve) => { answered = resolve; ws.send(JSON.stringify({ type: "ping", id: 1 })); });
    return frames.splice(0);
  };
  const pushed = async (): Promise<(string | null)[]> => {
    jest.useRealTimers();
    await core.push.settled();
    return phone.received.map(({ payload }) => payload.pane_id);
  };
  /** The page is in front of somebody, or of nobody any more. */
  const inUse = async (active: boolean): Promise<void> => { ws.send(JSON.stringify({ type: "presence", active })); await heard(); };
  task("accepted");
  await heard();
  jest.useFakeTimers();
  return { core, ws, task, is, reports, heard, pushed, inUse };
}

it("tells the pages and the snapshot whose finish it is, and pushes the finish of the agent that gave the task", async () => {
  const { core, ws, task, is, reports, heard, pushed } = await twoAgents();
  reports();
  task("unknown");
  is(WORKER, "done");
  expect(await heard()).toContain(`${WORKER} done held`);
  expect((await core.clientSnapshot() as SessionSnapshot).panes.map((pane) => pane.finish_alert)).toEqual(["long", "held"]);
  jest.advanceTimersByTime(6 * MINUTE);
  is(LEAD, "done");
  expect(await heard()).toContain(`${LEAD} done long`);
  jest.advanceTimersByTime(HEARD_WITHIN_MS + 15_000);
  expect(await heard()).toContain(`${WORKER} done told`);
  expect(await pushed()).toEqual([LEAD]);
  ws.close();
}, 20_000);

it("knows whose helper a pane is that was opened for a task, also once it has moved, until either has ended", async () => {
  const { core, ws } = await twoAgents();
  core.nativeTasks.onOpened!(WORKER, LEAD);
  const moved = { ...rows.get(WORKER)!, pane_id: "w2:p1", workspace_id: "w2", tab_id: "w2:t1" };
  rows.delete(WORKER);
  rows.set(moved.pane_id, moved);
  handlers.onPaneMoved!(WORKER, moved.pane_id, "working");
  expect([LEAD, WORKER, moved.pane_id].map((id) => core.started.starterOf(id))).toEqual([undefined, undefined, LEAD]);
  handlers.onPaneEnded(LEAD);
  expect(core.started.starterOf(moved.pane_id)).toBeUndefined();
  ws.close();
}, 20_000);

it("tells them after the frame that brought it about, when the agent that gave the task went on and finishes", async () => {
  const { ws, task, is, reports, heard, pushed } = await twoAgents();
  is(LEAD, "done");
  is(LEAD, "idle");
  reports();
  task("unknown");
  is(WORKER, "done");
  expect((await heard()).at(-1)).toBe(`${WORKER} done held`);
  jest.advanceTimersByTime(MINUTE);
  is(LEAD, "working");
  const frames = await heard();
  expect(frames.indexOf(`${LEAD} working`)).toBeGreaterThanOrEqual(0);
  expect(frames.indexOf(`${LEAD} working long`)).toBeGreaterThan(frames.indexOf(`${LEAD} working`));
  jest.advanceTimersByTime(6 * MINUTE);
  is(LEAD, "done");
  jest.advanceTimersByTime(6 * MINUTE);
  expect(await pushed()).toEqual([LEAD]);
  ws.close();
}, 20_000);

it("pushes it after all when that agent does not go back to work", async () => {
  const { ws, task, is, reports, heard, pushed } = await twoAgents();
  is(LEAD, "done", "idle");
  reports();
  task("unknown");
  is(WORKER, "done");
  await heard();
  jest.advanceTimersByTime(HEARD_WITHIN_MS);
  expect((await heard()).at(-1)).toBe(`${WORKER} done`);
  jest.advanceTimersByTime(MINUTE);
  expect(await pushed()).toEqual([WORKER]);
  ws.close();
}, 20_000);

it.each([
  ["no report came", () => {}],
  ["a person typed into the pane meanwhile", ({ core, reports }: Awaited<ReturnType<typeof twoAgents>>) => { core.personTyped(WORKER); reports(); }],
  ["the terminal of the agent that gave the task ended", ({ reports }: Awaited<ReturnType<typeof twoAgents>>) => { reports(); handlers.onPaneEnded(LEAD); }],
  ["the tab of that agent was closed", ({ reports }: Awaited<ReturnType<typeof twoAgents>>) => { reports(); handlers.onPaneClosed!(LEAD); }],
  ["another agent runs in that agent's pane", ({ reports }: Awaited<ReturnType<typeof twoAgents>>) => { reports(); rows.get(LEAD)!.agent = "codex"; handlers.onStatus(LEAD, "working", "codex"); }],
  ["another agent runs in the worker's pane", ({ reports }: Awaited<ReturnType<typeof twoAgents>>) => { reports(); rows.get(WORKER)!.agent = "codex"; }],
] as const)("pushes it like anybody's when %s", async (_when, happens) => {
  const all = await twoAgents();
  happens(all);
  all.task("unknown");
  all.is(WORKER, "done");
  jest.advanceTimersByTime(MINUTE);
  expect(await all.pushed()).toContain(WORKER);
  all.ws.close();
}, 20_000);

const GOES = [
  ["exits to its shell", () => { rows.get(LEAD)!.agent = null; handlers.onStatus(LEAD, "unknown", null); }],
  ["is closed", () => { handlers.onPaneClosed!(LEAD); }],
  ["makes way for another agent", () => { rows.get(LEAD)!.agent = "codex"; handlers.onStatus(LEAD, "working", "codex"); }],
] as const;
it.each([false, true].flatMap((used) => GOES.map(([how, goes]) => [how, used ? "a window in use" : "its wait", used, goes] as const)))("pushes it when that agent %s while %s holds its own finish", async (_how, _what, used, goes) => {
  const { ws, task, is, reports, inUse, pushed } = await twoAgents();
  if (used) await inUse(true);
  reports();
  task("unknown");
  is(WORKER, "done");
  jest.advanceTimersByTime(2_000);
  is(LEAD, "done");
  jest.advanceTimersByTime(used ? 2 * MINUTE : 2_000);
  goes();
  if (used) await inUse(false);
  jest.advanceTimersByTime(6 * MINUTE);
  expect(await pushed()).toEqual([WORKER]);
  ws.close();
}, 20_000);

it("pushes nothing when that agent is closed after somebody saw its finish", async () => {
  const { core, ws, task, is, reports, heard, inUse, pushed } = await twoAgents();
  await inUse(true);
  reports();
  task("unknown");
  is(WORKER, "done");
  is(LEAD, "done");
  const { finish_epoch, panes } = await core.clientSnapshot() as SessionSnapshot;
  const answer = await fetch(`${base()}/api/seen`, { method: "POST", headers: { "content-type": "application/json", origin: base(), "x-herdr-web": "1" }, body: JSON.stringify({ pc: "local", epoch: finish_epoch, pane: LEAD, id: panes[0]!.finish_id, presented: "new" }) });
  expect(answer.status).toBe(200);
  expect((await heard()).at(-1)).toBe(`${WORKER} done told`);
  handlers.onPaneClosed!(LEAD);
  await inUse(false);
  jest.advanceTimersByTime(6 * MINUTE);
  expect(await pushed()).toEqual([]);
  ws.close();
}, 20_000);

it("says nothing of a worker's terminal that ends while the other agent goes on with its finish", async () => {
  const { ws, task, is, reports, heard, pushed } = await twoAgents();
  reports();
  task("unknown");
  is(WORKER, "done");
  handlers.onPaneEnded(WORKER);
  // a page asks its row as the terminal ends, so it has to have the word by then
  expect((await heard()).filter((frame) => frame.startsWith(WORKER)).slice(-2)).toEqual([`${WORKER} done told`, `${WORKER} exited`]);
  jest.advanceTimersByTime(MINUTE);
  expect(await pushed()).toEqual([]);
  ws.close();
}, 20_000);

it.each([WORKER, LEAD])("knows the pane of %s again that a roster lists at its new ID before herdr tells of the move", async (from) => {
  const { core, ws, task, is, reports, pushed } = await twoAgents();
  reports();
  task("unknown");
  is(WORKER, "done");
  const there = "w2:p1", at = rows.get(from)!;
  rows.delete(from);
  rows.set(there, { ...at, pane_id: there, workspace_id: "w2", tab_id: "w2:t1" });
  await core.clientSnapshot();
  jest.advanceTimersByTime(2_000);
  handlers.onPaneMoved!(from, there, at.agent_status);
  const worker = from === WORKER ? there : WORKER, lead = from === LEAD ? there : LEAD;
  expect((await core.clientSnapshot() as SessionSnapshot).panes.find((pane) => pane.pane_id === worker)?.finish_alert).toBe("held");
  jest.advanceTimersByTime(6 * MINUTE);
  is(lead, "done");
  jest.advanceTimersByTime(6 * MINUTE);
  expect(await pushed()).toEqual([lead]);
  ws.close();
}, 20_000);

it("notices a turn it only reads of after a lost connection", async () => {
  const { ws, task, is, reports, heard, pushed } = await twoAgents();
  reports();
  task("unknown");
  is(WORKER, "done");
  rows.get(WORKER)!.agent_status = "working";
  handlers.onResync!(snapshot().panes as never, new Set(), Date.now());
  is(WORKER, "done");
  expect((await heard()).at(-1)).toBe(`${WORKER} done`);
  jest.advanceTimersByTime(MINUTE);
  expect(await pushed()).toEqual([WORKER]);
  ws.close();
}, 20_000);

it("knows an answer to a question it reads off the screen, also after a lost connection", async () => {
  stubs.push(spyOn(served, "capabilities").mockReturnValue(HERDR_CORE));
  const card = spyOn(prompt, "waitingCard").mockResolvedValue(null);
  stubs.push(card);
  const { core, ws, task, is, reports, heard } = await twoAgents();
  card.mockImplementation(async (pane) => pane.pane_id === WORKER ? { kind: "question", id: "q1" } : null);
  await tickCards();
  expect(await heard()).toContain(`${WORKER} blocked`);
  handlers.onResync!(snapshot().panes as never, new Set(), Date.now());
  await core.clientSnapshot();
  core.personTyped(WORKER);
  card.mockResolvedValue(null);
  // the wait ends at the second read without the card, and a pane that no page shows is not read at each tick
  for (let tick = 0; tick < 50; tick += 1) await tickCards();
  reports();
  task("unknown");
  is(WORKER, "done");
  expect((await heard()).filter((frame) => frame.startsWith(WORKER)).at(-1)).toBe(`${WORKER} done held`);
  ws.close();
}, 20_000);

it("knows an agent's connection from a page's", async () => {
  const marked = spyOn(kinds, "markSdkConnection");
  stubs.push(marked);
  const page = await connect();
  expect(marked).not.toHaveBeenCalled();
  const agent = await connect({ "x-ovis-client": "ovis-sdk" });
  expect(marked).toHaveBeenCalledTimes(1);
  expect(kinds.personConnection(marked.mock.calls[0]![0])).toBe(false);
  page.close();
  agent.close();
});
