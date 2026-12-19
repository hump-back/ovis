import { useEffect, useState, useSyncExternalStore } from "react";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";

// A tool row is progress, even when Herdr never emitted a working edge. Do
// not turn old, interrupted or replayed histories into indefinitely busy panes.
export function hermesToolDeadline(tail: ConversationTurn | undefined, now: number): number {
  if (tail?.role !== "assistant" || tail.parts.at(-1)?.kind !== "tool") return 0;
  const at = Date.parse(tail.end_ts ?? tail.ts ?? "");
  return at <= now && now < at + 90_000 ? at + 90_000 : 0;
}

const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};
let snapshot: ReadonlySet<string> = new Set();
const owners = new Map<symbol, string>();
const key = (machine: string, pane: string) => JSON.stringify([machine, pane]);
function publish() {
  snapshot = new Set(owners.values());
  for (const notify of listeners) notify();
}
const read = () => snapshot;
export function useHermesToolPanes() {
  return useSyncExternalStore(subscribe, read, read);
}
export function hasHermesTool(panes: ReadonlySet<string>, machine: string, pane: string) {
  return panes.size > 0 && panes.has(key(machine, pane));
}

// Presentation only. Never infer permission to send, stop or resume a turn.
export function useHermesToolActivity(machine: string, pane: string, tail: ConversationTurn | undefined) {
  const [, tick] = useState(0);
  const deadline = hermesToolDeadline(tail, Date.now());
  useHermesBadge(machine, pane, deadline > 0);
  useEffect(() => {
    if (!deadline) return;
    const timer = window.setTimeout(() => tick(n => n + 1), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [deadline]);
  return deadline > 0;
}

export function useHermesBadge(machine: string, pane: string, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const owner = Symbol();
    owners.set(owner, key(machine, pane));
    publish();
    return () => {
      owners.delete(owner);
      publish();
    };
  }, [machine, pane, active]);
}
