import { afterEach, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { HISTORY_IDS_KEPT } from "../agents/common/history-kept.ts";
import { HistoryChanged } from "../agents/common/conversation-shared.ts";
import { transcriptPage } from "./transcript-pages.ts";
import { cache, clearScans, forgetPaneTranscriptState, forgetTranscriptState, liveScans, rememberPaneRead, transcriptRevisions } from "./transcript-state.ts";
import { compactPage, compactStarts, costlyClaude } from "./transcript-retention.ts";

afterEach(forgetTranscriptState);
const source = "claude-transcript";
const padding = (mib: number) => (JSON.stringify({ type: "progress", data: "x".repeat(32 * 1024) }) + "\n").repeat(32 * mib);
const turn = (id: number, parent: string | null, text: string) =>
  JSON.stringify({ type: "user", uuid: "u" + id, parentUuid: parent, message: { role: "user", content: text } }) + "\n" +
  JSON.stringify({ type: "assistant", uuid: "a" + id, parentUuid: "u" + id, message: { role: "assistant", content: [{ type: "text", text: "reply " + id }] } }) + "\n";
const read = (path: string) => transcriptPage(source, path, { prompts: 1 });
const texts = (page: ReturnType<typeof read>) => page.turns.flatMap(turn => turn.parts.flatMap(part => part.kind === "text" ? [part.text] : []));
function churn(dir: string, count: number): void {
  for (let i = 0; i < count; ++i) {
    const path = join(dir, "other-" + i);
    fs.writeFileSync(path, turn(i, null, "other"));
    read(path);
  }
}

it("reuses Claude's boundary, starts and page after 32 small logs, then reads only a small append", () => withTempDir("ovis-retain-", dir => {
  const path = join(dir, "large");
  fs.writeFileSync(path, padding(17) + turn(1, null, "first") + turn(2, "a1", "second"));
  // macOS can update ctime shortly after a large write. Model an unchanged
  // file for this eviction test only. The append and rewrite use real stamps.
  const stat = fs.statSync, original = stat(path);
  using _stamp = spyOn(fs, "statSync").mockImplementation(((...args: Parameters<typeof fs.statSync>) => {
    const current = stat(...args);
    if (args[0] === path && current?.size === original.size) Object.assign(current, { ctimeMs: original.ctimeMs });
    return current;
  }) as typeof fs.statSync);
  const first = read(path);
  expect(texts(first)).toEqual(["second", "reply 2"]);
  const boundary = clearScans.get(path), starts = liveScans.get(path);
  churn(dir, 32);
  expect([clearScans.size, liveScans.size, cache.size]).toEqual([32, 32, 32]);
  {
    using reads = spyOn(fs, "readSync");
    expect(read(path).turns).toBe(first.turns);
    expect(clearScans.get(path)).toBe(boundary);
    fs.appendFileSync(path, turn(3, "a2", "third"));
    expect(texts(read(path))).toEqual(["third", "reply 3"]);
    expect(liveScans.get(path)).toBe(starts);
    expect(reads.mock.calls.reduce((sum, args) => sum + args[1].byteLength, 0)).toBeLessThan(512 * 1024);
  }
  expect(texts(transcriptPage(source, path, { before: first.cursor!, prompts: 1 }))).toEqual(["first", "reply 1"]);
  rememberPaneRead("retained", path);
  forgetPaneTranscriptState("retained");
  expect([clearScans.has(path), liveScans.has(path), transcriptRevisions.has(path)]).toEqual([false, false, false]);
  expect([...cache.keys()].some(key => key.startsWith(path + "\0"))).toBe(false);
}));

it("checks same-inode rewrites after revision churn and respects new forks and /clear", () => withTempDir("ovis-retain-", dir => {
  const path = join(dir, "large");
  const content = padding(5) + turn(1, null, "first") + turn(2, "a1", "second");
  fs.writeFileSync(path, content);
  const old = read(path);
  churn(dir, HISTORY_IDS_KEPT + 6);
  expect(transcriptRevisions.size).toBe(HISTORY_IDS_KEPT);
  expect(transcriptRevisions.has(path)).toBe(true);
  fs.writeFileSync(path, content.replace("first", "newer"));
  fs.utimesSync(path, 1000, 1000);
  expect(() => transcriptPage(source, path, { before: old.cursor! })).toThrow(HistoryChanged);
  const changed = read(path);
  expect(texts(transcriptPage(source, path, { before: changed.cursor! }))).toEqual(["newer", "reply 1"]);
  fs.appendFileSync(path, turn(3, "a1", "branch"));
  const fork = transcriptPage(source, path);
  expect(texts(fork)).toEqual(["newer", "reply 1", "branch", "reply 3"]);
  expect(() => transcriptPage(source, path, { before: changed.cursor! })).toThrow(HistoryChanged);
  fs.appendFileSync(path, JSON.stringify({ type: "user", message: { role: "user", content: "<command-name>/clear</command-name>" } }) + "\n" + turn(4, null, "fresh"));
  expect(texts(transcriptPage(source, path))).toEqual(["fresh", "reply 4"]);
  fs.writeFileSync(path, turn(5, null, "truncated"));
  expect(texts(read(path))).toEqual(["truncated", "reply 5"]);
}));

it("reserves at most four entries and gives oversized indexes or pages no preference", () => withTempDir("ovis-retain-", dir => {
  const paths = Array.from({ length: 5 }, (_, index) => join(dir, "large-" + index));
  const content = padding(4) + turn(1, null, "one");
  for (const path of paths) {
    fs.writeFileSync(path, content);
    read(path);
  }
  churn(dir, 36);
  expect(paths.map(path => clearScans.has(path))).toEqual([false, true, true, true, true]);
  expect(paths.map(path => liveScans.has(path))).toEqual([false, true, true, true, true]);
  const scan = clearScans.get(paths[1]!)!;
  expect(costlyClaude({ ...scan, branch: { ...scan.branch!, ends: new Map([["x".repeat(16 * 1024 * 1024), 0]]) } })).toBe(false);
  expect(compactStarts({ ...liveScans.get(paths[1]!)!, starts: Array(65536).fill(0) })).toBe(false);
  expect(compactPage({ text: "x".repeat(2 * 1024 * 1024) })).toBe(false);
}));

it("shares the 32 MiB reserve across competing dense Claude indexes and prioritizes costly rescans", () => withTempDir("ovis-retain-", dir => {
  // Match the index shape of a ~394 MiB history without any real messages or tool bodies.
  const rows = Array.from({ length: 41611 }, (_, i) => {
    const uuid = i.toString(16).padStart(36, "0");
    return JSON.stringify(i < 14467
      ? { uuid, type: "assistant", message: { role: "assistant", model: "fixture-model", content: [] }, effort: "high" }
      : { uuid, type: "progress" });
  });
  const content = padding(5) + rows.join("\n") + "\n" + turn(1, "before-last", "latest");
  const dense = ["old", "newer", "newest"].map(name => join(dir, name));
  const opened = dense.map(path => {
    fs.writeFileSync(path, content);
    const page = read(path);
    const scan = clearScans.get(path)!;
    expect(scan.branch?.ends.size).toBe(41613);
    expect(scan.claude?.model.length).toBe(14467);
    expect(scan.claude?.effort.length).toBe(14467);
    expect(costlyClaude(scan)).toBe(true);
    return page;
  });
  // Even newer medium histories should not take every slot from the costly logs.
  const medium = padding(4) + turn(1, null, "medium");
  for (let i = 0; i < 5; ++i) {
    const path = join(dir, "medium-" + i);
    fs.writeFileSync(path, medium);
    read(path);
  }
  churn(dir, 32);
  // Each dense index costs ~14.5 MiB. Two fit, but not three.
  expect(dense.map(path => clearScans.has(path))).toEqual([false, true, true]);
  expect(dense.map(path => liveScans.has(path))).toEqual([false, true, true]);
  expect(opened.map(page => [...cache.values()].some(entry => entry.turns === page.turns))).toEqual([false, true, true]);
}));
