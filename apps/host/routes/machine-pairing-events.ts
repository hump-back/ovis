import type { Access } from "../services/access/access.ts";
import { sameBrowser } from "../services/access/devices.ts";
import type { ServerContext } from "./dispatch.ts";
import type { MachineEventDocument } from "../services/machines/machine-events.ts";
import type { DevicePairedEvent } from "../../../packages/protocol/protocol.ts";
import { shownTo, type JoinViewer } from "../services/access/join-notices.ts";

/**
 * Whether this browser is told of a join at all. An enrollment excludes its own device (by row, and by key: another row of
 * the same key is that device too) and asking browser. The enrollment closes the gate on the open LAN; this PC's own
 * window is local, never open.
 */
function tellsOf({ services: { devices }, peer }: ServerContext, access: Access, keys: readonly string[]): (event: DevicePairedEvent, origin: readonly string[]) => boolean {
  const deviceId = access.level === "full" ? access.device?.id : undefined;
  const openAccess = access.level === "full" && access.via === "open";
  const ownKey = peer.kind === "relay" ? peer.key : undefined;
  return (event, origin) => !openAccess && event.device_id !== deviceId
    && !(ownKey !== undefined && devices.relayKeyOf(event.device_id) === ownKey) && !sameBrowser(origin, keys);
}

/** The joins nobody has seen yet, as far as this browser is told of them: its own window's, or those since the device was here (shownTo). */
export function waitingJoins(ctx: ServerContext, access: Access, keys: readonly string[], viewer: JoinViewer): DevicePairedEvent[] {
  const tells = tellsOf(ctx, access, keys);
  return ctx.services.joins.waiting().flatMap((join) => shownTo(join, viewer) && tells(join.event, join.origin) ? [join.event] : []);
}

/** Pairing events visible to this browser's authorized machine-event document. */
export function machinePairingEvents(ctx: ServerContext, access: Access, keys: readonly string[], viewer: JoinViewer): NonNullable<MachineEventDocument["pairings"]> {
  const { devices, joins } = ctx.services;
  const openAccess = access.level === "full" && access.via === "open";
  const driving = access.level === "full" && access.role === "drive" && access.via !== "open";
  return { subscribe(listener) {
    const tells = tellsOf(ctx, access, keys);
    const stopPaired = devices.onPaired((event, origin) => { if (tells(event, origin)) listener(event); });
    // the devices the account's list let in: this PC's own window alone, as their notice waits for it (shownTo)
    // a join nobody has seen yet waits on the PC for the next window to open, until one window marks it seen for all: this
    // PC's own window, or a device that was here before the join (shownTo)
    for (const event of waitingJoins(ctx, access, keys, viewer)) listener(event);
    const stopSeen = openAccess ? undefined : joins.onSeen((eventId) => listener({ type: "device-paired-seen", event_id: eventId }));
    const stopRemoved = driving ? devices.onRemoved(listener) : undefined;
    return () => { stopPaired(); stopSeen?.(); stopRemoved?.(); };
  } };
}
