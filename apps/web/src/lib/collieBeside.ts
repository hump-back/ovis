/**
 * What stands beside a project's Collie: the agent of the worktree its words named last (lib/collieWords.ts). Two things
 * can put a pane beside another one here, and only one of them draws at a time. A split the person made (lib/split.ts) is
 * the window's. This one is the Collie's: it is drawn over the person's split while the Collie's tab is the one shown, and
 * the split is as it was once another tab is, or once this one closes. What the person arranges by hand is theirs: a pane
 * dropped here makes the whole view their own split, and a Collie put in their split has nothing of its own beside it.
 */
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { collieWorktrees } from "./collieWords.ts";
import { rosterPanes } from "./dagPane.ts";
import { MIN_SPLIT_RATIO, type SplitChange, type SplitSlot, type SplitState, type SplitTarget } from "./split.ts";

export interface Beside {
  readonly machineId: string;
  /** the Collie's pane */
  readonly collie: string;
  /** the worktree: its workspace, and its folder, which tells it from another one under the same ID */
  readonly workspace: string;
  readonly folder: string;
  /** the pane of it that is shown */
  readonly pane: string;
  /** the Collie's share of the width */
  readonly ratio: number;
  /** a name opened `pane` in its Chat, and no other view was picked for it since */
  readonly chat: boolean;
  /** the person is in `pane`: it has the keys, and the selection */
  readonly inside: boolean;
}
export type Besides = readonly Beside[];

const HALF = 0.5;
const STORAGE_KEY = "ovis:beside";
const same = (one: Pick<Beside, "machineId" | "collie">, other: Pick<Beside, "machineId" | "collie">): boolean => one.machineId === other.machineId && one.collie === other.collie;
const withRow = (rows: Besides, row: Beside): Besides => rows.map((each) => same(each, row) ? row : each);
export const without = (rows: Besides, row: Pick<Beside, "machineId" | "collie">): Besides => rows.some((each) => same(each, row)) ? rows.filter((each) => !same(each, row)) : rows;

/** A worktree's agent: the pane last viewed there, else the one in front there, among those that run one. */
export function worktreePane(snapshot: SessionSnapshot, workspaceId: string, viewed: string | null | undefined): HerdrPane | undefined {
  const all = rosterPanes(snapshot.panes.filter((pane) => pane.workspace_id === workspaceId));
  const agents = all.filter((pane) => pane.agent != null), panes = agents.length > 0 ? agents : all;
  const tab = snapshot.workspaces.find((workspace) => workspace.workspace_id === workspaceId)?.active_tab_id;
  const front = snapshot.layouts.find((layout) => layout.tab_id === tab)?.focused_pane_id;
  return panes.find((pane) => pane.pane_id === viewed) ?? panes.find((pane) => pane.pane_id === front) ?? panes[0];
}

/** A press on a worktree's name in the Collie's words: that worktree takes the one place beside it. */
export function opened(rows: Besides, machineId: string, collie: string, snapshot: SessionSnapshot, workspaceId: string, viewed: string | null | undefined): Besides {
  const pane = worktreePane(snapshot, workspaceId, viewed);
  const folder = collieWorktrees(snapshot, collie).find((workspace) => workspace.workspace_id === workspaceId)?.worktree?.checkout_path;
  if (!pane || folder === undefined) return rows;
  const row: Beside = { machineId, collie, workspace: workspaceId, folder, pane: pane.pane_id, ratio: HALF, chat: pane.agent != null, inside: false };
  const before = rows.find((each) => same(each, row));
  return before ? withRow(rows, { ...row, ratio: before.ratio }) : [...rows, row];
}

const stands = (row: Beside, snapshot: SessionSnapshot): boolean => snapshot.collies?.includes(row.collie) === true
  && collieWorktrees(snapshot, row.collie).some((workspace) => workspace.workspace_id === row.workspace && workspace.worktree?.checkout_path === row.folder);

/** What is drawn beside the Collie whose tab `paneId` is in, as it is there now; null where nothing is. */
export function besideOf(rows: Besides, machineId: string, paneId: string | null, snapshot: SessionSnapshot, viewed: (workspaceId: string) => string | null | undefined): Beside | null {
  if (paneId === null) return null;
  const shown = snapshot.panes.find((pane) => pane.pane_id === paneId);
  for (const row of rows) {
    const collie = snapshot.panes.find((pane) => pane.pane_id === row.collie);
    if (row.machineId !== machineId || !collie || snapshot.collies?.includes(row.collie) !== true) continue;
    // the person's pane there is the selection. While it is closing the roster has it no more: closeTo says where to go then
    if (row.inside && (row.pane === paneId || (shown?.workspace_id === row.workspace && stands(row, snapshot)))) return row.pane === paneId ? row : { ...row, pane: paneId, chat: false };
    if (shown?.tab_id !== collie.tab_id || !stands(row, snapshot)) continue;
    const pane = snapshot.panes.some((each) => each.pane_id === row.pane && each.workspace_id === row.workspace) ? row.pane : worktreePane(snapshot, row.workspace, viewed(row.workspace))?.pane_id;
    if (pane !== undefined) return pane === row.pane && !row.inside ? row : { ...row, pane, chat: row.chat && pane === row.pane, inside: false };
  }
  return null;
}

