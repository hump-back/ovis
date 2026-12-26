import { useEffect } from "react";
import { askWaits, type Ask } from "../../../../packages/protocol/ask.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { MachineSessionRegistry } from "./machineSession.ts";
import type { RosterStore } from "./rosterStore.ts";

/** A connection tells its questions right after its snapshot, and nothing where there are none. */
const NONE_TOLD_MS = 250;

/**
 * A Collie that asks with a question card (packages/protocol/ask.ts) ends its turn, so no status says that it waits. On a
 * device that shows Collies (`on`) its pane is shown and alerted as any agent that waits for an answer, by the card itself.
 * With the switch off nothing here runs: that device draws no card either. Of the page's own PC: only that one tells
 * the page its questions without a pane of it open.
 */
export function useWaitingAsks({ on, locked, sessions, store, onAsk }: {
  on: boolean;
  locked: boolean | null;
  sessions: MachineSessionRegistry;
  store: RosterStore;
  /** `news`: a question of the pane began to wait. Without: the pane waits since before this page heard of it, or its last question ended. */
  onAsk: (machineId: string, paneId: string, news: boolean) => void;
}): void {
  useEffect(() => {
    if (!on || locked !== false) return;
    const session = sessions.get(LOCAL_MACHINE);
    let known: ReadonlySet<string> = new Set(session.asks.map(({ id }) => id));
    /** by the PC's clock, which dates the questions too */
    let connectedAt = 0;
    let empty: ReturnType<typeof setTimeout> | undefined;
    const show = (asks: readonly Ask[]): void => {
      clearTimeout(empty);
      const waiting = asks.filter(askWaits);
      const news = waiting.filter((ask) => !known.has(ask.id) && ask.updatedAt >= connectedAt).map(({ from }) => from);
      const panes = new Set(waiting.map(({ from }) => from));
      const before = store.askingOf(LOCAL_MACHINE);
      known = new Set(waiting.map(({ id }) => id));
      store.setAsking(LOCAL_MACHINE, panes);
      for (const paneId of new Set([...before, ...panes])) {
        if (before.has(paneId) !== panes.has(paneId) && !news.includes(paneId)) onAsk(LOCAL_MACHINE, paneId, false);
      }
      for (const paneId of news) onAsk(LOCAL_MACHINE, paneId, true);
    };
    show(session.asks);
    const off = session.on((message) => {
      if (message.type === "features") connectedAt = message.server_time ?? Infinity;
      if (message.type === "asks") show(message.asks);
      if (message.type === "snapshot") { clearTimeout(empty); empty = setTimeout(() => { show(session.asks); }, NONE_TOLD_MS); }
    });
    return () => { off(); show([]); };
  }, [on, locked, sessions, store, onAsk]);
}
