import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Machine } from "../../../packages/protocol/machines.ts";
import type { AgentStatus, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import * as collector from "../herdr-host/collector.ts";
import { createServer } from "../index.ts";
import { startFakePushService, type FakePushService } from "../services/notify/push.fake.ts";

/**
 * A long turn ends while Ovis is open in front, and the page says it read the finish (POST /api/seen): whether the phone
 * still hears of it. Over Herdr 1's handlers; what herdr-core answers to a read is in services/notify/push-leave.test.ts.
 */

const MINUTE = 60_000;
const EPOCH = "0b1d8a4e-6f0a-4f5e-9d55-2f1c5f0e7a11";
const row = { pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_1", agent: "claude", agent_status: "working" as AgentStatus, terminal_title: "fix the build", focused: false, revision: 0 };
let status: AgentStatus;
let handlers: collector.StatusCollectorHandlers;
let stubs: { mockRestore(): void }[];
let stateDir: string;
let phone: FakePushService;
let app: ReturnType<typeof createServer>;
const snapshot = (agentStatus = status) => ({ agents: [], layouts: [], panes: [{ ...row, agent_status: agentStatus }], protocol: 1, tabs: [], version: "test", workspaces: [] });

beforeEach(async () => {
  status = "working";
  stateDir = mkdtempSync(join(tmpdir(), "ovis-seen-alert-"));
  stubs = [
    spyOn(herdr, "sessionSnapshot").mockImplementation(async () => snapshot() as never),
    spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...row, agent_status: status }) as never),
    spyOn(herdr, "paneProcessInfo").mockResolvedValue(undefined),
    spyOn(herdr, "agentGet").mockRejectedValue(new herdr.HerdrError("agent_not_found", "none")),
    spyOn(collector, "startStatusCollector").mockImplementation((given) => {
      handlers = given;
      return { ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), trackPane() {}, refresh() {}, stop() {} } as never;
    }),
  ];
  phone = await startFakePushService();
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", sidecar: false, tailscaleOwner: null, accountService: { url: "off" }, pushLoopbackHttp: true });
});

afterEach(async () => {
  jest.useRealTimers();
  await phone.stop();
  await app.stop();
  for (const stub of stubs) stub.mockRestore();
  rmSync(stateDir, { recursive: true, force: true });
});

/** The page in front, in use until `leave`. */
async function openWindow() {
  const base = `http://127.0.0.1:${app.port}`;
  const { push, clientSnapshot } = app.context.services.core;
  push.subscribe(phone.subscription, { input: true, done: "always" });
  const connect = async (): Promise<WebSocket> => {
    const socket = new WebSocket(`${base.replace("http", "ws")}/ws`, { headers: { origin: base } } as never);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    return socket;
  };
  let ws = await connect();
  const close = async (): Promise<void> => {
    if (ws.readyState === WebSocket.CLOSED) return;
    await new Promise((resolve) => { ws.onclose = resolve; ws.close(); });
  };
  const inUse = async (active: boolean, at = ws): Promise<void> => {
    // answered in order: once the pong is here, the server knows
    const answered = new Promise((resolve) => { at.onmessage = ({ data }) => { if (String(data).includes('"pong"')) resolve(null); }; });
    at.send(JSON.stringify({ type: "presence", active }));
    at.send(JSON.stringify({ type: "ping", id: 1 }));
    await answered;
  };
  await inUse(true);
  handlers.onBaseline(snapshot().panes as never, new Set(), Date.now(), new Map(), []);
  await clientSnapshot();
  const read = async (body: { pc: string; epoch: string; id: number; presented?: "new" | "held" }): Promise<void> => {
    const answer = await fetch(`${base}/api/seen`, { method: "POST", headers: { "content-type": "application/json", origin: base, "x-herdr-web": "1" }, body: JSON.stringify({ pane: "w1:p1", ...body }) });
    expect(answer.status).toBe(200);
  };
  const finish = async (): Promise<{ epoch: string; id: number }> => {
    for (const next of ["working", "done"] as const) { status = next; handlers.onStatus("w1:p1", next, "claude"); }
    const now = await clientSnapshot() as SessionSnapshot;
    expect(now.panes[0]!.agent_status).toBe("done");
    return { epoch: now.finish_epoch!, id: now.panes[0]!.finish_id! };
  };
  const bodies = async (): Promise<string[]> => {
    jest.useRealTimers();
    await push.settled();
    return phone.received.map(({ payload }) => payload.body);
  };
  return { push, ws, inUse, read, finish, bodies, close, connect, reconnect: async () => { await close(); ws = await connect(); } };
}

