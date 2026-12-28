import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agyDatabasePath } from "../agents/agy/agy.ts";
import { ConversationUnavailable } from "../agents/common/conversation-shared.ts";
import { LEDGERS_KEPT } from "../agents/common/history-kept.ts";
import { agyTranscriptPage, transcriptPage } from "./transcript-pages.ts";
import { forgetTranscriptState } from "./transcript-state.ts";

// A chat takes another `history_id` for another conversation: it drops what it shows and jumps to the bottom.
const OTHERS = 100;
// each has a database of its own to make and to copy
const AGY_OTHERS = 20;

let dir: string;
beforeEach(() => { forgetTranscriptState(); dir = realpathSync(mkdtempSync(join(tmpdir(), "many-conversations-"))); });
afterEach(() => { forgetTranscriptState(); rmSync(dir, { recursive: true, force: true }); });

function agyConversation(name: string, contents: string[]): string {
  const path = join(dir, "brain", name, ".system_generated", "logs", "transcript_full.jsonl");
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(dirname(agyDatabasePath(path)), { recursive: true });
  writeFileSync(path, contents.map((content, index) => `${JSON.stringify({ step_index: index, type: index === 0 ? "USER_INPUT" : "PLANNER_RESPONSE", status: "DONE", content })}\n`).join(""));
  const db = new Database(agyDatabasePath(path));
  try {
    db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3)");
    for (const index of contents.keys()) db.query("INSERT INTO steps(idx) VALUES (?)").run(index);
  } finally { db.close(); }
  return path;
}

function grokConversation(name: string, texts: string[]): string {
  const path = join(dir, "sessions", "%2Ffiction", name, "updates.jsonl");
  mkdirSync(dirname(path), { recursive: true });
  const event = (update: object) => `${JSON.stringify({ timestamp: 1700000000, method: "session/update", params: { sessionId: name, update } })}\n`;
  writeFileSync(path, texts.map((text, index) => event({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "prompt" }, _meta: { promptIndex: index } })
    + event({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } })).join(""));
  return path;
}

/** A log longer than one read takes is unavailable until the reads that follow finished it. */
async function readUntilWhole(read: () => unknown, between: () => unknown): Promise<unknown> {
  for (let tries = 0; tries < 4; tries++) {
    try { return await read(); }
    catch (error) { if (!(error instanceof ConversationUnavailable)) throw error; }
    await between();
  }
  return "never whole";
}
const LONG = Array.from({ length: 9 }, () => "x".repeat(4 * 1024 * 1024));

it("keeps an Antigravity conversation's history while 20 others are read", async () => {
  const path = agyConversation("shown", ["hello", "world"]);
  const others = Array.from({ length: AGY_OTHERS }, (_, at) => agyConversation(`other-${at}`, ["hi"]));
  const shown = (await agyTranscriptPage(path)).history_id;
  for (const other of others) await agyTranscriptPage(other);
  expect((await agyTranscriptPage(path)).history_id).toBe(shown);
}, 20_000);

it("shows a long Antigravity conversation while 20 others are read", async () => {
  const path = agyConversation("long", LONG);
  const others = Array.from({ length: AGY_OTHERS }, (_, at) => agyConversation(`other-${at}`, ["hi"]));
  const readOthers = async () => { for (const other of others) await agyTranscriptPage(other); };
  expect(await readUntilWhole(() => agyTranscriptPage(path), readOthers)).toHaveProperty("history_id");
}, 20_000);

it("shows a long Grok conversation while 100 others are read", async () => {
  const path = grokConversation("long", LONG);
  const others = Array.from({ length: OTHERS }, (_, at) => grokConversation(`other-${at}`, ["hi"]));
  const readOthers = () => { for (const other of others) transcriptPage("grok-transcript", other); };
  expect(await readUntilWhole(() => transcriptPage("grok-transcript", path), readOthers)).toHaveProperty("history_id");
});

it("keeps the history of a transcript once rewritten in place while 100 others are read", () => {
  const claude = (name: string, text: string) => {
    const path = join(dir, `${name}.jsonl`);
    writeFileSync(path, `${JSON.stringify({ type: "user", uuid: "u1", parentUuid: null, timestamp: "2026-12-23T00:00:00.000Z", message: { role: "user", content: text } })}\n`);
    return path;
  };
  const path = claude("shown", "first");
  const others = Array.from({ length: OTHERS }, (_, at) => claude(`other-${at}`, "hi"));
  const before = transcriptPage("claude-transcript", path).history_id;
  claude("shown", "again");
  const shown = transcriptPage("claude-transcript", path).history_id;
  expect(shown).not.toBe(before);
  for (const other of others) transcriptPage("claude-transcript", other);
  expect(transcriptPage("claude-transcript", path).history_id).toBe(shown);
});

it("keeps a rewound answer away when the rewind came while the conversation's index was let go", async () => {
  const kept = LEDGERS_KEPT.entries;
  LEDGERS_KEPT.entries = 0;
  try {
    const path = agyConversation("shown", ["hello", "old answer"]);
    const other = agyConversation("other", ["hi"]);
    const sql = (text: string) => { const db = new Database(agyDatabasePath(path)); try { db.exec(text); } finally { db.close(); } };
    expect(JSON.stringify((await agyTranscriptPage(path)).turns)).toContain("old answer");
    await agyTranscriptPage(other);
    sql("DELETE FROM steps WHERE idx = 1");
    await agyTranscriptPage(path);
    // Agy names the step again before it writes the line that replaces the old one
    sql("INSERT INTO steps(idx) VALUES (1)");
    expect(JSON.stringify((await agyTranscriptPage(path)).turns)).not.toContain("old answer");
  } finally { LEDGERS_KEPT.entries = kept; }
});
