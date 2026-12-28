import { afterEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import { HerdrError } from "../../herdr/client.ts";
import { MachineManager } from "./machines.ts";
import type { PushService } from "../notify/push-payload.ts";
import { ADDRESS_PC_TOKEN, saveAddressPc } from "./address-pc.test-helpers.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

it("logs local roster failures and one recovery without copying the UI error into the log", async () => {
  const root = mkdtempSync(join(tmpdir(), "herdr-machine-diagnostic-"));
  let failing = false;
  const snapshot = { protocol: 22, version: "fixture", panes: [], workspaces: [], tabs: [], layouts: [], agents: [] } as SessionSnapshot;
  const lines: string[] = [];
  const warn = spyOn(console, "warn").mockImplementation((line) => { lines.push(String(line)); });
  const push = { seed() {}, async onStatus() {}, async onEnded() {} } as unknown as PushService;
  const manager = new MachineManager(root, push, new CompletionTracker(null), async () => {
    if (failing) throw new HerdrError("timeout", "private-host/private-socket private-token");
    return snapshot;
  });
  cleanups.push(async () => { await manager.stop(); warn.mockRestore(); rmSync(root, { recursive: true, force: true }); });
  const deadline = Date.now() + 1000;
  while (manager.list()[0]?.state !== "connected") {
    if (Date.now() > deadline) throw new Error("initial local snapshot did not finish");
    await Bun.sleep(5);
  }
  expect(lines).toHaveLength(0);
  failing = true;
  await manager.refreshLocal();
  await manager.refreshLocal();
  expect(manager.list()[0]).toMatchObject({ state: "error", error: "private-host/private-socket private-token" });
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0]!)).toMatchObject({ event: "machine.local.failed", operation: "snapshot", code: "timeout" });
  failing = false;
  await manager.refreshLocal();
  await manager.refreshLocal();
  expect(manager.list()[0]).toMatchObject({ state: "connected", error: null });
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[1]!)).toMatchObject({ event: "machine.local.recovered", failures: 2, suppressed: 1, episode_id: JSON.parse(lines[0]!).episode_id });
  expect(lines.join("\n")).not.toContain("private-");
  expect(lines.join("\n")).not.toContain(root);
});

/** A PC added by its address, turned off as saved; `connect` tries it once. Its server answers a session read as `answers` says. */
async function addressPc() {
  const root = mkdtempSync(join(tmpdir(), "herdr-address-diagnostic-"));
  const id = "00000000-0000-4000-8000-000000000001";
  const snapshot = { protocol: 22, version: "fixture", panes: [], workspaces: [], tabs: [], layouts: [], agents: [] } as SessionSnapshot;
  const answers = { session: (): Response | Promise<Response> => Response.json({ snapshot }) };
  const pc = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (pathname === "/ws") return server.upgrade(request) ? undefined : new Response(null, { status: 400 });
      return pathname === "/api/session" ? answers.session() : new Response(null, { status: 404 });
    },
    websocket: { message() {} },
  });
  saveAddressPc(root, { id, name: "private-host", address: `http://127.0.0.1:${pc.port}`, enabled: false });
  const lines: string[] = [];
  const warn = spyOn(console, "warn").mockImplementation((line) => { lines.push(String(line)); });
  const push = { seed() {}, async onStatus() {}, async onEnded() {} } as unknown as PushService;
  const manager = new MachineManager(root, push, new CompletionTracker(null), async () => snapshot);
  cleanups.push(async () => { await manager.stop(); warn.mockRestore(); await pc.stop(true); rmSync(root, { recursive: true, force: true }); });
  type Runtime = { machine: { enabled: boolean } };
  const drive = manager as unknown as { machines: Map<string, Runtime>; reconnect(runtime: Runtime): Promise<void> };
  const runtime = drive.machines.get(id)!;
  runtime.machine.enabled = true;
  const connect = () => drive.reconnect(runtime);
  const records = () => lines.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).filter((record) => record.event.startsWith("machine.remote."));
  const expectNothingPrivate = () => { for (const secret of ["private-", ADDRESS_PC_TOKEN, root]) expect(lines.join("\n")).not.toContain(secret); };
  return { manager, id, answers, connect, records, expectNothingPrivate };
}

it("records a PC's failed connection and its recovery once that PC's server answers again, without naming the PC", async () => {
  const f = await addressPc();
  const working = f.answers.session;
  f.answers.session = () => new Response("private-path private-credential", { status: 503 });
  await f.connect();
  expect(f.records()).toHaveLength(1);
  expect(f.records()[0]).toMatchObject({ event: "machine.remote.failed", code: "connection_lost", machine_id: f.id });
  f.answers.session = working;
  await f.connect();
  const deadline = Date.now() + 1000;
  while (f.records().length < 2) {
    if (Date.now() > deadline) throw new Error("the PC's recovery was not observed");
    await Bun.sleep(5);
  }
  expect(f.records()[1]).toMatchObject({ event: "machine.remote.recovered", machine_id: f.id, episode_id: f.records()[0].episode_id });
  f.expectNothingPrivate();
});

it("does not diagnose a connection a person ended as a failure", async () => {
  const f = await addressPc();
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Response>();
  f.answers.session = () => { asked.resolve(); return answer.promise; };
  const trying = f.connect();
  await asked.promise;
  f.manager.patch(f.id, { enabled: false });
  answer.resolve(new Response(null, { status: 503 }));
  await trying;
  expect(f.manager.list().find((machine) => machine.id === f.id)).toMatchObject({ enabled: false, state: "disconnected" });
  expect(f.records()).toHaveLength(0);
});
