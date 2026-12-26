import { expect, it } from "bun:test";

import { recentProcessTable } from "./agent-processes.ts";

it("asks the Windows process table once for polls of a few seconds, and again after a read that failed", async () => {
  const rows = [{ pid: 100, parent: 4, path: null, commandLine: "powershell.exe" }];
  let asked = 0;
  const read = async () => { asked += 1; return rows; };
  expect(await recentProcessTable(read, 10_000)).toBe(rows);
  await Promise.all([recentProcessTable(read, 12_000), recentProcessTable(read, 14_000)]);
  expect(asked).toBe(1);
  await recentProcessTable(read, 16_000);
  expect(asked).toBe(2);
  let failed = 0;
  const unreadable = async () => { failed += 1; return []; };
  await recentProcessTable(unreadable, 21_001);
  await recentProcessTable(unreadable, 21_002);
  expect(failed).toBe(2);
});
