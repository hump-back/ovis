// The Activity order as drawn, beside the time each row shows: the real activity hook, stamps and list.
import { afterEach, beforeEach, describe, expect, it, jest, setSystemTime } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import machinesFixture from "../../site/demo/fixtures/machines.json";
import { SettingsProvider } from "../lib/settings.ts";
import { SidebarActivityProvider, useSidebarActivityState, WORKING_HOLD_MS } from "../lib/sidebarActivity.tsx";
import { useAgentStateStamping } from "../lib/useAgentStateSince.ts";
import { AgentSidebar } from "./AgentSidebar.tsx";

const fixture: Machine[] = JSON.parse(JSON.stringify(machinesFixture.machines));
const T = 1_800_000_000_000, MIN = 60_000;
type Row = Partial<HerdrPane> & { seq?: number };
let page: Page;

function pc(rows: Record<string, Row>, id = "local"): Machine {
  const machine = structuredClone(fixture[0]!);
  const pane = machine.snapshot!.panes[0]!;
  const { state_change_seq: _seq, ...agent } = machine.snapshot!.agents[0]!;
  const { changed_at: _c, core_status_time: _t, ...bare } = pane;
  machine.id = id;
  machine.snapshot!.finish_epoch = "e";
  machine.snapshot!.panes = Object.entries(rows).map(([pane_id, { seq: _s, ...row }]) => ({ ...bare, agent: "claude", agent_status: "idle", ...row, pane_id, terminal_id: `t-${pane_id}` }));
  machine.snapshot!.agents = Object.entries(rows).map(([pane_id, { seq, ...row }]) => ({ ...agent, agent: row.agent ?? "claude", pane_id, terminal_id: `t-${pane_id}`, agent_status: row.agent_status ?? "idle", ...(seq === undefined ? {} : { state_change_seq: seq }) }));
  return machine;
}
function Live({ machines }: { machines: Machine[] }) {
  const activity = useSidebarActivityState(machines, "local", null);
  useAgentStateStamping(machines, activity);
  return <SidebarActivityProvider value={activity}>
    <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(m) => m.state} onSelect={() => {}} />
  </SidebarActivityProvider>;
}
const show = (...machines: Machine[]) => page.render(<SettingsProvider><Live machines={machines} /></SettingsProvider>);
const drawn = () => [...page.window.document.body.querySelectorAll("[data-machine][data-pane]")]
  .map((row) => `${row.getAttribute("data-pane")} ${row.querySelector(".agent-since")?.textContent ?? "-"}`);
const settings = (value: object) => page.window.localStorage.setItem("ovis:settings", JSON.stringify(value));
const core = (state: string, minutesAgo: number) => ({ core_status_time: { state, status_ms: T - minutesAgo * MIN } });