it("does not push a finish read in the open window", async () => {
  const { ws, read, finish, bodies } = await openWindow();
  jest.useFakeTimers();
  const done = await finish();
  jest.advanceTimersByTime(30_000);
  await read({ pc: "local", ...done, presented: "new" });
  jest.advanceTimersByTime(5 * MINUTE);
  expect(await bodies()).toEqual([]);
  ws.close();
}, 20_000);

it("pushes one nobody read", async () => {
  const { ws, finish, bodies } = await openWindow();
  jest.useFakeTimers();
  await finish();
  jest.advanceTimersByTime(6 * MINUTE);
  expect(await bodies()).toEqual(["work finished"]);
  ws.close();
}, 20_000);

it("waits while a page of the new Ovis is in use, which has no socket here", async () => {
  const { finish, bodies, inUse, close } = await openWindow();
  await inUse(false);
  const base = `http://127.0.0.1:${app.port}`;
  jest.useFakeTimers();
  const here = async (): Promise<void> => { expect((await fetch(`${base}/v1/here`, { method: "POST", headers: { origin: base } })).status).toBe(204); };
  await here();
  await finish();
  for (let half = 0; half < 6; half += 1) { jest.advanceTimersByTime(MINUTE / 2); await here(); }
  expect(phone.received).toEqual([]);
  jest.advanceTimersByTime(MINUTE);
  // on this clock still: the real one is minutes behind it, and the page would be in use again
  await phone.waitFor(() => true, "the finish", MINUTE);
  expect(await bodies()).toEqual(["work finished"]);
  await close();
}, 5_000);

it("waits no longer than half a minute once the last page of the new Ovis was left", async () => {
  const { finish, bodies, inUse, close } = await openWindow();
  await inUse(false);
  const base = `http://127.0.0.1:${app.port}`;
  jest.useFakeTimers();
  const say = async (method: string, page: string): Promise<void> => { expect((await fetch(`${base}/v1/here?page=${page}`, { method, headers: { origin: base } })).status).toBe(204); };
  await finish();
  for (let half = 0; half < 6; half += 1) { await say("POST", "phone"); await say("POST", "desk"); jest.advanceTimersByTime(MINUTE / 2); }
  // the other one is in use still, and one that was never here says nothing of these
  await say("POST", "desk");
  await say("DELETE", "phone");
  await say("DELETE", "nobody");
  jest.advanceTimersByTime(MINUTE / 3);
  expect(phone.received).toEqual([]);
  await say("DELETE", "desk");
  // ten seconds until nobody is here, and as many as an alert always waits
  for (let step = 0; step < 6; step += 1) { jest.advanceTimersByTime(MINUTE / 12); await say("DELETE", "nobody"); }
  await phone.waitFor(() => true, "the finish", MINUTE);
  expect(await bodies()).toEqual(["work finished"]);
  await close();
}, 5_000);

it("pushes one the page reports by itself, for a pane left in front of nobody", async () => {
  const { ws, inUse, read, finish, bodies } = await openWindow();
  jest.useFakeTimers();
  const done = await finish();
  await read({ pc: "local", ...done, presented: "held" });
  jest.advanceTimersByTime(MINUTE);
  await inUse(false);
  jest.advanceTimersByTime(MINUTE);
  expect(await bodies()).toEqual(["work finished"]);
  ws.close();
}, 20_000);

