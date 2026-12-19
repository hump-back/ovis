import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { WAITING_SEND_MS, type WaitingSend, type settleWaitingSends } from "../lib/sentWaiting.ts";
import { turnRevision } from "../lib/turnRevision.ts";

interface ReplyWait {
  scope: string;
  send: WaitingSend;
  recorded: string | null;
}

/** A confirmed send stays waiting while its provisional bubble becomes Hermes's recorded user turn. */
export function useHermesReplyWait({ scope, enabled, sends, matches, tail }: {
  scope: string;
  enabled: boolean;
  sends: readonly WaitingSend[];
  matches: RefObject<ReturnType<typeof settleWaitingSends>>;
  tail: ConversationTurn | undefined;
}): boolean {
  const seen = useRef(0);
  const [wait, setWait] = useState<ReplyWait | null>(null);

  useLayoutEffect(() => {
    const latest = sends.findLast((send) => send.unanswered !== true);
    const fresh = latest !== undefined && latest.unanswered !== true && latest.id > seen.current;
    if (fresh) seen.current = latest.id;
    let next = fresh ? { scope, send: latest, recorded: null } : wait;
    if (next !== null) {
      const match = matches.current?.get(next.send);
      const tailRevision = tail?.role === "user" ? turnRevision(tail, true) : null;
      const recorded = match !== undefined && match === tail ? tailRevision : next.recorded;
      const awaiting = match !== undefined ? match === tail : recorded === null
        ? sends.includes(next.send) && next.send.unanswered !== true
        : tailRevision === recorded;
      if (!enabled || next.scope !== scope || !awaiting || Date.now() >= next.send.at + WAITING_SEND_MS) next = null;
      else if (recorded !== next.recorded) next = { ...next, recorded };
    }
    if (next !== wait) setWait(next);
  }, [enabled, matches, scope, sends, tail, wait]);

  useLayoutEffect(() => {
    if (wait === null) return;
    const timer = window.setTimeout(() => setWait(null), Math.max(0, wait.send.at + WAITING_SEND_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [wait]);

  return enabled && wait?.scope === scope;
}
