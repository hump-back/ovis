import { expect, test } from "bun:test";
import { appendFile, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { qwenFileKey } from "./format.ts";
import { records } from "./records.ts";
import { input, written } from "./screen.ts";

const composer = (draft: string) => [
  "  ────────────────────", `  >   ${draft}`, "  ──────── plan mode (shift + tab to cycle) ──", "  ➜ project · Qwen",
].join("\n");
test("recognizes Qwen's composer and preserves a draft or a covered prompt", () => {
  expect(input(composer("Type your message or @path/to/file"))).toBe("empty");
  expect(written(composer("first line\n      second line"))).toBe("first line\nsecond line");
  expect(input(composer("keep this"))).toBe("draft");
  expect(input(composer("") + "\nSelect an approval option")).toBeNull();
});

const user = (uuid: string, text: string, subtype?: string) => ({ uuid, type: "user", subtype, message: { role: "user", parts: [{ text }] } });

test("keeps progress, actual tool output and mid-turn prompts on the active branch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ovis-next-qwen-"));
  const file = join(dir, "qwen.jsonl");
  const head = [
    user("u1", "First question"),
    {
      type: "assistant", uuid: "a1", model: "qwen-model",
      message: { role: "model", parts: [{ text: "Private", thought: true }, { text: "Reading the file." }, { functionCall: { id: "call-1", name: "read_file", args: { file_path: "/tmp/fixture.txt" } } }] },
    },
    user("u2", "Please continue", "mid_turn_user_message"),
    { type: "tool_result", uuid: "t1", message: { role: "user", parts: [{ functionResponse: { id: "call-1", response: { output: "contents" } } }] } },
  ];
  const write = async (lines: object[]) => writeFile(file, lines.map(line => JSON.stringify(line) + "\n").join(""));
  try {
    await write([...head, user("discard", "Discarded")]);
    const current = await stat(file, { bigint: true });
    const record = qwenFileKey(file, current);
    const rewind = { uuid: "r", type: "system", subtype: "rewind", parentUuid: "t1" };
    await appendFile(file, [rewind, user("u3", "New branch")].map(line => JSON.stringify(line) + "\n").join(""));
    const page = await records.read(record);
    expect(page?.runs?.model?.id).toBe("qwen-model");
    expect(page?.entries.map(entry => entry.type)).toEqual(["user", "text", "tool", "user", "user"]);
    const tool = page?.entries.find(entry => entry.type === "tool");
    expect(tool?.ok).toBe(true);
    expect(await records.detail(record, tool!.id)).toEqual({ given: { file_path: "/tmp/fixture.txt" }, answer: "contents" });
    expect(JSON.stringify(page)).not.toMatch(/Private|Discarded/);
    expect(await records.read(record, { after: String(current.size) })).toBeNull();
    await write([...head, { uuid: "r", type: "system", subtype: "rewind", parentUuid: "not-present" }, user("u3", "Unknown branch")]);
    expect(await records.read(record)).toBeNull();
    await rename(file, join(dir, "previous.jsonl"));
    await write([user("elsewhere", "Different file")]);
    await expect(records.read(record)).rejects.toThrow("no longer holds");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
