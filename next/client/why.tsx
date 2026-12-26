import { later } from "./later.ts";
import type { PcView } from "./pc.ts";
import { ownOf, pcOf } from "./pcs.ts";
import { t } from "./words.ts";

/** Why a PC is not reached, and what helps. It comes right after the first picture, and is here before a connection is lost. */
export const useAway = later(() => import("./away.tsx"));

/** In place of a pane of `pc` that is not to be seen, which may not be in the list. */
export function None({ pcs, pc = ownOf(pcs) }: { pcs: readonly PcView[]; pc: PcView | undefined }) {
  const away = useAway();
  return away ? <away.None pcs={pcs} pc={pc} /> : pc.connection !== "live" ? t.connection[pc.brief ? "connecting" : pc.connection] : pcOf(pc)?.reads ? t.connection.connecting : !pcOf(pc)?.problem && t.gone;
}
