import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot, TabInfo, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { arranged, besideAfter, besideOf, besideSplit, closeTo, kept, left, moved, opened, storeBesides, storedBesides, viewPicked, worktreePane, type Beside, type Besides } from "./collieBeside.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { activateSlot, dockPane, resizeSplit } from "./split.ts";

/** A project with its Collie `c1` in the main checkout, and the worktrees `one` and `two`. Pane `x`'s tab is `x:t`. */
const PANES: Record<string, string[]> = { main: ["m1", "c1"], one: ["o1", "o2"], two: ["z1"] };
function pc(places = PANES, collies = ["c1"], folders: Record<string, string> = {}): SessionSnapshot {
  const panes = Object.entries(places).flatMap(([workspace_id, ids]) => ids.map((id) => ({ pane_id: id, tab_id: `${id}:t`, workspace_id, terminal_id: `${id}:term`, revision: 1, focused: false, agent: "claude", agent_status: "idle" }) as HerdrPane));
  return {
    protocol: 22, version: "test", layouts: [], agents: [], panes, collies,
    workspaces: Object.keys(places).map((id, at) => ({ workspace_id: id, label: id, active_tab_id: `${places[id]![0]}:t`, number: at + 1, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle",
      worktree: { is_linked_worktree: id !== "main", repo_key: "r", repo_name: "r", checkout_path: folders[id] ?? `/${id}` } }) as WorkspaceInfo),
    tabs: panes.map((pane, at) => ({ tab_id: pane.tab_id, workspace_id: pane.workspace_id, label: "", number: at + 1, pane_count: 1, focused: false, agent_status: "idle" }) as TabInfo),
  };
}
const machine = (snapshot: SessionSnapshot | null, state: Machine["state"] = "connected"): Machine => ({ id: "local", name: "PC", kind: "local", enabled: true, state, error: null, snapshot }) as Machine;
const none = () => undefined;
const open = (rows: Besides, workspaceId: string, snapshot = pc(), viewed?: string): Besides => opened(rows, "local", "c1", snapshot, workspaceId, viewed);
const drawn = (rows: Besides, paneId: string | null, snapshot = pc()): Beside | null => besideOf(rows, "local", paneId, snapshot, none);
const inside = (rows: Besides, pane = rows[0]!.pane): Besides => [{ ...rows[0]!, inside: true, pane }];

describe("the pane a worktree's name opens", () => {
  it("is the agent last viewed there, else the one in front, else the first", () => {
    const snapshot = pc({ ...PANES, one: ["o1", "o2", "o3"] });
    expect(worktreePane(snapshot, "one", "o3")?.pane_id).toBe("o3");
    expect(worktreePane(snapshot, "one", null)?.pane_id).toBe("o1");
    snapshot.workspaces[1]!.active_tab_id = "o2:t";
    snapshot.layouts = [{ tab_id: "o2:t", workspace_id: "one", focused_pane_id: "o2" }] as SessionSnapshot["layouts"];
    expect(worktreePane(snapshot, "one", "gone")?.pane_id).toBe("o2");
  });

  it("is an agent's before a shell's, and a shell's where no agent runs", () => {
    const snapshot = pc();
    delete snapshot.panes.find((pane) => pane.pane_id === "o1")!.agent;
    expect(worktreePane(snapshot, "one", "o1")?.pane_id).toBe("o2");
    delete snapshot.panes.find((pane) => pane.pane_id === "o2")!.agent;
    expect(worktreePane(snapshot, "one", "o2")?.pane_id).toBe("o2");
    expect(open([], "one", snapshot)[0]).toMatchObject({ pane: "o1", chat: false });
    expect(worktreePane(snapshot, "none", null)).toBeUndefined();
  });
});

