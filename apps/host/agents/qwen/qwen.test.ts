import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HistoryChanged } from "../common/conversation-shared.ts";
import { qwenForeground } from "../../panes/transcript-paths.ts";
import { transcriptPage } from "../../panes/transcript-pages.ts";
import { scanWindowForTests } from "../../panes/transcript-stream.ts";
import { parseQwenTranscript, qwenTranscript, type QwenProcess } from "./qwen.ts";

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
const reply = (uuid: string, text: string, model?: string) => ({ uuid, type: "assistant", model, message: { role: "model", parts: [{ text }] } });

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
  expect(transcriptPage("qwen-transcript", path).turns[0]?.parts).toEqual([{ kind: "text", text: "First message" }]);
});

test("reads user and model text while ignoring tool responses, private thoughts and system records", () => {
  const turns = parseQwenTranscript(jsonl(
    user("u", "Question"),
    { type: "system", subtype: "permission_context_snapshot", message: { role: "user", parts: [{ text: "Internal" }] } },
    { type: "user", message: { role: "user", parts: [{ text: "Tool output" }, { functionResponse: {} }] } },
    { type: "assistant", message: { role: "model", parts: [{ text: "Thought", thought: true }, { text: "Answer" }] } },
  ));
  expect(turns.map(t => [t.role, t.parts])).toEqual([
    ["user", [{ kind: "text", text: "Question" }]], ["assistant", [{ kind: "text", text: "Answer" }]],
  ]);
});

test("keeps Qwen's original attached prompt on recent and previous pages", () => {
  const { chats } = fixture();
  const path = join(chats, "attachment.jsonl");
  const filePath = "/tmp/isolated/.ovis/test-note.txt";
  const original = "Read @" + filePath;
  const attachment = {
    type: "system", subtype: "at_command", uuid: "attach",
    systemPayload: { status: "success", filesRead: [filePath], userText: original },
  };
  const expansion = {
    ...user("u2", original), parentUuid: "attach", message: { role: "user", parts: [
      { text: original }, { text: "\n" }, { text: "File contents:\n" }, { text: "private contents" }, { text: "\n" },
    ] },
  };
  const exact = [{ kind: "text" as const, text: original }];
  writeFileSync(path, jsonl(user("u1", "Earlier"), reply("a1", "Earlier reply"), attachment, expansion));
  const first = transcriptPage("qwen-transcript", path, { prompts: 1 });
  expect(first.turns[0]).toMatchObject({ parts: exact, attachments: [filePath] });
  appendFileSync(path, jsonl(reply("a2", "File reply")));
  expect(transcriptPage("qwen-transcript", path, { from: first.cursor! }).turns[0])
    .toMatchObject({ parts: exact, attachments: [filePath] });
  appendFileSync(path, jsonl(user("u3", "Newer")));
  const newest = transcriptPage("qwen-transcript", path, { prompts: 1 });
  expect(newest.turns[0]?.parts).toEqual([{ kind: "text", text: "Newer" }]);
  expect(transcriptPage("qwen-transcript", path, { before: newest.cursor!, prompts: 1 }).turns[0])
    .toMatchObject({ parts: exact, attachments: [filePath] });
  expect(newest.turns[0]?.attachments).toBeUndefined();

  // An unrelated system record must not replace any part of an ordinary prompt.
  const single = { ...user("single", "One text part"), parentUuid: "attach" };
  expect(parseQwenTranscript(jsonl(attachment, single))[0]?.parts)
    .toEqual([{ kind: "text", text: "One text part" }]);
  const unrelated = parseQwenTranscript(jsonl(attachment, { ...expansion, parentUuid: "other" }))[0];
  expect(unrelated?.parts).toEqual([{ kind: "text", text: original + "\nFile contents:\nprivate contents" }]);
  expect(unrelated?.attachments).toBeUndefined();
});

