import { relayNoticeFromStatus, type RelayNoticeInfo, type RelayNoticeKind } from "../../../../packages/protocol/relay-notice.ts";
import type { HealthInfo } from "@ovis/sdk/host";
import { useScopedDismissal } from "./dismissedStorage.ts";

const KEY = "ovis:relay-notice-dismissed";

export { relayNoticeFromStatus, type RelayNoticeInfo, type RelayNoticeKind };

export function relayNoticeOf(health: Pick<HealthInfo, "auth" | "relay" | "security"> | null, signedIn = false): RelayNoticeInfo | null | undefined {
  if (health === null || health.auth?.required === true) return undefined;
  // the relay's pass is the PC owner's business: a relay driver, a watch-only session or whoever an open server (no
  // token, nothing paired) let in from its network can act on none of it; the PC itself is "local"
  // there. This turns away the ways in it names and no other: the demo's answer names none. An open
  // server's visitor is turned away a second time here: a relay that is on has closed that way in
  // already (apps/host/relay/service.ts start), so such a visitor reads the relay as off
  const via = health.auth?.via;
  const ingress = health.security?.observed_ingress;
  if (health.auth?.role === "watch" || via === "open" || via === "relay" || ingress === "relay") return null;
  return relayNoticeFromStatus(health.relay ?? null, signedIn);
}

export function useRelayNotice(scope: string, notice: RelayNoticeInfo | null | undefined): { dismissed: boolean; dismiss: () => void } {
  const kind = notice === undefined ? undefined : notice?.kind ?? null;
  return useScopedDismissal(KEY, scope, kind);
}
