import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import "../test-herdr.ts";
import { type Line, openPc, play, SHIPPED } from "./visit.ts";

/**
 * People keep the app they have: a PC that updates must still answer it. Each recording (record.ts) has what a shipped
 * client asks and the fields it was answered with; here they are asked again, of this checkout's host. An answer that
 * loses something on purpose changes its line, and the pull request says what that client does then.
 */
it.each(SHIPPED)("still answers Ovis %s", async (version) => {
  const lines = readFileSync(join(import.meta.dir, "recordings", `${version}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Line);
  const pc = await openPc();
  try { expect(await play(lines, pc)).toEqual([]); } finally { await pc.stop(); }
}, 240_000);
