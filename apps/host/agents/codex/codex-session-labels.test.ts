import { Database } from "bun:sqlite";
import { expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadedRollouts } from "./codex.ts";
import * as heldThreads from "./codex-held-threads.ts";
import { codexStoredLabels } from "./codex-session-labels.ts";

const id = (n: number) => `01a2a8d5-1555-70c2-afc5-9700000000${n + 10}`;

/** The steps of the one question about threads among those asked that read rows, and not an index alone or a row by its id. */
function rowsRead(db: Database, asked: readonly (readonly unknown[])[], ids: readonly string[]): string[] {
  const sql = asked.map(([text]) => String(text)).find((text) => text.includes("FROM threads"))!;
  const steps = db.query<{ detail: string }, string[]>(`EXPLAIN QUERY PLAN ${sql}`).all(...ids).map(({ detail }) => detail);
  return steps.filter((step) => / threads /.test(`${step} `) && !/ COVERING INDEX |\(id=\?\)/.test(step));
}

it("finds the names of threads in any letter case, and reads no row but theirs", () => {
  using db = new Database(":memory:");
  db.run("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, first_user_message TEXT)");
  for (let n = 0; n < 20; n++) db.run("INSERT INTO threads VALUES (?, ?, '', 'Build the shop')", [id(n), `Shop ${n}`]);
  using asked = spyOn(db, "query");
  const label = (n: number) => ({ name: `Shop ${n}`, legacyTitle: null, firstMessage: "Build the shop" }), ids = [id(7).toUpperCase(), id(3), "none"];
  expect(Object.fromEntries(codexStoredLabels(db, ids, { title: 100, message: 100 }))).toEqual({ [id(3)]: label(3), [id(7)]: label(7) });
  expect(rowsRead(db, asked.mock.calls, ids)).toEqual([]);
});

it("finds the rollouts of the threads that are loaded, and reads no row but theirs", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-codex-loaded-")));
  try {
    const day = join(home, "sessions", "2026", "12", "22"), rollout = (n: number) => join(day, `rollout-2026-12-22T20-34-31-${id(n)}.jsonl`);
    mkdirSync(day, { recursive: true });
    using db = new Database(join(home, "state_5.sqlite"));
    db.run("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, archived INTEGER, agent_role TEXT, source TEXT)");
    for (let n = 0; n < 20; n++) {
      writeFileSync(rollout(n), `${JSON.stringify({ timestamp: "2026-12-22T12:00:00.000Z", type: "session_meta", payload: { id: id(n), cwd: home, source: "cli" } })}\n`);
      db.run("INSERT INTO threads VALUES (?, ?, 0, NULL, 'cli')", [n === 7 ? id(n).toUpperCase() : id(n), rollout(n)]);
    }
    const held = { loadedAt: 1, exec: false, pid: 1 };
    using _held = spyOn(heldThreads, "heldThreadIds").mockResolvedValue(new Map([[id(3), held], [id(7), held]]));
    using asked = spyOn(Database.prototype, "query");
    const loaded = await loadedRollouts(home);
    expect(new Set(loaded?.keys())).toEqual(new Set([rollout(3), rollout(7)]));
    expect(rowsRead(db, asked.mock.calls, [id(3), id(7)])).toEqual([]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
