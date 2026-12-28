import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as darwin from "../../platform/darwin-process.ts";
import * as unixPeer from "../../platform/unix-peer.ts";
import * as heldThreads from "./codex-held-threads.ts";
import { remoteServer } from "./codex-remote-server.ts";

const platform = process.platform;
let home: string, socket: string, server: string[], holder: Partial<heldThreads.HeldThread>, listens: { path: string; pid: number } | null;
let spies: { mockRestore(): void }[];

beforeEach(() => {
  // a folder on a Mac often has a space in its name ("Application Support")
  home = realpathSync(mkdtempSync(join(tmpdir(), "ovis codex remote-")));
  socket = join(home, "codex.sock");
  writeFileSync(socket, "");
  server = ["/opt/homebrew/bin/codex", "app-server", "--listen", `unix://${socket}`];
  holder = { pid: 41, exec: false };
  listens = { path: socket, pid: 41 };
  spies = [
    spyOn(heldThreads, "heldThreadIds").mockImplementation(async () => new Map([["a", { loadedAt: 1, exec: false, pid: 41, ...holder }]])),
    spyOn(unixPeer, "socketListener").mockImplementation(async (path, pid) => listens?.path === path && listens.pid === pid ? "proof" : null),
    spyOn(darwin, "darwinArgv").mockImplementation((pid) => pid === 41 ? server : null),
  ];
  Object.defineProperty(process, "platform", { value: "darwin" });
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  for (const spy of spies) spy.mockRestore();
  rmSync(home, { recursive: true, force: true });
});

const tui = (...args: string[]) => [{ argv: ["codex", "resume", "a", ...args] }];

it.skipIf(platform === "win32")("finds the app server of a remote TUI on this Mac by who holds its threads, its command line and its socket", async () => {
  expect(await remoteServer(tui(), home)).toBe("local");
  for (const remote of [[`--remote=unix://${socket}`], ["--remote", `unix://${socket}`]]) expect(await remoteServer(tui(...remote), home)).toBe("here");
  expect(await remoteServer(tui("--remote", "wss://example.org/codex"), home)).toBe("elsewhere");
  expect(await remoteServer([...tui("--remote", `unix://${socket}`), ...tui()], home), "two TUIs, one of them not on it").toBe("elsewhere");
});

it.skipIf(platform === "win32").each<[string, () => void]>([
  ["is on another socket", () => { server[3] = `unix://${home}/other.sock`; }],
  ["is no app server", () => { server = ["/opt/homebrew/bin/codex", "resume", "a"]; }],
  ["does not listen there", () => { listens = null; }],
  ["is a codex exec run", () => { holder.exec = true; }],
  ["runs on Windows, where this is not told", () => { Object.defineProperty(process, "platform", { value: "win32" }); }],
])("takes no server for its own when who holds the threads %s", async (_what, change) => {
  change();
  expect(await remoteServer(tui("--remote", `unix://${socket}`), home)).toBe("elsewhere");
});
