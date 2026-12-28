import { afterEach, beforeEach, expect, it } from "bun:test";
import { act, createElement } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { activateSlot, dockPane, resizeSplit, type SplitChange, type SplitState } from "./split.ts";
import { useCollieBeside } from "./useCollieBeside.ts";
import { useSplitState } from "./useSplitView.ts";

const target = (paneId: string) => ({ machineId: "local", paneId });
const PLACES: [string, string[]][] = [["main", ["m1", "c1"]], ["one", ["o1", "o2"]], ["two", ["z1"]]];
const snapshot = {
  protocol: 22, version: "test", layouts: [], agents: [], tabs: [], collies: ["c1"],
  panes: PLACES.flatMap(([workspace_id, ids]) => ids.map((id) => ({ pane_id: id, tab_id: `${id}:t`, workspace_id, terminal_id: id, agent: "claude" }) as HerdrPane)),
  workspaces: PLACES.map(([id]) => ({ workspace_id: id, label: id, worktree: { is_linked_worktree: id !== "main", repo_key: "r", repo_name: "r", checkout_path: `/${id}` } }) as WorkspaceInfo),
} as SessionSnapshot;
const machines = [{ id: "local", name: "PC", kind: "local", enabled: true, state: "connected", error: null, snapshot } as Machine];

let page: Page;
let own: ReturnType<typeof useSplitState>;
let shown: ReturnType<typeof useCollieBeside>;
beforeEach(() => { page = openPage(); });
afterEach(async () => { await page.close(); });

function Probe({ pane, on }: { pane: string; on: boolean }) {
  own = useSplitState();
  shown = useCollieBeside({ own, on, machines, selectedMachineId: "local", selectedPaneId: pane });
  return null;
}
const draw = (pane: string, on = true) => page.render(createElement(Probe, { pane, on }));
/** A change of the split with the pane it selects, in one step as the page makes it. */
const place = (change: SplitChange, docked: boolean) => act(async () => { shown.placeSplit(change, docked); await draw(change.select.paneId); });
const open = (workspaceId: string) => act(async () => { shown.open("local", "c1", snapshot, workspaceId); });
/** The person's own split of `m1` and `z1`. */
const mine = (): SplitState => dockPane(null, target("m1"), target("z1"), { slot: "a", edge: "right" })!.split!;

it("draws the pair in the Collie's tab and the person's own split in every other, each as it was left", async () => {
  await draw("m1");
  const split = mine();
  await act(async () => { own.setSplit(split); });
  await draw("c1");
  await open("one");
  expect(shown.beside).toMatchObject({ collie: "c1", pane: "o1" });
  expect(shown.split).toMatchObject({ active: split.active, root: { ratio: 0.5 } });
  await act(async () => { shown.setSplit(resizeSplit(shown.split!, "", 0.7)); });
  expect(shown.split?.root).toMatchObject({ ratio: 0.7 });
  expect(own.split).toBe(split);
  await draw("m1");
  expect(shown.beside).toBeNull();
  expect(shown.split).toBe(split);
  await draw("c1");
  expect(shown.split?.root).toMatchObject({ ratio: 0.7 });
});

it("is the person's own split from the moment they put a pane into it", async () => {
  await draw("c1");
  await open("one");
  const change = dockPane(shown.split, target("c1"), target("z1"), { slot: shown.besideAt!, edge: "bottom" })!;
  await act(async () => { shown.placeSplit(change, true); });
  await draw("z1");
  expect(shown.beside).toBeNull();
  expect(own.split).toEqual(change.split);
  await draw("c1");
  expect(shown.beside).toBeNull();
  expect(shown.split).toBe(own.split);
});

it("is that split too when the pane they put in takes the Collie's half, and they were in the other one", async () => {
  await draw("c1");
  await open("one");
  const half = shown.split!.active, inside = activateSlot(shown.split!, target("c1"), shown.besideAt!)!;
  await place(inside, false);
  expect(shown.beside).toMatchObject({ pane: "o1", inside: true });
  const change = dockPane(shown.split, target("o1"), target("o2"), { slot: half, edge: null })!;
  await place(change, true);
  expect(shown.beside).toBeNull();
  expect(shown.split).toEqual(change.split);
});

it("closes alone, and leaves no split behind", async () => {
  await draw("c1");
  await open("one");
  const slot = shown.split!.active;
  await act(async () => { shown.endSplit(slot); });
  expect([shown.beside, shown.split, own.split]).toEqual([null, null, null]);
  expect(page.window.sessionStorage.getItem("ovis:beside")).toBeNull();
});

it("is the person's own split alone with the switch off, and forgets the pairs", async () => {
  await draw("c1");
  await open("one");
  await draw("c1", false);
  expect([shown.beside, shown.split]).toEqual([null, null]);
  await draw("c1");
  expect(shown.beside).toBeNull();
});