test("Qwen attachment descriptors keep only linked bounded local paths without rewriting the message", () => {
  const first = "/tmp/isolated/first file.txt";
  const otherLocal = Array.from({ length: 35 }, (_, index) => "/tmp/isolated/" + index + ".txt");
  const paths = [first, first, "../relative.txt", "//remote/share.txt", "/tmp/control\u0000.txt",
    "/tmp/" + "x".repeat(4096) + ".txt", ...otherLocal];
  const original = "  Read " + paths.map(path => "@" + path).join(" ") + "\n";
  const attachment = {
    type: "system", subtype: "at_command", uuid: "attach",
    systemPayload: { status: "success", filesRead: paths, userText: original },
  };
  const expansion = {
    ...user("u1", original), parentUuid: "attach",
    message: { role: "user", parts: [{ text: original }, { text: "file contents" }] },
  };
  expect(parseQwenTranscript(jsonl(attachment, expansion))[0]).toMatchObject({
    parts: [{ kind: "text", text: original }], attachments: [first, ...otherLocal.slice(0, 31)],
  });
  const unrelated = { ...attachment, systemPayload: { ...attachment.systemPayload, filesRead: [...paths, "/not-in-original.txt"] } };
  expect(parseQwenTranscript(jsonl(unrelated, expansion))[0]?.attachments).toBeUndefined();
});

test("a Qwen attached prompt keeps its source across a read window boundary", () => {
  const { chats } = fixture();
  const path = join(chats, "window-attachment.jsonl");
  const filePath = "/tmp/isolated/.ovis/example.txt";
  const original = "Read @" + filePath;
  const attached = jsonl({
    type: "system", subtype: "at_command", uuid: "attach",
    systemPayload: { status: "success", filesRead: [filePath], userText: original },
  });
  const prompt = jsonl({
    ...user("u2", original), parentUuid: "attach",
    message: { role: "user", parts: [{ text: original }, { text: " file contents" }] },
  });
  const padding = { type: "system", notes: "" };
  padding.notes = "x".repeat(16 * 1024 * 1024 - Buffer.byteLength(prompt + jsonl(padding)));
  writeFileSync(path, jsonl(user("u1", "Earlier")) + attached + prompt + jsonl(padding));
  const current = transcriptPage("qwen-transcript", path, { prompts: 1 });
  expect(current.turns[0]?.parts).toEqual([{ kind: "text", text: original }]);
  expect(transcriptPage("qwen-transcript", path, { before: current.cursor! }).turns[0]?.parts)
    .toEqual([{ kind: "text", text: "Earlier" }]);
});

test("pages older Qwen turns and invalidates the cursor after a rewind", () => {
  const { chats } = fixture();
  const path = join(chats, "active.jsonl");
  writeFileSync(path, jsonl(user("u1", "First"), reply("a1", "First reply"), user("u2", "Second"), reply("a2", "Discarded reply")));
  const newest = transcriptPage("qwen-transcript", path, { prompts: 1 });
  expect(newest.turns[0]?.parts).toEqual([{ kind: "text", text: "Second" }]);
  expect(transcriptPage("qwen-transcript", path, { before: newest.cursor! }).turns[0]?.parts).toEqual([{ kind: "text", text: "First" }]);
  appendFileSync(path, jsonl({ uuid: "r", type: "system", subtype: "rewind", parentUuid: "a1" }, user("u3", "Replacement"), reply("a3", "New reply")));
  expect(() => transcriptPage("qwen-transcript", path, { before: newest.cursor! })).toThrow(HistoryChanged);
  const turns = transcriptPage("qwen-transcript", path).turns;
  expect(turns.flatMap(t => t.parts)).toEqual(["First", "First reply", "Replacement", "New reply"].map(text => ({ kind: "text", text })));
});

