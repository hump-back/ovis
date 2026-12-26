import { useSyncExternalStore } from "react";
import { useT } from "./i18n.ts";

/**
 * Whether the PC now serves another release than this page (lib/updates.ts tells it). The server no longer has the
 * files of this page's build that are fetched when first needed, so one that does not load is no fault of the connection.
 */
let behind = false;
const listeners = new Set<() => void>();

export function setPageBehind(now: boolean): void {
  if (behind === now) return;
  behind = now;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Why a part of the app did not load, for the place it would be drawn in; Reload app beside it helps in both cases. */
export function useLoadFailureText(): string {
  const t = useT();
  return useSyncExternalStore(subscribe, () => behind)
    ? t("App updated. Save unsent drafts before reloading.")
    : t("Ovis could not load. Check your connection, then try again.");
}
