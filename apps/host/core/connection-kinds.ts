import type { SocketData } from "./connections.ts";

/**
 * The host's own connections (a delegated task's send, delegation-send.ts): no page, so no visit and no page leaving.
 * Keyed by the connection's data object, as connections.ts keys its state.
 */
const hosts = new WeakSet<SocketData>();

export function markHostConnection(data: SocketData): SocketData { hosts.add(data); return data; }
export const hostConnection = (data: SocketData): boolean => hosts.has(data);

/** Sockets that named themselves an SDK caller's as they were opened (SDK_CLIENT_HEADER): an agent or a script, no person. */
const sdks = new WeakSet<SocketData>();

export function markSdkConnection(data: SocketData): SocketData { sdks.add(data); return data; }
/** Whether what the connection sends is a person's: a page's, not the host's own task or an SDK caller's. */
export const personConnection = (data: SocketData): boolean => !hosts.has(data) && !sdks.has(data);
