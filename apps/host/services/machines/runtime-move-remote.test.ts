import { afterAll, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { ServerContext } from "../../routes/dispatch.ts";
import { handleRequest } from "../../routes/dispatch.ts";
import type { RuntimeService } from "../../herdr-core/runtime-choice.ts";
import { unitHerdrOnly } from "../../../../scripts/test-herdr.ts";
import { createServer } from "../../index.ts";

// The PC being moved from another one, which reaches it as a paired device, by its address or
// through the relay. The Herdr app is installed here, so no move is offered
// and nothing reaches herdr; what is checked is who gets past each route's gate.
afterAll(unitHerdrOnly());
const SECRET = "fictional-browser-token";
const stateDir = mkdtempSync(join(tmpdir(), "ovis-runtime-move-remote-"));
const facts_: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: true, switch_to: "herdr-core", locked: null };
const runtimeService: RuntimeService = { facts: () => facts_, request: () => ({ ok: false, status: 409, code: "runtime_locked", message: "test" }) };
const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: SECRET, tailscaleOwner: null, machines: false, sidecar: false, runtimeService });
afterAll(async () => { await app.stop(); rmSync(stateDir, { recursive: true, force: true }); });

const base = `http://127.0.0.1:${app.port}`;
const { devices } = app.context.services;
const other = { authorization: `Device ${devices.pair(devices.startPairing().code, "Ovis on another PC", "drive")!.token}` };
const send = async (path: string, method: string, headers: Record<string, string>, body?: unknown) => {
  const response = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const answer = await response.json() as { error?: { code: string } };
  return [response.status, answer.error?.code ?? null];
};

it("lets a PC paired with this one by its address read and run this PC's move, behind the same header and no-query gate", async () => {
  const plan = await fetch(`${base}/api/runtime/move`, { headers: other });
  expect([plan.status, await plan.json()]).toEqual([200, { available: false, reason: "herdr_app", status: { state: "idle" } }]);
  const update = { ...other, "x-herdr-update": "1" };
  expect(await send("/api/runtime/move", "POST", update, { revision: "shown" })).toEqual([409, "unavailable"]);
  expect(await send("/api/runtime/move", "DELETE", update)).toEqual([200, null]);
  expect(await send("/api/runtime/move/stop-all", "POST", update, {})).toEqual([409, "not_waiting"]);
  expect(await send("/api/runtime/move/stop", "POST", update, { pane_id: "w1:p1" })).toEqual([409, "not_waiting"]);
  expect(await send("/api/runtime/move/install", "POST", update)).toEqual([409, "unavailable"]);
  expect(await send("/api/runtime/move/end-previous", "POST", update, {})).toEqual([409, "unavailable"]);
  // without the app's header, or with a query, as for any other driver
  expect(await send("/api/runtime/move", "POST", other, { revision: "shown" })).toEqual([403, "forbidden"]);
  expect(await send("/api/runtime/move?x=1", "POST", update, { revision: "shown" })).toEqual([403, "forbidden"]);
  // another token opens nothing
  expect((await fetch(`${base}/api/runtime/move`, { headers: { authorization: "Device wrong" } })).status).toBe(401);
});

it("holds an install's request open for the whole install, past the usual minute", async () => {
  const seconds: number[] = [];
  const ctx: ServerContext = { ...app.context, requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }), timeout: (_request, value) => { seconds.push(value); } };
  const response = await handleRequest(new Request(`${base}/api/runtime/move/install`, { method: "POST", headers: { ...other, "x-herdr-update": "1" } }), ctx);
  expect(response?.status).toBe(409);
  // the last word on this request's timeout is the install's: its download alone may take 120 s
  expect(seconds.at(-1)).toBe(180);
});

it("tells the runtime facts to that PC in the short health answer", async () => {
  const health = await (await fetch(`${base}/api/health?scope=bridge`, { headers: other })).json() as { herdr_runtime?: HerdrRuntimeFacts };
  expect(health.herdr_runtime).toEqual(facts_);
});

it("lets a relay device that drives this PC read its move, and refuses one that watches", async () => {
  for (const role of ["drive", "watch"] as const) {
    const ctx: ServerContext = { ...app.context, peer: { kind: "relay", device: { id: "0123456789abcdef", label: "Ovis on another PC", role }, sessionId: `s-${role}`, serverId: "0123456789abcdef0123456789abcdef", key: "" }, requestIP: () => null, timeout: () => {} };
    const response = await handleRequest(new Request("https://relay.ovis.invalid/api/runtime/move"), ctx);
    expect([role, response?.status]).toEqual([role, role === "drive" ? 200 : 403]);
  }
});

it("switches the runtime for the owner on this app's page, and tells that owner the facts a switch is offered from", async () => {
  const switches = spyOn(runtimeService, "request").mockReturnValue({ ok: true });
  try {
    const owner = { authorization: `Bearer ${SECRET}` };
    expect(await send("/api/runtime", "POST", { ...owner, "x-herdr-update": "1" }, { runtime: "herdr-core" })).toEqual([202, null]);
    expect(switches).toHaveBeenCalledTimes(1);
    const health = await (await fetch(`${base}/api/health?scope=bridge`, { headers: owner })).json() as { herdr_runtime?: HerdrRuntimeFacts };
    expect(health.herdr_runtime).toEqual(facts_);
  } finally { switches.mockRestore(); }
});
