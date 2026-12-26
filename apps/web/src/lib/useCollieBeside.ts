import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { arranged, besideAfter, besideOf, besideSlot, besideSplit, changed, closeTo, kept, left, moved, opened, storeBesides, storedBesides, viewPicked, without, type Besides } from "./collieBeside.ts";
import { lastViewedPane } from "./lastViewedPane.ts";
import { activateSlot, sameTarget, type SplitChange, type SplitState } from "./split.ts";
import type { useSplitState } from "./useSplitView.ts";

const NONE: Besides = [];

/**
 * The one owner of what stands beside what: the split the person made (`own`), or over it, in a Collie's own tab, the
 * worktree beside that Collie (lib/collieBeside.ts). Everything that draws a split or changes it goes through here. With
 * the switch off (`on`) that is `own` itself.
 */
export function useCollieBeside({ own, on, machines, selectedMachineId, selectedPaneId }: {
  own: Pick<ReturnType<typeof useSplitState>, "split" | "setSplit" | "soloSlot" | "endSplit">;
  on: boolean;
  machines: Machine[];
  selectedMachineId: string;
  selectedPaneId: string | null;
}) {
  const [rows, setRows] = useState<Besides>(() => on ? storedBesides() : NONE);
  const snapshot = machines.find((machine) => machine.id === selectedMachineId)?.snapshot;
  const viewed = (workspaceId: string) => lastViewedPane("workspace", selectedMachineId, workspaceId);
  const found = on && snapshot ? besideOf(rows, selectedMachineId, selectedPaneId, snapshot, viewed) : null;
  const key = JSON.stringify(found);
  const beside = useMemo(() => found, [key]);
  const slot = own.split ? own.split.active : own.soloSlot;
  const split = useMemo(() => beside ? besideSplit(beside, slot) : own.split, [beside, slot, own.split]);

  const settled = snapshot?.panes.some((pane) => pane.pane_id === selectedPaneId) === true;
  useEffect(() => { setRows((now) => on ? kept(now, machines, beside, settled) : NONE); }, [on, machines, beside, settled, rows]);
  useEffect(() => { storeBesides(rows); }, [rows]);

  const latest = useRef({ own, beside, slot }); latest.current = { own, beside, slot };
  const splitRef = useRef(split); splitRef.current = split;
  const setSplit = useCallback((next: SplitState | null): void => {
    const { own, beside, slot } = latest.current;
    if (!beside) own.setSplit(next);
    else setRows((now) => next ? changed(now, besideAfter(beside, next, slot)) : without(now, beside));
  }, []);
  const endSplit = useCallback((remaining: string): void => {
    const { own, beside } = latest.current;
    if (beside) setRows((now) => without(now, beside));
    if (!beside || !own.split) own.endSplit(remaining);
  }, []);
  const placeSplit = useCallback((change: SplitChange, docked: boolean): void => {
    const { own, beside, slot } = latest.current;
    if (beside && !docked) {
      setRows((now) => change.split ? changed(now, besideAfter(beside, change.split, slot, change.select)) : without(now, beside));
      return;
    }
    setRows((now) => arranged(beside ? without(now, beside) : now, change));
    if (change.split) own.setSplit(change.split); else own.endSplit(change.solo);
  }, []);
  const open = useCallback((machineId: string, collie: string, roster: SessionSnapshot, workspaceId: string): void => {
    setRows((now) => opened(now, machineId, collie, roster, workspaceId, lastViewedPane("workspace", machineId, workspaceId)));
  }, []);
  // Under the pair the person's own split has the Collie in its half in use: going to the pane of another half is going to that half
  const leave = useCallback((machineId: string, paneId: string | null): void => {
    const { own, beside } = latest.current;
    if (beside && own.split && paneId !== null) {
      const half = Object.entries(own.split.panes).find(([, pane]) => sameTarget(pane, { machineId, paneId }))?.[0];
      const change = half === undefined ? null : activateSlot(own.split, { machineId: beside.machineId, paneId: beside.collie }, half);
      if (change?.split) own.setSplit(change.split);
    }
    setRows(left);
  }, []);
  const onViewPicked = useCallback((machineId: string, paneId: string): void => setRows((now) => viewPicked(now, machineId, paneId)), []);
  const onPaneMoved = useCallback((machineId: string, from: string, to: string, inside: boolean): void => setRows((now) => moved(now, machineId, from, to, inside)), []);
  const back = useCallback((roster: Pick<SessionSnapshot, "panes">): string | null => closeTo(latest.current.beside, roster), []);
  return {
    split, splitRef, setSplit, endSplit, placeSplit,
    /** the pair that is drawn, and the slot its worktree has */
    beside, besideAt: beside ? besideSlot(slot) : null,
    open, leave, back, onViewPicked, onPaneMoved,
  };
}