describe("the worktree beside a Collie", () => {
  it("opens in its Chat, and the next name takes the same place at the same width", () => {
    const rows = open([], "one");
    expect(rows).toEqual([{ machineId: "local", collie: "c1", workspace: "one", folder: "/one", pane: "o1", ratio: 0.5, chat: true, inside: false }]);
    expect(open([{ ...rows[0]!, ratio: 0.6 }], "two")).toEqual([{ ...rows[0]!, workspace: "two", folder: "/two", pane: "z1", ratio: 0.6 }]);
  });

  it("does not open for what is no worktree of the project", () => {
    expect(open([], "main")).toEqual([]);
    expect(open([], "gone")).toEqual([]);
  });

  it("is drawn in the Collie's tab only, and is there again on coming back", () => {
    const rows = open([], "one");
    expect(drawn(rows, "c1")).toEqual(rows[0]!);
    for (const elsewhere of ["m1", "z1", "o1", null]) expect(drawn(rows, elsewhere)).toBeNull();
    expect(besideOf(rows, "other-pc", "c1", pc(), none)).toBeNull();
    expect(drawn(rows, "c1")).toEqual(rows[0]!);
  });

  it("is drawn with the Collie in the slot it has, and says which half has the keys", () => {
    const [row] = open([], "one") as [Beside];
    expect(besideSplit(row, "a")).toEqual({ root: { dir: "row", ratio: 0.5, first: { slot: "a" }, second: { slot: "b" } }, panes: { b: { machineId: "local", paneId: "o1" } }, active: "a" });
    expect(besideSplit(row, "b")).toMatchObject({ root: { first: { slot: "b" }, second: { slot: "a" } }, panes: { a: { paneId: "o1" } }, active: "b" });
    expect(besideSplit({ ...row, inside: true }, "a")).toMatchObject({ panes: { a: { machineId: "local", paneId: "c1" } }, active: "b" });
  });

  it("takes what is done to its split: the edge dragged, a half pressed, another tab picked in it", () => {
    const [row] = open([], "one") as [Beside];
    const split = besideSplit(row, "a");
    expect(besideAfter(row, resizeSplit(split, "", 0.7), "a")).toEqual({ ...row, ratio: 0.7 });
    const pressed = activateSlot(split, { machineId: "local", paneId: "c1" }, "b")!;
    const within = besideAfter(row, pressed.split!, "a", pressed.select);
    expect(within).toEqual({ ...row, inside: true });
    const back = activateSlot(besideSplit(within, "a"), { machineId: "local", paneId: "o1" }, "a")!;
    expect(besideAfter(within, back.split!, "a", back.select)).toEqual(row);
    // the Chat was the name's doing: another pane has its own view
    expect(besideAfter(row, { ...split, panes: { b: { machineId: "local", paneId: "o2" } } }, "a")).toEqual({ ...row, pane: "o2", chat: false });
  });

  it("follows the person through the worktree's tabs while they are in it, and lets them go elsewhere", () => {
    const rows = inside(open([], "one"));
    expect(drawn(rows, "o1")).toEqual(rows[0]!);
    expect(drawn(rows, "o2")).toEqual({ ...rows[0]!, pane: "o2", chat: false });
    expect(drawn(rows, "z1")).toBeNull();
    expect(drawn(rows, "c1")).toEqual({ ...rows[0]!, inside: false });
    // asked for by name (the sidebar, a link, an alert), its pane is shown alone
    expect(drawn(left(rows), "o1")).toBeNull();
  });

  it("shows another agent of the worktree once its own pane is closed, in that one's own view", () => {
    expect(drawn(open([], "one"), "c1", pc({ ...PANES, one: ["o2"] }))).toMatchObject({ workspace: "one", pane: "o2", chat: false, inside: false });
  });
});