describe("Activity order and the time each row shows", () => {
  beforeEach(() => {
    page = openPage();
    page.setGlobals({ Event: page.window.Event, CustomEvent: page.window.CustomEvent, ResizeObserver: page.window.ResizeObserver, localStorage: page.window.localStorage });
    Object.assign(page.window, { requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
    jest.useFakeTimers(); jest.setSystemTime(new Date(T));
    settings({ agentOrder: "activity" });
  });
  afterEach(async () => { await page.render(null); jest.useRealTimers(); setSystemTime(); await page.close(); });

  it("keeps an old finish in its place when it is opened, on one herdr-core PC", async () => {
    const other = { agent_status: "idle", changed_at: T - MIN, ...core("idle", 1) };
    await show(pc({ opened: { agent_status: "done", changed_at: T - 22 * MIN, ...core("idle", 22) }, fresh: other }));
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
    await show(pc({ opened: { agent_status: "idle", changed_at: T, ...core("idle", 22) }, fresh: other }));
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
  });

  it("keeps it in its place among several PCs' agents", async () => {
    const other = pc({ fresh: { changed_at: T - MIN, ...core("idle", 1) } }, "remote");
    await show(pc({ opened: { agent_status: "done", changed_at: T - 22 * MIN, ...core("idle", 22) } }), other);
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
    await show(pc({ opened: { agent_status: "idle", changed_at: T, ...core("idle", 22) } }), other);
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
  });

  it("keeps no time among herdr's counters when they arrive after the first roster", async () => {
    const rows = (a: string, seqs: boolean) => pc({ a: { agent_status: a, changed_at: T - 60 * MIN, ...(seqs && { seq: a === "idle" ? 5 : 7 }) }, b: { agent_status: "working", changed_at: T - MIN, ...(seqs && { seq: 6 }) } });
    await show(rows("working", false));
    await show(rows("idle", true));
    expect(drawn().map((r) => r.split(" ")[0])).toEqual(["b", "a"]);
  });

  it("leaves an agent without a counter after the counted ones", async () => {
    await show(pc({ uncounted: { changed_at: T, ...core("idle", 0) }, counted: { seq: 5, changed_at: T - MIN } }));
    expect(drawn().map((row) => row.split(" ")[0])).toEqual(["counted", "uncounted"]);
  });

  it("orders by the same times after a page reload and after a restart of Ovis", async () => {
    const other = { changed_at: T - MIN, ...core("idle", 1) };
    const opened = { agent_status: "done", changed_at: T - 22 * MIN, ...core("idle", 22) };
    await show(pc({ opened, fresh: other }));
    await page.render(null);
    await show(pc({ opened: { ...opened, changed_at: T - 30_000, agent_status: "idle" }, fresh: other }));
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
    // the new Ovis counts its finishes anew and dates what it finds changed by its own start; the core went on alone
    const after = pc({ opened: { ...opened, agent_status: "idle", changed_at: T }, fresh: { ...other, changed_at: T } });
    after.snapshot!.finish_epoch = "after";
    await show(after);
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
  });

  for (const several of [false, true]) {
    it(`keeps the place of an agent that flips between work and rest within a second, ${several ? "among several PCs" : "on one PC"}`, async () => {
      const at = (state: string, ms: number) => ({ agent_status: state, changed_at: ms, core_status_time: { state, status_ms: ms } });
      const steady = { steady: at("working", T - 5 * MIN) };
      const look = (row: Row) => show(...(several ? [pc({ flips: row }), pc(steady, "remote")] : [pc({ flips: row, ...steady })]));
      const order = () => drawn().map((row) => row.split(" ")[0]);
      await look(at("working", T - 10 * MIN));
      expect(order()).toEqual(["steady", "flips"]);
      for (let ms = 200; ms <= 1_000; ms += 200) {
        jest.setSystemTime(new Date(T + ms));
        await look(at(ms % 400 === 0 ? "working" : "idle", T + ms));
        expect(order()).toEqual(["steady", "flips"]);
      }
      // it stays at rest: the row moves once, when it is drawn at rest
      await act(async () => { jest.advanceTimersByTime(WORKING_HOLD_MS); });
      expect(order()).toEqual(["flips", "steady"]);
    });
  }

  for (const minutes of [-90, 90]) {
    it(`orders one PC's agents alike when its clock is ${Math.abs(minutes)} minutes ${minutes < 0 ? "behind" : "ahead"}`, async () => {
      // the server dates by its own clock, the PC's core by the PC's
      const row = (ago: number, seen = ago) => ({ changed_at: T - seen * MIN, ...core("idle", ago - minutes) });
      const order = () => drawn().map((entry) => entry.split(" ")[0]);
      await show(pc({ old: row(22), fresh: row(1), middle: row(10) }, "remote"));
      expect(order()).toEqual(["fresh", "middle", "old"]);
      jest.setSystemTime(new Date(T + 5 * MIN));
      await show(pc({ old: row(22, -5), fresh: row(1), middle: row(10) }, "remote"));
      expect(order()).toEqual(["fresh", "middle", "old"]);
    });

    for (const runtime of ["herdr-core", "Herdr 1"]) {
      it(`places its agents among this PC's (${runtime}) by when Ovis saw them change when its clock is ${Math.abs(minutes)} minutes ${minutes < 0 ? "behind" : "ahead"}`, async () => {
        const here = (ago: number) => ({ changed_at: T - ago * MIN, ...(runtime === "Herdr 1" ? { seq: 100 - ago } : core("idle", ago)) });
        const there = (ago: number) => ({ changed_at: T - ago * MIN, ...core("idle", ago - minutes) });
        // the core dates no OmO: its row has the server's time alone
        await show(pc({ here2: here(2), here15: here(15) }), pc({ there20: there(20), there10: there(10), omo1: { agent: "omo", changed_at: T - MIN } }, "remote"));
        expect(drawn().map((entry) => entry.split(" ")[0])).toEqual(["omo1", "here2", "there10", "here15", "there20"]);
      });
    }
  }

  for (const [sort, rows] of [["wait", ["old 22m", "middle 10m", "fresh 1m"]], ["recent", ["fresh 1m", "middle 10m", "old 22m"]]] as const) {
    it(`orders each state by the same times when Within a state is ${sort}`, async () => {
      page.window.localStorage.setItem("ovis:agent-groups", "true");
      page.window.localStorage.setItem("ovis:agent-group-sort", JSON.stringify(sort));
      await show(pc(Object.fromEntries([["middle", 10], ["old", 22], ["fresh", 1]].map(([id, ago]) => [id, { agent_status: "working", changed_at: T, ...core("working", Number(ago)) }]))));
      expect(drawn()).toEqual([...rows]);
    });
  }
});
