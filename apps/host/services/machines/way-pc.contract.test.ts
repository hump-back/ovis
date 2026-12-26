/**
 * Another PC, reached from any network with the code that it shows: who gets in with that, what they are there, and that
 * the way stays. The program that holds the lines (next/connection) is a stand-in here: a folder is the network, in which
 * each writes where it is and whom it lets in, and its door leads straight to the Ovis of the other one.
 */
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../../../next/server/live.fixture.ts";
import { readPcCode, writePcCode } from "../../../../next/server/pc-code.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { PairingCode } from "../../../../packages/protocol/protocol.ts";
import { createServer } from "../../index.ts";
import { RelayService } from "../../relay/service.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function env(name: string, value: string): void {
  const saved = process.env[name];
  process.env[name] = value;
  cleanups.push(() => { if (saved === undefined) delete process.env[name]; else process.env[name] = saved; });
}
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-way-pc-"));
  cleanups.push(() => { rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

function network(): void {
  const net = folder(), path = join(net, "ovis-tunnel");
  writeFileSync(path, `#!${process.execPath}
const { existsSync, readFileSync, renameSync, writeFileSync } = require("node:fs"), { createHash, createPrivateKey, createPublicKey } = require("node:crypto");
const keyOf = (secret) => createPublicKey(createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), Buffer.from(secret, "base64url")]), format: "der", type: "pkcs8" })).export({ format: "jwk" }).x;
const file = (address) => ${JSON.stringify(net)} + "/" + address, there = (address) => existsSync(file(address)) ? JSON.parse(readFileSync(file(address), "utf8")) : { keys: [] };
let me, pcs = {}; const doors = {}, stands = {};
const say = (pc) => { console.log(JSON.stringify({ pc, state: { phase: stands[pc] ? "connected" : "connecting", door: "http://127.0.0.1:" + doors[pc].port }, addresses: stands[pc] ? [...pcs[pc].addresses] : [] })); };
const open = (pc) => { const { secret, addresses: [address] } = pcs[pc], key = keyOf(secret); return Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request, server) {
  const { keys, to, pass } = there(address), { pathname, search } = new URL(request.url), headers = new Headers(request.headers);
  if (!keys.includes(key)) return new Response(null, { status: 502 });
  headers.set("x-ovis-tunnel", pass); headers.set("x-ovis-tunnel-key", key);
  if (headers.get("upgrade")) return server.upgrade(request, { data: { url: "ws://" + to + pathname + search, headers: { "x-ovis-tunnel": pass, "x-ovis-tunnel-key": key } } }) ? undefined : new Response(null, { status: 400 });
  return await fetch("http://" + to + pathname + search, { method: request.method, headers, body: request.method === "GET" ? null : request.body });
}, websocket: {
  open(near) { const far = near.data.far = new WebSocket(near.data.url, { headers: near.data.headers }), early = near.data.early = []; far.onopen = () => { for (const one of early.splice(0)) far.send(one); }; far.onmessage = ({ data }) => near.send(data); far.onclose = () => near.close(); },
  message(near, data) { if (near.data.far.readyState === 1) near.data.far.send(data); else near.data.early.push(data); }, close(near) { near.data.far.close(); },
} }); };
setInterval(() => { for (const pc in pcs) { const now = there(pcs[pc].addresses[0]).keys.includes(keyOf(pcs[pc].secret)); if (now !== !!stands[pc]) { stands[pc] = now; say(pc); } } }, 20);
for await (const line of console) if (line) {
  const { pcs: named, ...told } = JSON.parse(line);
  me = { ...me, ...told };
  // the PC that this secret makes, at each start the same
  const address = "tc-" + createHash("sha256").update(me.secret).digest("hex").slice(0, 12);
  writeFileSync(file(address) + ".new", JSON.stringify(me)); renameSync(file(address) + ".new", file(address));
  if (told.secret) console.log(JSON.stringify({ lines: [{ relay: "free:1", address, up: true }] }));
  if (named) { for (const pc in doors) if (named[pc]?.secret !== pcs[pc].secret) { doors[pc].stop(true); delete doors[pc]; delete stands[pc]; } pcs = named; for (const pc in pcs) if (!doors[pc]) { doors[pc] = open(pc); say(pc); } }
}
writeFileSync(file("tc-" + createHash("sha256").update(me.secret).digest("hex").slice(0, 12)), '{"keys":[]}');
process.exit(0);
`);
  chmodSync(path, 0o755);
  env("OVIS_TUNNEL", "1");
  env("OVIS_TUNNEL_BIN", path);
}

function pc(dir = folder()) {
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: dir, token: "", tailscaleOwner: null, sidecar: false, registerBridge: false, relay: new RelayService({ stateDir: dir }) });
  let stopped = false;
  const stop = async (): Promise<void> => { if (!stopped) { stopped = true; await app.stop(); } }, base = `http://127.0.0.1:${app.port}`, own = { origin: base, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" };
  cleanups.push(stop);
  const machines = (): Machine[] => app.context.services.core.machines!.list();
  return {
    app, base, dir, stop, own, machines, devices: app.context.services.devices,
    code: async () => await (await fetch(`${base}/api/devices/pair/start`, { method: "POST", headers: own })).json() as PairingCode,
    /** What this code came to: the status, and the PC or why there is none. */
    async add(address: string | undefined): Promise<[number, string]> {
      const answer = await fetch(`${base}/api/machines/address`, { method: "POST", headers: own, body: JSON.stringify({ address, code: "" }) }), said = await answer.json() as { machine?: Machine; error?: { code: string } };
      return [answer.status, said.machine?.id ?? said.error!.code];
    },
    reaches: (id: string) => until(() => machines().find((one) => one.id === id && one.state === "connected")),
  };
}

describe.skipIf(process.platform === "win32")("another PC, with the code that it shows", () => {
  it("is reached from then on, as one of its devices, also after both began anew", async () => {
    network();
    const there = pc(), here = pc();
    await until(() => there.app.context.services.tunnel!.addresses()[0]);
    const { code, for_pc: shown } = await there.code();
    expect(readPcCode(shown!)).toMatchObject({ name: hostname() });
    const [status, id] = await here.add(shown);
    expect(status).toBe(201);
    await here.reaches(id);
    expect(there.devices.list(null)).toMatchObject([{ label: `Ovis on ${hostname()}`.slice(0, 64), role: "drive", kind: "computer" }]);
    expect((await fetch(`${here.base}/pc/${id}/v1/load`)).status).toBe(200);
    // one code, one device, and the digits are spent with it
    expect(there.devices.pair(code, "phone", "drive")).toBeNull();
    expect(await here.add(shown)).toEqual([409, "address_pc_added"]);
    // the secret of its key is kept where nobody else reads, and told to no page
    const { pcs } = JSON.parse(readFileSync(join(here.dir, "next-tunnel.json"), "utf8")) as { pcs: Record<string, { secret: string }> };
    expect(Object.keys(pcs)).toEqual([id]);
    expect(statSync(join(here.dir, "next-tunnel.json")).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(await (await fetch(`${here.base}/api/machines`, { headers: { origin: here.base } })).json())).not.toContain(pcs[id]!.secret);

    await here.stop();
    await there.stop();
    const again = pc(here.dir);
    await until(() => again.machines().some((one) => one.id === id && one.state === "reconnecting"));
    pc(there.dir);
    await again.reaches(id);
    // taken off the list here, its key is gone too
    await fetch(`${again.base}/api/machines/${id}`, { method: "DELETE", headers: again.own });
    expect(readFileSync(join(here.dir, "next-tunnel.json"), "utf8")).not.toContain(pcs[id]!.secret);
  }, 60_000);

  it("is out as soon as that PC takes it off its list", async () => {
    network();
    const there = pc(), here = pc();
    await until(() => there.app.context.services.tunnel!.addresses()[0]);
    const [, id] = await here.add((await there.code()).for_pc);
    await here.reaches(id);
    there.devices.revoke(there.devices.list(null)[0]!.id);
    await until(() => here.machines().some((one) => one.id === id && one.state !== "connected"));
    expect((await fetch(`${here.base}/pc/${id}/v1/load`)).status).toBe(503);
    await until(() => here.machines().some(({ error }) => error?.startsWith("That PC does not answer.")));
    // it is let in there anew, and stays the PC that it was here
    expect(await here.add((await there.code()).for_pc)).toEqual([201, id]);
    await here.reaches(id);
    expect((await fetch(`${here.base}/pc/${id}/v1/load`)).status).toBe(200);
    expect(there.devices.list(null)).toHaveLength(1);
    expect(here.machines().filter(({ kind }) => kind === "address")).toHaveLength(1);

    // one that is taken off the list here while it is let in anew stays off, and so does what it would be reached with
    there.devices.revoke(there.devices.list(null)[0]!.id);
    const { tunnel } = here.app.context.services;
    await until(() => !tunnel!.stands(id));
    const join = tunnel!.join.bind(tunnel);
    using _ = spyOn(tunnel!, "join").mockImplementation(async (...of) => { const said = await join(...of); await fetch(`${here.base}/api/machines/${id}`, { method: "DELETE", headers: here.own }); return said; });
    expect((await here.add((await there.code()).for_pc))[0]).not.toBe(201);
    expect(here.machines().some((one) => one.id === id)).toBe(false);
    expect(tunnel!.has(id)).toBe(false);
  }, 60_000);

  it("stays in the list once it has let this PC in, though its door is not there at first", async () => {
    network();
    const there = pc(), here = pc();
    await until(() => there.app.context.services.tunnel!.addresses()[0]);
    using _ = spyOn(here.app.context.services.tunnel!, "door").mockReturnValueOnce(undefined);
    const [status, id] = await here.add((await there.code()).for_pc);
    expect(status).toBe(201);
    await here.reaches(id);
  }, 60_000);

  it("is said to be out where what this PC gets in with is gone", async () => {
    network();
    const there = pc(), here = pc();
    await until(() => there.app.context.services.tunnel!.addresses()[0]);
    const [, id] = await here.add((await there.code()).for_pc);
    await here.stop();
    // as an older Ovis leaves it
    const file = join(here.dir, "next-tunnel.json"), { pcs: _, ...kept } = JSON.parse(readFileSync(file, "utf8")) as { pcs: unknown };
    writeFileSync(file, JSON.stringify(kept));
    const again = pc(here.dir);
    await until(() => again.machines().some((one) => one.id === id && one.state === "error"));
  }, 60_000);

  it("keeps its place here, whatever another code says", async () => {
    network();
    const there = pc(), here = pc(), third = pc();
    await until(() => there.app.context.services.tunnel!.addresses()[0] && third.app.context.services.tunnel!.addresses()[0]);
    const named = (shown: string | undefined): string => writePcCode({ ...readPcCode(shown!)!, server: "5e".repeat(16) });
    const [, id] = await here.add(named((await there.code()).for_pc)), kept = (): string => readFileSync(join(here.dir, "next-tunnel.json"), "utf8"), had = kept();
    const row = (): Machine => here.machines().find((one) => one.id === id)!;
    const theirs = there.app.context.services.tunnel!.addresses();
    await here.reaches(id);
    // while it is away, another one says that it is this PC
    await there.stop();
    await until(() => row().state === "reconnecting");
    expect(await here.add(named((await third.code()).for_pc))).toEqual([409, "address_pc_added"]);
    expect(kept()).toBe(had);
    expect(third.devices.list(null)).toEqual([]);
    await until(() => !here.app.context.services.tunnel!.stands(id));
    // or names an address of it beside its own: only there is this PC asked for
    using joins = spyOn(here.app.context.services.tunnel!, "join").mockResolvedValue("no_answer");
    const both = async (): Promise<string> => { const code = readPcCode((await third.code()).for_pc!)!; return writePcCode({ ...code, addresses: [...code.addresses, ...theirs] }); };
    expect(await here.add(await both())).toEqual([502, "address_pc_no_answer"]);
    expect(joins.mock.calls.map(([to, { addresses }]) => [to, addresses])).toEqual([[id, theirs]]);
  }, 60_000);

  it("does nothing with a code that no PC writes", async () => {
    network();
    const there = pc(), here = pc();
    await until(() => there.app.context.services.tunnel!.addresses()[0] && here.app.context.services.tunnel!.addresses()[0]);
    const code = readPcCode((await there.code()).for_pc!)!, kept = readFileSync(join(here.dir, "next-tunnel.json"), "utf8"), { tunnel } = here.app.context.services;
    using joins = spyOn(tunnel!, "join");
    using asks = spyOn(tunnel!, "at");
    for (const part of [{ addresses: Array.from({ length: 200_000 }, (_, i) => `tc${i}`) }, { addresses: [...code.addresses, ...code.addresses] }, { name: "a".repeat(5_000_000) }, { secret: "A" }, { server: "desk" }]) {
      expect(await here.add(writePcCode({ ...code, ...part }))).toEqual([400, "address_pc_wrong_code"]);
    }
    expect([joins.mock.calls, asks.mock.calls, here.machines().filter(({ kind }) => kind === "address")]).toEqual([[], [], []]);
    expect(readFileSync(join(here.dir, "next-tunnel.json"), "utf8")).toBe(kept);
    // and the code itself is good still
    expect((await here.add(writePcCode(code)))[0]).toBe(201);
  }, 60_000);

  it("lets nobody in with a code that is used, ended, broken or this PC's own", async () => {
    network();
    const there = pc(), here = pc(), third = pc();
    await until(() => there.app.context.services.tunnel!.addresses()[0] && here.app.context.services.tunnel!.addresses()[0]);
    expect(await here.add((await here.code()).for_pc)).toEqual([400, "address_pc_self"]);
    expect(await here.add("ovis-pc:abc")).toEqual([400, "address_pc_wrong_code"]);

    const { for_pc: shown } = await there.code();
    expect((await here.add(shown))[0]).toBe(201);
    // it hears for a moment that it is spent, and then nothing
    expect(await third.add(shown)).toEqual([400, "address_pc_wrong_code"]);
    expect(there.devices.list(null)).toHaveLength(1);

    const next = await there.code();
    await fetch(`${there.base}/api/devices/pair/cancel`, { method: "POST", headers: there.own });
    expect(await third.add(next.for_pc)).toEqual([400, "address_pc_wrong_code"]);
    expect(there.devices.list(null)).toHaveLength(1);
    expect(existsSync(join(third.dir, "address-pcs.json"))).toBe(false);
  }, 60_000);
});