/** The slot beside the Collie's `slot`. */
export const besideSlot = (slot: SplitSlot): SplitSlot => slot === "a" ? "b" : "a";

/** The pair as the split it is drawn as: the Collie, in the slot its tab has anyway, and the worktree at its right. */
export function besideSplit(row: Beside, slot: SplitSlot): SplitState {
  const work = besideSlot(slot), target = (paneId: string): SplitTarget => ({ machineId: row.machineId, paneId });
  return {
    root: { dir: "row", ratio: row.ratio, first: { slot }, second: { slot: work } },
    panes: row.inside ? { [slot]: target(row.collie) } : { [work]: target(row.pane) },
    active: row.inside ? work : slot,
  };
}

/** The pair after a change of that split: an edge dragged, a half pressed, another tab of the worktree picked in its half. */
export function besideAfter(row: Beside, split: SplitState, slot: SplitSlot, select?: SplitTarget): Beside {
  const inside = split.active !== slot, pane = (inside ? select?.paneId : split.panes[besideSlot(slot)]?.paneId) ?? row.pane;
  return { ...row, inside, pane, chat: row.chat && pane === row.pane, ratio: "ratio" in split.root ? split.root.ratio : row.ratio };
}
export const changed = withRow;

/** A split the person arranged says itself what stands beside the Collies in it. */
export function arranged(rows: Besides, change: SplitChange): Besides {
  const shown = [change.select, ...Object.values(change.split?.panes ?? {})];
  const next = rows.filter((row) => !shown.some((target) => target.machineId === row.machineId && target.paneId === row.collie));
  return next.length === rows.length ? rows : next;
}

/** Every going to a pane leaves the worktree's half, one to the pane shown there too: it is then shown alone. */
export const left = (rows: Besides): Besides => rows.some((row) => row.inside) ? rows.map((row) => row.inside ? { ...row, inside: false } : row) : rows;

export function viewPicked(rows: Besides, machineId: string, paneId: string): Besides {
  const mine = (row: Beside): boolean => row.chat && row.machineId === machineId && row.pane === paneId;
  return rows.some(mine) ? rows.map((row) => mine(row) ? { ...row, chat: false } : row) : rows;
}

/** herdr moved a pane under a new ID. `inside`: the person's pane was that one, and following it left the half. */
export function moved(rows: Besides, machineId: string, from: string, to: string, inside: boolean): Besides {
  const mine = (row: Beside): boolean => row.machineId === machineId && (row.collie === from || row.pane === from);
  return rows.some(mine) ? rows.map((row) => !mine(row) ? row
    : { ...row, collie: row.collie === from ? to : row.collie, pane: row.pane === from ? to : row.pane, inside: row.inside || (inside && row.pane === from) }) : rows;
}

/**
 * Without those whose Collie or worktree is gone. One that is drawn stays until the selection has left it. A PC that is
 * away says nothing. `settled`: the page shows a pane its PC has named; until then (a reload) nobody has left a half.
 */
export function kept(rows: Besides, machines: readonly Machine[], drawn: Beside | null, settled = true): Besides {
  const next = rows.filter((row) => {
    if (drawn && same(row, drawn)) return true;
    const machine = machines.find((each) => each.id === row.machineId);
    return !machine?.snapshot || machine.state !== "connected" || stands(row, machine.snapshot);
  }).map((row) => settled && row.inside && !(drawn?.inside && same(row, drawn)) ? { ...row, inside: false } : row);
  return next.length === rows.length && next.every((row, at) => row === rows[at]) ? rows : next;
}

/** Where the selection goes when the worktree the person was in is gone: back to its Collie. */
export function closeTo(row: Beside | null, roster: Pick<SessionSnapshot, "panes">): string | null {
  return row?.inside && !roster.panes.some((pane) => pane.workspace_id === row.workspace) && roster.panes.some((pane) => pane.pane_id === row.collie) ? row.collie : null;
}

function readRow(value: unknown): Beside[] {
  const row = value as Partial<Beside> | null;
  if (!row || typeof row !== "object" || [row.machineId, row.collie, row.workspace, row.folder, row.pane].some((part) => typeof part !== "string")) return [];
  const ratio = typeof row.ratio === "number" && row.ratio >= MIN_SPLIT_RATIO && row.ratio <= 1 - MIN_SPLIT_RATIO ? row.ratio : HALF;
  return [{ machineId: row.machineId!, collie: row.collie!, workspace: row.workspace!, folder: row.folder!, pane: row.pane!, ratio, chat: row.chat === true, inside: row.inside === true }];
}

/** This window's, as its split is (storedSplit): a reload shows them again. */
export function storedBesides(): Besides {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "null");
    return Array.isArray(value) ? value.flatMap(readRow) : [];
  } catch {
    return [];
  }
}

export function storeBesides(rows: Besides): void {
  try {
    if (rows.length === 0) window.sessionStorage.removeItem(STORAGE_KEY);
    else window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
  } catch {
  }
}