test("keeps a Qwen rewind parent whose record crosses a scan window", () => {
  const restore = scanWindowForTests(128 * 1024);
  try {
    const { chats } = fixture();
    const path = join(chats, "large-rewind.jsonl");
    writeFileSync(path, jsonl(user("u1", "Retained"), { type: "system", notes: "x".repeat(32 * 1024) },
      reply("a1", "x".repeat(110 * 1024)), user("u2", "Discarded"), reply("a2", "Discarded reply")));
    const newest = transcriptPage("qwen-transcript", path, { prompts: 1 });
    expect(newest.cursor).toBeTruthy();
    appendFileSync(path, jsonl({ uuid: "r", type: "system", subtype: "rewind", parentUuid: "a1" }, user("u3", "Replacement")));
    expect(() => transcriptPage("qwen-transcript", path, { before: newest.cursor! })).toThrow(HistoryChanged);
    const visible = transcriptPage("qwen-transcript", path).turns;
    expect(visible.filter(turn => turn.role === "user").map(turn => turn.parts[0])).toEqual(
      ["Retained", "Replacement"].map(text => ({ kind: "text", text })),
    );
  } finally { restore(); }
});

test("does not display discarded Qwen turns when a rewind parent cannot be verified", () => {
  const { chats } = fixture();
  const path = join(chats, "unknown-rewind.jsonl");
  writeFileSync(path, jsonl(user("u1", "Old question"), reply("a1", "Old answer"),
    { uuid: "r", type: "system", subtype: "rewind", parentUuid: "missing" }, user("u2", "New question")));
  expect(() => transcriptPage("qwen-transcript", path)).toThrow("branch_unreadable");
});

test("reports the latest recorded Qwen model, including from earlier turns and after a rewind", () => {
  const { chats } = fixture();
  const path = join(chats, "active.jsonl");
  writeFileSync(path, jsonl(user("u1", "First"), reply("a1", "First reply", "qwen3.8"), user("u2", "Second")));
  expect(transcriptPage("qwen-transcript", path, { prompts: 1 }).metadata.model).toBe("qwen3.8");
  appendFileSync(path, jsonl({ ...reply("side", "Private", "other"), isSidechain: true }, reply("a2", "Second reply", "qwen3-coder")));
  expect(transcriptPage("qwen-transcript", path).metadata.model).toBe("qwen3-coder");
  appendFileSync(path, jsonl({ uuid: "r", type: "system", subtype: "rewind", parentUuid: "a1" }, user("u3", "Replacement")));
  expect(transcriptPage("qwen-transcript", path, { prompts: 1 }).metadata.model).toBe("qwen3.8");
});

test("reports the recorded Qwen input context without estimating or mixing model windows", () => {
  const { chats } = fixture();
  const path = join(chats, "context.jsonl");
  const context = (uuid: string, model: string, used: number | undefined, window: number) => ({
    ...reply(uuid, "Response", model), contextWindowSize: window,
    usageMetadata: { promptTokenCount: used, candidatesTokenCount: 18, totalTokenCount: 9757, cachedContentTokenCount: 9710 },
  });
  writeFileSync(path, jsonl(user("u1", "Read"), context("a1", "qwen4-35b-a3b", 9739, 262144)));
  expect(transcriptPage("qwen-transcript", path).metadata).toMatchObject({
    model: "qwen4-35b-a3b", context: { used: 9739, window: 262144 },
  });
  appendFileSync(path, jsonl({ ...context("ignored", "unrelated", 1, 10), isMeta: true }));
  expect(transcriptPage("qwen-transcript", path).metadata.context).toEqual({ used: 9739, window: 262144 });
  appendFileSync(path, jsonl(user("u2", "Read again"), context("a2", "qwen4-35b-a3b", 10018, 262144)));
  expect(transcriptPage("qwen-transcript", path, { prompts: 1 }).metadata.context).toEqual({ used: 10018, window: 262144 });
  appendFileSync(path, jsonl(context("a3", "qwen-coder", undefined, 65536)));
  const other = transcriptPage("qwen-transcript", path);
  expect(other.metadata.model).toBe("qwen-coder");
  expect(other.metadata.context).toBeUndefined();
  appendFileSync(path, jsonl({ uuid: "rewind", type: "system", subtype: "rewind", parentUuid: "a1" }));
  expect(transcriptPage("qwen-transcript", path).metadata).toMatchObject({
    model: "qwen4-35b-a3b", context: { used: 9739, window: 262144 },
  });
});

