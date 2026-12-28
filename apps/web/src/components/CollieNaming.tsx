import { useMemo, useRef, type ReactNode } from "react";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { CollieNamesContext, worktreeNames, WorktreeWords, type CollieNames } from "../lib/collieWords.ts";
import { CollieLookContext, type Named, type OfferedLook } from "../lib/collieLook.ts";
import { DETACHED, useMachineBranches } from "../lib/paneBranch.ts";

/**
 * The names this pane's Chat can lead to a worktree by, and the worktree its box names in the next message. `paneId`: a
 * Collie's; null for every other pane, which has neither.
 */
export function CollieNaming({ machineId, snapshot, paneId, beside, shown, open, look, onMark, children }: {
  machineId: string;
  snapshot: SessionSnapshot | null;
  paneId: string | null;
  beside: boolean;
  shown: string | null;
  open: (machineId: string, paneId: string, workspaceId: string) => void;
  look: Named | null;
  onMark: OfferedLook["mark"];
  children: ReactNode;
}) {
  const branches = useMachineBranches(machineId);
  const branchOf = (id: string): string | null => {
    const branch = branches?.get(id);
    return branch === undefined || branch === DETACHED ? null : branch;
  };
  const known = paneId === null || snapshot === null ? "" : JSON.stringify([...worktreeNames(snapshot, paneId, branchOf)].sort(([a], [b]) => a < b ? -1 : 1));
  const latest = useRef(open); latest.current = open;
  // the same object until a name, the pane beside or the window's room changes: a new one draws every reply again
  const names = useMemo((): CollieNames | null => paneId === null || known === "" ? null : {
    words: new WorktreeWords(new Map(JSON.parse(known) as [string, string][])), beside, shown,
    open: (workspaceId) => latest.current(machineId, paneId, workspaceId),
  }, [machineId, paneId, known, beside, shown]);
  const looking = look === null ? "" : JSON.stringify([look, branchOf(look.at.workspace)]);
  const offered = useMemo((): OfferedLook | null => {
    if (looking === "") return null;
    const [named, branch] = JSON.parse(looking) as [Named, string | null];
    return { named, branch, mark: onMark };
  }, [looking, onMark]);
  return <CollieNamesContext.Provider value={names}><CollieLookContext.Provider value={offered}>{children}</CollieLookContext.Provider></CollieNamesContext.Provider>;
}
