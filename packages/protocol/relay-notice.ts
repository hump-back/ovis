import type { RelayStatus } from "./protocol.ts";

export type RelayNoticeKind = "sign-in-grace" | "sign-in-required" | "not-listed" | "pc-limit" | "data-limit";

export interface RelayNoticeInfo {
  readonly kind: RelayNoticeKind;
  readonly enforceAt: string | null;
}

/**
 * The limit on new devices is an exception too: the PC says itself whether the relay enforces passes now
 * (`enforced`), which a relay in `enforce` does with no date or with one far ahead. While it does and the
 * pass says `new_sessions: false`, the PC refuses every new device, so the notice shows whatever the date;
 * while it says it does not, nothing is refused and no such notice shows.
 */
export function relayNoticeFromStatus(relay: RelayStatus | null | undefined, signedIn = false, now = Date.now()): RelayNoticeInfo | null | undefined {
  if (relay === undefined) return undefined;
  if (relay === null || relay.phase === "off" || relay.blocked !== null) return null;
  const pass = relay.pass;
  if (pass === undefined) return null;
  if (pass.new_sessions === false && pass.enforced === true && !pass.refused) return { kind: "data-limit", enforceAt: null };
  if (pass.enforce_at === null && !pass.refused) return null;
  const remind = pass.state === "no_account" && ((pass.relay !== null && pass.relay !== "ok") || !signedIn);
  const at = pass.enforce_at === null ? null : Date.parse(pass.enforce_at);
  const early = at !== null && (Number.isNaN(at) || now < at);
  const refused = pass.refused && relay.phase === "error";
  const closed = refused && (relay.error_code === undefined || relay.error_code?.startsWith("pass_") === true);
  if (early && !closed) {
    if (remind) return { kind: "sign-in-grace", enforceAt: Number.isNaN(at) ? null : pass.enforce_at };
    return pass.refused && relay.phase !== "online" ? undefined : null;
  }
  if (!early && pass.new_sessions === false && pass.enforced === undefined) {
    return { kind: "data-limit", enforceAt: null };
  }
  if (pass.state === "limit" && pass.refused) {
    return { kind: "pc-limit", enforceAt: null };
  }
  if (pass.state === "not_listed" && pass.refused) {
    return { kind: "not-listed", enforceAt: null };
  }
  if (pass.state === "no_account") {
    if (refused) {
      return { kind: "sign-in-required", enforceAt: null };
    }
    if (remind) {
      return { kind: "sign-in-grace", enforceAt: pass.enforce_at };
    }
  }
  return null;
}