const call = (id: string, name: string, args: object) => ({ functionCall: { id, name, args } });
const result = (id: string, response: object) => ({
  type: "tool_result", uuid: "result-" + id, message: { role: "user", parts: [{ functionResponse: { id, response } }] },
});

test("joins parallel results by ID and keeps commentary, edits, errors and follow-up prompts in order", () => {
  const edit = { file_path: "demo.ts", old_string: "a", new_string: "b" };
  const turns = parseQwenTranscript(jsonl(
    user("u", "Start"),
    { type: "assistant", message: { role: "model", parts: [
      { text: "Checking" }, call("a", "edit", edit), call("b", "run_shell_command", { command: "check" }),
    ] } },
    { ...result("a", { output: "hidden" }), isSidechain: true },
    result("b", { error: "failed" }), result("a", { output: "updated" }),
    { ...user("u2", "More"), subtype: "mid_turn_user_message" }, reply("r", "Done"),
  ));
  expect(turns.map(turn => turn.role)).toEqual(["user", "assistant", "user", "assistant"]);
  expect(turns[1]!.parts[0]).toMatchObject({ phase: "commentary" });
  expect(turns[1]!.parts[1]).toMatchObject({ state: "ok", output: "updated", input: JSON.stringify(edit) });
  expect(turns[1]!.parts[2]).toMatchObject({ state: "error", error: true, name: "shell", output: "failed" });
});

test("attributes a late Qwen tool result to its own turn across a mid-turn user message", () => {
  const turns = parseQwenTranscript(jsonl(
    user("u1", "Read the file"),
    { type: "assistant", uuid: "a1", timestamp: "2026-01-01T12:00:00Z", message: {
      role: "model", parts: [call("read", "read_file", { file_path: "first.txt" })],
    } },
    { ...user("u2", "Then summarize"), subtype: "mid_turn_user_message" },
    { ...reply("a2", "Summary"), timestamp: "2026-01-01T12:00:01Z" },
    { ...result("read", { output: "File contents" }), timestamp: "2026-01-01T12:00:02Z" },
  ));
  expect(turns[1]).toMatchObject({ end_ts: "2026-01-01T12:00:02Z", parts: [{ state: "ok", output: "File contents" }] });
  expect(turns[3]).toMatchObject({ end_ts: "2026-01-01T12:00:01Z", parts: [{ text: "Summary" }] });
});

test("keeps a late Qwen tool result on the same page as its call across a mid-turn message", () => {
  const { chats } = fixture();
  const path = join(chats, "mid-turn-pages.jsonl");
  writeFileSync(path, jsonl(
    user("u1", "Read the file"),
    { type: "assistant", uuid: "a1", message: {
      role: "model", parts: [call("read", "read_file", { file_path: "first.txt" })],
    } },
  ));
  expect(transcriptPage("qwen-transcript", path, { prompts: 1 }).turns[1]!.parts[0]).toMatchObject({ state: "pending" });
  appendFileSync(path, jsonl(
    { ...user("u2", "Then summarize"), subtype: "mid_turn_user_message" },
    reply("a2", "Summary"),
    result("read", { output: "File contents" }),
  ));
  const current = transcriptPage("qwen-transcript", path, { prompts: 1 });
  expect(current.cursor).toBeNull();
  expect(current.turns).toMatchObject([
    { role: "user", parts: [{ text: "Read the file" }] },
    { role: "assistant", parts: [{ state: "ok", output: "File contents" }] },
    { role: "user", parts: [{ text: "Then summarize" }] },
    { role: "assistant", parts: [{ text: "Summary" }] },
  ]);
  appendFileSync(path, jsonl(user("u3", "A separate request")));
  const next = transcriptPage("qwen-transcript", path, { prompts: 1 });
  expect(next.turns).toMatchObject([{ role: "user", parts: [{ text: "A separate request" }] }]);
  expect(transcriptPage("qwen-transcript", path, { before: next.cursor!, prompts: 1 }).turns).toEqual(current.turns);
});

