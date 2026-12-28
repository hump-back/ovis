import type { MachineState } from "../../../../../packages/protocol/machines.ts";
import type { PcLink, PcLinks } from "../../../../../packages/protocol/pc-links.ts";

/**
 * A link as this device reads it. A word only another release's PC says (a state, a kind, a route) reads as not known
 * here instead of dropping that PC's whole answer; so does the state of a link that waits on a person there.
 */
export type KeptPcLink = Omit<PcLink, "kind" | "state"> & {
  readonly kind: PcLink["kind"] | null;
  readonly state: MachineState | null;
};
export type KeptPcLinks = Omit<PcLinks, "links"> & { readonly links: readonly KeptPcLink[] };

export const PC_LINKS_PREFIX = "ovis:pc-links:";
const WEEK = 7 * 86_400_000;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object";
const date = (x: unknown): x is string => typeof x === "string" && Number.isFinite(Date.parse(x));
const named = <T extends string>(x: unknown, names: readonly T[]): x is T => names.some(name => x === name);
const deviceKey = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const day = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x);
const known = <T extends string>(x: unknown, names: readonly T[]): T | null => named(x, names) ? x : null;

function link(x: Record<string, unknown>): KeptPcLink | null {
  const { id, name, server_id, failing_ms } = x;
  if (typeof id !== "string" || typeof name !== "string" || (server_id !== undefined && typeof server_id !== "string") ||
    (failing_ms !== undefined && !(typeof failing_ms === "number" && Number.isFinite(failing_ms) && failing_ms >= 0))) return null;
  const waits = x.action_required !== undefined && x.action_required !== null;
  const state = waits ? null : known(x.state, ["connected", "disconnected", "connecting", "reconnecting", "error"]);
  return { id, name, kind: known(x.kind, ["address"]), state,
    ...(server_id !== undefined && { server_id }), ...(failing_ms !== undefined && { failing_ms }) };
}

function rows<T>(x: unknown, parse: (row: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(x)) return null;
  const result: T[] = [];
  for (const row of x) {
    const known = object(row) ? parse(row) : null;
    if (known === null) return null;
    result.push(known);
  }
  return result;
}

/** Both sources cross a boundary. A later v1 PC's additions neither invalidate its answer nor travel into the cache. */
export function pcLinksAnswer(x: unknown): KeptPcLinks | null {
  if (!object(x) || x.v !== 1 || !date(x.checked_at)) return null;
  const links = rows(x.links, link);
  const browsers = rows(x.browsers, ({ id, label, connected, last_seen_at, account_device_key, current, route }) => {
    const way = known(route, ["relay", "lan", "tailscale"]);
    return typeof id === "string" && typeof label === "string" && typeof connected === "boolean" && (last_seen_at === null || date(last_seen_at))
      ? { id, label, connected, last_seen_at, ...(deviceKey(account_device_key) && { account_device_key }), ...(current === true && { current: true as const }),
        ...(way !== null && { route: way }) } : null;
  });
  const devices = rows(x.devices, ({ account_device_key, connected, route, last_used_day }) => {
    const way = known(route, ["relay", "lan", "tailscale"]);
    return deviceKey(account_device_key) && typeof connected === "boolean"
      ? { account_device_key, connected, ...(way !== null && { route: way }), ...(day(last_used_day) && { last_used_day }) } : null;
  });
  return links && browsers && devices ? { v: 1, checked_at: x.checked_at, links, browsers, devices } : null;
}

/** Adds each device's day an answer names to `days`, by pcLinksDeviceKey, keeping the newest. */
function keepNewestDays(days: Map<string, string>, devices: readonly { readonly account_device_key: string; readonly last_used_day?: string | undefined }[]): Map<string, string> {
  for (const d of devices) if (d.last_used_day !== undefined && d.last_used_day > (days.get(d.account_device_key) ?? "")) days.set(d.account_device_key, d.last_used_day);
  return days;
}

/** What the page reads of every On PC's answer (usePcLinks). */
export interface PcLinksRead {
  /** by pcLinksDeviceKey: the newest day any PC's answer, live or kept, says the device was last used */
  readonly deviceDays: ReadonlyMap<string, string>;
}

export function keepPcLinks(id: string, answer: KeptPcLinks | null): void {
  try {
    if (answer) window.localStorage.setItem(PC_LINKS_PREFIX + id, JSON.stringify(answer));
    else window.localStorage.removeItem(PC_LINKS_PREFIX + id);
  } catch { /* storage can be unavailable; the open page still has its live answer */ }
}

export function keptPcLinks(id: string, now: number): KeptPcLinks | null {
  try {
    const stored = window.localStorage.getItem(PC_LINKS_PREFIX + id);
    if (!stored) return null;
    const x = pcLinksAnswer(JSON.parse(stored));
    if (x) {
      const age = now - Date.parse(x.checked_at);
      if (age >= -60_000 && age < WEEK) return x;
    }
  } catch { /* no readable v1 answer */ }
  return null;
}

/** Drop aged answers even for PCs which have disappeared from the directory. */
export function prunePcLinks(now: number): void {
  try {
    const storage = window.localStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(PC_LINKS_PREFIX) && !keptPcLinks(key.slice(PC_LINKS_PREFIX.length), now)) storage.removeItem(key);
    }
  } catch { /* storage can be unavailable */ }
}

/**
 * What every PC's answer, as read now, says (usePcLinks): the newest day any answer names for each device, and the PCs a
 * live one reaches over a link that is up. A kept answer dates a device; it reaches nothing.
 */
export function pcLinksRead(answers: Iterable<{ readonly id: string; readonly answer: KeptPcLinks; readonly live: boolean }>) {
  const deviceDays = new Map<string, string>();
  const reached = new Set<string>();
  for (const { id, answer, live } of answers) {
    keepNewestDays(deviceDays, answer.devices);
    if (!live) continue;
    for (const link of answer.links) if (link.state === "connected" && link.server_id !== undefined && link.server_id !== id) reached.add(link.server_id);
  }
  return { read: { deviceDays } satisfies PcLinksRead, reached };
}
