import { expect, it, spyOn } from "bun:test";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import * as client from "../../herdr/client.ts";
import * as processEnv from "../../platform/process-env.ts";
import * as processStart from "../../platform/process-start.ts";
import * as runtime from "../../runtime/capabilities.ts";
import * as processes from "../common/agent-processes.ts";
import { omoPanes, processInfo } from "./omo.ts";

function panes(prefix: string, count: number, cwd: string): HerdrPane[] {
  return Array.from({ length: count }, (_, i) => ({ pane_id: prefix + i, cwd } as HerdrPane));
}

it("shares six classic discovery slots across scans, releasing failures and keeping pane order", () =>
  withTempDir("omo-discovery-", async home => {
    using _runtime = spyOn(runtime, "capabilities").mockReturnValue(runtime.HERDR);
    using _table = spyOn(processes, "recentProcessTable").mockResolvedValue([]);
    using _env = spyOn(processEnv, "processEnviron").mockReturnValue(null);
    using _starts = spyOn(processStart, "processStartedAtAsync").mockResolvedValue(null);
    const slow = Promise.withResolvers<void>();
    const calls: string[] = [];
    let active = 0, peak = 0;
    using _info = spyOn(client, "paneProcessInfo").mockImplementation(async pane_id => {
      calls.push(pane_id);
      peak = Math.max(peak, ++active);
      try {
        if (pane_id === "a0") await slow.promise;
        else await Promise.resolve();
        if (pane_id === "a1") throw new Error("pane gone");
        // Use synthetic PIDs above the kernel's pid_max.
        const pid = 2 ** 22 + calls.indexOf(pane_id);
        return { pane_id, foreground_processes: [{ pid, name: "omo", argv: ["omo"], cwd: home }] };
      } finally { active--; }
    });
    const a = panes("a", 13, home), b = panes("b", 7, home);
    const first = omoPanes(a, home);
    const second = omoPanes(b, home);
    try {
      // The slowest request of the first scan must not hold up another scan.
      expect([...(await second).keys()]).toEqual(b.map(pane => pane.pane_id));
      expect(peak).toBe(6);
      expect(calls).toEqual([...a, ...b].map(pane => pane.pane_id));
    } finally {
      slow.resolve();
      await first;
    }
    expect([...(await first).keys()]).toEqual(a.filter(pane => pane.pane_id !== "a1").map(pane => pane.pane_id));
  }));

it("keeps direct lookups, snapshot evidence and core discovery outside the classic queue", () =>
  withTempDir("omo-direct-", async home => {
    using current = spyOn(runtime, "capabilities").mockReturnValue(runtime.HERDR);
    using _table = spyOn(processes, "recentProcessTable").mockResolvedValue([]);
    using _known = spyOn(client, "snapshotProcessInfo").mockImplementation(pane =>
      pane.pane_id === "known0" ? { pane_id: pane.pane_id, foreground_processes: [] } : undefined);
    const release = Promise.withResolvers<void>();
    const calls: string[] = [];
    using _info = spyOn(client, "paneProcessInfo").mockImplementation(async pane_id => {
      calls.push(pane_id);
      await release.promise;
      return { pane_id, foreground_processes: [] };
    });
    const classic = panes("classic", 8, home), core = panes("core", 9, home);
    const scan = omoPanes(classic, home);
    const direct = processInfo("direct");
    expect((await omoPanes(panes("known", 1, home), home)).size).toBe(0);
    current.mockReturnValue(runtime.HERDR_CORE);
    const coreScan = omoPanes(core, home);
    const expected = [...classic.slice(0, 6).map(p => p.pane_id), "direct", ...core.map(p => p.pane_id)];
    const before = calls.slice();
    release.resolve();
    await expect(scan).rejects.toMatchObject({ code: "cancelled" });
    await Promise.all([direct, coreScan]);
    expect(before).toEqual(expected);
    // Waiting requests from the old classic snapshot never reach the new runtime.
    expect(calls).toEqual(expected);
  }));

it("abandons queued work on timeout or a new herdr at the same path, and recovers all slots", () =>
  withTempDir("omo-retire-", async home => {
    using _runtime = spyOn(runtime, "capabilities").mockReturnValue(runtime.HERDR);
    const calls: string[] = [];
    let release = Promise.withResolvers<void>();
    using _info = spyOn(client, "paneProcessInfo").mockImplementation(async pane_id => {
      calls.push(pane_id);
      await release.promise;
      return { pane_id, foreground_processes: [] };
    });
    const group = panes("old", 24, home);
    const overdue = omoPanes(group, home, () => true, 15);
    try {
      await expect(overdue).rejects.toMatchObject({ code: "timeout" });
    } finally { release.resolve(); }
    await Bun.sleep(0);
    expect(calls).toHaveLength(6);
    release = Promise.withResolvers<void>();
    let current = true;
    const replaced = omoPanes(group, home, () => current);
    current = false;
    release.resolve();
    await expect(replaced).rejects.toMatchObject({ code: "cancelled" });
    expect(calls).toHaveLength(12);
    await omoPanes(panes("fresh", 8, home), home);
    expect(calls.slice(12)).toEqual(panes("fresh", 8, home).map(p => p.pane_id));
  }));
