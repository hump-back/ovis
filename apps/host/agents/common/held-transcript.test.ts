import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

import { ompSessionFile, storeRelative, terminalBreadcrumb } from "./held-transcript.ts";

const tempDir = (prefix: string) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

it("validates breadcrumbs against process age, canonical cwd and the native session store", () => {
  const home = tempDir("omp-breadcrumb-");
  try {
    const store = join(home, ".omp/agent/sessions/v2-project");
    const markers = join(home, ".omp/agent/terminal-sessions");
    mkdirSync(store, { recursive: true }); mkdirSync(markers);
    const path = join(store, "session.jsonl"), marker = join(markers, "ttys003");
    writeFileSync(path, `${JSON.stringify({ type: "session", cwd: home })}\n`);
    writeFileSync(marker, `${home}\n${path}\n`);
    const agent = join(home, ".omp/agent");
    expect(terminalBreadcrumb(agent, home, "ttys003", Date.now() - 1000)).toBe(path);
    expect(terminalBreadcrumb(agent, "/", "ttys003", 0)).toBeNull();
    expect(terminalBreadcrumb(agent, home, "../sessions/session.jsonl", 0)).toBeNull();
    utimesSync(marker, new Date(0), new Date(0));
    const startedAt = Date.now() - 60_000;
    utimesSync(path, new Date(), new Date());
    expect(terminalBreadcrumb(agent, home, "ttys003", startedAt)).toBeNull();
    const outside = join(home, "outside.jsonl"), escape = join(store, "escape.jsonl");
    writeFileSync(outside, `${JSON.stringify({ type: "session", cwd: home })}\n`); symlinkSync(outside, escape);
    writeFileSync(marker, `${home}\n${escape}\n`);
    expect(terminalBreadcrumb(agent, home, "ttys003", 0)).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it("reads a breadcrumb left on a subagent's file as the session that ran it", () => {
  const home = tempDir("omp-subagent-");
  try {
    const root = join(home, ".omp/agent/sessions"), store = join(root, "v2-project");
    const markers = join(home, ".omp/agent/terminal-sessions");
    mkdirSync(join(store, "2026-09-29_session"), { recursive: true }); mkdirSync(markers, { recursive: true });
    const header = `${JSON.stringify({ type: "session", cwd: home })}\n`;
    const session = join(store, "2026-09-29_session.jsonl"), subagent = join(store, "2026-09-29_session", "2-Worker.jsonl");
    writeFileSync(session, header); writeFileSync(subagent, header);
    writeFileSync(join(markers, "pts-3"), `${home}\n${subagent}\n`);
    expect(terminalBreadcrumb(join(home, ".omp/agent"), home, "pts-3", 0)).toBe(session);
    expect(ompSessionFile(root, session)).toBe(session);
    expect(ompSessionFile(root, subagent)).toBe(session);
    rmSync(session);
    expect(terminalBreadcrumb(join(home, ".omp/agent"), home, "pts-3", 0)).toBeNull();
    expect(ompSessionFile(root, subagent)).toBeNull();
    expect(ompSessionFile(root, join(root, "top.jsonl"))).toBeNull();
    expect(ompSessionFile(root, join(store, "a", "b", "c.jsonl"))).toBeNull();
    expect(ompSessionFile(root, join(store, "notes.txt"))).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it("reads a store on a Windows PC, where paths come with backslashes", () => {
  const root = "C:\\Users\\u\\.omp\\agent\\sessions";
  const session = `${root}\\v2-project\\2026-10-01_session.jsonl`;
  expect(ompSessionFile(root, session, win32)).toBe(session);
  expect(storeRelative(root, session, win32)).toEqual(["v2-project", "2026-10-01_session.jsonl"]);
  expect(ompSessionFile(root, `c${session.slice(1)}`, win32)).toBe(`c${session.slice(1)}`);
  for (const outside of [
    `${root}-evil\\v2-project\\session.jsonl`,
    `${root}\\..\\sessions-evil\\v2-project\\session.jsonl`,
    "D:\\Users\\u\\.omp\\agent\\sessions\\v2-project\\session.jsonl",
  ]) {
    expect(ompSessionFile(root, outside, win32)).toBeNull();
    expect(storeRelative(root, outside, win32)).toBeNull();
  }
});

it("refuses a path that leaves the store on Linux and macOS too", () => {
  const root = "/home/u/.omp/agent/sessions";
  expect(storeRelative(root, `${root}/v2-project/session.jsonl`)).toEqual(["v2-project", "session.jsonl"]);
  expect(storeRelative(root, `${root}-evil/v2-project/session.jsonl`)).toBeNull();
  expect(storeRelative(root, `${root}/../sessions-evil/v2-project/session.jsonl`)).toBeNull();
  expect(ompSessionFile(root, `${root}/../sessions-evil/session.jsonl`)).toBeNull();
});
