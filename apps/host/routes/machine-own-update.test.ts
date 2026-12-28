import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Machine } from "../../../packages/protocol/machines.ts";
import { unmanagedUpdateStatus, type UpdateStatus } from "../../../packages/protocol/update.ts";
import { CompletionTracker } from "../panes/completion.ts";
import { ADDRESS_PC_TOKEN, saveAddressPc } from "../services/machines/address-pc.test-helpers.ts";
import { MachineManager } from "../services/machines/machines.ts";
import { cancelledWords, CHANGED_OFFER } from "../services/machines/pc-update.ts";
import type { PushService } from "../services/notify/push-payload.ts";
import { handleMachineRequest } from "./machine-api.ts";

// The other PC is a server of this test's own: what it answers is all there is of its Ovis, and nothing is installed.
const MACHINE_ID = "00000000-0000-4000-8000-000000000001";
const INSTALL_ID = "11111111-2222-4333-8444-555555555555";
const OFFERED = "f".repeat(40);

interface Remote {
  status: UpdateStatus;
  /** the answers to its install requests in turn, the last one for good; 202 without them */
  install?: { status: number; code?: string }[];
  /** its status at the first reads after an update was asked for here, in turn; null: it cannot tell it */
  beforeInstall?: (Partial<UpdateStatus> | null)[];
  /** its status once an install runs there, in turn, the last one for good; without them the new release runs at once */
  afterInstall?: Partial<UpdateStatus>[];
  /** the new release runs after this many reads of `afterInstall` */
  restartAfter?: number;
  /** its restart closes the connection from here, as a real one does, and it tells its status once it is back */
  restartDrops?: boolean;
  installHeld?: { reached(): void; gate: Promise<void> };
  redirect?: { path: string; to: string };
}
const managedOffer = (patch: Partial<UpdateStatus> = {}): UpdateStatus => ({ ...unmanagedUpdateStatus(), managed: true, blocked_reason: null, available: true,
  current_version: "0.4.16", latest_version: "0.4.18", current_revision: "c".repeat(40), latest_revision: OFFERED, revision_bound_install: true, ...patch });

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function pc(remote: Remote, ownUpdate: { startMs?: number; checkMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-own-update-"));
  const requests: string[] = [];
  const installs: unknown[] = [];
  let asked = false, installed = false, restarted = false, away = false, readsBefore = 0, readsAfter = 0, installAttempts = 0;
  const sockets = new Set<{ close(): void }>();
  const restart = () => {
    restarted = true;
    if (!remote.restartDrops) return;
    away = true;
    for (const socket of sockets) socket.close();
  };
  const status = (): Partial<UpdateStatus> | null => {
    if (away) return null;
    if (restarted) return { ...remote.status, phase: "idle", error: null, current_revision: OFFERED, available: false };
    if (installed && remote.afterInstall) {
      const answer = { ...remote.status, ...remote.afterInstall[Math.min(readsAfter, remote.afterInstall.length - 1)] };
      if (++readsAfter === remote.restartAfter) restart();
      return answer;
    }
    if (asked && !installed && readsBefore < (remote.beforeInstall?.length ?? 0)) {
      const before = remote.beforeInstall![readsBefore++]!;
      return before && { ...remote.status, ...before };
    }
    return remote.status;
  };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request, bun) {
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (request.headers.get("authorization") !== `Device ${ADDRESS_PC_TOKEN}`) return new Response("unauthorized", { status: 401 });
    if (remote.redirect?.path === path) return new Response(null, { status: 307, headers: { location: remote.redirect.to } });
    if (path === "/api/updates" && request.method === "GET") { const answer = status(); return answer ? Response.json(answer) : new Response("unavailable", { status: 503 }); }
    if (path === "/api/updates/install" && request.method === "POST") {
      expect(request.headers.get("x-herdr-update")).toBe("1");
      installs.push(await request.json());
      if (remote.installHeld) { remote.installHeld.reached(); await remote.installHeld.gate; }
      const answer = remote.install?.[Math.min(installAttempts++, remote.install.length - 1)] ?? { status: 202 };
      if (answer.code === "update_busy" && remote.afterInstall) installed = true;
      if (answer.status !== 202) return Response.json({ error: { code: answer.code, message: "refused here" } }, { status: answer.status });
      installed = true;
      if (!remote.afterInstall) restart();
      return Response.json({ accepted: true, install_id: INSTALL_ID }, { status: 202 });
    }
    if (path === "/api/updates/cancel" && request.method === "POST") {
      if ((await request.json() as { install_id?: string }).install_id !== INSTALL_ID) return Response.json({ error: { code: "invalid_update_cancel" } }, { status: 400 });
      remote.afterInstall = [{ phase: "error", error_code: "update_cancelled", error: "The update was cancelled before it was installed." }];
      return new Response(null, { status: 202 });
    }
    if (path === "/api/health") return Response.json({ herdr: { version: "0.9.3", protocol: 22 } });
    if (path === "/api/session") return Response.json({ snapshot: { version: "0.9.3", protocol: 22, workspaces: [], tabs: [], panes: [], layouts: [], agents: [] } });
    if (path === "/ws" && bun.upgrade(request, { data: undefined })) return;
    return Response.json({ error: { code: "not_found" } }, { status: 404 });
  }, websocket: { open(ws) { away = false; sockets.add(ws); }, close(ws) { sockets.delete(ws); }, message() {} } });
  cleanups.push(async () => { await server.stop(true); rmSync(dir, { recursive: true, force: true }); });
  saveAddressPc(dir, { id: MACHINE_ID, name: "Home server", address: `http://127.0.0.1:${server.port}`, enabled: true });
  const manager = new MachineManager(dir, { seed() {} } as unknown as PushService, new CompletionTracker(null), async () => { throw new Error("local offline"); }, { ownUpdate: { pollMs: 5, ...ownUpdate } });
  cleanups.push(() => manager.stop());
  const steps: string[] = [];
  cleanups.push(manager.subscribe((event) => {
    const step = event.type === "machines" ? event.machines.find((machine) => machine.id === MACHINE_ID)?.updating?.step : undefined;
    if (step !== undefined && steps.at(-1) !== step) steps.push(step);
  }));
  const until = (done: (machine: Machine) => boolean): Promise<Machine> => new Promise((resolve, reject) => {
    let last: Machine | undefined;
    let stop = () => {};
    const timer = setTimeout(() => { stop(); reject(new Error(`PC never reached the state: ${JSON.stringify(last)}`)); }, 4000);
    cleanups.push(() => { clearTimeout(timer); stop(); });
    stop = manager.subscribe((event) => {
      if (event.type !== "machines") return;
      last = event.machines.find((machine) => machine.id === MACHINE_ID);
      if (last && done(last)) { clearTimeout(timer); queueMicrotask(() => stop()); resolve(structuredClone(last)); }
    });
  });
  const ask = (method: "POST" | "DELETE", body?: unknown) => {
    if (method === "POST") asked = true;
    return handleMachineRequest(new Request(`http://localhost:7317/api/machines/${MACHINE_ID}/update`, {
      method, headers: { origin: "http://localhost:7317", "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), manager, { readOnly: false, owner: true });
  };
  /** connected with its offer read, then the update taken and accepted here */
  const updating = async (): Promise<void> => {
    await until((machine) => machine.ovis_update != null);
    expect((await ask("POST")).status).toBe(202);
  };
  const ended = () => until((machine) => !machine.updating);
  const ownJob = () => manager["machines"].get(MACHINE_ID)!.ownJob!;
  return { manager, remote, requests, installs, steps, until, ask, updating, ended, ownJob };
}

describe("the update of the Ovis a PC added by its address runs", () => {
  it("is offered on the PC, taken through the one route, and followed through that PC's restart", async () => {
    const { until, ask, installs, steps } = pc({ status: managedOffer(), afterInstall: [{ phase: "building", step: "build" }], restartAfter: 2, restartDrops: true });
    const offered = await until((machine) => machine.ovis_update != null);
    expect(offered.ovis_update).toEqual({ how: "own", current_version: "0.4.16", latest_version: "0.4.18", updatable: true, reason: null, revision: OFFERED });
    const taken = await ask("POST", { revision: OFFERED });
    expect(taken.status).toBe(202);
    expect(await taken.json()).toEqual({ job_id: expect.any(String) });
    const updated = await until((machine) => machine.state === "connected" && !machine.updating);
    expect(updated.update_error ?? null).toBeNull();
    expect(updated.ovis_update ?? null).toBeNull();
    expect(installs).toEqual([{ expected_revision: OFFERED }]);
    expect(steps).toEqual(["Asking this PC's own Ovis to update itself…", "This PC's own Ovis is updating itself to v0.4.18: building…", "This PC's own Ovis is restarting to v0.4.18…"]);
  });

  it("keeps why a failed update failed on the PC, with its offer, until it is taken again", async () => {
    const { manager, until, ask, updating, ended, installs } = pc({ status: managedOffer(), afterInstall: [{ phase: "building", step: "dependencies" }, { phase: "error", error: "bun install failed (exit 1)" }] });
    await updating();
    const failed = await ended();
    expect(failed.update_error).toMatch(/could not update itself: bun install failed/);
    expect(failed.ovis_update?.updatable).toBe(true);
    expect(installs).toEqual([{ expected_revision: OFFERED }]);
    expect((await ask("POST")).status).toBe(202);
    expect(manager.list().find((machine) => machine.id === MACHINE_ID)?.update_error).toBeNull();
    await until((machine) => !!machine.updating);
  });

  it("installs only the release it showed: one the PC offers instead by the time it is asked is refused, never installed", async () => {
    const { remote, until, ask, ended, installs } = pc({ status: managedOffer() });
    expect((await until((machine) => machine.ovis_update != null)).ovis_update?.revision).toBe(OFFERED);
    remote.status = managedOffer({ latest_revision: "e".repeat(40), latest_version: "0.4.19" });
    expect((await ask("POST", { revision: OFFERED })).status).toBe(202);
    expect((await ended()).update_error).toBe(CHANGED_OFFER);
    expect(installs).toEqual([]);
  });

  for (const [name, end] of [["the PC is removed here", (manager: MachineManager) => manager.remove(MACHINE_ID)], ["this server stops (its own restart, say)", (manager: MachineManager) => manager.stop()]] as const) {
    it(`never asks that PC to stop its update when ${name}: only a cancel asked for does`, async () => {
      const { manager, until, updating, ownJob, requests } = pc({ status: managedOffer({ install_cancellable: true }), afterInstall: [{ phase: "building", step: "build" }] });
      await updating();
      await until((machine) => /updating itself/.test(machine.updating?.step ?? ""));
      const { finished } = ownJob();
      await end(manager);
      await finished;
      expect(requests).not.toContain("POST /api/updates/cancel");
    });
  }

  it("says an update cancelled while the answer to its install request is on its way may still finish there, and stops nothing it cannot name", async () => {
    const arrived = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const { updating, ask, ended, requests } = pc({ status: managedOffer({ install_cancellable: true }), afterInstall: [{ phase: "building", step: "build" }], installHeld: { reached: () => arrived.resolve(), gate: gate.promise } });
    cleanups.push(() => gate.resolve());
    await updating();
    await arrived.promise;
    expect(await (await ask("DELETE")).json()).toEqual({ cancelled: true });
    expect((await ended()).update_error).toBe(cancelledWords("continues"));
    // never a cancel without the install's id: it could stop another device's install
    expect(requests).not.toContain("POST /api/updates/cancel");
  });

  it("asks that PC to stop its update when the update is cancelled here while it builds, and says it did", async () => {
    const { until, updating, ask, ended, requests } = pc({ status: managedOffer({ install_cancellable: true }), afterInstall: [{ phase: "building", step: "build" }] });
    await updating();
    await until((machine) => /updating itself/.test(machine.updating?.step ?? ""));
    expect(await (await ask("DELETE")).json()).toEqual({ cancelled: true });
    expect((await ended()).update_error).toBe(cancelledWords("stopped"));
    expect(requests).toContain("POST /api/updates/cancel");
  });

  it("follows an install that its own Settings already started instead of failing", async () => {
    const { updating, ended, installs } = pc({ status: managedOffer(), install: [{ status: 409, code: "update_busy" }], afterInstall: [{ phase: "building", step: "build" }], restartAfter: 2 });
    await updating();
    expect((await ended()).update_error).toBeNull();
    expect(installs).toEqual([{ expected_revision: OFFERED }]);
  });

  const checking = { phase: "checking" as const, available: false, latest_revision: null };
  it("waits out a check for releases running there, then asks for the install", async () => {
    const { updating, ended, installs } = pc({ status: managedOffer(), beforeInstall: [checking, checking, checking] });
    await updating();
    expect((await ended()).update_error).toBeNull();
    expect(installs).toEqual([{ expected_revision: OFFERED }]);
  });

  const unasked: [string, Remote["beforeInstall"], RegExp][] = [
    ["a check for releases there outlasts its wait", Array.from({ length: 10_000 }, () => checking), /still checking for updates/],
    ["that PC cannot tell its status", [null], /did not tell its update status/],
    ["that PC took back its offer", [{ available: false, latest_revision: null }], /no update on offer any more/],
  ];
  for (const [name, beforeInstall, reason] of unasked) it(`asks for no install when ${name}, and says so`, async () => {
    const { updating, ended, installs } = pc({ status: managedOffer(), beforeInstall: beforeInstall! }, { checkMs: 20 });
    await updating();
    expect((await ended()).update_error).toMatch(reason);
    expect(installs).toEqual([]);
  });

  it("asks again when a check that started since it read the status made it answer busy", async () => {
    const { updating, ended, installs } = pc({ status: managedOffer(), install: [{ status: 409, code: "update_busy" }, { status: 202 }] });
    await updating();
    expect((await ended()).update_error).toBeNull();
    expect(installs).toEqual([{ expected_revision: OFFERED }, { expected_revision: OFFERED }]);
  });

  for (const [path, reason] of [["/api/updates", /did not tell its update status/], ["/api/updates/install", /refused to update: it answered 502/]] as const) {
    it(`never follows a redirect from ${path}`, async () => {
      // a server on this PC's own loopback that a followed redirect would reach
      const hits: string[] = [];
      const canary = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) { hits.push(`${request.method} ${new URL(request.url).pathname}`); return Response.json({ accepted: true }, { status: 202 }); } });
      cleanups.push(() => canary.stop(true));
      const { remote, until, ask, ended } = pc({ status: managedOffer() });
      await until((machine) => machine.ovis_update != null);
      remote.redirect = { path, to: `http://127.0.0.1:${canary.port}/api/herdr/update` };
      expect((await ask("POST")).status).toBe(202);
      expect((await ended()).update_error).toMatch(reason);
      expect(hits).toEqual([]);
    });
  }

  it("waits out an earlier failure its status still shows right after it was asked", async () => {
    const earlier = { phase: "error" as const, error: "bun run build failed (exit 1)" };
    const { updating, ended, installs } = pc({ status: managedOffer(earlier), afterInstall: [earlier, earlier, { phase: "building", step: "build", error: null }], restartAfter: 4 });
    await updating();
    expect((await ended()).update_error).toBeNull();
    expect(installs).toEqual([{ expected_revision: OFFERED }]);
  });

  it("fails with that PC's words when it reports another error than the earlier one, before it was seen running", async () => {
    const { updating, ended, installs } = pc({ status: managedOffer({ phase: "error", error: "an earlier failure" }), afterInstall: [{ phase: "error", error: "git fetch failed" }] });
    await updating();
    expect((await ended()).update_error).toMatch(/could not update itself: git fetch failed/);
    expect(installs).toEqual([{ expected_revision: OFFERED }]);
  });

  it("fails with the reason when the install it asked for never starts", async () => {
    const { updating, ended, installs } = pc({ status: managedOffer(), afterInstall: [{ phase: "idle" }] }, { startMs: 50 });
    await updating();
    const failed = await ended();
    expect(failed.update_error).toMatch(/did not start its update/);
    expect(failed.update_error).toContain("Settings → Updates");
    expect(installs).toEqual([{ expected_revision: OFFERED }]);
  });

  const refusals: [string, UpdateStatus, RegExp][] = [
    ["not started by its updater", { ...unmanagedUpdateStatus(), available: true, latest_revision: OFFERED }, /does not update itself: Start with bun run start/],
    ["blocked there", managedOffer({ blocked_reason: "The source checkout changed. Restart the app before updating." }), /cannot update itself now: The source checkout changed/],
    ["too old to install a named revision", managedOffer({ revision_bound_install: undefined }), /too old to take an update/],
  ];
  for (const [name, status, reason] of refusals) it(`says why it cannot be updated from here when it is ${name}`, async () => {
    const { until, ask, installs } = pc({ status });
    const waiting = await until((machine) => machine.ovis_update != null);
    expect(waiting.ovis_update).toMatchObject({ how: "own", updatable: false });
    expect(waiting.ovis_update?.reason).toMatch(reason);
    const asked = await ask("POST");
    expect(asked.status).toBe(409);
    expect((await asked.json() as { error: { code: string; message: string } }).error).toMatchObject({ code: "update_unavailable", message: expect.stringMatching(reason) });
    expect(installs).toEqual([]);
  });

  it("offers nothing and takes no update where that PC has no newer release", async () => {
    const { until, ask, installs } = pc({ status: managedOffer({ available: false, latest_revision: null }) });
    expect((await until((machine) => machine.state === "connected")).ovis_update ?? null).toBeNull();
    const asked = await ask("POST");
    expect(asked.status).toBe(409);
    expect((await asked.json() as { error: { message: string } }).error.message).toBe("This PC's Ovis is up to date.");
    expect(installs).toEqual([]);
  });
});
