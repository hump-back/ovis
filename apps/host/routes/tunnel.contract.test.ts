/**
 * The way to this PC from any network, as this Ovis sees it: which key is whose, and what a request with a key may do.
 * The program that holds the lines (next/connection) is a stand-in here, which writes down what it is told; the test
 * then asks Ovis as that program would.
 */
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACCOUNT, createListedPc } from "../account/listed-pc.test-helpers.ts";
import { createServer } from "../index.ts";
import { openTunnel } from "./tunnel.ts";
import { readPcCode } from "../../../next/server/pc-code.ts";
import { Tunnel } from "../../../next/server/tunnel.ts";
import { relayConnection, relayDevice, relayFixture } from "../relay/test-helpers.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const key = (letter: string): string => `${letter.repeat(42)}A`;
interface Told { secret?: string; shared?: string; relays?: string[]; to?: string; pass?: string; keys: string[] }

function env(name: string, value: string | undefined): void {
  const saved = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  cleanups.push(() => { if (saved === undefined) delete process.env[name]; else process.env[name] = saved; });
}

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-tunnel-"));
  cleanups.push(() => { rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

/** A program that notes each line it hears, says that it stands at the relay it chose, and ends when it is told `end` in a file. */
function program(dir: string): string {
  const path = join(dir, "ovis-tunnel");
  writeFileSync(path, `#!${process.execPath}
const { appendFileSync, existsSync, rmSync } = require("node:fs");
let first = true;
setInterval(() => { if (existsSync(${JSON.stringify(join(dir, "end"))})) { rmSync(${JSON.stringify(join(dir, "end"))}); process.exit(3); } }, 20);
for await (const line of console) if (line) {
  appendFileSync(${JSON.stringify(join(dir, "told"))}, line + "\\n");
  if (first) console.log(JSON.stringify({ lines: JSON.parse(line).relays.map((relay) => ({ relay: relay === "free" ? "free:5" : relay, address: "tc-" + relay, up: true })) }));
  first = false;
}
appendFileSync(${JSON.stringify(join(dir, "told"))}, '{"keys":["ended"]}\\n');
process.exit(0);
`, { mode: 0o755 });
  return path;
}

async function until<T>(what: () => T | undefined | false): Promise<T> {
  for (const end = Date.now() + 5_000; ;) {
    const is = what();
    if (is) return is;
    if (Date.now() > end) throw new Error(`never: ${String(what)}`);
    await Bun.sleep(10);
  }
}

function start(stateDir: string, dir = folder()) {
  env("OVIS_TUNNEL_BIN", program(dir));
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", machines: false, sidecar: false });
  let stopped = false;
  const stop = async (): Promise<void> => { if (!stopped) { stopped = true; await app.stop(); } };
  cleanups.push(stop);
  return { stop, end: () => { writeFileSync(join(dir, "end"), ""); }, ...asked(app, dir) };
}

/** Speaks with the Ovis `app`, and as the program in `dir` would. */
function asked(app: ReturnType<typeof createServer>, dir: string) {
  const { devices } = app.context.services;
  const told = (): Told[] => existsSync(join(dir, "told")) ? readFileSync(join(dir, "told"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Told) : [];
  return {
    app, devices, told, tunnel: app.context.services.tunnel,
    /** Pairs a device, as a browser at this PC's address does, and gives how it asks there. */
    async pair(label: string, role: "drive" | "watch") {
      const { token, device } = devices.pair(devices.startPairing().code, label, role)!;
      const ask = (path: string, body?: unknown) => fetch(`http://127.0.0.1:${app.port}${path}`, { headers: { authorization: `Device ${token}` }, ...body === undefined ? {} : { method: "POST", body: JSON.stringify(body) } });
      await ask("/v1/way"); // its first word makes it one
      return { id: device.id, ask };
    },
    /** Asks as the program does for the phone with this key. */
    through(from: string, path: string, init: RequestInit = {}) {
      const { to, pass } = told()[0]!;
      return fetch(`http://${to}${path}`, { ...init, headers: { "x-ovis-tunnel": pass!, "x-ovis-tunnel-key": from, ...init.headers as Record<string, string> } });
    },
  };
}

const code = async (response: Response): Promise<unknown> => ((await response.json()) as { error: { code: string } }).error.code;

describe.skipIf(process.platform === "win32")("the way to this PC from any network", () => {
  it("is not there unless OVIS_TUNNEL=1 turns it on", async () => {
    env("OVIS_TUNNEL", undefined);
    const ovis = start(folder()), phone = await ovis.pair("phone", "drive");
    expect((await phone.ask("/v1/way")).status).toBe(404);
    expect((await phone.ask("/v1/way", { key: key("a") })).status).toBe(404);
    expect(ovis.told()).toEqual([]);
  });

  it("is told to a paired device alone, which then comes in with its key as what it is", async () => {
    env("OVIS_TUNNEL", "1");
    const ovis = start(folder()), drives = await ovis.pair("phone", "drive"), watches = await ovis.pair("tablet", "watch");
    await until(() => ovis.told()[0]);
    expect((await fetch(`http://127.0.0.1:${ovis.app.port}/v1/way`)).status).toBe(404);
    for (const wrong of ["short", "a".repeat(43)]) expect((await drives.ask("/v1/way", { key: wrong })).status).toBe(400);
    expect(await (await drives.ask("/v1/way", { key: key("a") })).json()).toEqual({ addresses: ["tc-free"] });
    expect((await watches.ask("/v1/way", { key: key("b") })).status).toBe(200);
    await until(() => ovis.told().at(-1)!.keys.length === 2);

    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(200);
    expect((await ovis.through(key("a"), "/v1/pin", { method: "POST", body: "{}" })).status).toBe(400);
    const refused = await ovis.through(key("b"), "/v1/pin", { method: "POST", body: "{}" });
    expect([refused.status, await code(refused)]).toEqual([403, "read_only"]);
  });

  it("shows a code that another PC takes, however many relays it stands on, one of them named twice", async () => {
    env("OVIS_TUNNEL", "1");
    env("OVIS_TUNNEL_RELAYS", "r0 r0 r1 r2 r3 r4 r5 r6 r7 r8");
    const ovis = start(folder());
    await until(() => ovis.tunnel!.addresses()[0]);
    expect(readPcCode(ovis.tunnel!.invite(ovis.devices.startPairing().code)!)!.addresses).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((n) => `tc-r${n}`));
  });

  it("lets nobody in who is not the program, nor whom the program does not know", async () => {
    env("OVIS_TUNNEL", "1");
    const ovis = start(folder()), phone = await ovis.pair("phone", "drive");
    await phone.ask("/v1/way", { key: key("a") });
    await until(() => ovis.told()[0]);
    const wrong = [{ "x-ovis-tunnel": "" }, { "x-ovis-tunnel": key("x") }, { "x-ovis-tunnel-key": "" }, { "x-ovis-tunnel-key": key("b") }, { "x-ovis-tunnel-key": "__proto__" }];
    for (const headers of wrong) expect([headers, (await ovis.through(key("a"), "/v1/way", { headers })).status]).toEqual([headers, 403]);
    expect((await fetch(`http://${ovis.told()[0]!.to}/v1/way`)).status).toBe(403);
  });

  it("never takes such a request for this PC itself, whatever it says of itself", async () => {
    env("OVIS_TUNNEL", "1");
    const ovis = start(folder()), phone = await ovis.pair("phone", "drive");
    await phone.ask("/v1/way", { key: key("a") });
    await until(() => ovis.told()[0]);
    const lies = { host: "localhost", authorization: "Bearer x", "x-herdr-machine": "1", "tailscale-user-login": "owner@example.com", "x-forwarded-for": "127.0.0.1" };
    const refused = await ovis.through(key("a"), "/api/access/tailscale/serve", { method: "POST", headers: lies });
    expect([refused.status, await code(refused)]).toEqual([403, "local_required"]);
    const health = await (await ovis.through(key("a"), "/api/health", { headers: lies })).json() as Record<string, unknown>;
    expect(JSON.stringify(health)).toContain('"relay"');
  });

  it("carries a socket", async () => {
    env("OVIS_TUNNEL", "1");
    const ovis = start(folder()), phone = await ovis.pair("phone", "drive");
    await phone.ask("/v1/way", { key: key("a") });
    const { to, pass } = await until(() => ovis.told()[0]);
    const socket = new WebSocket(`ws://${to}/v1/events`, { headers: { "x-ovis-tunnel": pass!, "x-ovis-tunnel-key": key("a") } } as never);
    cleanups.push(() => { socket.close(); });
    const first = await new Promise((resolve, reject) => { socket.onmessage = ({ data }) => { resolve(data); }; socket.onclose = ({ code }) => { reject(new Error(`closed ${code}`)); }; });
    expect(first).toBeDefined();
    const ended = new Promise((resolve) => { socket.onclose = resolve; });
    ovis.devices.revoke(phone.id);
    await ended;
  });

  it("is shut for a removed device at once, and for a key that was replaced", async () => {
    env("OVIS_TUNNEL", "1");
    const ovis = start(folder()), phone = await ovis.pair("phone", "drive"), other = await ovis.pair("other", "drive");
    await phone.ask("/v1/way", { key: key("a") });
    expect((await other.ask("/v1/way", { key: key("a") })).status).toBe(409);
    await other.ask("/v1/way", { key: key("o") });
    await phone.ask("/v1/way", { key: key("b") });
    await until(() => String(ovis.told().at(-1)?.keys.toSorted()) === `${key("b")},${key("o")}`);
    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(403);
    ovis.devices.revoke(phone.id);
    expect((await ovis.through(key("b"), "/v1/way")).status).toBe(403);
    await until(() => String(ovis.told().at(-1)?.keys) === key("o"));
  });

  it("gives a key that was somebody's to nobody else, also after a start, and a phone that comes back has a new one", async () => {
    env("OVIS_TUNNEL", "1");
    const stateDir = folder(), ovis = start(stateDir), phone = await ovis.pair("phone", "drive");
    await phone.ask("/v1/way", { key: key("a") });
    await phone.ask("/v1/way", { key: key("b") });
    ovis.devices.revoke(phone.id);
    await ovis.stop();
    const next = start(stateDir), again = await next.pair("phone", "drive");
    await until(() => next.told()[0]);
    // whoever has the phone's old storage would come in as the one that named its key
    for (const old of ["a", "b"]) expect((await again.ask("/v1/way", { key: key(old) })).status).toBe(410);
    for (const old of ["a", "b"]) expect((await next.through(key(old), "/v1/way")).status).toBe(403);
    expect((await again.ask("/v1/way", { key: key("c") })).status).toBe(200);
    expect((await next.through(key("c"), "/v1/way")).status).toBe(200);
    // one device does not fill the file, and keeps what it has
    for (let more = 1; more < 200; more++) expect(next.tunnel!.bind(randomBytes(32).toString("base64url"), again.id)).toBe("bound");
    expect((await again.ask("/v1/way", { key: key("c") })).status).toBe(200);
    expect((await again.ask("/v1/way", { key: key("d") })).status).toBe(429);
    await until(() => String(next.told().at(-1)?.keys) === key("c"));
  });

  it("lets the holder of a code do nothing but name its own key, once and while the code stands", async () => {
    env("OVIS_TUNNEL", "1");
    const ovis = start(folder()), phone = await ovis.pair("phone", "drive");
    await until(() => ovis.tunnel!.addresses()[0]);
    const guestOf = async (): Promise<string> => {
      const known = ovis.told().at(-1)!.keys;
      expect(ovis.tunnel!.invite(ovis.devices.startPairing().code)).toStartWith("ovis-pc:");
      return until(() => ovis.told().at(-1)!.keys.find((each) => !known.includes(each)));
    };
    const names = (guest: string, body: unknown) => ovis.through(guest, "/v1/way", { method: "POST", body: JSON.stringify(body) });

    const guest = await guestOf();
    expect(await (await ovis.through(guest, "/v1/way")).json()).toEqual({ addresses: [] });
    for (const path of ["/api/session", "/v1/events", "/v1/load", "/api/health", "/api/devices"]) expect([path, (await ovis.through(guest, path)).status]).toEqual([path, 403]);
    // a word that is none, and a key that is or was somebody's: no device is made of it
    await phone.ask("/v1/way", { key: key("a") });
    for (const none of [{ label: "x" }, { key: "x", label: "x" }, { key: "x".repeat(100_000), label: "x" }]) expect((await names(guest, none)).status).toBe(403);
    expect(ovis.devices.list(null)).toHaveLength(1);
    expect((await names(guest, { key: key("p"), label: "Ovis on attic" })).status).toBe(200);
    expect(ovis.devices.list(null).map(({ label, role, kind }) => [label, role, kind])).toContainEqual(["Ovis on attic", "drive", "computer"]);
    expect((await ovis.through(key("p"), "/v1/way")).status).toBe(200);
    expect([(await names(guest, { key: key("q"), label: "again" })).status, (await ovis.through(guest, "/v1/way")).status]).toEqual([403, 403]);

    const second = await guestOf();
    expect((await names(second, { key: key("a"), label: "a thief of the phone's name" })).status).toBe(403);
    const third = await guestOf();
    ovis.devices.endPairing();
    expect((await names(third, { key: key("r"), label: "late" })).status).toBe(403);
    expect(ovis.devices.list(null)).toHaveLength(2);
    // and then not even a word more
    await until(() => !ovis.told().at(-1)!.keys.includes(third));
  });

  it("stays off on Windows", () => {
    const { platform } = process;
    cleanups.push(() => { Object.defineProperty(process, "platform", { value: platform }); });
    env("OVIS_TUNNEL", "1");
    env("OVIS_TUNNEL_BIN", program(folder()));
    using warns = spyOn(console, "warn").mockImplementation(() => {});
    Object.defineProperty(process, "platform", { value: "win32" });
    expect(openTunnel(folder(), {} as never, { services: {} } as never, () => undefined, async () => undefined, {} as never)).toBeNull();
    expect(warns.mock.calls.flat()).toEqual(["tunnel: it is off, as on Windows other people of this PC could read its secrets"]);
  });

  it("goes on with less when a device may only watch from now on", async () => {
    env("OVIS_TUNNEL", "1");
    const ovis = start(folder()), phone = await ovis.pair("phone", "drive");
    await phone.ask("/v1/way", { key: key("a") });
    await until(() => ovis.told()[0]);
    ovis.devices.update(phone.id, { role: "watch" });
    expect((await ovis.through(key("a"), "/v1/pin", { method: "POST", body: "{}" })).status).toBe(403);
    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(200);
    ovis.devices.revoke(phone.id);
    await until(() => ovis.told().at(-1)?.keys.length === 0);
  });

  it("stands at the same address after its program or Ovis itself ended", async () => {
    env("OVIS_TUNNEL", "1");
    const stateDir = folder(), ovis = start(stateDir), phone = await ovis.pair("phone", "drive");
    await phone.ask("/v1/way", { key: key("a") });
    const first = await until(() => ovis.told()[0]);
    expect(first.relays).toEqual(["free"]);
    ovis.end();
    const second = await until(() => ovis.told().filter(({ secret }) => secret)[1]);
    expect(second).toEqual({ ...first, relays: ["free:5"], keys: [key("a")] });
    await ovis.stop();
    expect(ovis.told().at(-1)!.keys).toEqual(["ended"]);

    const next = start(stateDir), third = await until(() => next.told()[0]);
    expect({ ...third, to: "", pass: "" }).toEqual({ ...second, to: "", pass: "" });
    expect(third.pass).not.toBe(second.pass);
  });

  it("goes on without its program, and starts it once it is there", async () => {
    env("OVIS_TUNNEL", "1");
    const dir = folder(), missing = join(dir, "later");
    env("OVIS_TUNNEL_BIN", missing);
    const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: folder(), token: "", machines: false, sidecar: false });
    cleanups.push(() => app.stop());
    expect((await fetch(`http://127.0.0.1:${app.port}/api/health`)).status).toBe(200);
    renameSync(program(dir), missing);
    await until(() => asked(app, dir).told()[0]);
  });

  it("is off where Tailscale is to be the only way in", async () => {
    env("OVIS_TUNNEL", "1");
    env("OVIS_TUNNEL_BIN", program(folder()));
    const pc = relayFixture(true);
    cleanups.push(() => pc.close());
    expect(pc.app.context.services.tunnel).toBeNull();
  });

  it("takes a key from a phone that has shown its own, and shuts it once the phone is known by another", async () => {
    env("OVIS_TUNNEL", "1");
    const dir = folder();
    env("OVIS_TUNNEL_BIN", program(dir));
    const pc = relayFixture();
    cleanups.push(() => pc.close());
    const phone = await relayDevice(pc), ovis = asked(pc.app, dir), link = await relayConnection(pc);
    await link.auth(phone);
    const given = link.open("/v1/way", { method: "POST", body: "stream" });
    void given.stream.sendBody(new Response(JSON.stringify({ key: key("a") })).body!);
    expect((await given.response).status).toBe(200);
    await until(() => ovis.told().at(-1)?.keys[0] === key("a"));
    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(200);
    // over the tunnel itself no other key is taken, and nothing is done for the account
    expect((await ovis.through(key("a"), "/v1/way", { method: "POST", body: JSON.stringify({ key: key("b") }) })).status).toBe(403);
    ovis.devices.linkAccountKey(phone.id, phone.publicKey, (await relayDevice(pc)).publicKey, "acct_1");
    await until(() => ovis.told().at(-1)?.keys.length === 0);
    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(403);
  });

  it("asks the account whether a device it knows from there alone still stands, when it comes and not while it stays", async () => {
    env("OVIS_TUNNEL", "1");
    const dir = folder();
    env("OVIS_TUNNEL_BIN", program(dir));
    const { fixture, device, service } = await createListedPc((close) => cleanups.push(close)), ovis = asked(fixture.app, dir);
    expect(ovis.tunnel!.knows(device.id)).toBe(false);
    expect(ovis.tunnel!.bind(key("a"), device.id)).toBe("bound");
    expect(ovis.tunnel!.knows(device.id)).toBe(true);
    await until(() => ovis.told().at(-1)?.keys[0] === key("a"));
    const { accountMailbox } = fixture.app.context.services;
    // once the account names it no more it is out, and in again with the same key once it does
    for (const eligible of [false, true]) {
      const list = service["registry"](ACCOUNT);
      list.devices.get(device.publicKey)!.eligible = eligible;
      list.version++;
      await accountMailbox.readSnapshot();
      await until(() => ovis.told().at(-1)?.keys.length === Number(eligible));
      expect(ovis.tunnel!.knows(device.id)).toBe(eligible);
    }
    using asks = spyOn(accountMailbox, "confirmsListing").mockImplementation(async () => "unreachable");
    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(503);
    asks.mockImplementation(async () => "confirmed");
    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(200);
    asks.mockImplementation(async () => "unreachable");
    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(200);
    using _ = spyOn(Date, "now").mockImplementation(() => performance.timeOrigin + performance.now() + 61_000);
    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(503);
  });

  it("says that a phone may come later while this PC cannot tell who its devices are", async () => {
    env("OVIS_TUNNEL", "1");
    const ovis = start(folder()), phone = await ovis.pair("phone", "drive");
    await phone.ask("/v1/way", { key: key("a") });
    await until(() => ovis.told()[0]);
    using _ = spyOn(ovis.devices, "failsClosed", "get").mockImplementation(() => true);
    using __ = spyOn(ovis.devices, "sessionRow").mockImplementation(() => null);
    expect((await ovis.through(key("a"), "/v1/way")).status).toBe(503);
  });

  it("is off, and leaves the file alone, where what was kept cannot be read", async () => {
    env("OVIS_TUNNEL", "1");
    const stateDir = folder(), file = join(stateDir, "next-tunnel.json");
    writeFileSync(file, '{"secret":');
    const ovis = start(stateDir), phone = await ovis.pair("phone", "drive");
    expect((await phone.ask("/v1/way")).status).toBe(404);
    expect(readFileSync(file, "utf8")).toBe('{"secret":');
  });

  it("lets no other person of this PC write where its keys and its program are", async () => {
    env("OVIS_TUNNEL", "1");
    const stateDir = folder(), file = join(stateDir, "next-tunnel.json"), first = start(stateDir);
    await until(() => first.told()[0]);
    await first.stop();
    for (const one of [stateDir, file]) chmodSync(one, 0o707);
    const ovis = start(stateDir);
    await until(() => ovis.told()[0]);
    expect([stateDir, file].map((one) => statSync(one).mode & 0o002)).toEqual([0, 0]);
    await ovis.stop();
    // what is no file of this person is not read, and nothing is started
    renameSync(file, `${file}.old`); symlinkSync(join(stateDir, "nowhere"), file);
    using warns = spyOn(console, "warn").mockImplementation(() => {});
    const off = start(stateDir);
    expect(warns.mock.calls.flat()).toContain(`tunnel: it is off, as ${file} could not be followed (ENOENT)`);
    expect(off.told()).toEqual([]);
  });

  it("reaches a PC no more that is gone, also where that cannot be written down", () => {
    const dir = folder(), file = join(dir, "next-tunnel.json"), begin = (): Tunnel => new Tunnel(file, ["true"], [], () => true), tunnel = begin();
    tunnel.reach("desk", { secret: randomBytes(32).toString("base64url"), addresses: ["tc-desk"] });
    chmodSync(dir, 0o500);
    cleanups.push(() => { chmodSync(dir, 0o700); });
    using warns = spyOn(console, "warn").mockImplementation(() => {});
    tunnel.leave("desk");
    expect([tunnel.pcs, tunnel.at(["tc-desk"]), warns.mock.calls.length]).toEqual([[], undefined, 1]);
    // the next one asks for each whether it is in the list
    expect(begin().pcs).toEqual(["desk"]);
  });
});
