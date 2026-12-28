import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { qwenTranscript, type QwenProcess } from "./qwen-store.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ovis-qwen-"));
  roots.push(root);
  const cwd = join(root, "work");
  mkdirSync(cwd);
  const runtime = join(root, "runtime");
  const chats = join(runtime, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), "chats");
  mkdirSync(chats, { recursive: true });
  const process: QwenProcess = { pid: 42, namespace: 9, start: "boot:10", cwd, runtime };
  const writeSidecar = (id: string, extra: Record<string, unknown> = {}) => {
    writeFileSync(join(chats, `${id}.runtime.json`), JSON.stringify({
      schema_version: 1, pid: process.pid, pid_ns: process.namespace, proc_start: process.start, work_dir: cwd, session_id: id, ...extra,
    }));
  };
  return { root, chats, process, writeSidecar };
}

const jsonl = (...rows: unknown[]) => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
const user = (uuid: string, text: string) => ({ uuid, type: "user", message: { role: "user", parts: [{ text }] } });

test("binds the live Qwen process even with a newer transcript in the same directory", () => {
  const { chats, process, writeSidecar } = fixture();
  const active = join(chats, "active.jsonl");
  writeSidecar("active");
  writeFileSync(active, jsonl(user("x", "active")));
  writeSidecar("stale", { proc_start: "boot:9" });
  writeFileSync(join(chats, "stale.jsonl"), jsonl(user("y", "unrelated")));
  writeSidecar("foreign", { pid_ns: 12 });
  writeFileSync(join(chats, "foreign.jsonl"), jsonl(user("z", "foreign")));
  expect(qwenTranscript(process)?.path).toBe(active);
  writeSidecar("ambiguous");
  expect(qwenTranscript(process)).toBeNull();
});

test("does not read a transcript linked outside the session folder", () => {
  const { root, chats, process, writeSidecar } = fixture();
  writeFileSync(join(root, "outside.jsonl"), jsonl(user("x", "wrong file")));
  writeSidecar("linked");
  symlinkSync(join(root, "outside.jsonl"), join(chats, "linked.jsonl"));
  expect(qwenTranscript(process)).toBeNull();
});

test("recognizes a live Qwen session before its first prompt and then binds the written transcript", () => {
  const { chats, process, writeSidecar } = fixture();
  const path = join(chats, "fresh.jsonl");
  writeSidecar("fresh");
  expect(qwenTranscript(process)).toMatchObject({ path, file: null });
  writeFileSync(path, jsonl(user("u1", "First message")));
  expect(qwenTranscript(process)).toMatchObject({ path, file: { ino: expect.any(BigInt) } });
});