test("keeps Qwen progress before each file read during work and after the final answer", () => {
  const read = (id: string, progress: string, file: string) => ({
    type: "assistant", uuid: id, message: { role: "model", parts: [
      { text: progress }, call(id, "read_file", { file_path: file }),
    ] },
  });
  const history = [
    user("u", "Read both files"),
    read("a", "Reading the first file.", "a.txt"),
    result("a", { output: "alpha" }),
    read("b", "Reading the second file.", "b.txt"),
    result("b", { output: "beta" }),
  ];
  const expected = [
    { kind: "text", phase: "commentary", text: "Reading the first file." },
    { kind: "tool", name: "read_file", call_id: "a", state: "ok" },
    { kind: "text", phase: "commentary", text: "Reading the second file." },
    { kind: "tool", name: "read_file", call_id: "b", state: "ok" },
  ];
  expect(parseQwenTranscript(jsonl(...history))[1]!.parts).toMatchObject(expected);
  expect(parseQwenTranscript(jsonl(...history, reply("end", "Both files read.")))[1]!.parts)
    .toMatchObject([...expected, { kind: "text", text: "Both files read." }]);
});

test("pending calls update on append and expanded output follows the visible branch", async () => {
  const { transcriptToolOutput } = await import("../../panes/conversation.ts");
  const { chats } = fixture();
  const path = join(chats, "tools.jsonl");
  const request = { uuid: "a", type: "assistant", message: { role: "model", parts: [call("x", "read_file", { file_path: "demo" })] } };
  writeFileSync(path, jsonl(user("u", "Start"), request));
  expect(transcriptPage("qwen-transcript", path).turns[1]!.parts[0]).toMatchObject({ state: "pending" });
  const output = "line".repeat(2000);
  appendFileSync(path, jsonl(result("x", { output })));
  const part = transcriptPage("qwen-transcript", path).turns[1]!.parts[0]!;
  if (part.kind !== "tool" || !part.output_ref) throw Error("missing expandable output");
  expect(transcriptToolOutput("qwen-transcript", path, part.output_ref)).toBe(output);
  appendFileSync(path, jsonl({ uuid: "r", type: "system", subtype: "rewind", parentUuid: "u" }));
  expect(transcriptToolOutput("qwen-transcript", path, part.output_ref)).toBeNull();
});

test("selects Qwen's CLI child before checking its launcher and runtime sidecar", () => {
  const launcher = { pid: 41, name: "node", argv: ["node", "/bin/qwen", "--yolo"], cwd: "/repo" };
  const cli = "/lib/node_modules/@qwen-code/qwen-code/cli.js";
  const standalone = "/lib/node_modules/@qwen-code/qwen-code/cli-entry.js";
  const child = { ...launcher, pid: 42, argv: ["/bin/node", "--expose-gc", cli, "--yolo"] };
  expect(qwenForeground([launcher])?.pid).toBe(41);
  expect(qwenForeground([{ ...child, argv: ["node", cli] }])?.pid).toBe(42);
  expect(qwenForeground([{ ...child, argv: ["node", standalone] }])?.pid).toBe(42);
  for (const pair of [[launcher, child], [child, launcher]]) {
    expect(qwenForeground(pair)).toEqual({ pid: 42, cwd: "/repo", parentPid: 41 });
  }
  expect(qwenForeground([launcher, child, { ...child, pid: 43 }])).toBeNull();
  expect(qwenForeground([launcher, child, { ...launcher, pid: 44 }])).toBeNull();
  expect(qwenForeground([{ ...child, argv: ["node", "other.js", cli] }])).toBeNull();
  expect(qwenForeground([{ ...child, argv: ["node", "--expose-gc", "/other/cli.js"] }])).toBeNull();
});
