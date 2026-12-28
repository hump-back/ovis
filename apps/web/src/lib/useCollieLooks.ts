import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { inSight, lookAt, looked, marked, named, sameLook, storedLooks, storeLooks, type LookedAt, type Looks, type Named, type Visit } from "./collieLook.ts";
import { useSettingsSelector } from "./settingsSelectors.ts";

interface OnScreen { readonly machineId: string; readonly snapshot: SessionSnapshot | null | undefined; readonly paneId: string | null }
const NONE: Looks = [];

/** Keeps which worktree the person looks at, for each Collie, from the panes on the screen: the one in use, and those beside it. */
export function useCollieLooks(inUse: OnScreen, beside: readonly OnScreen[]) {
  const on = useSettingsSelector((settings) => settings.collie);
  const [looks, setLooks] = useState<Looks>(() => on ? storedLooks() : NONE);
  const at = ({ machineId, snapshot, paneId }: OnScreen): LookedAt | null => on ? lookAt(machineId, snapshot, paneId) : null;
  const key = JSON.stringify([at(inUse), beside.map(at)]);
  const [used, shown] = useMemo(() => {
    const [used, rest] = JSON.parse(key) as [LookedAt | null, (LookedAt | null)[]];
    return [used, [used, ...rest].filter((each) => each !== null)] as const;
  }, [key]);
  const wentTo = useRef<LookedAt | null>(null);
  useEffect(() => {
    const went = used !== null && !(wentTo.current !== null && sameLook(wentTo.current, used));
    wentTo.current = used;
    setLooks((now) => on ? inSight(used === null ? now : looked(now, used, went), shown) : NONE);
  }, [on, used, shown]);
  useEffect(() => { storeLooks(looks); }, [looks]);
  const mark = useCallback((at: Visit, mark: "told" | "out"): void => setLooks((now) => marked(now, at, mark)), []);
  /** its name was pressed: also where it stands beside the Collie already */
  const lookAgain = useCallback((machineId: string, collie: string, workspace: string): void => {
    setLooks((now) => now.reduce((all, look) => look.machineId === machineId && look.collie === collie && look.workspace === workspace ? looked(all, look, true) : all, now));
  }, []);
  // as the screen is now: the effect above comes after this drawing
  const current = useMemo(() => inSight(used === null ? looks : looked(looks, used, false), shown), [looks, used, shown]);
  const namedBy = (machineId: string, collie: string, snapshot: SessionSnapshot | null): Named | null => on && snapshot ? named(current, machineId, collie, snapshot, shown) : null;
  return { namedBy, mark, lookAgain };
}