describe("the end of a pair", () => {
  const gone: [string, SessionSnapshot][] = [
    ["its worktree is gone", pc({ main: ["m1", "c1"], two: ["z1"] })],
    ["another worktree has its ID", pc(PANES, ["c1"], { one: "/three" })],
    ["the Collie is gone", pc({ main: ["m1"], one: ["o1"], two: ["z1"] }, [])],
    ["the Collie is one no longer", pc(PANES, [])],
  ];
  it.each(gone)("comes when %s", (_, snapshot) => {
    const rows = open([], "one");
    expect(drawn(rows, "c1", snapshot)).toBeNull();
    expect(kept(rows, [machine(snapshot)], null)).toEqual([]);
  });

  it("does not come from a PC that is away, nor while everything is there", () => {
    const rows = open([], "one");
    for (const machines of [[], [machine(null)], [machine(gone[0]![1], "error")], [machine(pc())]]) expect(kept(rows, machines, null)).toBe(rows);
  });

  it("leaves nobody in a half they have gone from, once the page shows where they are", () => {
    const rows = inside(open([], "one"));
    expect(kept(rows, [machine(pc())], null, false)).toBe(rows);
    expect(kept(rows, [machine(pc())], rows[0]!)).toBe(rows);
    expect(kept(rows, [machine(pc())], null)).toEqual(open([], "one"));
  });

  it("takes the person who was in the worktree back to the Collie, and nobody else anywhere", () => {
    const rows = inside(open([], "one")), after = gone[0]![1];
    // the selection is still the pane that went: the pair is drawn until it has moved
    expect(drawn(rows, "o1", after)).toEqual(rows[0]!);
    expect(kept(rows, [machine(after)], rows[0]!)).toBe(rows);
    expect(closeTo(rows[0]!, after)).toBe("c1");
    expect(closeTo(rows[0]!, pc({ ...PANES, one: ["o2"] }))).toBeNull();
    expect(closeTo(open([], "one")[0]!, after)).toBeNull();
    expect(closeTo(rows[0]!, pc({ two: ["z1"] }))).toBeNull();
    expect(closeTo(null, after)).toBeNull();
  });
});

describe("beside a split of the person's own", () => {
  it("a pane they put in by hand makes the whole view theirs", () => {
    const rows = open([], "one"), split = besideSplit(rows[0]!, "a");
    const change = dockPane(split, { machineId: "local", paneId: "c1" }, { machineId: "local", paneId: "z1" }, { slot: "b", edge: "bottom" }, "a")!;
    expect(Object.keys(change.split!.panes)).toHaveLength(2);
    expect(arranged(rows, change)).toEqual([]);
  });

  it("a split without the Collie leaves its pair alone", () => {
    const rows = open([], "one");
    const change = dockPane(null, { machineId: "local", paneId: "m1" }, { machineId: "local", paneId: "z1" }, { slot: "a", edge: "right" }, "a")!;
    expect(arranged(rows, change)).toBe(rows);
  });
});

it("forgets the Chat a name opened once another view is picked for that pane", () => {
  const rows = open([], "one");
  expect(viewPicked(rows, "local", "o1")).toEqual([{ ...rows[0]!, chat: false }]);
  expect(viewPicked(rows, "local", "c1")).toBe(rows);
});

it("follows a pane that herdr moves under a new ID", () => {
  const rows = open([], "one");
  expect(moved(rows, "local", "o1", "o9", false)).toEqual([{ ...rows[0]!, pane: "o9" }]);
  expect(moved(rows, "local", "c1", "c9", false)).toEqual([{ ...rows[0]!, collie: "c9" }]);
  expect(moved(left(inside(rows)), "local", "o1", "o9", true)).toEqual([{ ...rows[0]!, pane: "o9", inside: true }]);
  expect(moved(rows, "other-pc", "o1", "o9", false)).toBe(rows);
});

describe("over a reload", () => {
  let page: Page;
  beforeEach(() => { page = openPage(); });
  afterEach(async () => { await page.close(); });

  it("this window's pairs stay, and what is not one is dropped", () => {
    const rows = open([], "one");
    storeBesides(rows);
    expect(storedBesides()).toEqual(rows);
    page.window.sessionStorage.setItem("ovis:beside", JSON.stringify([null, 3, { collie: "c1" }, { ...rows[0]!, ratio: 7 }]));
    expect(storedBesides()).toEqual(rows);
    page.window.sessionStorage.setItem("ovis:beside", "{");
    expect(storedBesides()).toEqual([]);
    storeBesides([]);
    expect(page.window.sessionStorage.getItem("ovis:beside")).toBeNull();
  });
});
