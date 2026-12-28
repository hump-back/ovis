import { spyOn } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join as path } from "node:path";
import { createServer } from "../../apps/host/index.ts";
import { startFakePushService } from "../../apps/host/services/notify/push.fake.ts";
import { Telemetry } from "../../apps/host/services/telemetry.ts";
import { UsageService } from "../../apps/host/services/usage/usage.ts";
import { maker, type Need } from "./needs.ts";
import { misfit, type Shape, shapeOf } from "./shape.ts";
import { buildWorld, type World } from "./world.ts";

/** The clients people still have: the oldest app in a store, and the last three releases. */
export const SHIPPED = ["0.4.20", "0.5.17", "0.5.18", "0.5.19"] as const;

/** One line of a recording: what the client did, or what came to it. Names in braces stand for what differs from run to run. */
export type Line =
  /** the part of the visit that begins; `asks`: here Claude Code asks its question; `anew`: what was made to be moved and closed is made again */
  | { step: string; asks?: true; anew?: true }
  /**
   * a request, and its answer: a shape, the names of a stream's events with theirs, or the type and length of what is
   * neither. `there`: it is the other PC that answered, whose answers look like this one's own.
   */
  | { request: string; headers?: Record<string, string>; body?: unknown; status: number; answer: Answer; there?: true }
  /** a WebSocket, by its address: the client has one for each PC it was on, until it is closed. One that is open gets no alerts. */
  | { opened: string }
  | { closed: true }
  /** a message; `on`: over which of its WebSockets, the first being 0, where that is not the last one */
  | { sent: Record<string, unknown>; on?: number }
  /** a message that came during the step */
  | { came: string; shape: Shape; on?: number }
  | { pushed: Shape };
export type Answer = { json: Shape } | { events: Record<string, Shape> } | { content: string; bytes: number };
export type Request = Extract<Line, { request: string }>;

/** The made-up PC with today's host on it. */
export interface Pc {
  origin: string;
  world: World;
  need: (name: Need) => Promise<string>;
  /** forgets the terminals, tabs and workspaces it made, which requests moved and closed */
  anew: () => void;
  /** what this PC asked of the other one (`{machine}`), by path, in order */
  reached: string[];
  /** the endpoint of a browser's subscription, and what was pushed to it */
  push: Awaited<ReturnType<typeof startFakePushService>>;
  /** what of this run is known by a name */
  names(): Record<string, string>;
  stop(): Promise<void>;
}

export async function openPc(distDir?: string): Promise<Pc> {
  const undo: (() => unknown)[] = [];
  const stop = async (): Promise<void> => {
    const failed: unknown[] = [];
    for (const back of undo.splice(0).reverse()) try { await back(); } catch (error) { failed.push(error); }
    if (failed.length > 0) throw new AggregateError(failed, "The made-up PC did not close");
  };
  try { return { ...await openedPc(distDir, undo), stop }; } catch (error) { await stop(); throw error; }
}