it("does not push one the page had in front, once somebody used that page", async () => {
  const { inUse, read, finish, bodies, close } = await openWindow();
  jest.useFakeTimers();
  const done = await finish();
  await read({ pc: "local", ...done, presented: "held" });
  jest.advanceTimersByTime(MINUTE / 2);
  // away for less than it takes to count as gone, so nothing is due yet
  await inUse(false);
  jest.advanceTimersByTime(5_000);
  await inUse(true);
  await read({ pc: "local", ...done, presented: "new" });
  await inUse(false);
  jest.advanceTimersByTime(6 * MINUTE);
  expect(await bodies()).toEqual([]);
  await close();
}, 20_000);

// the page says no more than that it has the pane in front: whatever windows do after that, it is no proof that somebody read it
type Desk = Awaited<ReturnType<typeof openWindow>>;
const AFTER_THE_REPORT: Record<string, (desk: Desk) => Promise<void>> = {
  "its connection drops while the push is held, and comes back": async ({ inUse, close, reconnect }) => {
    jest.advanceTimersByTime(70_000);
    await close();
    jest.advanceTimersByTime(3_000);
    await reconnect();
    await inUse(true);
    jest.advanceTimersByTime(30_000);
    await inUse(false);
  },
  "an older page says in use for as long as it has focus": async () => {},
  "another device is used for a moment, the one with the pane idle": async ({ inUse, connect }) => {
    await inUse(false);
    const other = await connect();
    await inUse(true, other);
    jest.advanceTimersByTime(2_000);
    await inUse(false, other);
    other.close();
  },
  "another device is used for a moment, the one with the pane closed": async ({ inUse, close, connect }) => {
    jest.advanceTimersByTime(70_000);
    await close();
    jest.advanceTimersByTime(3_000);
    const other = await connect();
    await inUse(true, other);
    jest.advanceTimersByTime(2_000);
    await inUse(false, other);
    other.close();
  },
};
it.each(Object.keys(AFTER_THE_REPORT).flatMap((what) => [[what, "held"], [what, undefined]] as const))("pushes one a page only had in front, though %s (it says %s)", async (what, presented) => {
  const desk = await openWindow();
  jest.useFakeTimers();
  await desk.read({ pc: "local", ...await desk.finish(), ...(presented && { presented }) });
  await AFTER_THE_REPORT[what]!(desk);
  jest.advanceTimersByTime(6 * MINUTE);
  expect(await desk.bodies()).toEqual(["work finished"]);
  await desk.close();
}, 5_000);

it("takes a late report of an earlier finish for that one only", async () => {
  const { ws, inUse, read, finish, bodies } = await openWindow();
  jest.useFakeTimers();
  const first = await finish();
  const second = await finish();
  expect(second.id).toBe(first.id + 1);
  await read({ pc: "local", ...first, presented: "new" });
  await inUse(false);
  jest.advanceTimersByTime(2 * MINUTE);
  expect(await bodies()).toEqual(["work finished"]);
  ws.close();
}, 20_000);

it.each([[3, []], [2, ["work finished"]]] as const)("does not push another PC's finish once it was read here (report of finish %d of 3)", async (id, pushed) => {
  const { push, ws, inUse, read, bodies } = await openWindow();
  const machines = app.context.services.core.machines!;
  const list = machines.list.bind(machines);
  stubs.push(spyOn(machines, "list").mockImplementation(() => [...list(), { id: "pc-2", name: "laptop", snapshot: { ...snapshot("done"), finish_epoch: EPOCH, panes: [{ ...row, agent_status: "done", finish_id: 3 }] } } as unknown as Machine]));
  push.seed(snapshot("working").panes as never, "pc-2", "laptop");
  jest.useFakeTimers();
  await push.onStatus("w1:p1", "done", "pc-2");
  await read({ pc: "pc-2", epoch: EPOCH, id, presented: "new" });
  await inUse(false);
  jest.advanceTimersByTime(2 * MINUTE);
  expect(await bodies()).toEqual([...pushed]);
  ws.close();
}, 20_000);