async function openedPc(distDir: string | undefined, undo: (() => unknown)[]): Promise<Omit<Pc, "stop">> {
  const root = mkdtempSync(path(os.tmpdir(), "ovis-old-"));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const world = await buildWorld(path(root, "home"), undo);
  const bin = path(world.home, "bin");
  // no GitHub account and no tailnet, whatever the machine has that this runs on
  for (const name of ["gh", "tailscale"]) { writeFileSync(path(bin, name), "#!/bin/sh\nexit 1\n"); chmodSync(path(bin, name), 0o755); }
  // nor a browser of its own that an agent could use
  const kept = Object.fromEntries(["HOME", "PATH", "CLAUDE_CONFIG_DIR", "OVIS_CHROME_PATH", "OVIS_HERDR_BIN", "GIT_ALLOW_PROTOCOL"].map((name) => [name, process.env[name]]));
  undo.push(() => { for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  // homedir() does not read process.env: without this the host would see this account's own files
  const home = spyOn(os, "homedir").mockReturnValue(world.home);
  undo.push(() => home.mockRestore());
  // and no internet: git clones from its own disk alone, and this host asks nobody outside
  const herdr = process.env["OVIS_HERDR_BIN"] || Bun.which("herdr") || "";
  Object.assign(process.env, { HOME: world.home, PATH: `${bin}:/usr/bin:/bin`, OVIS_CHROME_PATH: path(bin, "none"), OVIS_HERDR_BIN: herdr, GIT_ALLOW_PROTOCOL: "file" });
  delete process.env["CLAUDE_CONFIG_DIR"];
  let another: ReturnType<typeof serve> | undefined;
  const reached: string[] = [];
  const reach = ({ port, pathname }: URL): void => { if (port === String(another?.port)) reached.push(pathname); };
  const { fetch: outside, WebSocket: Socket } = globalThis;
  undo.push(() => { Object.assign(globalThis, { fetch: outside, WebSocket: Socket }); });
  globalThis.fetch = Object.assign(async (input: string | URL | globalThis.Request, init?: RequestInit) => {
    const url = new URL(input instanceof globalThis.Request ? input.url : input);
    if (url.hostname !== "127.0.0.1") throw new TypeError(`This PC has no internet (${url.hostname})`);
    reach(url);
    return await outside(input, init);
  }, { preconnect: outside.preconnect });
  globalThis.WebSocket = new Proxy(Socket, { construct: (made, args: [string]) => { reach(new URL(args[0])); return Reflect.construct(made, args) as WebSocket; } });
  const push = await startFakePushService();
  undo.push(() => push.stop());
  const serve = (name: string, options: Parameters<typeof createServer>[0]) => {
    const stateDir = path(root, name);
    mkdirSync(stateDir);
    const server = createServer({
      hostname: "127.0.0.1", port: 0, tailscaleOwner: null, stateDir, usage: new UsageService(undefined, []),
      telemetry: new Telemetry({ stateDir, version: "0.0.0", env: {}, fetch: globalThis.fetch }), ...options,
    });
    undo.push(() => server.stop());
    return server;
  };
  const host = serve("state", { token: "", pushLoopbackHttp: true, alertTiming: { short: 1_000 }, ...(distDir === undefined ? {} : { distDir }) });
  const origin = `http://127.0.0.1:${host.port}`;
  // a second PC, with the same terminals
  const made = maker(world, origin, () => {
    another = serve("other", { token: "made-up", sidecar: false, registerBridge: false });
    return { address: `http://127.0.0.1:${another.port}`, code: another.context.services.devices.startPairing().code };
  });
  // from here on it knows its terminals, as a PC does that somebody opens
  const blind = await soon(async () => await made.need("lifetime").then(() => null, String));
  if (blind) throw new Error(`The host does not see its terminals: ${blind}`);
  return {
    origin, world, push, need: made.need, anew: made.anew, reached,
    names: () => ({ ...world.names, ...made.made(), home: world.home, push: push.subscription.endpoint, push_key: push.subscription.keys.p256dh, push_auth: push.subscription.keys.auth }),
  };
}

/** The words of this run in place of their names; what nothing has made yet is made now. */
async function fill(text: string, pc: Pc, as: (value: string) => string = (value) => value, stream = ""): Promise<string> {
  const known: Record<string, string> = { ...pc.world.names, ...pc.names(), stream };
  const words = new Map<string, string>();
  for (const [whole, name] of text.matchAll(/\{([a-z_]+)\}/g)) words.set(whole, as(name === "prompt" || !(name! in known) ? await pc.need(name as Need) : known[name!]!));
  return text.replace(/\{[a-z_]+\}/g, (whole) => words.get(whole)!);
}

/** What a request for the other PC is called there. */
export const pathThere = (address: string): string => address.replace(/^\/api\/machines\/[^/]+|\?.*$/g, "").replace(/^\//, "/api/");

/** What came: JSON, the first event of each type in a stream, or only what kind of thing it was and how long. */
type Found = { json: unknown } | { events: Record<string, unknown> } | { content: string; bytes: number };

/** Of a stream it reads two seconds, or until `wanted` came. */
export async function found(response: Response, wanted: readonly string[] = []): Promise<Found> {
  const content = (response.headers.get("content-type") ?? "").split(";")[0]!;
  if (content === "application/json") return { json: await response.json() };
  if (content !== "text/event-stream") return { content, bytes: (await response.arrayBuffer()).byteLength };
  const events: Record<string, unknown> = {};
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const end = Date.now() + (wanted.length > 0 ? PATIENCE_MS : 2_000);
  for (let rest = ""; Date.now() < end && !(wanted.length > 0 && wanted.every((type) => type in events));) {
    const read = await Promise.race([reader.read(), Bun.sleep(end - Date.now())]);
    if (!read || read.done) break;
    const parts = (rest + read.value).split("\n\n");
    rest = parts.pop()!;
    for (const data of parts.flatMap((part) => /^data: ?(.*)$/m.exec(part)?.[1] ?? [])) {
      const event = JSON.parse(data) as { type: string };
      events[event.type] ??= event;
    }
  }
  await reader.cancel().catch(() => undefined);
  return { events };
}

export function answerOf(came: Found): Answer {
  if ("json" in came) return { json: shapeOf(came.json) };
  return "events" in came ? { events: Object.fromEntries(Object.entries(came.events).map(([type, event]) => [type, shapeOf(event)])) } : came;
}

/** What `came` lacks of what was recorded, or null. */
function lack(recorded: Answer, came: Found): string | null {
  if ("content" in recorded) return JSON.stringify(came) === JSON.stringify(recorded) ? null : `the answer is ${JSON.stringify(came).slice(0, 80)}, not ${JSON.stringify(recorded)}`;
  if ("json" in recorded) return "json" in came ? misfit(recorded.json, came.json) : "the answer is no JSON";
  if (!("events" in came)) return "the answer is no stream";
  return Object.entries(recorded.events).map(([type, shape]) => misfit(shape, came.events[type], type)).find((fault) => fault !== null) ?? null;
}

/** The messages that are answered, and with what. */
export const ANSWERS: Record<string, string> = {
  ping: "pong", attach: "input-ready", watch: "watch-data", submit: "submit-result", insert: "insert-result", secret: "secret-result", "pending-action": "pending-result", "task-lookup": "task-receipt",
};
/** Sends a message, and waits for its answer where it has one, as the next message may build on it. A refusal has another name. */
export async function send(socket: WebSocket, message: Record<string, unknown>, came: () => Iterable<string>): Promise<void> {
  const before = [...came()].length;
  socket.send(JSON.stringify(message));
  const answer = ANSWERS[message["type"] as string];
  for (const end = Date.now() + 2_000; answer && Date.now() < end && ![...came()].slice(before).some((type) => type === answer || type === "error");) await Bun.sleep(25);
}
/** How long something may take that is to come by itself. */
const PATIENCE_MS = 10_000;
async function soon(check: () => string | null | Promise<string | null>, patience = PATIENCE_MS): Promise<string | null> {
  for (const end = Date.now() + patience; ; await Bun.sleep(100)) {
    const fault = await check();
    if (fault === null || Date.now() > end) return fault;
  }
}

/** Does again what the recording has, line by line, and answers what does not fit any more. */
export async function play(lines: readonly Line[], pc: Pc): Promise<string[]> {
  const faults: string[] = [];
  const sockets: WebSocket[] = [];
  const frames: { from: number; frame: Record<string, unknown> }[] = [];
  /** the stream of a terminal's output, by the socket it comes over and the terminal */
  const streams = new Map<string, string>();
  // what comes by itself may have come while the step before was still at work
  let [step, before, since, pushedBefore] = ["", 0, 0, 0];
  const say = (what: string, fault: string | null): void => { if (fault !== null) faults.push(`${step}: ${what}: ${fault}`); };
  const filled = async <T>(value: T, stream?: string): Promise<T> => value === undefined ? value : JSON.parse(await fill(JSON.stringify(value), pc, (name) => name, stream)) as T;
  /** Whether what is asked of the other PC got there. */
  const there = (path: string, already: number): string | null => pc.reached.slice(already).includes(path) ? null : "the other PC was not asked";
  // where much is broken already, the rest is not worth the wait
  const inTime = (check: () => string | null | Promise<string | null>): Promise<string | null> => soon(check, faults.length < 3 ? PATIENCE_MS : 500);
  /** One of those fits, or what each lacks. */
  const oneFits = (shape: Shape, those: () => unknown[]): Promise<string | null> => inTime(() => {
    const all = those().map((one) => misfit(shape, one));
    return all.includes(null) ? null : [...new Set(all)].join("; ") || "it never came";
  });

  for (const line of lines) {
    if ("opened" in line) {
      before = since = frames.length;
      const address = await fill(line.opened, pc, encodeURIComponent);
      const already = pc.reached.length;
      const socket = new WebSocket(pc.origin.replace("http", "ws") + address);
      const from = sockets.push(socket) - 1;
      socket.addEventListener("message", ({ data }) => {
        const frame = JSON.parse(data as string) as { type: string; pane_id?: string; flow?: { stream_id: string } };
        if (frame.flow) streams.set(`${from} ${frame.pane_id}`, frame.flow.stream_id);
        frames.push({ from, frame });
      });
      await new Promise((resolve, reject) => { socket.addEventListener("open", resolve); socket.addEventListener("close", reject); });
      if (line.opened.includes("{machine}")) say(line.opened, await inTime(() => there("/ws", already)));
    } else if ("closed" in line) {
      for (const socket of sockets) socket.close();
    } else if ("step" in line) {
      step = line.step;
      [before, since] = [since, frames.length];
      pushedBefore = pc.push.received.length;
      if (line.anew) pc.anew();
      if (line.asks) await pc.world.ask();
    } else if ("sent" in line) {
      const on = line.on ?? sockets.length - 1;
      const output = `${on} ${await filled(line.sent["pane_id"] as string)}`;
      if (line.sent["type"] === "pty-ack") say("pty-ack", await inTime(() => streams.has(output) ? null : "no output came"));
      await send(sockets[on]!, await filled(line.sent, streams.get(output)), () => frames.flatMap(({ from, frame }) => from === on ? [frame["type"] as string] : []));
    } else if ("request" in line) {
      const [method, address] = (await fill(line.request, pc, encodeURIComponent)).split(" ") as [string, string];
      const [body, answer] = [await filled(line.body), await filled(line.answer)];
      const ask = async (): Promise<string | null> => {
        const already = pc.reached.length;
        const response = await fetch(new URL(address, pc.origin), {
          method, headers: line.headers ?? {},
          ...(body === undefined ? {} : { body: typeof (body as { base64?: unknown }).base64 === "string" ? Buffer.from((body as { base64: string }).base64, "base64") : JSON.stringify(body) }),
        });
        const came = await found(response, "events" in answer ? Object.keys(answer.events) : []);
        const lost = line.there ? there(pathThere(address), already) : null;
        if (lost !== null) return lost;
        return response.status === line.status ? lack(answer, came) : `HTTP ${response.status}, not ${line.status}: ${JSON.stringify(came).slice(0, 200)}`;
      };
      // a read may be a moment early; what changes something is asked once
      say(line.request, method === "GET" ? await inTime(ask) : await ask());
    } else if ("came" in line) {
      const shape = await filled(line.shape);
      const [first, on] = [before, line.on ?? sockets.length - 1];
      say(line.came, await oneFits(shape, () => frames.slice(first).flatMap(({ from, frame }) => from === on && frame["type"] === line.came ? [frame] : [])));
    } else {
      // an alert of the other PC names it, and has all that one of this PC has: neither may stand for the other
      const [from, { pushed }] = [pushedBefore, line];
      const ofAnother = (alert: unknown): boolean => "machine_id" in (alert as object);
      say("the alert", await oneFits(pushed, () => pc.push.received.slice(from).flatMap(({ payload }) => ofAnother(payload) === ofAnother(pushed) ? [payload] : [])));
    }
  }
  for (const socket of sockets) socket.close();
  return faults;
}
